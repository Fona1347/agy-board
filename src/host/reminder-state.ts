import { reconcilePhaseStatus } from '../core/index.ts'
import type { BoardDatabase } from './db.ts'

// A timer firing is distinct from the decision to deliver a desktop notification later.
// Match each clock separately. A one-shot rule can already be disabled by the tick
// itself. Only a later edit, dismissal or phase transition cancels its pending alert.
const settled = "'phase_changed','cycle_accepted','task_archived','reminder_acknowledged'"
export const REMINDER_JOINS = `
  LEFT JOIN task_events alarm ON alarm.rowid=(
    SELECT e.rowid FROM task_events e WHERE e.task_id=t.id AND e.kind='reminder_due'
      AND e.created_at=t.reminded_at ORDER BY e.rowid DESC LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM task_events x WHERE x.task_id=t.id AND x.rowid>alarm.rowid
      AND x.kind IN (${settled},'reminder_updated'))
  LEFT JOIN task_events slot ON slot.rowid=(
    SELECT e.rowid FROM task_events e WHERE e.task_id=t.id AND e.kind='schedule_reminder_due'
      AND e.created_at=CASE WHEN json_valid(t.schedule_json) THEN json_extract(t.schedule_json,'$.lastTriggeredAt') END
      ORDER BY e.rowid DESC LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM task_events x WHERE x.task_id=t.id AND x.rowid>slot.rowid
      AND x.kind IN (${settled},'schedule_updated','schedule_cleared'))`

/** Inside the edit transaction. Do not dismiss other pending work or grant approval. */
export function reconcileDueReminder(db: BoardDatabase, taskId: string): void {
  const row = db.db.prepare(`SELECT alarm.id AS alarm, slot.id AS slot FROM tasks t ${REMINDER_JOINS}
    WHERE t.id=? AND t.approved_at IS NOT NULL AND t.phase='needs_you' AND t.sub_phase='reminder_due'
      AND t.blocked_reason IN ('Reminder due','Scheduled reminder due')`).get(taskId)
  if (!row) return
  if (row.alarm || row.slot) {
    db.db.prepare('UPDATE tasks SET blocked_reason=? WHERE id=?')
      .run(row.slot ? 'Scheduled reminder due' : 'Reminder due', taskId)
    return
  }
  const rec = reconcilePhaseStatus('todo', 'ready')
  db.db.prepare('UPDATE tasks SET phase=?, sub_phase=?, status=?, blocked_reason=NULL WHERE id=?')
    .run(rec.phase, rec.subPhase, rec.status, taskId)
}
