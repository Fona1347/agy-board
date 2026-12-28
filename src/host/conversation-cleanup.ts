import type { ConversationCleanupError, ConversationCleanupResult, cleanupSelection } from '../core/conversation-cleanup.ts'
import { redactSensitive } from '../core/freeze.ts'
import type { AgentBridge } from './agent-bridge.ts'

type Selection = ReturnType<typeof cleanupSelection>

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function failure(id: string, stage: ConversationCleanupError['stage'], err: unknown): ConversationCleanupError | 'missing' {
  const info = record(err)
  const status = typeof info?.status === 'number' ? info.status : undefined
  const code = String(info?.code ?? '').toLowerCase()
  const message = String(info?.message ?? err)
  // A gateway's "404 page not found" is not evidence that the conversation was deleted.
  if ((!status || status === 404 || status === 410) &&
      (code === 'not_found' || /\b(?:conversation|trajectory)\b[^\n:]{0,160}\b(?:not found|does not exist)\b/i.test(message))) {
    return 'missing'
  }
  let reason: ConversationCleanupError['reason'] = 'other'
  if (status === 401 || status === 403 || /permission denied|unauthenticated|forbidden/i.test(message)) reason = 'permission'
  else if (status === 408 || status === 504 || /timeout|timed? out|deadline exceeded/i.test(message)) reason = 'timeout'
  else if (status === 404 || status === 501 || code === 'unimplemented') reason = 'unsupported'
  else if (status === 503 || /unavailable|ECONNREFUSED|ECONNRESET|fetch failed/i.test(message)) reason = 'unavailable'
  else if (code === 'invalid_response') reason = 'invalid'
  else if (code === 'archive_unconfirmed') reason = 'unconfirmed'
  const error = redactSensitive(message).text
    .replace(/^ConversationService\/\w+ failed \(\d+\):\s*/, '')
    .replace(/((?:authorization|[\w-]*token|password|api[_-]?key)\s*[:=]\s*)\S+/gi, '$1[redacted]')
    .split(/[\r\n]/, 1)[0].trim().slice(0, 220)
  return { conversationId: id, stage, reason, status, error }
}

function archiveFlag(response: Record<string, unknown>, id: string, checking: boolean): boolean | undefined {
  const row = record(response.conversation) ?? response
  const returnedId = row.id ?? row.conversationId
  const annotations = record(row.annotations) ?? record(record(row.metadata)?.annotations)
  const flag = annotations && 'archived' in annotations ? annotations.archived : row.archived
  if (response.error) throw response.error
  if ((returnedId !== undefined && returnedId !== id) ||
      (flag !== undefined && typeof flag !== 'boolean') ||
      (checking && !returnedId && flag === undefined)) {
    throw Object.assign(new Error('Invalid conversation response'), { code: 'invalid_response' })
  }
  // Connect omits false on unarchived conversations. An update can also return an empty acknowledgement.
  return flag
}

export async function cleanupConversations(
  bridge: AgentBridge,
  select: () => Selection,
  dryRun: boolean,
): Promise<ConversationCleanupResult> {
  const { scannedTasks, candidateIds, skippedIds } = select()
  const result: ConversationCleanupResult = {
    ok: true, available: !!bridge.updateConversation, dryRun, scannedTasks, skippedIds,
    candidateIds: [], candidateCount: 0, alreadyArchivedIds: [], missingIds: [],
    archivedIds: [], failedIds: [], errors: [],
  }
  if (!bridge.updateConversation) return result
  const get = bridge.getConversation ?? bridge.getConversationMetadata
  const readArchived = async (id: string) => archiveFlag(await get.call(bridge, id), id, true)
  // Bound concurrent reads on the desktop service. Only explicit cleanup can write, one chat at a time.
  for (let i = 0; i < candidateIds.length; i += 4) {
    const batch = candidateIds.slice(i, i + 4)
    const states = await Promise.allSettled(batch.map(readArchived))
    for (const [index, id] of batch.entries()) {
      const state = states[index]
      let stage: ConversationCleanupError['stage'] = 'check'
      try {
        if (state.status === 'rejected') throw state.reason
        if (state.value) {
          result.alreadyArchivedIds.push(id)
          continue
        }
        // A task could have reopened or gained a protected link during the lookup.
        if (!select().candidateIds.includes(id)) {
          result.skippedIds.push(id)
          continue
        }
        if (!dryRun) {
          stage = 'archive'
          const reply = await bridge.updateConversation(id, { archived: true })
          const confirmed = archiveFlag(reply, id, false) ?? await readArchived(id)
          if (!confirmed) throw Object.assign(new Error('Archive was not confirmed'), { code: 'archive_unconfirmed' })
          result.archivedIds.push(id)
        }
        result.candidateIds.push(id)
      } catch (err) {
        const issue = failure(id, stage, err)
        if (issue === 'missing') result.missingIds.push(id)
        else {
          if (stage === 'archive') result.candidateIds.push(id)
          result.failedIds.push(id)
          result.errors.push(issue)
        }
      }
    }
  }
  result.candidateCount = result.candidateIds.length
  return result
}
