import { randomUUID } from 'node:crypto'
import type { BoardDatabase } from './db.ts'

/** Withdrawal ends board ownership immediately. Host callbacks can outlive that decision.
 * Keep only a temporary execution-to-chat binding until the retiring turn actually stops. */
export function withdrawExecutions(
  db: BoardDatabase, taskId: string, now: number,
  reason = 'Approval withdrawn. Review the updated task before restarting.',
): void {
  const pending = db.db.prepare(`INSERT INTO task_withdrawn_turns (execution_id, conversation_id)
    SELECT id, conversation_id FROM task_executions WHERE task_id=? AND ended_at IS NULL`).run(taskId)
  if (!pending.changes) return
  db.db.prepare(`UPDATE task_subgoals SET status='open' WHERE task_id=? AND status='in_progress'
    AND EXISTS (SELECT 1 FROM task_executions e WHERE e.task_id=task_subgoals.task_id AND e.ended_at IS NULL
      AND (e.subgoal_id IS NULL OR e.subgoal_id=task_subgoals.id))`).run(taskId)
  db.db.prepare(`UPDATE task_executions SET ended_at=?, result='cancelled', error=?, pending_questions_json=NULL
    WHERE task_id=? AND ended_at IS NULL`).run(now, reason, taskId)
}

/** An independent session can reply after it lost the right to attach to a card.
 * Keep it read-only through its own Stop, without creating a fake worker or link. */
export function retireInspector(db: BoardDatabase, conversationId: string): void {
  db.db.prepare('INSERT OR IGNORE INTO board_meta(key,value) VALUES (?,?)')
    .run('retired-inspector:' + conversationId, 'inspector:' + randomUUID())
}

export function withdrawnExecution(db: Pick<BoardDatabase, 'db'>, conversationId: string): string | undefined {
  const row = db.db.prepare(`SELECT execution_id FROM task_withdrawn_turns WHERE conversation_id=?
    UNION ALL SELECT value FROM board_meta WHERE key=? LIMIT 1`).get(conversationId, 'retired-inspector:' + conversationId)
  return row ? String(row.execution_id) : undefined
}

export function releaseWithdrawnTurn(db: BoardDatabase, executionId: string, conversationId: string): void {
  if (executionId.startsWith('inspector:')) {
    db.db.prepare('DELETE FROM board_meta WHERE key=? AND value=?').run('retired-inspector:' + conversationId, executionId)
    return
  }
  db.db.prepare('DELETE FROM task_withdrawn_turns WHERE execution_id=? AND conversation_id=?').run(executionId, conversationId)
}

/** Late host replies may be fenced, but must never become links or claim a newer assignment. */
export function bindWithdrawnTurn(db: BoardDatabase, executionId: string, conversationId: string): void {
  db.db.prepare(`INSERT OR IGNORE INTO task_withdrawn_turns (execution_id, conversation_id)
    SELECT id, ? FROM task_executions WHERE id=? AND conversation_id IS NULL AND ended_at IS NOT NULL
      AND result IN ('cancelled','failed') AND NOT EXISTS (
        SELECT 1 FROM task_executions WHERE conversation_id=? AND ended_at IS NULL)
    ON CONFLICT(execution_id) DO UPDATE SET conversation_id=excluded.conversation_id
      WHERE task_withdrawn_turns.conversation_id IS NULL`)
    .run(conversationId, executionId, conversationId)
}

export function discardUnlaunchedTurn(db: BoardDatabase, executionId: string): void {
  db.db.prepare('DELETE FROM task_withdrawn_turns WHERE execution_id=?').run(executionId)
}
