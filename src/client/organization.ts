import { canMoveToLater, hasOpenExecution, type TaskRecord } from '../core/types.ts'
import { isTaskSnoozed } from './viewFilters.ts'

export function taskLocked(task: TaskRecord): boolean {
  return hasOpenExecution(task) || task.subgoals.some(s => s.status === 'verifying')
}

/** Today's manual list never overrides a deferral, a schedule or a live execution. */
export function canChooseToday(task: TaskRecord, now: number): boolean {
  return task.phase === 'todo' && task.archivedAt === undefined && task.userMarks?.laterAt === undefined &&
    task.userMarks?.ignoredAt === undefined && !isTaskSnoozed(task, now) && !taskLocked(task)
}

export type Placement = 'pin' | 'unpin' | 'move_later' | 'return_to_queue'

export function placementOptions(tasks: readonly TaskRecord[], now: number) {
  const changeable = tasks.filter(t => canChooseToday(t, now))
  return {
    pin: changeable.filter(t => t.userMarks?.pinnedAt === undefined),
    unpin: changeable.filter(t => t.userMarks?.pinnedAt !== undefined),
    move_later: tasks.filter(t => canMoveToLater(t, now)),
    return_to_queue: tasks.filter(t => t.userMarks?.laterAt !== undefined && t.archivedAt === undefined && !taskLocked(t)),
  } satisfies Record<Placement, TaskRecord[]>
}
