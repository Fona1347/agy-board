import type { TaskRecord } from '../core/index.ts'
import type { BoardDatabase } from './db.ts'
import { DomainError } from './domain-error.ts'
import { restrictedSession } from './session-policy.ts'
import { withdrawnExecution } from './withdrawn-sessions.ts'

/** Reserve a resume target without making callbacks from its previous turn
 * authoritative. Only admission writes the live conversation_id. */
export function assertConversationFree(db: BoardDatabase, conversationId: string, executionId: string): void {
  if (restrictedSession(db, conversationId) || withdrawnExecution(db, conversationId) || db.db.prepare(`SELECT 1 FROM task_executions
      WHERE conversation_id=? AND ended_at IS NULL AND id<>?
      UNION ALL SELECT 1 FROM task_conversations WHERE conversation_id=? AND inspection_state='open'
      UNION ALL SELECT 1 FROM task_executions
      WHERE conversation_id IS NULL AND ended_at IS NULL AND id<>?
        AND CASE WHEN json_valid(contract_snapshot_json)
          THEN json_extract(contract_snapshot_json, '$.resumeConversationId') END=?
      LIMIT 1`).get(conversationId, executionId, conversationId, executionId, conversationId)) {
    throw new DomainError('session-busy', 'The conversation is already assigned to another turn.')
  }
}

export function requireConfirmedLaunch(task: TaskRecord, stepId?: string): void {
  if (task.executions.some((run) => !run.conversationId && run.endedAt === undefined &&
      (!stepId || !run.subgoalId || run.subgoalId === stepId))) {
    throw new DomainError('launch-pending', 'Wait for the host to start the conversation before recording success.')
  }
}

/** Restore only the transition this reservation made. A real continuation may
 * have already been in progress before the user requested another launch. */
export function releaseUnstartedStep(db: BoardDatabase, taskId: string, run: TaskRecord['executions'][number]): void {
  if (!run.conversationId && run.subgoalId &&
      run.contractSnapshot?.subgoals.some((step) => step.id === run.subgoalId && step.status === 'open')) {
    db.db.prepare("UPDATE task_subgoals SET status='open' WHERE task_id=? AND id=? AND status='in_progress'")
      .run(taskId, run.subgoalId)
  }
}

/** A forced action may settle the card while launches are pending, but cannot
 * manufacture a successful run that was never attached to a conversation. */
export function cancelUnconfirmedLaunches(db: BoardDatabase, task: TaskRecord, now: number): void {
  for (const run of task.executions) {
    if (!run.conversationId && run.endedAt === undefined) releaseUnstartedStep(db, task.id, run)
  }
  db.db.prepare(`UPDATE task_executions SET result='cancelled', ended_at=?
    WHERE task_id=? AND ended_at IS NULL AND conversation_id IS NULL`).run(now, task.id)
}
