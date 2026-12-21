import { latestReviewState, reviewInUse } from '../core/review-receipt.ts'
import type { ConversationRole } from '../core/index.ts'
import type { BoardDatabase } from './db.ts'
import { DomainError } from './domain-error.ts'
import { assertConversationFree } from './pending-launch.ts'
import { releaseWithdrawnTurn, retireInspector, withdrawnExecution } from './withdrawn-sessions.ts'

/** Called inside the edit transaction, including when an existing link is upserted.
 * A displayed role is editable. Inspection authority comes from a host launch. */
export function prepareLinkChange(
  db: BoardDatabase, taskId: string, conversationId: string, stepId: string,
  requested: ConversationRole | null | undefined,
): ConversationRole | null {
  const task = db.getTask(taskId)
  if (!task) throw new DomainError('task-not-found', 'This task no longer exists.')
  const link = task.conversations.find((c) => c.conversationId === conversationId && (c.subgoalId ?? '') === stepId)
  const next = requested === undefined ? link?.role ?? 'primary' : requested
  if (link?.role === next) return next
  if (link && reviewInUse(task, link)) {
    throw new DomainError('review-in-use', 'Finish the current step review before removing or changing its reviewer.')
  }
  const manual = next === 'reviewer' || next === 'planner'
  if (manual) assertConversationFree(db, conversationId, '')
  if (!link) return next
  if (link.inspectionState === 'open') retireInspector(db, conversationId)
  if (link.role === 'planner') {
    db.db.prepare('DELETE FROM task_planner_assignments WHERE task_id=? AND conversation_id=?').run(taskId, conversationId)
  }
  if (link.role === 'reviewer' && latestReviewState(task)?.link === link) {
    // Removing a newer objection must not promote an older pass. Legacy links
    // only carry an editable summary, so preserve them as historical labels.
    db.db.prepare(`UPDATE task_conversations SET
      review_json=CASE WHEN review_json IS NOT NULL THEN json_set(review_json,'$.stale',json('true')) END,
      inspection_state=CASE WHEN review_json IS NULL THEN 'manual' ELSE inspection_state END
      WHERE task_id=? AND role='reviewer' AND NOT (conversation_id=? AND subgoal_id=?)`)
      .run(taskId, conversationId, stepId)
  }
  if (next !== null) {
    db.db.prepare(`UPDATE task_conversations SET inspection_state=?, review_json=NULL
      WHERE task_id=? AND conversation_id=? AND subgoal_id=?`).run(manual ? 'manual' : null, taskId, conversationId, stepId)
  }
  return next
}

export function cancelPreparation(db: BoardDatabase, taskId: string): void {
  db.db.prepare('DELETE FROM board_meta WHERE key=?').run('prep-launch:' + taskId)
  const held = db.db.prepare(`UPDATE task_conversations SET inspection_state='ended'
    WHERE task_id=? AND role='prep' AND inspection_state='open' RETURNING conversation_id`).all(taskId)
  for (const link of held) retireInspector(db, String(link.conversation_id))
}

export function retireTaskInspections(db: BoardDatabase, taskId: string): void {
  cancelPreparation(db, taskId)
  const live = db.db.prepare("SELECT conversation_id FROM task_conversations WHERE task_id=? AND inspection_state='open'").all(taskId)
  for (const link of live) retireInspector(db, String(link.conversation_id))
}

/** Stop can have been decided just before a different process removed the link. */
export function finishInspection(db: BoardDatabase, taskId: string, conversationId: string, stepId: string): boolean {
  const result = db.db.prepare(`UPDATE task_conversations SET inspection_state='ended'
    WHERE task_id=? AND conversation_id=? AND subgoal_id=? AND inspection_state='open'`)
    .run(taskId, conversationId, stepId)
  if (result.changes) return true
  const retired = withdrawnExecution(db, conversationId)
  if (retired?.startsWith('inspector:')) releaseWithdrawnTurn(db, retired, conversationId)
  // A duplicate Stop may still convey a model downgrade or stronger objection.
  return !!db.db.prepare(`SELECT 1 FROM task_conversations WHERE task_id=? AND conversation_id=? AND subgoal_id=?
    AND ((role='reviewer' AND inspection_state IS NOT 'manual') OR (role='prep' AND inspection_state IS NULL))`).get(taskId, conversationId, stepId)
}
