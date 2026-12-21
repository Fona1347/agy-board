import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { containedRealPath, executionDirectory, validateGatePath } from './gate-paths.ts'
export { executionDirectory, validateGatePath } from './gate-paths.ts'
import {
  GATE_MODES, availableSteps, redactSensitive, type GateMode, type GateReceipt, type GateSpec,
  type SubgoalKind, type SubgoalRecord, type TaskRecord,
} from '../core/index.ts'
import type { BoardDatabase } from './db.ts'
import type { StepInput } from '../core/research.ts'
import { captureInputs, checkInputSnapshot, sealFiles, tracksInputs } from './research-evidence.ts'
import { checkFigures } from './research-images.ts'
import { DomainError } from './domain-error.ts'

const DEFAULT_TIMEOUT_MS = 120_000
const MAX_OUTPUT_CHARS = 32_768

export function normalizeGate(input: GateSpec, kind: SubgoalKind, tail: boolean, fallback: GateMode = 'auto'): Required<GateSpec> {
  const gateMode = input.gateMode ?? (kind === 'review' || (tail && kind === 'acceptance') ? 'review' : fallback)
  if (!GATE_MODES.includes(gateMode)) throw new DomainError('invalid-gate-mode', 'Unknown verification mode.')
  const cmd = input.verifyCmd ?? ''
  if (typeof cmd !== 'string' || cmd.length > 4096 || /[\0\r\n\u202a-\u202e\u2066-\u2069]/.test(cmd)) {
    throw new DomainError('invalid-verify-command', 'Submit a single visible verification command.')
  }
  const refs = input.expectedRefs ?? []
  if (!Array.isArray(refs) || refs.length > 64) {
    throw new DomainError('invalid-expected-refs', 'Supply at most 64 relative file paths.')
  }
  return { gateMode, verifyCmd: cmd.trim(), expectedRefs: [...new Set(refs.map(validateGatePath))] }
}

export function storeGate(db: BoardDatabase, taskId: string, id: string, gate: Required<GateSpec>): void {
  db.db.prepare(
    'UPDATE task_subgoals SET gate_mode=?, verify_cmd=?, expected_refs_json=?, approved_command_hash=NULL, ' +
    'attempt_count=0, last_gate_receipt_json=NULL, input_fingerprints_json=NULL, stale_inputs_json=NULL, ' +
    'gate_lease=NULL, gate_started_at=NULL WHERE task_id=? AND id=?',
  ).run(gate.gateMode, gate.verifyCmd || null, JSON.stringify(gate.expectedRefs), taskId, id)
}

function commandHash(task: TaskRecord, sg: SubgoalRecord): string {
  return createHash('sha256').update(JSON.stringify([
    task.id, task.workspaceId, task.workspacePath, Boolean(task.useWorktree), task.runnerMode,
    sg.id, sg.sandboxDir, sg.gateMode, sg.verifyCmd, sg.expectedRefs,
  ])).digest('hex')
}

/** Bind a human click to the exact commands and execution context displayed by the client. */
export function approvalDigest(task: TaskRecord): string | undefined {
  const commands = task.subgoals.filter((s) => s.verifyCmd).map((s) => commandHash(task, s))
  if (!commands.length) return undefined
  return createHash('sha256').update(JSON.stringify([commands, task.handover?.permission ?? task.permission])).digest('hex')
}

export function checkDisplayedApproval(task: TaskRecord, digest: string | null): void {
  if ((task.approvalDigest ?? null) !== digest) {
    throw new DomainError('approval-changed', 'Verification changed. Refresh the task and review the current commands.')
  }
}

/** Caller holds the same write transaction as the human Ready action. Network clients must supply the displayed digest or null. */
export function approveGates(db: BoardDatabase, taskId: string, now: number, digest?: string | null): void {
  const task = db.getTask(taskId)!
  if (digest !== undefined) checkDisplayedApproval(task, digest)
  db.db.prepare('UPDATE tasks SET approved_at=? WHERE id=?').run(now, taskId)
  const save = db.db.prepare(
    'UPDATE task_subgoals SET approved_command_hash=? WHERE task_id=? AND id=?',
  )
  for (const sg of task.subgoals) {
    if (sg.verifyCmd) save.run(commandHash(task, sg), taskId, sg.id)
  }
}

export function revokeGates(db: BoardDatabase, taskId: string, now: number, returnToDraft = false): void {
  db.db.prepare('UPDATE tasks SET approved_at=NULL WHERE id=?').run(taskId)
  if (returnToDraft) {
    db.db.prepare("UPDATE tasks SET phase='todo', sub_phase='draft', status='pending', blocked_reason=NULL, updated_at=? WHERE id=?")
      .run(now, taskId)
  }
  db.db.prepare('UPDATE task_subgoals SET approved_command_hash=NULL, gate_lease=NULL, gate_started_at=NULL WHERE task_id=?')
    .run(taskId)
  db.db.prepare("UPDATE task_baton_queue SET state='cancelled', finished_at=? WHERE task_id=? AND state IN ('pending','claimed')")
    .run(now, taskId)
}

function missingFiles(root: string, refs: string[]): string[] {
  return refs.filter((ref) => {
    try {
      const stat = statSync(containedRealPath(root, ref))
      return !stat.isFile() || stat.size === 0
    } catch {
      return true
    }
  })
}

function stopProcessTree(child: ChildProcess): void {
  if (!child.pid) return
  const fallback = () => { try { child.kill('SIGKILL') } catch { /* already gone */ } }
  if (process.platform === 'win32') {
    const kill = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    kill.on('error', fallback)
    kill.on('exit', (code) => { if (code !== 0) fallback() })
  } else {
    try { process.kill(-child.pid, 'SIGKILL') } catch { fallback() }
  }
}

function verificationEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { CI: '1' }
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(path|pathext|systemroot|windir|comspec|home|userprofile|appdata|localappdata|temp|tmp|tmpdir|lang|lc_all|shell|virtual_env)$/i.test(key)) {
      env[key] = value
    }
  }
  return env
}

export function gateOutputTail(output: string): string {
  const plain = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n').trimEnd()
  return redactSensitive(plain).text
    .replace(/\b(token|secret|password|api[_-]?key)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
    .split('\n').slice(-40).join('\n').slice(-MAX_OUTPUT_CHARS)
}

type CommandResult = Pick<GateReceipt, 'exitCode' | 'timedOut' | 'outputTail'>

/** Only the exact approved command reaches a shell. No prompt, path or argument interpolation. */
function runApprovedCommand(cmd: string, cwd: string, timeoutMs: number): Promise<CommandResult> {
  return new Promise((resolveResult) => {
    let output = ''
    let timedOut = false
    const windows = process.platform === 'win32'
    const shell = windows ? process.env.ComSpec || 'cmd.exe' : '/bin/sh'
    const child = spawn(shell, windows ? ['/d', '/s', '/c', '"' + cmd + '"'] : ['-c', cmd], {
      cwd, env: verificationEnv(), detached: !windows, windowsHide: true, windowsVerbatimArguments: windows,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const append = (chunk: string) => { output = (output + chunk).slice(-MAX_OUTPUT_CHARS) }
    child.stdout.setEncoding('utf8').on('data', append)
    child.stderr.setEncoding('utf8').on('data', append)
    const timer = setTimeout(() => {
      timedOut = true
      stopProcessTree(child)
      // Descendants with inherited pipes cannot hold an MCP request forever.
      child.stdout.destroy()
      child.stderr.destroy()
    }, timeoutMs)
    child.on('error', (err) => append(err.message))
    child.on('close', (exitCode) => {
      clearTimeout(timer)
      resolveResult({ exitCode, timedOut, outputTail: gateOutputTail(output) })
    })
  })
}

export interface GateClaim {
  inputs?: StepInput[]
  lease: string
  receipt: GateReceipt
}

/** No SQLite transaction is held while a command is running. */
export class SubgoalGateVerifier {
  private readonly db: BoardDatabase
  private readonly timeoutMs: number
  private readonly now: () => number

  constructor(db: BoardDatabase, options: { timeoutMs?: number; now?: () => number } = {}) {
    this.db = db
    this.now = options.now ?? Date.now
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  /** Called while holding the scope change's write lock, including recovery after a lost verifier. */
  hasLiveClaim(taskId: string): boolean {
    this.db.db.prepare('UPDATE task_subgoals SET gate_lease=NULL, gate_started_at=NULL ' +
      'WHERE task_id=? AND gate_lease IS NOT NULL AND (gate_started_at IS NULL OR gate_started_at < ?)')
      .run(taskId, this.now() - this.timeoutMs - 30_000)
    return !!this.db.db.prepare('SELECT 1 FROM task_subgoals WHERE task_id=? AND gate_lease IS NOT NULL').get(taskId)
  }

  async verify(taskId: string, subgoalId: string): Promise<GateClaim> {
    const lease = randomUUID()
    const { task, sg } = this.db.inTransaction(() => {
      const task = this.db.getTask(taskId)
      const sg = task?.subgoals.find((s) => s.id === subgoalId)
      if (!task || !sg) throw new DomainError('subgoal-not-found', 'No such subgoal.')
      if (task.phase === 'closed' || task.archivedAt !== undefined || sg.status === 'done') {
        throw new DomainError('gate-inactive', 'This step is no longer open.')
      }
      if (task.runScope && !availableSteps(task).some((s) => s.id === subgoalId)) {
        throw new DomainError('outside-run-scope', 'This step is outside the current selection.')
      }
      const row = this.db.db.prepare('SELECT approved_command_hash FROM task_subgoals WHERE task_id=? AND id=?').get(taskId, subgoalId)
      if (sg.verifyCmd && (task.approvedAt === undefined || row?.approved_command_hash !== commandHash(task, sg))) {
        throw new DomainError('command-approval-required', 'A human must review the exact command and approve this draft as Ready.')
      }
      if ((sg.attemptCount ?? 0) >= (task.maxSubgoalAttempts ?? 3)) {
        throw new DomainError('gate-blocked', 'A human must reopen this step before another attempt.')
      }
      const now = this.now()
      const claim = this.db.db.prepare(
        'UPDATE task_subgoals SET gate_lease=?, gate_started_at=? WHERE task_id=? AND id=? ' +
        'AND (gate_lease IS NULL OR gate_started_at < ?)',
      ).run(lease, now, taskId, subgoalId, now - this.timeoutMs - 30_000)
      if (!claim.changes) throw new DomainError('gate-running', 'Verification is already in progress.')
      return { task, sg }
    })
    const attempt = (sg.attemptCount ?? 0) + 1
    let inputs: StepInput[] | undefined
    const result = (passed: boolean, summary: string, extra: Partial<GateReceipt> = {}): GateClaim => ({
      lease, inputs: passed ? inputs : undefined, receipt: { passed, summary, attempt, checkedAt: this.now(), ...extra },
    })
    try {
      if (tracksInputs(task, sg)) {
        inputs = await captureInputs(task, sg)
        const run = task.executions.find((e) => e.subgoalId === sg.id && e.endedAt === undefined)
        checkInputSnapshot(run?.contractSnapshot?.inputFingerprints, inputs)
      }
      const refs = sg.expectedRefs ?? []
      if (!sg.verifyCmd && !refs.length) return result(true, 'No automated checks configured.')
      const cwd = executionDirectory(task, sg)
      const command: CommandResult & Pick<GateReceipt, 'submittedFiles'> = sg.verifyCmd ? await runApprovedCommand(sg.verifyCmd, cwd, this.timeoutMs) : {}
      if (command.timedOut) return result(false, 'Verification timed out.', command)
      if (sg.verifyCmd && command.exitCode !== 0) return result(false, 'Verification command failed.', command)
      if (inputs && sg.verifyCmd) checkInputSnapshot(inputs, await captureInputs(task, sg))
      const missingRefs = missingFiles(cwd, refs)
      if (missingRefs.length) return result(false, 'Missing, empty or outside workspace: ' + missingRefs.join(', '), { ...command, missingRefs })
      if (inputs && sg.gateMode === 'review') {
        const other = refs.filter((ref) => sg.research?.role !== 'figure' || !ref.toLowerCase().endsWith('.png'))
        if (other.length) command.submittedFiles = await sealFiles(cwd, other)
      }
      if (sg.research?.role === 'figure') {
        const figures = await checkFigures(cwd, sg)
        return result(true, 'Figure files and resolution verified.', { ...command, figures })
      }
      return result(true, 'Verification passed.', command)
    } catch (error) {
      return result(false, error instanceof DomainError ? error.message : 'Cannot access the verification workspace or run the command.')
    }
  }

  /** Call inside the state transition transaction. Ignore results for a superseded plan. */
  record(taskId: string, subgoalId: string, claim: GateClaim): void {
    const saved = this.db.db.prepare(
      'UPDATE task_subgoals SET attempt_count=?, last_gate_receipt_json=?, input_fingerprints_json=?, ' +
      'stale_inputs_json=NULL, gate_lease=NULL, gate_started_at=NULL ' +
      'WHERE task_id=? AND id=? AND gate_lease=?',
    ).run(claim.receipt.attempt, JSON.stringify(claim.receipt), claim.inputs ? JSON.stringify(claim.inputs) : null,
      taskId, subgoalId, claim.lease)
    if (!saved.changes) throw new DomainError('gate-changed', 'The verification contract changed. Review it before retrying.')
  }

  release(taskId: string, subgoalId: string, lease: string): void {
    this.db.db.prepare('UPDATE task_subgoals SET gate_lease=NULL, gate_started_at=NULL WHERE task_id=? AND id=? AND gate_lease=?')
      .run(taskId, subgoalId, lease)
  }
}
