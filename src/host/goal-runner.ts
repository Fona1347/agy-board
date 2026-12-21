import { createHash } from 'node:crypto'
import {
  computeSubgoalRollup, nextExecutableStep, reconcilePhaseStatus, redactSensitive, sanitizeFreezeSnapshot,
  availableSteps, blockedByStaleInputs, isStepComplete, parseRunScope, runBoundary, selectedSteps, stepInstruction, type RunnerMode, type ExecutionOutcome, type SubgoalRecord, type TaskFreeze, type TaskPhase, type TaskSubPhase,
} from '../core/index.ts'
import type { BoardDatabase } from './db.ts'
import { withdrawnExecution } from './withdrawn-sessions.ts'
import { referenceFingerprint } from './reference-progress.ts'

type Reader = Pick<BoardDatabase, 'db'>

export const HOST_LIMITS = new Set(['MAX_TOKEN_BUDGET_EXCEEDED', 'MAX_INVOCATIONS', 'MAX_FORCED_INVOCATIONS'])

export type HookDecision = { decision: 'allow' } | { decision: 'continue'; reason: string }

type StopExecution = {
  task_id: string; title: string; phase: TaskPhase; sub_phase: TaskSubPhase; runner_mode: RunnerMode; run_scope: string | null; execution_scope: string | null
  archived_at: number | null; approved_at: number | null; write_gate: string; task_kind: string
  blocked_reason: string | null; ignored_at: number | null; snoozed_until: number | null
  id: string; subgoal_id: string | null; requested_model: string | null; continuation_count: number
  stalled_count: number; last_progress_fingerprint: string | null; has_other: number
  pending_questions_json: string | null; other_question: number
}

export interface StopPlan {
  decision: HookDecision
  conversationId: string
  reason: string
  interrupted: boolean
  now: number
  run?: StopExecution
  withdrawnId?: string
  fingerprint?: string
  stalled?: number
  result?: ExecutionOutcome
  target?: ReturnType<typeof reconcilePhaseStatus>
  blockedReason?: string
  freeze?: TaskFreeze
  model?: string
  transcriptPath?: string
  auxiliary?: { taskId: string; subgoalId: string; role: string; executionId?: string }[]
}

export function cleanModelName(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length <= 160 && !/[\r\n\0]/.test(value) ? value.trim() || undefined : undefined
}

export function modelChanged(requested?: string, actual?: string): boolean {
  return Boolean(requested && requested !== 'host-default' && actual && requested.toLowerCase() !== actual.toLowerCase())
}

/** An echo of the requested model cannot erase a discrepancy observed in the same run. */
export function observedModel(requested: string | undefined, reported: string, ...others: (string | undefined)[]): string {
  return [reported, ...others].find((name) => modelChanged(requested, name)) ?? reported
}

function stepsForStop(db: Reader, taskId: string): SubgoalRecord[] {
  const rows = db.db.prepare(`SELECT id, title, detail, status, required, sort_order, dependencies_json, assignee,
      kind, step_prompt, gate_mode, verify_cmd, expected_refs_json, sandbox_dir, stale_inputs_json
    FROM task_subgoals WHERE task_id=? ORDER BY sort_order`).all(taskId)
  return rows.map((r) => ({
    id: String(r.id), taskId, title: String(r.title), required: Boolean(r.required),
    detail: String(r.detail || ''), stepPrompt: String(r.step_prompt || ''), status: r.status as SubgoalRecord['status'],
    kind: r.kind as SubgoalRecord['kind'], sortOrder: Number(r.sort_order), dependencies: JSON.parse(String(r.dependencies_json)),
    gateMode: r.gate_mode as SubgoalRecord['gateMode'], verifyCmd: String(r.verify_cmd || ''),
    expectedRefs: JSON.parse(String(r.expected_refs_json || '[]')), sandboxDir: String(r.sandbox_dir || ''),
    ...(r.stale_inputs_json ? { staleInputs: JSON.parse(String(r.stale_inputs_json)) } : {}),
    assignee: r.assignee === 'human' ? 'human' : 'agent', addedBy: '', createdAt: 0,
  }))
}

function progressFingerprint(db: Reader, taskId: string, steps: SubgoalRecord[], stepId?: string | null): string {
  const refs = referenceFingerprint(db, taskId, stepId)
  const scoped = stepId ? steps.filter((s) => s.id === stepId) : steps
  return createHash('sha256').update(JSON.stringify([scoped.map((s) => [s.id, s.status]), refs])).digest('hex')
}

function compactFreeze(run: StopExecution, steps: SubgoalRecord[], next: SubgoalRecord, now: number): TaskFreeze {
  const clean = (raw: string) => raw.replace(/[\r\n]/g, ' ').slice(0, 800)
  const done = steps.filter((s) => s.status === 'done').map((s) => s.title)
  const result = sanitizeFreezeSnapshot({
    goal: 'Task — ' + clean(run.title),
    progress: 'Completed ' + done.length + '/' + steps.length + ' — ' + clean(done.slice(-8).join(' · ')),
    next: 'Continue step ' + clean(next.id + ' — ' + next.title),
  })
  if (!result.ok) return { goal: 'Continue task', progress: 'See completed steps', next: 'Check open steps', frozenAt: now, frozenBy: 'hook' }
  return { ...result.snapshot, frozenAt: now, frozenBy: 'hook', ...(result.redacted ? { redacted: true } : {}) }
}

/** Synchronous Stop decision. Indexed SELECTs only. No host calls, file reads, launches or writes. */
export function planStop(db: Reader, input: Record<string, unknown>, now: number): StopPlan {
  const conversationId = typeof input.conversationId === 'string' ? input.conversationId.trim() : ''
  const reason = String(input.terminationReason ?? 'NO_TOOL_CALL')
  const limited = HOST_LIMITS.has(reason)
  const cancelled = reason === 'USER_CANCELED' || reason === 'USER_CANCELLED'
  const error = reason === 'ERROR' || Boolean(input.error)
  const plan: StopPlan = {
    interrupted: limited || cancelled || error,
    decision: { decision: 'allow' }, conversationId, reason, now, model: cleanModelName(input.modelName),
    transcriptPath: typeof input.transcriptPath === 'string' ? input.transcriptPath : undefined,
  }
  if (!conversationId || input.fullyIdle === false) return plan
  const run = db.db.prepare(`SELECT t.id AS task_id, t.title, t.phase, t.sub_phase, t.runner_mode, t.task_kind, t.run_scope, e.run_scope AS execution_scope,
      t.approved_at, t.archived_at, t.write_gate, t.blocked_reason, m.ignored_at, m.snoozed_until,
      e.id, e.subgoal_id, e.requested_model, e.continuation_count, e.stalled_count, e.last_progress_fingerprint, e.pending_questions_json,
      CASE WHEN t.sub_phase='needs_input' AND t.runner_mode='parallel' THEN EXISTS (
        SELECT 1 FROM task_executions x WHERE x.task_id=t.id AND x.id<>e.id
          AND x.ended_at IS NULL AND x.pending_questions_json IS NOT NULL) ELSE 0 END AS other_question,
      EXISTS (SELECT 1 FROM task_executions x WHERE x.task_id=t.id AND x.id<>e.id AND x.ended_at IS NULL) AS has_other
    FROM task_executions e JOIN tasks t ON t.id=e.task_id LEFT JOIN task_user_marks m ON m.task_id=t.id
    WHERE e.conversation_id=? AND e.ended_at IS NULL ORDER BY e.started_at DESC LIMIT 1`).get(conversationId) as StopExecution | undefined
  if (!run) {
    const withdrawnId = withdrawnExecution(db, conversationId)
    if (withdrawnId) return { ...plan, withdrawnId }
    // Never settle an ancestor or manufacture a run from a provenance link.
    plan.auxiliary = db.db.prepare(`SELECT c.task_id AS taskId, c.subgoal_id AS subgoalId, c.role,
        (SELECT CASE WHEN e.result<>'cancelled' THEN e.id END FROM task_executions e
          WHERE e.task_id=c.task_id AND e.conversation_id=c.conversation_id
            AND e.ended_at >= ? ORDER BY e.ended_at DESC, e.rowid DESC LIMIT 1) AS executionId
      FROM task_conversations c JOIN tasks t ON t.id=c.task_id
      WHERE c.conversation_id=? AND c.role NOT IN ('origin','reference') AND c.inspection_state IS NOT 'manual'
        AND (c.inspection_state='open' OR (t.archived_at IS NULL AND (c.role='reviewer' OR (c.role='prep' AND c.inspection_state IS NULL) OR executionId IS NOT NULL)))`).all(now - 120_000, conversationId) as StopPlan['auxiliary']
    return plan
  }
  plan.run = run
  plan.result = cancelled || run.phase === 'on_hold' || run.approved_at === null ? 'cancelled' : error || limited || run.sub_phase === 'blocked' ? 'failed' : 'succeeded'
  if ((run.has_other && run.runner_mode !== 'parallel') || run.phase === 'closed' || run.archived_at !== null || run.approved_at === null ||
      run.sub_phase === 'human_turn' || (run.sub_phase === 'verifying' && !cancelled && !error) ||
      run.sub_phase === 'blocked' || run.phase === 'on_hold' ||
      (run.phase === 'todo' && run.task_kind === 'relay' && !cancelled && !error)) return plan
  if (cancelled || error) {
    plan.target = cancelled ? reconcilePhaseStatus('on_hold', 'paused') : reconcilePhaseStatus('needs_you', 'blocked')
    plan.blockedReason = cancelled ? 'Paused after user cancellation' : redactSensitive(String(input.error || reason).slice(0, 600)).text
    return plan
  }
  // An independent live branch can continue in place while its sibling waits for an answer.
  const waitingSibling = run.phase === 'needs_you' && !run.pending_questions_json && Boolean(run.other_question)
  if (run.phase !== 'active' && !waitingSibling) return plan
  const steps = stepsForStop(db, run.task_id)
  const runScope = parseRunScope(run.run_scope)
  const task = { subgoals: steps, runScope, runnerMode: run.runner_mode }
  if (run.run_scope !== run.execution_scope || runScope?.finishedAt !== undefined) return plan
  const next = run.subgoal_id ? availableSteps(task).find((s) => s.id === run.subgoal_id) : nextExecutableStep(task)
  const selection = selectedSteps(task)
  const rollup = computeSubgoalRollup(steps)
  const workRemaining = runScope ? selection.some((sg) => !isStepComplete(sg)) : rollup.requiredRemaining > 0
  const auto = (run.runner_mode === 'goal_continuous' || run.runner_mode === 'parallel') && run.task_kind !== 'human' &&
    run.ignored_at === null && (run.snoozed_until ?? 0) <= now && run.write_gate !== 'locked'
  if (blockedByStaleInputs(task)) {
    plan.target = reconcilePhaseStatus('needs_you', 'blocked')
    plan.result = 'failed'
    plan.blockedReason = 'Input data changed. Check the affected steps before resuming.'
    return plan
  }
  if (next && (next.assignee === 'human' || next.gateMode === 'manual') && workRemaining) {
    plan.target = reconcilePhaseStatus('needs_you', 'human_turn')
    return plan
  }
  if (auto && next && workRemaining) {
    if (limited) {
      if (run.continuation_count < 2) {
        plan.freeze = compactFreeze(run, selection, next, now)
        if (waitingSibling) {
          plan.target = reconcilePhaseStatus('needs_you', 'needs_input')
          plan.blockedReason = run.blocked_reason ?? undefined
        } else {
          plan.target = run.runner_mode === 'parallel'
            ? reconcilePhaseStatus('active', 'running') : reconcilePhaseStatus('todo', 'ready')
        }
      } else {
        plan.target = reconcilePhaseStatus('needs_you', 'blocked')
        plan.blockedReason = 'Two automatic continuations exhausted. Check the current step before resuming.'
      }
      return plan
    }
    if (reason === 'NO_TOOL_CALL' || reason === 'COMPLETED' || reason === 'STOP') {
      plan.fingerprint = progressFingerprint(db, run.task_id, selection, run.subgoal_id)
      plan.stalled = plan.fingerprint === run.last_progress_fingerprint ? run.stalled_count + 1 : 0
      if (plan.stalled >= 2) {
        plan.target = reconcilePhaseStatus('needs_you', 'blocked')
        plan.result = 'failed'
        plan.blockedReason = 'Two rounds without changes to steps or deliverables. Check ' + next.title
      } else {
        plan.decision = { decision: 'continue', reason: (runScope ? runBoundary(runScope) + '\n' : '') + stepInstruction(next) }
        plan.result = undefined
      }
      return plan
    }
  }
  plan.target = reconcilePhaseStatus('needs_you', rollup.readyForReview && !limited ? 'review' : 'needs_input')
  if (limited) plan.blockedReason = 'Turn stopped at ' + reason
  return plan
}
