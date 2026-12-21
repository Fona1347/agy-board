import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('Withdrawal of a running contract', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  function make(kind = 'agent') {
    return fx.service.createTask({
      title: 'Check requirements', workspaceId: 'fixture', runnerMode: kind === 'parallel' ? 'parallel' : 'goal_continuous',
      taskKind: kind === 'relay' ? 'relay' : 'agent',
      subgoals: [
        { id: 'first', title: 'Verify draft', verifyCmd: 'node --version' },
        { id: 'second', title: 'Check output' },
      ],
    })
  }
  const write = (conversationId: string, parentConversationId?: string) => ({
    conversationId, parentConversationId,
    toolCall: { name: 'write_file', args: { path: join(fx.workspace, 'next.txt') } },
  })
  const pre = (conversationId: string, parentConversationId?: string, service = fx.service) =>
    service.handleHookEvent({ hookEventName: 'PreToolUse', ...write(conversationId, parentConversationId) }).decision

  it.each(['agent', 'relay', 'parallel', 'waiting', 'manual', 'workspace'])('cancels all stale owners and permits a fresh approval for %s', async (kind) => {
    const { service, get, asCaller, call, stop, root } = fx
    const { id: taskId } = make(kind)
    const first = await service.dispatchTask(taskId)
    const old = first.branches?.map((b) => b.conversationId) ?? [first.conversationId]
    asCaller(first.conversationId)
    if (kind === 'waiting') service.handleHookEvent({
      hookEventName: 'PreToolUse', conversationId: first.conversationId, toolCall: { name: 'ask_question' },
    })
    if (kind === 'manual') service.transitionPhase(taskId, 'todo', { subPhase: 'draft', force: true })
    else if (kind === 'workspace') service.updateTask(taskId, { useWorktree: true }, 'mcp')
    else expect((await call('board_subgoal_update', { taskId, subgoalId: 'first', verifyCmd: 'node --help' })).ok).toBe(true)

    const draft = get(taskId)
    expect(draft.subPhase).toBe('draft')
    expect(draft.approvedAt).toBeUndefined()
    expect(draft.executions).toHaveLength(old.length)
    expect(draft.executions.every((e) => e.result === 'cancelled' && e.endedAt !== undefined && !e.pendingQuestions)).toBe(true)
    expect(draft.subgoals.every((s) => s.status === 'open')).toBe(true)
    expect(await service.drainBatons()).toEqual([])
    expect(pre('unrelated')).toBe('allow')
    for (const id of old) {
      expect(pre(id)).toBe('deny')
      expect(pre('child', id)).toBe('deny')
      service.handleHookEvent({ hookEventName: 'PostToolUse', ...write(id) })
    }
    expect(get(taskId).refs).toEqual([])
    expect((await call('board_get', { taskId })).ok).toBe(true)
    expect((await call('board_ref_add', { taskId, target: 'obsolete.txt' })).ok).toBe(false)

    const ready = service.transitionPhase(taskId, 'todo', { subPhase: 'ready', approvalDigest: draft.approvalDigest })
    expect(ready.approvedAt).toBeDefined()
    expect(pre(first.conversationId)).toBe('deny')
    if (kind !== 'parallel') {
      await expect(service.dispatchTask(taskId, { mode: 'resume', conversationId: first.conversationId })).rejects.toThrow(/session-busy/)
    }
    if (kind !== 'workspace') await service.dispatchTask(taskId, { mode: 'new' })
    const transcriptPath = join(root, 'late.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'No longer current.' }))
    for (const id of old) {
      stop(id, { transcriptPath })
      stop(id, { transcriptPath })
    }
    const after = get(taskId)
    expect(after.executions.filter((e) => e.result === 'cancelled')).toHaveLength(old.length)
    expect(after.executions.some((e) => e.summary)).toBe(false)
    expect(after.executions.filter((e) => e.endedAt === undefined)).toHaveLength(kind === 'workspace' ? 0 : old.length)
    if (kind !== 'parallel') expect(pre(first.conversationId)).toBe('allow')
  })

  it('releases only the matching retired turn on a fully idle Stop, including across connections', async () => {
    const { service, paths, bridge } = fx
    const { id } = make()
    const { conversationId } = await service.dispatchTask(id)
    service.addSubgoal(id, { title: 'Check release', verifyCmd: 'node --help' })
    const second = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      const peer = new BoardService(second, paths, { agentBridge: bridge })
      const stop = { hookEventName: 'Stop', conversationId }
      peer.handleHookEvent({ ...stop, fullyIdle: false })
      peer.handleHookEvent({ ...stop, conversationId: 'child', parentConversationId: conversationId })
      expect(pre(conversationId, undefined, peer)).toBe('deny')
      peer.handleHookEvent(stop)
      expect(pre(conversationId)).toBe('allow')
    } finally { second.close() }
  })

  it('does not release a withdrawn worker on an in-flight continue decision', async () => {
    const { service, stop } = fx
    const { id } = make()
    const { conversationId } = await service.dispatchTask(id)
    const plan = service.prepareStopHook({ conversationId, terminationReason: 'NO_TOOL_CALL' })
    expect(plan.decision.decision).toBe('continue')
    service.addSubgoal(id, { title: 'New check', verifyCmd: 'node --help' })
    service.applyStop(plan)
    expect(pre(conversationId)).toBe('deny')
    stop(conversationId)
    expect(pre(conversationId)).toBe('allow')
    expect(fx.get(id).executions[0].result).toBe('cancelled')
  })

  it('honors a final Stop that was prepared before withdrawal without changing new task state', async () => {
    const { service, get } = fx
    const { id } = make()
    const { conversationId } = await service.dispatchTask(id)
    const plan = service.prepareStopHook({ conversationId, terminationReason: 'USER_CANCELLED' })
    expect(plan.decision.decision).toBe('allow')
    const draft = service.addSubgoal(id, { title: 'New check', verifyCmd: 'node --help' })
    service.transitionPhase(id, 'todo', { subPhase: 'ready', approvalDigest: draft.approvalDigest })
    const next = await service.dispatchTask(id, { mode: 'new' })
    service.applyStop(plan)
    expect(pre(conversationId)).toBe('allow')
    const current = get(id)
    expect(current.phase).toBe('active')
    expect(current.executions[0].result).toBe('cancelled')
    expect(current.executions.at(-1)?.id).toBe(next.executionId)
    expect(current.executions.at(-1)?.endedAt).toBeUndefined()
  })

  it('does not permanently reserve a conversation on a rejected send', async () => {
    const { bridge, service, get } = fx
    const { id } = make()
    const admitted = deferred<void>()
    const fail = deferred<void>()
    bridge.sendMessage = async () => {
      admitted.resolve()
      await fail.promise
      throw new Error('Host declined')
    }
    const launching = service.dispatchTask(id, { mode: 'resume', conversationId: 'resumed-worker' })
    await admitted.promise
    service.addSubgoal(id, { title: 'Review again', verifyCmd: 'node --help' })
    expect(pre('resumed-worker')).toBe('deny')
    fail.resolve()
    await expect(launching).rejects.toThrow(/Host declined/)
    expect(pre('resumed-worker')).toBe('allow')
    expect(get(id).executions[0].result).toBe('cancelled')
  })

  it('ignores a stale Stop when the latest cancelled turn reused a previously successful conversation', async () => {
    const { service, get, stop } = fx
    const { id } = make()
    const { conversationId, executionId } = await service.dispatchTask(id)
    service.settleExecution(id, 'succeeded', { executionId })
    await service.dispatchTask(id, { mode: 'resume', conversationId })
    service.addSubgoal(id, { title: 'Check again', verifyCmd: 'node --help' })
    stop(conversationId)
    const transcriptPath = join(fx.root, 'late.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Late data' }))
    stop(conversationId, { transcriptPath })
    expect(get(id).executions.map((e) => e.summary)).toEqual([undefined, undefined])
  })

  it('keeps a delayed launch read-only until its own Stop without linking it as an active worker', async () => {
    const { bridge, service, get, stop } = fx
    const { id } = make()
    const admitted = deferred<void>()
    const reply = deferred<Awaited<ReturnType<typeof bridge.startConversation>>>()
    bridge.startConversation = async () => { admitted.resolve(); return reply.promise }
    const launching = service.dispatchTask(id)
    await admitted.promise
    service.addSubgoal(id, { title: 'Review later', verifyCmd: 'node --help' })
    reply.resolve({ conversationId: 'late-worker', raw: {} })
    await expect(launching).rejects.toThrow(/dispatch-changed/)
    expect(get(id).conversations.some((c) => c.conversationId === 'late-worker')).toBe(false)
    expect(pre('late-worker')).toBe('deny')
    stop('late-worker')
    expect(pre('late-worker')).toBe('allow')
  })
})
