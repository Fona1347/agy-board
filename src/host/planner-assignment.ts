import { createHash, randomUUID } from 'node:crypto'
import type { TaskRecord } from '../core/index.ts'
import { BATON_RECOVERY_MS } from './baton-queue.ts'
import type { BoardDatabase } from './db.ts'
import { checkDisplayedPlan } from './displayed-plan.ts'
import { DomainError } from './domain-error.ts'

export function isIdea(task?: TaskRecord): task is TaskRecord {
  return task?.phase === 'todo' && task.subPhase === 'idea' && task.userMarks?.laterAt === undefined && task.archivedAt === undefined && task.approvedAt === undefined
}

/** Only inputs to the proposal and fields a draft could replace. List preferences
 * stay editable. A priority changed during planning wins over the AI's suggestion. */
export function plannerDigest(task: TaskRecord): string {
  return createHash('sha256').update(JSON.stringify([
    task.id, task.planRevision, task.title, task.description, task.prompt, task.userNotes, task.nextAction,
    task.workspaceId, task.workspacePath, task.taskKind, task.runnerMode, task.defaultGateMode, task.model,
    task.handover, task.approvalDigest, task.dueAt, task.tags, task.freeze, task.research, task.runScope,
    task.subgoals.map(({ conversations, ...step }) => step),
    task.refs.map((r) => [r.id, r.subgoalId, r.kind, r.target, r.label]),
  ])).digest('hex')
}

export function cancelPlanner(db: BoardDatabase, taskId: string): void {
  db.db.prepare('DELETE FROM task_planner_assignments WHERE task_id=?').run(taskId)
}

export const MAX_PLANNER_SUBMISSIONS = 3

export interface PlannerFailure {
  code: string
  steps?: number[]
  fingerprint: string
}

/** Store only a digest. Key order and unrelated brief edits cannot disguise the same bad steps. */
export function submissionDigest(input: Record<string, unknown>, stepsOnly: boolean): string {
  const content = stepsOnly ? { subgoals: input.subgoals } : input
  const canonical = JSON.stringify(content, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value)
  return createHash('sha256').update(canonical).digest('hex')
}

/** Reserve under a short SQLite write lock. Never keep it across host calls.
 * The token also separates two attempts launched during the same millisecond. */
export function claimPlanner(db: BoardDatabase, taskId: string, now: number, planReceipt?: string | null) {
  return db.inTransaction(() => {
    const task = db.getTask(taskId)
    if (!isIdea(task)) throw new DomainError('idea-required', 'Start planning from an unarchived idea.')
    if (planReceipt !== undefined) checkDisplayedPlan(task, planReceipt)
    if (task.plannerConversationId) return { task, conversationId: task.plannerConversationId }
    const token = randomUUID()
    const digest = plannerDigest(task)
    const reserved = db.db.prepare(`INSERT INTO task_planner_assignments(task_id, token, started_at, input_digest, initial_priority)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET
        token=excluded.token, started_at=excluded.started_at, input_digest=excluded.input_digest,
        initial_priority=excluded.initial_priority, conversation_id=NULL
      WHERE conversation_id IS NOT NULL OR input_digest<>excluded.input_digest OR started_at<?`)
      .run(taskId, token, now, digest, task.priority, now - BATON_RECOVERY_MS)
    if (!reserved.changes) throw new DomainError('planner-running', 'A planning session is already starting.')
    return {
      task,
      current() {
        const live = db.getTask(taskId)
        return isIdea(live) && (planReceipt === undefined || live.planReceipt === planReceipt) &&
          plannerDigest(live) === digest &&
          !!db.db.prepare('SELECT 1 FROM task_planner_assignments WHERE task_id=? AND token=? AND conversation_id IS NULL')
            .get(taskId, token)
      },
      attach(conversationId: string) {
        db.db.prepare('UPDATE task_planner_assignments SET conversation_id=? WHERE task_id=? AND token=?')
          .run(conversationId, taskId, token)
      },
      release() {
        db.db.prepare('DELETE FROM task_planner_assignments WHERE task_id=? AND token=? AND conversation_id IS NULL')
          .run(taskId, token)
      },
    }
  })
}
