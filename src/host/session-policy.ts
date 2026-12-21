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
  if (caller === session.conversationId && (!args.taskId || args.taskId === session.taskId)) {
    if (session.role === 'planner' && tool === 'plan_to_board') return
    if (session.role === 'reviewer' && (tool === 'board_subgoal_verdict' || tool === 'board_review_image') &&
        session.subgoalId && session.subgoalId === args.subgoalId) return
  }
  throw new DomainError('read-only-session', 'Read-only ' + session.role + ' session: use inspection tools and submit only the assigned result.')
}
