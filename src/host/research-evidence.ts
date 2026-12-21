import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { inputSteps } from '../core/subgoals.ts'
import type { SubgoalRecord, TaskRecord } from '../core/types.ts'
import type { EvidenceFile, StaleInput, StepInput } from '../core/research.ts'
import { DomainError } from './domain-error.ts'
import { executionDirectory } from './gate-paths.ts'
import { evidencePath, sameFile } from './research-files.ts'

type Source = Pick<StepInput, 'path' | 'sourceStepId'>
const READ_CHUNK = 256 * 1024
const FULL_RECHECK_MS = 5 * 60 * 1000
export interface InputReadCache {
  get(key: string, reusable?: boolean): EvidenceFile | undefined
  set(key: string, file: EvidenceFile): void
}

/** In-memory only. Keep large-file hashes from the last scheduler pass, never from
 * a task submission. Drop unwatched entries and periodically re-read even unchanged files. */
export class ScheduledInputHashes {
  private recent = new Map<string, { file: EvidenceFile; readAt: number }>()

  beginScan(now: number): InputReadCache {
    const previous = this.recent
    const retained: typeof this.recent = new Map()
    this.recent = retained
    const current = new Map<string, EvidenceFile>()
    return {
      get(key, reusable) {
        if (!reusable || current.has(key)) return current.get(key)
        const entry = previous.get(key)
        if (!entry || now < entry.readAt || now - entry.readAt >= FULL_RECHECK_MS) return
        retained.set(key, entry)
        return entry.file
      },
      set(key, file) {
        current.set(key, file)
        if (file.bytes > READ_CHUNK) retained.set(key, { file, readAt: now })
      },
    }
  }
}

/** Hash in bounded chunks off the Stop path. Detect a replacement before or during the read. */
async function fingerprint(root: string, path: string, cache: InputReadCache): Promise<EvidenceFile> {
  const { absolute, stat } = evidencePath(root, path)
  const key = JSON.stringify([absolute, stat.dev, stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs])
  const previous = cache.get(key, stat.size > READ_CHUNK && stat.ino > 0 && stat.ctimeMs > 0)
  if (previous) return previous.path === path ? previous : { ...previous, path }
  const handle = await open(absolute, 'r')
  const changed = () => new DomainError('unstable-input', 'The file changed while reading ' + path)
  try {
    if (!sameFile(stat, await handle.stat())) throw changed()
    const chunk = Buffer.allocUnsafe(Math.min(stat.size, READ_CHUNK))
    const hash = createHash('sha256')
    let offset = 0
    while (offset < stat.size) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, stat.size - offset), offset)
      if (!bytesRead) throw changed()
      hash.update(chunk.subarray(0, bytesRead))
      offset += bytesRead
    }
    if (!sameFile(stat, await handle.stat()) || !sameFile(stat, evidencePath(root, path).stat)) throw changed()
    const file = { path, hash: hash.digest('hex'), mtime: stat.mtimeMs, bytes: stat.size }
    cache.set(key, file)
    return file
  } finally { await handle.close() }
}

function inputRoot(task: TaskRecord, sourceStepId?: string): string {
  if (!sourceStepId && task.workspacePath) return task.workspacePath
  const dep = task.subgoals.find((s) => s.id === sourceStepId)
  if (!dep || dep.status !== 'done') throw new DomainError('missing-dependency', 'Check the source step first.')
  return executionDirectory(task, dep)
}

function sources(task: TaskRecord, step: SubgoalRecord): Source[] {
  const raw = new Set(task.research!.inputs.map((file) => file.path))
  return [
    ...[...raw].map((path) => ({ path })),
    ...inputSteps(task.subgoals, [step]).flatMap((s) => s.status !== 'done' || s.assignee === 'human' ? [] :
      (s.expectedRefs ?? []).map((path) => ({ path, sourceStepId: s.id }))),
  ]
}

export function tracksInputs(task: TaskRecord, step: SubgoalRecord): boolean {
  return !!task.research && !task.research.group && step.assignee !== 'human' && step.gateMode !== 'manual'
}

export async function captureInputs(task: TaskRecord, step: SubgoalRecord, cache: InputReadCache = new Map()): Promise<StepInput[]> {
  const files: StepInput[] = []
  for (const source of sources(task, step)) {
    try {
      const file = await fingerprint(inputRoot(task, source.sourceStepId), source.path, cache)
      files.push({ ...file, ...source })
    } catch {
      throw new DomainError('input-unavailable', 'Check this input before running the step: ' + source.path)
    }
  }
  return files
}

/** Compare content and time independently. Copying data back with its old timestamp cannot hide a change. */
function sameEvidence(before: EvidenceFile, after: EvidenceFile): boolean {
  return before.path === after.path && before.bytes === after.bytes && before.mtime === after.mtime && before.hash === after.hash
}

export function checkInputSnapshot(before: StepInput[] | undefined, after: StepInput[]): void {
  if (before && (before.length !== after.length || before.some((file, i) =>
    file.sourceStepId !== after[i].sourceStepId || !sameEvidence(file, after[i])))) {
    throw new DomainError('input-changed', 'Inputs changed during execution. Restart this step with the current files.')
  }
}

export async function sealFiles(root: string, paths: string[]): Promise<EvidenceFile[]> {
  const result: EvidenceFile[] = []
  const cache: InputReadCache = new Map()
  for (const path of paths) result.push(await fingerprint(root, path, cache))
  return result
}

/** Called after identifying the assigned reviewer and before applying a passing verdict. */
export async function checkSubmission(task: TaskRecord, step: SubgoalRecord): Promise<void> {
  if (!tracksInputs(task, step)) return
  try {
    if (!step.inputFingerprints) throw new Error('Missing snapshot')
    checkInputSnapshot(step.inputFingerprints, await captureInputs(task, step))
  } catch {
    throw new DomainError('review-input-changed', 'Input data changed or is unavailable. Reject and resubmit with current data.')
  }
  if (step.lastGateReceipt?.submittedFiles?.length) {
    try {
      const root = executionDirectory(task, step)
      const files = step.lastGateReceipt.submittedFiles
      const current = await sealFiles(root, files.map((f) => f.path))
      if (files.some((f, i) => !sameEvidence(f, current[i]))) throw new Error('Changed file')
    } catch {
      throw new DomainError('review-output-changed', 'Submitted files changed or are unavailable. Reject and resubmit.')
    }
  }
}

export interface InputUpdate {
  step: SubgoalRecord
  stale: StaleInput[]
}

/** Only inspect recorded inputs. Never write to the project or run a verification command. */
export async function inputUpdates(task: TaskRecord, cache: InputReadCache = new Map()): Promise<InputUpdate[]> {
  const updates: InputUpdate[] = []
  for (const step of task.subgoals) {
    if (step.status !== 'done' || !step.inputFingerprints?.length) continue
    const stale: StaleInput[] = []
    for (const file of step.inputFingerprints) {
      const { path, sourceStepId } = file
      const source = { path, sourceStepId }
      try {
        const root = inputRoot(task, sourceStepId)
        const { stat } = evidencePath(root, path)
        // A changed size or timestamp is enough to flag large outputs without rereading their contents.
        if (file.bytes !== stat.size || file.mtime !== stat.mtimeMs || !sameEvidence(file, await fingerprint(root, path, cache))) {
          stale.push({ ...source, reason: 'changed' })
        }
      } catch { stale.push({ ...source, reason: 'unavailable' }) }
    }
    if (JSON.stringify(stale) !== JSON.stringify(step.staleInputs ?? [])) updates.push({ step, stale })
  }
  return updates
}
