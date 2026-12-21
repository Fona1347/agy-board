import type { BoardDatabase } from './db.ts'
import { DomainError } from './domain-error.ts'

type RestrictedSession = {
  taskId: string
  subgoalId: string
  conversationId: string
  role: 'planner' | 'reviewer'
}

export function restrictedSession(db: BoardDatabase, conversationId?: string): RestrictedSession | undefined {
  if (!conversationId) return undefined
  return db.db.prepare(
    "SELECT task_id AS taskId, subgoal_id AS subgoalId, conversation_id AS conversationId, role FROM task_conversations " +
    "WHERE conversation_id=? AND role IN ('planner','reviewer') ORDER BY linked_at DESC LIMIT 1",
  ).get(conversationId) as RestrictedSession | undefined
}

export function localToolName(toolName: string): string {
  return (toolName.split('/').at(-1) ?? '').toLowerCase().replace(/^mcp_+agy[-_]board_+(?:agy[-_]board_+)?/, '')
}

export interface TaskAssignment {
  executionId: string | null
  subgoalId?: string
}

function pendingHandoff(db: BoardDatabase, taskId: string): boolean {
  return Boolean(db.db.prepare(
    "SELECT 1 FROM task_baton_queue WHERE task_id=? AND state IN ('pending','claimed') " +
    "UNION ALL SELECT 1 FROM task_subgoals WHERE task_id=? AND status='verifying' LIMIT 1",
  ).get(taskId, taskId))
}

/** Report progress as the assigned worker or its child. Origin and reference links do not confer ownership. */
export function checkTaskAssignment(
  db: BoardDatabase, lineage: ReadonlySet<string>, name: string, args: Record<string, unknown>,
): TaskAssignment | undefined {
  const tool = localToolName(name)
  // A preparation request is for notes. It never assigns the human card to
  // that chat or its children, even when no execution currently owns the card.
  if (typeof args.taskId === 'string' && !readTools.has(tool) && !tool.startsWith('board_app_') &&
      tool !== 'board_comment_add' && (tool === 'plan_to_board' || tool.startsWith('board_'))) {
    for (const id of lineage) {
      if (db.db.prepare(`SELECT 1 FROM task_conversations WHERE task_id=? AND conversation_id=?
        AND role='prep' AND inspection_state='open'`).get(args.taskId, id)) {
        throw new DomainError('preparation-only', 'Preparation can provide notes, but cannot update the human task.')
      }
    }
  }
  const progressPatch = tool === 'board_update' && (args.freeze !== undefined || args.blockedReason !== undefined)
  if (typeof args.taskId !== 'string' ||
      (!progressPatch && !['board_subgoal_update', 'board_plan_breakdown', 'board_ref_add', 'board_transition'].includes(tool)) ||
      (tool === 'board_transition' && (args.action === 'restore' || args.action === 'archive'))) return
  const runs = db.db.prepare(
    'SELECT id, conversation_id, subgoal_id FROM task_executions WHERE task_id=? AND ended_at IS NULL',
  ).all(args.taskId)
  if (!runs.length) {
    if (pendingHandoff(db, args.taskId)) throw new DomainError('execution-owner', 'Wait for the queued handoff.')
    // Idle card editing and explicit task closure do not submit an execution result.
    if (tool === 'board_plan_breakdown' || (tool === 'board_subgoal_update' && !args.status && !args.summary) ||
        (tool === 'board_transition' && args.phase === 'closed' && !args.summary)) return { executionId: null }
  }
  for (const id of lineage) {
    const run = runs.find((r) => r.conversation_id === id)
    if (run) {
      const subgoalId = run.subgoal_id ? String(run.subgoal_id) : undefined
      if (subgoalId && (tool === 'board_plan_breakdown' ||
          (tool === 'board_subgoal_update' && args.subgoalId !== subgoalId) ||
          (tool === 'board_ref_add' && args.subgoalId !== undefined && args.subgoalId !== subgoalId))) {
        throw new DomainError('wrong-step', 'Only the assigned running step may be updated.')
      }
      return { executionId: String(run.id), subgoalId }
    }
    // Do not inherit a parent's assignment through a stale or separately assigned worker.
    if (db.db.prepare('SELECT 1 FROM task_executions WHERE conversation_id=? AND (task_id=? OR (? AND ended_at IS NULL)) LIMIT 1')
      .get(id, args.taskId, runs.length)) throw new DomainError('execution-owner', 'This conversation does not own the current execution.')
  }
  if (runs.length) throw new DomainError('execution-owner', 'Only the assigned worker may report progress on a running task.')
  return { executionId: null }
}

/** Recheck the same assignment under the SQLite write lock, after any preliminary reads. */
export function assertAssignment(db: BoardDatabase, taskId: string, expected?: TaskAssignment): void {
  if (!expected) return
  const changed = expected.executionId === null
    ? pendingHandoff(db, taskId) || db.db.prepare('SELECT 1 FROM task_executions WHERE task_id=? AND ended_at IS NULL').get(taskId)
    : !db.db.prepare('SELECT 1 FROM task_executions WHERE task_id=? AND id=? AND ended_at IS NULL').get(taskId, expected.executionId)
  if (changed) throw new DomainError('execution-owner', 'Execution changed before saving progress.')
}

export const readTools = new Set([
  'view_file', 'view_file_outline', 'view_code_item', 'view_image', 'read_file', 'list_dir',
  'find_by_name', 'grep_search', 'search_code', 'codebase_search', 'search_files', 'list_directory',
  'board_get', 'board_list', 'board_workspaces', 'board_card', 'next_ready_task',
])

/** Both hooks and MCP apply the same allow-list. A child cannot submit a parent's verdict. */
export function checkReadOnlySession(
  session: RestrictedSession | undefined,
  caller: string | undefined,
  toolName: string,
  args: Record<string, unknown>,
): void {
  if (!session) return
  const tool = localToolName(toolName)
  if (readTools.has(tool)) return
  if (session.role === 'planner' && ['define_subagent', 'invoke_subagent', 'schedule'].includes(tool)) {
    throw new DomainError('read-only-session',
      'Only the assigned planner can submit this idea. Do not delegate or set timers. If planning failed, stop and report the problem.')
  }
  if (caller === session.conversationId && (!args.taskId || args.taskId === session.taskId)) {
    if (session.role === 'planner' && tool === 'plan_to_board') return
    if (session.role === 'reviewer' && (tool === 'board_subgoal_verdict' || tool === 'board_review_image') &&
        session.subgoalId && session.subgoalId === args.subgoalId) return
  }
  throw new DomainError('read-only-session', 'Read-only ' + session.role + ' session: use inspection tools and submit only the assigned result.')
}
