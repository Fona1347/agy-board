import { createHash } from 'node:crypto'
import { blockedByStaleInputs, type ScheduleRule, type TaskRecord } from '../core/index.ts'
import type { BoardDatabase } from './db.ts'
import { DomainError } from './domain-error.ts'

/** The event distinguishes consecutive edits with identical clocks or frozen timestamps.
 * The rule itself also changes when the scheduler reserves a slot before writing an event. */
export function scheduleReceipt(task: TaskRecord, eventId: string): string {
  return createHash('sha256').update(JSON.stringify([
    task.id, eventId, task.schedule, task.phase, task.subPhase, task.planRevision,
    task.approvedAt, task.archivedAt, task.runScope, task.userMarks?.ignoredAt, task.userMarks?.snoozedUntil,
    ...(task.researchBranches ? [task.researchBranches] : []),
  ])).digest('hex')
}

/** Internal callers may work directly on a fresh row. The HTTP boundary always passes
 * the displayed version or null (the empty schedule from which a user creates a timer). */
export function checkDisplayedSchedule(task: TaskRecord | undefined, receipt: string | null | undefined): void {
  if (!task || (receipt !== undefined && (task.scheduleReceipt ?? null) !== receipt)) {
    throw new DomainError('schedule-changed', 'This schedule changed. Refresh and check the current action and time.')
  }
}

/** A timed launch owns the exact rule it advanced, up to the moment it contacts the host. */
export interface ScheduleClaim {
  rule: string
  tick: number
  phase: TaskRecord['phase']
  subPhase: TaskRecord['subPhase']
  approvedAt?: number
  blockedReason?: string
}

export function deferScheduledDispatch(task: TaskRecord, now: number): boolean {
  return task.archivedAt !== undefined || task.userMarks?.laterAt !== undefined || task.userMarks?.ignoredAt !== undefined ||
    (task.userMarks?.snoozedUntil ?? 0) > now || task.phase === 'on_hold' || task.subPhase === 'human_turn' ||
    task.approvedAt === undefined || task.taskKind === 'human' || !!task.runScope || blockedByStaleInputs(task) ||
    task.subgoals.some((s) => s.status === 'verifying') ||
    (task.subPhase === 'blocked' && task.schedule?.skippedReason !== 'launch-failed')
}

/** Inside the tick's write transaction. Queued items may wait through several earlier launches. */
export function advanceDueRule(db: BoardDatabase, task: TaskRecord, rule: ScheduleRule, now: number): boolean {
  const current = db.getTask(task.id)
  if (!current || current.archivedAt !== undefined || current.userMarks?.laterAt !== undefined || current.userMarks?.ignoredAt !== undefined ||
      current.subPhase === 'paused' || current.phase !== task.phase || current.subPhase !== task.subPhase ||
      current.planRevision !== task.planRevision || current.approvedAt !== task.approvedAt ||
      (task.schedule?.action !== 'remind' && deferScheduledDispatch(current, now))) return false
  return !!db.db.prepare('UPDATE tasks SET schedule_json=?, updated_at=? WHERE id=? AND schedule_json=?')
    .run(JSON.stringify(rule), now, task.id, JSON.stringify(task.schedule)).changes
}

export function assertScheduleClaim(task: TaskRecord | undefined, claim: ScheduleClaim, now: number): void {
  if (!task || JSON.stringify(task.schedule) !== claim.rule || task.approvedAt !== claim.approvedAt ||
      task.archivedAt !== undefined || task.phase === 'on_hold' || task.userMarks?.laterAt !== undefined || task.userMarks?.ignoredAt !== undefined ||
      (task.userMarks?.snoozedUntil ?? 0) > Math.max(now, claim.tick)) {
    throw new DomainError('schedule-changed', 'The scheduled launch was cancelled or rescheduled before admission.')
  }
}
