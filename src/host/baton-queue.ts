import { randomUUID } from 'node:crypto'
import { allowsAutomaticWork, askingExecution, hasOpenExecution, nextExecutableStep, availableSteps, type TaskRecord } from '../core/index.ts'
import type { BoardDatabase } from './db.ts'
import type { ScheduleClaim } from './schedule-claim.ts'
import { DomainError } from './domain-error.ts'

export const BATON_RECOVERY_MS = 120_000

export type BatonKind = 'relay' | 'overflow' | 'review' | 'review_rework' | 'review_resume' | 'parallel'

export interface Baton {
  id: string
  taskId: string
  subgoalId: string
  kind: BatonKind
  token: string
  payload: {
    continuationCount?: number
    fromExecutionId?: string
    instruction?: string
    launch?: { model?: string; profile?: string; reasoningEffort?: string; scheduleClaim?: ScheduleClaim }
  }
}

/** Enqueue in the transaction that finishes the previous step. */
export function enqueueBaton(
  db: BoardDatabase, taskId: string, subgoalId: string, kind: BatonKind, now: number,
  payload: Baton['payload'] = {},
): void {
  db.db.prepare(
    'INSERT OR IGNORE INTO task_baton_queue (id, task_id, subgoal_id, kind, created_at, payload_json) VALUES (?,?,?,?,?,?)',
  ).run(randomUUID(), taskId, subgoalId, kind, now, JSON.stringify(payload))
}

/** Called only inside the transaction that releases an unsent parallel reservation.
 * Return the original row to the queue so an overflow never gets a fresh budget. */
export function deferParallelLaunch(
  db: BoardDatabase, taskId: string, stepId: string, now: number, payload: Baton['payload'],
  reserved?: { job: Baton; executionId: string },
): void {
  if (reserved) {
    const { job, executionId } = reserved
    const restored = db.db.prepare(`UPDATE task_baton_queue SET state='pending', claimed_at=NULL, claim_token=NULL,
      finished_at=NULL, execution_id=NULL, error=NULL
      WHERE id=? AND task_id=? AND subgoal_id=? AND claim_token=? AND state='done' AND execution_id=?`)
      .run(job.id, taskId, stepId, job.token, executionId)
    if (!restored.changes) throw new DomainError('baton-expired', 'The queued launch was superseded.')
    return
  }
  // A sibling can finish while a directory is being prepared and enqueue the
  // same step. Retain the original group instructions on that pending job.
  db.db.prepare(`INSERT INTO task_baton_queue (id, task_id, subgoal_id, kind, created_at, payload_json)
    VALUES (?,?,?,'parallel',?,?)
    ON CONFLICT(task_id, subgoal_id, kind) WHERE state IN ('pending','claimed')
    DO UPDATE SET payload_json=excluded.payload_json WHERE state='pending'`)
    .run(randomUUID(), taskId, stepId, now, JSON.stringify(payload))
}

export function cancelBatons(db: BoardDatabase, taskId: string, now: number, subgoalId?: string): void {
  db.db.prepare("UPDATE task_baton_queue SET state='cancelled', finished_at=? WHERE task_id=? " +
    "AND state IN ('pending','claimed') AND (? IS NULL OR subgoal_id=?)")
    .run(now, taskId, subgoalId ?? null, subgoalId ?? null)
}

function eligible(task: TaskRecord, job: Baton, now: number): 'wait' | 'cancel' | 'launch' {
  if (task.archivedAt !== undefined || task.phase === 'closed' || task.approvedAt === undefined ||
      task.userMarks?.laterAt !== undefined || task.userMarks?.ignoredAt !== undefined || task.taskKind === 'human') return 'cancel'
  if ((task.userMarks?.snoozedUntil ?? 0) > now) return 'wait'
  if (task.runScope && (task.runScope.finishedAt !== undefined || (job.subgoalId && !task.runScope.subgoalIds.includes(job.subgoalId)))) return 'cancel'
  const parallelResume = job.kind === 'overflow' && task.runnerMode === 'parallel'
  if (job.kind === 'parallel' || parallelResume) {
    if (task.phase === 'needs_you' && task.subPhase === 'needs_input' && askingExecution(task)) return 'wait'
    if (task.runnerMode !== 'parallel' || !allowsAutomaticWork(task, now)) return 'cancel'
    const step = availableSteps(task).find((s) => s.id === job.subgoalId)
    if (!step || (!parallelResume && !job.payload.launch && step.status !== 'open') || step.assignee === 'human' || step.gateMode === 'manual') return 'cancel'
    return task.executions.some((e) => e.endedAt === undefined && (!e.subgoalId ||
      e.subgoalId === step.id || step.dependencies.includes(e.subgoalId))) ? 'wait' : 'launch'
  }
  if (hasOpenExecution(task)) return 'wait'
  if (job.kind === 'review') {
    const step = task.subgoals.find((s) => s.id === job.subgoalId)
    return task.phase === 'active' && task.subPhase === 'verifying' && step?.status === 'verifying' &&
      step.lastGateReceipt?.reviewState === 'pending' && !step.lastGateReceipt.reviewConversationId ? 'launch' : 'cancel'
  }
  if (task.phase !== 'todo' || !allowsAutomaticWork(task, now)) return 'cancel'
  if (!task.workspaceId && !task.workspacePath) return 'wait'
  if (job.subgoalId) {
    const next = nextExecutableStep(task)
    if (!availableSteps(task).some((s) => s.id === job.subgoalId && s.assignee !== 'human')) return 'cancel'
    if (job.kind === 'relay' && (task.runnerMode === 'manual' || next?.gateMode === 'manual' ||
        next?.id !== job.subgoalId || next.handoffTrigger !== 'auto')) return 'cancel'
  }
  return 'launch'
}

/** BEGIN IMMEDIATE ensures only one owner can take a baton, even across processes. */
export function claimBaton(db: BoardDatabase, now: number, taskId?: string): Baton | undefined {
  return db.inTransaction(() => {
    const candidates = db.db.prepare(
      "SELECT * FROM task_baton_queue WHERE (state='pending' OR (state='claimed' AND claimed_at<? AND execution_id IS NULL)) " +
      'AND (? IS NULL OR task_id=?) ORDER BY created_at, rowid',
    ).all(now - BATON_RECOVERY_MS, taskId ?? null, taskId ?? null)
    for (const row of candidates) {
      const job: Baton = {
        id: String(row.id), taskId: String(row.task_id), subgoalId: String(row.subgoal_id),
        kind: row.kind as BatonKind, token: randomUUID(), payload: JSON.parse(String(row.payload_json)),
      }
      const task = db.getTask(job.taskId)
      const action = task ? eligible(task, job, now) : 'cancel'
      if (action === 'cancel') {
        db.db.prepare("UPDATE task_baton_queue SET state='cancelled', finished_at=? WHERE id=?").run(now, job.id)
      } else if (action === 'launch') {
        db.db.prepare("UPDATE task_baton_queue SET state='claimed', claimed_at=?, claim_token=? WHERE id=?")
          .run(now, job.token, job.id)
        return job
      }
    }
  })
}

/** Bind the baton and reserve the execution together, before starting any host process. */
export function reserveBaton(db: BoardDatabase, job: Baton, task: TaskRecord, executionId: string, now: number): void {
  if (eligible(task, job, now) !== 'launch' || !db.db.prepare(
    "UPDATE task_baton_queue SET state='done', finished_at=?, execution_id=? WHERE id=? AND state='claimed' AND claim_token=?",
  ).run(now, executionId, job.id, job.token).changes) {
    throw new DomainError('baton-expired', 'The queued action is no longer current.')
  }
}

export function failBaton(db: BoardDatabase, job: Baton, now: number, error: unknown): boolean {
  const retry = error instanceof DomainError && (error.code === 'execution-open' || error.code === 'question-pending')
  if (retry) {
    db.db.prepare(`UPDATE task_baton_queue SET state='pending', claimed_at=NULL, claim_token=NULL, error=NULL
      WHERE id=? AND claim_token=? AND state='claimed' AND execution_id IS NULL`).run(job.id, job.token)
    return false
  }
  return Boolean(db.db.prepare(
    "UPDATE task_baton_queue SET state=?, error=?, finished_at=?, claim_token=NULL WHERE id=? AND claim_token=? AND state IN ('done','claimed')",
  ).run(error instanceof DomainError && error.code === 'schedule-changed' ? 'cancelled' : 'failed',
    error instanceof DomainError ? error.code : 'launch-failed', now, job.id, job.token).changes)
}
