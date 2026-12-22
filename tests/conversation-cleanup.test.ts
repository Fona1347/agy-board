import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDemoSandboxController } from '../src/client/demoSandbox.ts'
import type { ConversationCleanupResult } from '../src/core/conversation-cleanup.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardService, ConversationServiceError, DefaultAgentBridge } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Finished conversation cleanup', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  const missing = () => new ConversationServiceError('GetConversation', 404, 'conversation not found', 'not_found')
  const update = vi.fn(async (id: string) => ({ id, annotations: { archived: true } }))
  beforeEach(() => {
    fx = createRunnerFixture()
    fx.service.updateConversationGovernanceConfig({ autoArchiveOnFinish: false })
    fx.bridge.getConversation = async id => ({ id })
    fx.bridge.updateConversation = update.mockClear()
  })
  afterEach(async () => { await fx.cleanup() })

  function finished(ids: string[]) {
    const task = fx.service.createTask({ title: 'Finished work', workspaceId: 'fixture' })
    for (const id of ids) fx.service.linkConversation(task.id, { conversationId: id })
    fx.service.transitionPhase(task.id, 'closed')
    return task.id
  }

  function addRun(taskId: string, id: string, ended: number | null = 2) {
    fx.db.db.prepare('INSERT INTO task_executions (id, task_id, conversation_id, started_at, ended_at) VALUES (?, ?, ?, 1, ?)')
      .run(taskId + id, taskId, id, ended)
  }

  it('checks the 44 historical chats without archiving again, dropping links or counting protected origins', async () => {
    const task = finished([])
    const read = vi.fn(async (id: string) => {
      if (id.startsWith('gone')) throw missing()
      return { conversation: { id, annotations: { archived: true } } }
    })
    fx.bridge.getConversation = read
    for (let i = 0; i < 44; i++) {
      const id = (i < 26 ? 'archived-' : i < 42 ? 'gone-' : 'source-') + i
      fx.service.linkConversation(task, { conversationId: id, role: i < 42 ? 'primary' : 'origin' })
      addRun(task, id)
    }
    const before = fx.db.getTask(task)
    const revision = fx.db.getRevision()
    for (const dryRun of [true, false]) {
      read.mockClear()
      const report = await fx.service.cleanupFinishedConversations({ dryRun })
      expect(report).toMatchObject({ candidateCount: 0, candidateIds: [], archivedIds: [], errors: [], failedIds: [] })
      expect(report.alreadyArchivedIds).toHaveLength(26)
      expect(report.missingIds).toHaveLength(16)
      expect(report.skippedIds.sort()).toEqual(['source-42', 'source-43'])
      expect(read).toHaveBeenCalledTimes(42)
    }
    expect(update).not.toHaveBeenCalled()
    expect(fx.db.getTask(task)).toEqual(before)
    expect(fx.db.getRevision()).toBe(revision)
  })

  it('checks the host response, distinguishing missing chats from unavailable routes and real errors', async () => {
    finished(['chat-ok', 'chat-archived', 'chat-deleted', 'chat-route', 'chat-denied', 'chat-invalid'])
    const bridge = new DefaultAgentBridge(fx.paths, {
      env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1', ANTIGRAVITY_CSRF_TOKEN: 'fixture' },
      fetchImpl: async (url, req) => {
        expect(url).toMatch(/GetConversation$/)
        const id = JSON.parse(req.body).conversationId as string
        const status = ['chat-route', 'chat-deleted'].includes(id) ? 404 : id === 'chat-denied' ? 403 : 200
        const text = id === 'chat-route' ? '404 page not found'
          : id === 'chat-deleted' ? JSON.stringify({ code: 'not_found', message: 'no record' })
          : id === 'chat-denied' ? JSON.stringify({ code: 'permission_denied', message: 'token=do-not-display' })
          : id === 'chat-invalid' ? '{}' : JSON.stringify({ id, annotations: { archived: id === 'chat-archived' } })
        return { status, ok: status === 200, text: async () => text }
      },
    })
    const service = new BoardService(fx.db, fx.paths, { agentBridge: bridge })
    const preview = await service.cleanupFinishedConversations({ dryRun: true })
    expect(preview).toMatchObject({ candidateCount: 1, candidateIds: ['chat-ok'], alreadyArchivedIds: ['chat-archived'],
      missingIds: ['chat-deleted'], archivedIds: [] })
    expect(preview.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ conversationId: 'chat-route', status: 404, reason: 'unsupported' }),
      expect.objectContaining({ conversationId: 'chat-denied', status: 403, reason: 'permission' }),
      expect.objectContaining({ conversationId: 'chat-invalid', reason: 'invalid' }),
    ]))
    expect(JSON.stringify(preview)).not.toContain('do-not-display')
  })

  it('limits writes to the preview and rechecks live state, including disappearance during update', async () => {
    const taskId = finished(['chat-new', 'chat-old', 'chat-gone', 'chat-fail', 'chat-timeout'])
    const archived = new Set<string>()
    const gone = new Set<string>()
    fx.bridge.getConversation = async id => {
      if (id === 'chat-timeout') throw new Error('Connect HTTP timeout after 5000ms')
      if (gone.has(id)) throw missing()
      return { id, annotations: { archived: archived.has(id) } }
    }
    const writes: string[] = []
    fx.bridge.updateConversation = async (id, patch) => {
      expect(patch).toEqual({ archived: true })
      writes.push(id)
      if (id === 'chat-fail') throw new Error('Workspace policy prevents archiving')
      if (id === 'chat-gone') { gone.add(id); throw missing() }
      archived.add(id)
      return { id, annotations: patch }
    }
    const route = buildBoardApiRoutes(fx.service).find(r => r.path.endsWith('/cleanup-finished'))!.handler
    const preview = await route({ dryRun: true, taskIds: [taskId] }) as ConversationCleanupResult
    expect(preview.candidateCount).toBe(4)
    expect(preview.errors[0]).toMatchObject({ stage: 'check', reason: 'timeout' })
    expect(writes).toEqual([])
    archived.add('chat-old')
    fx.service.linkConversation(taskId, { conversationId: 'chat-late' })
    const report = await route({ taskIds: [taskId], conversationIds: preview.candidateIds }) as ConversationCleanupResult
    expect(writes.sort()).toEqual(['chat-fail', 'chat-gone', 'chat-new'])
    expect(report).toMatchObject({
      candidateCount: 2, archivedIds: ['chat-new'], alreadyArchivedIds: ['chat-old'], missingIds: ['chat-gone'],
      failedIds: ['chat-fail'], errors: [{ stage: 'archive', error: 'Workspace policy prevents archiving' }],
    })
    const again = await fx.service.cleanupFinishedConversations({ dryRun: true })
    expect(again.candidateIds.sort()).toEqual(['chat-fail', 'chat-late'])
    archived.delete('chat-new')
    expect((await fx.service.cleanupFinishedConversations({ dryRun: true })).candidateIds).toContain('chat-new')
  })

  it('protects links outside the selected workspace, incomplete runs and newly shared conversations', async () => {
    const id = finished(['conv-ref', 'conv-shared', 'conv-inflight', 'conv-change', 'conv-ok'])
    const other = fx.service.createTask({ title: 'Other workspace' })
    fx.service.linkConversation(other.id, { conversationId: 'conv-ref', role: 'reference' })
    addRun(other.id, 'conv-shared')
    addRun(id, 'conv-inflight', null)
    fx.bridge.getConversation = async chat => {
      if (chat === 'conv-change') fx.service.linkConversation(other.id, { conversationId: chat })
      return { id: chat }
    }
    const report = await fx.service.cleanupFinishedConversations({ workspaceId: 'fixture', taskIds: [id] })
    expect(report.skippedIds.sort()).toEqual(['conv-change', 'conv-inflight', 'conv-ref', 'conv-shared'])
    expect(report.archivedIds).toEqual(['conv-ok'])
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('checks empty acknowledgements and never treats an unconfirmed write as successful', async () => {
    finished(['chat-no-change', 'chat-updated', 'chat-mismatch'])
    const applied = new Set<string>()
    fx.bridge.getConversation = async id => ({
      id: id === 'chat-mismatch' ? 'wrong-id' : id,
      annotations: { archived: applied.has(id) },
    })
    const writes: string[] = []
    fx.bridge.updateConversation = async id => {
      writes.push(id)
      if (id === 'chat-updated') applied.add(id)
      return {}
    }
    const report = await fx.service.cleanupFinishedConversations()
    expect(writes.sort()).toEqual(['chat-no-change', 'chat-updated'])
    expect(report.archivedIds).toEqual(['chat-updated'])
    expect(report.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ conversationId: 'chat-mismatch', stage: 'check', reason: 'invalid' }),
      expect.objectContaining({ conversationId: 'chat-no-change', stage: 'archive', reason: 'unconfirmed' }),
    ]))
  })

  it('never broadens an empty or malformed selection into all chats', async () => {
    finished(['chat-unchanged'])
    const route = buildBoardApiRoutes(fx.service).find(r => r.path.endsWith('/cleanup-finished'))!.handler
    for (const body of [{ taskIds: [] }, { conversationIds: [] }, { workspaceId: 'other' }]) {
      expect(await route(body)).toMatchObject({ candidateCount: 0 })
    }
    for (const body of [{ conversationIds: null }, { taskIds: 'wrong' }, { dryRun: 'wrong' }, { workspaceId: 0 }]) {
      await expect(route(body)).rejects.toThrow(/invalid-(cleanup|workspace)/)
    }
    expect(update).not.toHaveBeenCalled()
  })

  it('remembers archives only inside the demo and keeps its links', async () => {
    const demo = createDemoSandboxController()
    const task = demo.getSnapshot().tasks[0]
    const conversationId = 'demo-cleanup'
    await demo.api.linkConversation(task.id, { conversationId, role: 'primary' })
    await demo.api.archiveTask(task.id)
    const options = { conversationIds: [conversationId] }
    expect((await demo.api.cleanupFinishedConversations({ ...options, dryRun: true })).candidateIds).toEqual([conversationId])
    expect((await demo.api.cleanupFinishedConversations(options)).archivedIds).toEqual([conversationId])
    expect(await demo.api.cleanupFinishedConversations(options)).toMatchObject({
      candidateCount: 0, archivedIds: [], alreadyArchivedIds: [conversationId],
    })
    expect(demo.getSnapshot().tasks.find(t => t.id === task.id)?.conversations.some(c => c.conversationId === conversationId)).toBe(true)
    expect(update).not.toHaveBeenCalled()
  })
})
