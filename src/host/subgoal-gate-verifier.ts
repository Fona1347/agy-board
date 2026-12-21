import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { checkDisplayedApproval, checkDisplayedPlan, commandHash } from './displayed-plan.ts'
import { statSync } from 'node:fs'
import { containedRealPath, executionDirectory, validateGatePath } from './gate-paths.ts'
export { executionDirectory, validateGatePath } from './gate-paths.ts'
import {
  GATE_MODES, availableSteps, redactSensitive, type GateMode, type GateReceipt, type GateSpec,
  type SubgoalKind, type SubgoalRecord, type TaskRecord,
} from '../core/index.ts'
import type { BoardDatabase } from './db.ts'
import { withdrawExecutions } from './withdrawn-sessions.ts'
import { cancelPreparation } from './inspection-links.ts'
import { cancelPlanner } from './planner-assignment.ts'
import { cancelReviewLaunch } from './review-launch.ts'
import { assertAssignment, type TaskAssignment } from './session-policy.ts'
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

/** Caller holds the same write transaction as the human Ready action. Network clients must supply the displayed digest or null. */
export function approveGates(db: BoardDatabase, taskId: string, now: number, digest?: string | null): void {
  const task = db.getTask(taskId)!
  if (digest !== undefined) checkDisplayedApproval(task, digest)
  cancelPlanner(db, taskId)
  db.db.prepare('UPDATE tasks SET approved_at=? WHERE id=?').run(now, taskId)
  const save = db.db.prepare(
    'UPDATE task_subgoals SET approved_command_hash=? WHERE task_id=? AND id=?',
  )
  for (const sg of task.subgoals) {
    if (sg.verifyCmd) save.run(commandHash(task, sg), taskId, sg.id)
  }
}

/** Retire only the outstanding review. Previously rejected rounds and their issue ledger survive. */
export function discardOpenReviews(db: BoardDatabase, taskId: string, now: number): void {
  db.db.prepare(`UPDATE task_subgoals SET status='open', attempt_count=MAX(0,attempt_count-1),
    last_gate_receipt_json=NULL, input_fingerprints_json=NULL WHERE task_id=? AND status='verifying'`).run(taskId)
  db.db.prepare("UPDATE task_baton_queue SET state='cancelled', finished_at=? WHERE task_id=? AND kind='review' AND state IN ('pending','claimed')")
    .run(now, taskId)
}

export function revokeGates(db: BoardDatabase, taskId: string, now: number, returnToDraft = false): void {
  cancelPlanner(db, taskId)
  cancelPreparation(db, taskId)
  cancelReviewLaunch(db, taskId, true)
  withdrawExecutions(db, taskId, now)
  discardOpenReviews(db, taskId, now)
  // Withhold step-derived reminders with the plan. Keep separate card timers intact.
  const rule = db.getTask(taskId)?.schedule
  if (rule?.reminderStepId && (rule.enabled || rule.snoozedReminderAt !== undefined || rule.deferredDispatch?.enabled)) {
    db.db.prepare('UPDATE tasks SET schedule_json=? WHERE id=?').run(JSON.stringify({
      ...rule, enabled: false, suspendedStepAt: rule.nextRunAt ?? rule.suspendedStepAt, nextRunAt: undefined, snoozedReminderAt: undefined,
      // A future approval must not silently start a dispatch held under a previous contract.
      deferredDispatch: rule.deferredDispatch && {
        ...rule.deferredDispatch, enabled: false, missedSlotAt: undefined, nextRunAt: undefined,
      },
    }), taskId)
  }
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
function runApprovedCommand(
  cmd: string, cwd: string, timeoutMs: number, isCurrent: () => boolean,
): Promise<CommandResult> {
  return new Promise((resolveResult, reject) => {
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
    let withdrawn = false
    const stop = () => {
      clearTimeout(timer)
      clearInterval(watch)
      stopProcessTree(child)
      // Descendants with inherited pipes cannot hold an MCP request forever.
      child.stdout.destroy()
      child.stderr.destroy()
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, timeoutMs)
    // Limited to the lifetime of this MCP child. The window changing the task may
    // use another connection or process, so in-memory cancellation alone is insufficient.
    const watch = setInterval(() => {
      try { if (isCurrent()) return } catch { /* no longer able to confirm ownership */ }
      withdrawn = true
      stop()
    }, 250)
    watch.unref()
    child.on('error', (err) => append(err.message))
    child.on('close', (exitCode) => {
      clearTimeout(timer)
      clearInterval(watch)
      if (withdrawn) return reject(new DomainError('gate-changed', 'The running check lost its approval.'))
      resolveResult({ exitCode, timedOut, outputTail: gateOutputTail(output) })
    })
  })
}

export interface GateClaim {
  executionId?: string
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

  private startCheck(
    task: TaskRecord, step: SubgoalRecord, lease: string, executionId: string | undefined, cwd: string,
    planReceipt?: string | null,
  ): Promise<CommandResult> {
    const approvedAt = task.approvedAt
    const command = step.verifyCmd
    if (!command || approvedAt === undefined) throw new DomainError('gate-changed', 'No approved command to launch.')
    const check = this.db.db.prepare(`SELECT 1 FROM task_subgoals s JOIN tasks t ON t.id=s.task_id
      WHERE s.task_id=? AND s.id=? AND s.gate_lease=? AND s.approved_command_hash=? AND t.approved_at=?
        AND t.archived_at IS NULL AND t.phase NOT IN ('closed','on_hold')
        AND (SELECT e.id FROM task_executions e WHERE e.task_id=t.id AND e.ended_at IS NULL
          AND (e.subgoal_id IS NULL OR e.subgoal_id=s.id)) IS ?`)
    const hash = commandHash(task, step)
    // Interactive checks are bound to the human's displayed plan throughout execution.
    // Automatic checks continue to follow their own assignment and command lease.
    const isCurrent = () => Boolean(check.get(task.id, step.id, lease, hash, approvedAt, executionId ?? null)) &&
      (planReceipt === undefined || this.db.getTask(task.id)?.planReceipt === planReceipt)
    // Input fingerprinting can yield to a withdrawal. Keep only the final check and
    // synchronous spawn under the write lock, never the lifetime of the subprocess.
    const { pending } = this.db.inTransaction(() => {
      if (!isCurrent()) throw new DomainError('gate-changed', 'The check was withdrawn before launch.')
      return { pending: runApprovedCommand(command, cwd, this.timeoutMs, isCurrent) }
    })
    return pending
  }

  async verify(taskId: string, subgoalId: string, assignment?: TaskAssignment, planReceipt?: string | null): Promise<GateClaim> {
    const lease = randomUUID()
    const { task, sg } = this.db.inTransaction(() => {
      assertAssignment(this.db, taskId, assignment)
      const task = this.db.getTask(taskId)
      const sg = task?.subgoals.find((s) => s.id === subgoalId)
      if (!task || !sg) throw new DomainError('subgoal-not-found', 'No such subgoal.')
      if (planReceipt !== undefined) checkDisplayedPlan(task, planReceipt)
      if (task.phase === 'closed' || task.phase === 'on_hold' || task.archivedAt !== undefined || sg.status === 'done') {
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
    const run = task.executions.find((e) => (!e.subgoalId || e.subgoalId === sg.id) && e.endedAt === undefined)
    const attempt = (sg.attemptCount ?? 0) + 1
    let inputs: StepInput[] | undefined
    const result = (passed: boolean, summary: string, extra: Partial<GateReceipt> = {}): GateClaim => ({
      lease, executionId: run?.id, inputs: passed ? inputs : undefined, receipt: { passed, summary, attempt, checkedAt: this.now(), ...extra },
    })
    try {
      if (tracksInputs(task, sg)) {
        inputs = await captureInputs(task, sg)
        checkInputSnapshot(run?.contractSnapshot?.inputFingerprints, inputs)
      }
      const refs = sg.expectedRefs ?? []
      if (!sg.verifyCmd && !refs.length) return result(true, 'No automated checks configured.')
      const cwd = executionDirectory(task, sg)
      const command: CommandResult & Pick<GateReceipt, 'submittedFiles'> = sg.verifyCmd
        ? await this.startCheck(task, sg, lease, run?.id, cwd, planReceipt) : {}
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
      if (error instanceof DomainError && error.code === 'gate-changed') {
        this.release(taskId, subgoalId, lease)
        if (planReceipt !== undefined) {
          const current = this.db.getTask(taskId)
          if (current) checkDisplayedPlan(current, planReceipt)
        }
        throw error
      }
      return result(false, error instanceof DomainError ? error.message : 'Cannot access the verification workspace or run the command.')
    }
  }

  /** Call inside the state transition transaction. Ignore results for a superseded plan. */
  record(taskId: string, subgoalId: string, claim: GateClaim): void {
    // Cancellation, retry or a baton can replace a worker without changing the command itself.
    const current = this.db.db.prepare(
      "SELECT id FROM task_executions WHERE task_id=? AND ended_at IS NULL AND (COALESCE(subgoal_id,'')='' OR subgoal_id=?)",
    ).get(taskId, subgoalId)
    if (current?.id !== claim.executionId) throw new DomainError('gate-changed', 'The execution changed during verification.')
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
