import type { TaskRecord } from './types.ts'

export const SAFE_CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{4,120}$/

export interface ConversationCleanupOptions {
  workspaceId?: string
  taskIds?: string[]
  /** A click may narrow the preview, never add other conversations to it. */
  conversationIds?: string[]
  dryRun?: boolean
}

export interface ConversationCleanupError {
  conversationId: string
  stage: 'check' | 'archive'
  reason: 'permission' | 'timeout' | 'unavailable' | 'unsupported' | 'invalid' | 'unconfirmed' | 'other'
  error: string
  status?: number
}

export interface ConversationCleanupResult {
  ok: true
  available: boolean
  dryRun: boolean
  scannedTasks: number
  /** Verified before archiving. A successful write also appears in archivedIds. */
  candidateCount: number
  candidateIds: string[]
  archivedIds: string[]
  alreadyArchivedIds: string[]
  missingIds: string[]
  skippedIds: string[]
  failedIds: string[]
  errors: ConversationCleanupError[]
  revision?: number
}

/** Scope selects finished tasks. Protection always covers the whole board, including execution-only links. */
export function cleanupSelection(
  tasks: readonly TaskRecord[],
  options: ConversationCleanupOptions,
  completingRound?: ReadonlySet<string>,
) {
  const scope = options.taskIds && new Set(options.taskIds)
  const allowed = options.conversationIds && new Set(options.conversationIds)
  const linked = new Set<string>()
  const protectedIds = new Set<string>()
  let scannedTasks = 0
  for (const task of tasks) {
    const finished = task.phase === 'closed' || task.archivedAt !== undefined || completingRound?.has(task.id)
    const selected = finished && (!scope || scope.has(task.id)) &&
      (!options.workspaceId || options.workspaceId === task.workspaceId)
    if (selected) scannedTasks++
    for (const link of task.conversations) {
      const id = link.conversationId.trim()
      const source = link.role === 'origin' || link.role === 'reference'
      if (!finished || source) protectedIds.add(id)
      if (selected && !source && id) linked.add(id)
    }
    for (const run of task.executions) {
      const id = run.conversationId?.trim()
      if (!id) continue
      if (!finished || run.endedAt === undefined) protectedIds.add(id)
      if (selected && run.endedAt !== undefined) linked.add(id)
    }
  }
  const candidateIds: string[] = []
  const skippedIds: string[] = []
  for (const id of linked) {
    if (allowed && !allowed.has(id)) continue
    if (protectedIds.has(id) || !SAFE_CONVERSATION_ID_RE.test(id)) skippedIds.push(id)
    else candidateIds.push(id)
  }
  return { scannedTasks, candidateIds, skippedIds }
}
