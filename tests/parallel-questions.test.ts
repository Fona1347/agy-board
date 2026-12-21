import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveTaskCta } from '../src/client/cta.ts'
import { latestPrimaryConversation } from '../src/client/utils.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Questions and settlement on parallel assignments', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  async function start() {
    const { id } = fx.service.createTask({
      title: 'Compare outputs', workspaceId: 'fixture', runnerMode: 'parallel',
      subgoals: [
        { id: 'left', title: 'Check totals' }, { id: 'right', title: 'Check counts' },
        { id: 'chart', title: 'Plot the counts', dependencies: ['right'] },
      ],
    })
    const { branches } = await fx.service.dispatchTask(id)
    const [left, right] = ['left', 'right'].map((step) => branches!.find((b) => b.subgoalId === step)!)
    return { id, left, right, a: left.conversationId, b: right.conversationId }
  }

  function question(conversationId: string, isAsk: boolean, parentConversationId?: string, error?: string, service = fx.service) {
    return service.handleHookEvent({ hookEventName: isAsk ? 'PreToolUse' : 'PostToolUse', conversationId,
      parentConversationId, toolCall: { name: 'ask_question', args: {} }, error })
  }

  it.each([true, false])('refuses an ambiguous full-task settlement, including force=%s', async (force) => {
    const { service, get } = fx
    const { id, left, right } = await start()
    expect(() => service.transitionPhase(id, 'needs_you', { subPhase: 'needs_input', summary: 'Just one branch', force }))
      .toThrow(/execution-ambiguous/)
    expect(get(id).phase).toBe('active')
    for (const e of get(id).executions) {
      expect(e.endedAt).toBeUndefined()
      expect(e.summary).toBeUndefined()
    }
    service.settleExecution(id, 'succeeded', { executionId: left.executionId, summary: 'First only' })
    service.transitionPhase(id, 'needs_you', { subPhase: 'needs_input', summary: 'Second only' })
    const current = get(id)
    expect(current.executions.find((e) => e.id === left.executionId)?.summary).toBe('First only')
    expect(current.executions.find((e) => e.id === right.executionId)?.summary).toBe('Second only')
  })

  it('directs the user to the asking worker and ignores an answer from an unrelated sibling', async () => {
    const { id, a, b } = await start()
    question(a, true)
    question(a, false, undefined, 'Dialog dismissed')
    question(b, false)
    const task = fx.get(id)
    expect(task.subPhase).toBe('needs_input')
    expect(resolveTaskCta(task).action).toBe('open_session')
    expect(latestPrimaryConversation(task)?.conversationId).toBe(a)
    expect(task.executions.find((e) => e.conversationId === a)?.pendingQuestions).toEqual([a])
    question(a, false)
    expect(fx.get(id).phase).toBe('active')
  })

  it.each(['worker', 'child'])('tracks two independent questions across a second service (%s)', async (kind) => {
    const { id, a, b } = await start()
    const peer = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(peer, fx.paths, { agentBridge: fx.bridge })
      const second = kind === 'worker' ? b : 'asking-child'
      const parent = kind === 'worker' ? undefined : a
      question(a, true)
      question(second, true, parent, undefined, other)
      question(second, true, parent, undefined, other)
      question(a, false)
      question(a, false)
      const task = other.getTask(id)!
      expect(task.subPhase).toBe('needs_input')
      expect(task.executions.flatMap((e) => e.pendingQuestions ?? [])).toEqual([second])
      expect(latestPrimaryConversation(task)?.conversationId).toBe(parent ?? second)
      question(second, false, parent, undefined, other)
      expect(fx.get(id)).toMatchObject({ phase: 'active', subPhase: 'running' })
      expect(fx.get(id).executions.flatMap((e) => e.pendingQuestions ?? [])).toEqual([])
    } finally { peer.close() }
  })

  it('retains the question when a sibling finishes and releases a newly ready step once after the answer', async () => {
    const { id, a, b } = await start()
    question(a, true)
    fx.asCaller(b)
    expect((await fx.call('board_subgoal_update', { taskId: id, subgoalId: 'right', status: 'done' })).ok).toBe(true)
    expect(fx.get(id).subPhase).toBe('needs_input')
    expect(await fx.service.drainBatons(id)).toEqual([])
    await expect(fx.service.dispatchTask(id, { subgoalId: 'chart' })).rejects.toThrow(/question-pending/)
    question(a, false)
    expect(await fx.service.drainBatons(id)).toHaveLength(1)
    expect(await fx.service.drainBatons(id)).toEqual([])
    expect(fx.get(id).executions.filter((e) => e.endedAt === undefined).map((e) => e.subgoalId).sort()).toEqual(['chart', 'left'])
  })

  it('still continues an existing independent worker without clearing a pending question', async () => {
    const { id, a, b } = await start()
    question(a, true)
    expect(fx.stop(b).decision).toBe('continue')
    expect(fx.get(id).subPhase).toBe('needs_input')
    expect(fx.get(id).executions.filter((e) => e.endedAt === undefined)).toHaveLength(2)
    question(a, false)
    expect(fx.get(id).phase).toBe('active')
  })

  it('parks overflow recovery until the unanswered sibling is ready', async () => {
    const { id, a, b } = await start()
    question(a, true)
    fx.stop(b, { terminationReason: 'MAX_INVOCATIONS' })
    expect(fx.get(id).subPhase).toBe('needs_input')
    expect(await fx.service.drainBatons(id)).toEqual([])
    question(a, false)
    expect(await fx.service.drainBatons(id)).toHaveLength(1)
    expect(fx.get(id).executions.at(-1)).toMatchObject({ subgoalId: 'right', continuationCount: 1 })
  })

  it.each(['manual', 'stop'])('retires the last pending question when just its worker ends (%s)', async (mode) => {
    const { id, a, left, b } = await start()
    question(a, true)
    if (mode === 'manual') fx.service.settleExecution(id, 'succeeded', { executionId: left.executionId })
    else fx.stop(a)
    const task = fx.get(id)
    expect(task).toMatchObject({ phase: 'active', subPhase: 'running' })
    expect(task.executions.filter((e) => e.endedAt === undefined).map((e) => e.conversationId)).toEqual([b])
    expect(task.executions.some((e) => e.pendingQuestions?.length)).toBe(false)
    expect(resolveTaskCta(task).action).toBe('open_session')
    expect(latestPrimaryConversation(task)?.conversationId).toBe(b)
    question(a, false)
    expect(fx.stop(b).decision).toBe('continue')
  })

  it('does not accept completion from a worker that has not received its answer', async () => {
    const { id, a } = await start()
    question(a, true)
    fx.asCaller(a)
    const args = { taskId: id, subgoalId: 'left', status: 'done' }
    expect((await fx.call('board_subgoal_update', args)).error).toContain('question-pending')
    question(a, false)
    expect((await fx.call('board_subgoal_update', args)).ok).toBe(true)
  })

  it('a late answer never unpauses a card or restores a retired execution', async () => {
    const { id, a } = await start()
    question(a, true)
    fx.service.transitionPhase(id, 'on_hold', { subPhase: 'paused', force: true })
    question(a, false)
    const paused = fx.get(id)
    expect(paused.phase).toBe('on_hold')
    expect(paused.executions.every((e) => e.result === 'cancelled' && !e.pendingQuestions?.length)).toBe(true)
    expect(await fx.service.drainBatons(id)).toEqual([])
  })
})
