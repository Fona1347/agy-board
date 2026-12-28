import { createHash, randomUUID } from 'node:crypto'
import { blockedByStaleInputs, type TaskRecord } from '../core/index.ts'
import { BATON_RECOVERY_MS, type Baton } from './baton-queue.ts'
import type { BoardDatabase } from './db.ts'
import { DomainError } from './domain-error.ts'
import { assertConversationFree } from './pending-launch.ts'

/** Include the task and evidence being checked, but exclude list order, pinning,
 * priority and conversation annotations unrelated to the requested review. */
export function reviewDigest(task: TaskRecord): string {
  const run = task.executions.at(-1)
  return createHash('sha256').update(JSON.stringify([
    task.id, task.planRevision, task.approvedAt, task.approvalDigest, task.taskKind, task.runnerMode,
    task.workspaceId, task.workspacePath, task.handover?.workspaceId, task.worktreePath, task.worktreeBranch,
    task.title, task.description, task.prompt, task.userNotes, task.research, task.runScope,
    task.subgoals.map((s) => [s.id, s.title, s.detail, s.stepPrompt, s.status, s.required, s.assignee,
      s.dependencies, s.sandboxDir, s.gateMode, s.verifyCmd, s.expectedRefs, s.staleInputs, s.lastGateReceipt]),
    task.refs.filter((r) => r.kind === 'file').map((r) => [r.id, r.subgoalId, r.target, r.round]),
    run && [run.id, run.result, run.endedAt, run.summary],
    ...(task.researchBranches ? [task.researchBranches] : []),
  ])).digest('hex')
}

export function cancelReviewLaunch(db: BoardDatabase, taskId: string, withdraw = false): void {
  db.db.prepare('DELETE FROM board_meta WHERE key=?').run('review-launch:' + taskId)
  // Interrupt a pending opinion even if the user resumes immediately. A
  // withdrawal also invalidates earlier receipts from this approval.
  db.db.prepare(`UPDATE task_conversations SET review_json=json_set(review_json, '$.stale', json('true'))
    WHERE task_id=? AND role='reviewer' AND subgoal_id='' AND review_json IS NOT NULL
      AND (? OR json_extract(review_json,'$.exit') IS NULL)`).run(taskId, withdraw ? 1 : 0)
}

/** A review must not reuse a worker, a pending resume target, a planner or
 * another card's reviewer, even if the host returned an unexpected ID. */
export function requireCleanInspector(db: BoardDatabase, conversationId: string, role: 'reviewer' | 'planner' | 'prep'): void {
  try {
    assertConversationFree(db, conversationId, '')
  } catch (error) {
    if (!(error instanceof DomainError && error.code === 'session-busy')) throw error
    throw new DomainError(role + '-conflict', 'Use a clean session for independent inspection.')
  }
  if (!conversationId || db.db.prepare(`SELECT 1 FROM task_conversations WHERE conversation_id=?
      UNION ALL SELECT 1 FROM task_executions WHERE conversation_id=? LIMIT 1`).get(conversationId, conversationId)) {
    throw new DomainError(role + '-conflict', 'Use a clean session for independent inspection.')
  }
}

/** One host request per task and purpose. A late reply cannot release its replacement. */
export function claimCardLaunch(db: BoardDatabase, taskId: string, kind: 'prep' | 'review', now: number) {
  const key = kind + '-launch:' + taskId
  const token = String(now) + ':' + randomUUID()
  if (!db.db.prepare(`INSERT INTO board_meta(key,value) VALUES (?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(value AS INTEGER)<?`)
    .run(key, token, now - BATON_RECOVERY_MS).changes) {
    throw new DomainError(kind + '-pending', kind === 'prep' ? 'Preparation is already starting.' : 'An independent review is already starting.')
  }
  return {
    active: () => Boolean(db.db.prepare('SELECT 1 FROM board_meta WHERE key=? AND value=?').get(key, token)),
    release: () => { db.db.prepare('DELETE FROM board_meta WHERE key=? AND value=?').run(key, token) },
  }
}

/** Step reviews already have a durable claim. Whole-task reviews need one only
 * until the host replies. No write transaction spans a directory read or launch. */
export function claimReviewLaunch(
  db: BoardDatabase, task: TaskRecord, job: Baton | undefined, now: number, planReceipt?: string | null,
) {
  const digest = reviewDigest(task)
  const claim = job ? undefined : claimCardLaunch(db, task.id, 'review', now)
  const lastReviewer = (t: TaskRecord) => t.conversations.filter((c) => c.role === 'reviewer').at(-1)?.conversationId
  return {
    digest,
    current(): TaskRecord {
      if (job && !db.db.prepare("SELECT 1 FROM task_baton_queue WHERE id=? AND claim_token=? AND state='claimed'")
        .get(job.id, job.token)) {
        throw new DomainError('baton-expired', 'The step review is no longer pending.')
      }
      const live = db.getTask(task.id)
      if (!live || live.archivedAt !== undefined || live.userMarks?.laterAt !== undefined || live.approvedAt === undefined || live.phase === 'closed' ||
          live.phase === 'on_hold' || live.phase !== task.phase || live.subPhase !== task.subPhase ||
          live.model !== task.model || blockedByStaleInputs(live) || reviewDigest(live) !== digest ||
          (planReceipt !== undefined && live.planReceipt !== planReceipt) || lastReviewer(live) !== lastReviewer(task) ||
          (claim && !claim.active())) {
        throw new DomainError('review-changed', 'The task changed before the reviewer could start. Check the latest card.')
      }
      return live
    },
    release() {
      claim?.release()
    },
  }
}
