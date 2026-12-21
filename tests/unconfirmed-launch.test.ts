import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

function barrier() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => { release = resolve })
  return { wait, release }
}

describe('Before a conversation takes ownership', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let service: BoardService
  beforeEach(() => {
    fx = createRunnerFixture()
    service = new BoardService(fx.db, fx.paths, { agentBridge: fx.bridge, maxConcurrentLaunches: 1 })
  })
  afterEach(async () => fx.cleanup())

  function hold() {
    const busy = barrier()
    service.admissionQueue.enqueue({ groupId: 'occupied', start: () => busy.wait, abandon: busy.release })
    return busy.release
  }

  it.each(['needs_input', 'review', 'relay', 'parallel'] as const)('refuses an implicit success from %s', async (action) => {
    const step = action === 'parallel' || action === 'relay'
    const { id } = service.createTask({
      title: 'Prepare figures', workspaceId: 'fixture',
      runnerMode: action === 'parallel' ? 'parallel' : 'manual',
      taskKind: action === 'relay' ? 'relay' : 'agent', subgoals: step ? [{ id: 'a', title: 'Chart' }] : [],
    })
    const release = hold()
    const pending = service.dispatchTask(id)
    try {
      await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(1), { timeout: 5000 })
      if (action === 'relay' || action === 'parallel') {
        await expect(service.updateSubgoalAndHandoff(id, 'a', { status: 'done' })).rejects.toThrow(/launch-pending/)
      } else {
        expect(() => service.transitionPhase(id, 'needs_you', { subPhase: action })).toThrow(/launch-pending/)
      }
      expect(fx.get(id).subPhase).toBe('running')
      expect(fx.get(id).executions[0].result).toBeUndefined()
    } finally {
      release()
      await Promise.allSettled([pending])
    }
    const { conversationId } = await pending
    if (action === 'relay' || action === 'parallel') await service.updateSubgoalAndHandoff(id, 'a', { status: 'done' })
    else service.transitionPhase(id, 'needs_you', { subPhase: action })
    fx.stop(conversationId)
    expect(fx.get(id).executions).toMatchObject([{ result: 'succeeded', conversationId }])
  })

  it.each(['close', 'pause', 'cancel', 'cycle', 'settle', 'ready'])('allows a human %s without fabricating a successful worker', async (action) => {
    const { id } = service.createTask({
      title: 'Calculate totals', taskKind: 'relay', workspaceId: 'fixture', subgoals: [{ id: 'a', title: 'Totals' }],
      schedule: action === 'cycle' ? { enabled: true, mode: 'after_completion', intervalDays: 1 } : undefined,
    })
    const release = hold()
    const pending = service.dispatchTask(id)
    try {
      await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(1))
      if (action === 'cycle') service.completeScheduleCycle(id, { force: true })
      else if (action === 'settle') service.settleExecution(id, 'cancelled')
      else if (action === 'pause') service.transitionPhase(id, 'on_hold', { force: true })
      else if (action === 'ready') service.transitionPhase(id, 'todo', { subPhase: 'ready', force: true })
      else service.transitionPhase(id, 'closed', { subPhase: action === 'cancel' ? 'cancelled' : 'done', force: true })
      expect(fx.get(id).executions[0].result).toBe('cancelled')
      expect(fx.get(id).subgoals[0].status).toBe('open')
    } finally {
      release()
      await expect(pending).rejects.toThrow(/dispatch-changed/)
    }
    expect(fx.launches).toEqual([])
    expect(fx.get(id).executions[0].result).toBe('cancelled')
    expect(fx.get(id).executions[0].conversationId).toBeUndefined()
    expect(await service.drainBatons()).toEqual([])
  })

  it.each(['resume', 'rework', 'auto'] as const)('reserves a %s target without handing it an unstarted turn', async (mode) => {
    const { id } = service.createTask({ title: 'Read totals', workspaceId: 'fixture' })
    const other = service.createTask({ title: 'Different plan', workspaceId: 'fixture' })
    const release = hold()
    const conversationId = 'prior'
    const pending = service.dispatchTask(id, { mode, conversationId, reworkInstructions: 'Check labels' })
    const peer = new BoardDatabase(fx.paths.dbPath)
    try {
      const another = new BoardService(peer, fx.paths, { agentBridge: fx.bridge })
      await expect(another.dispatchTask(other.id, { mode: 'resume', conversationId })).rejects.toThrow(/session-busy/)
      expect(fx.get(id).executions[0]?.conversationId).toBeUndefined()
      expect(fx.get(id).conversations).toEqual([])
      const ask = { name: 'ask_question', args: {} }
      another.handleHookEvent({ hookEventName: 'PreToolUse', conversationId, toolCall: ask })
      expect(fx.get(id).subPhase).toBe('running')
      expect(fx.stop(conversationId).decision).toBe('allow')
      fx.asCaller(conversationId)
      const report = await fx.tool('board_transition', { taskId: id, phase: 'needs_you', subPhase: 'review' })
      expect(report.isError).toBe(true)
      expect(fx.get(id).executions[0].endedAt).toBeUndefined()
    } finally {
      peer.close()
      release()
      await Promise.allSettled([pending])
    }
    expect((await pending).conversationId).toBe(conversationId)
    expect(fx.launches).toHaveLength(1)
    expect(fx.get(id).conversations).toMatchObject([{ conversationId, role: 'primary' }])
    fx.stop(conversationId)
    expect(fx.get(id).executions[0]).toMatchObject({ conversationId, result: 'succeeded' })
  })

  it('accepts a real Stop that arrives inside sendMessage', async () => {
    const { id } = service.createTask({ title: 'Read totals', workspaceId: 'fixture' })
    fx.bridge.sendMessage = async ({ conversationId }) => {
      expect(fx.get(id).executions[0].conversationId).toBe(conversationId)
      fx.stop(conversationId)
      return { conversationId, raw: {} }
    }
    const result = await service.dispatchTask(id, { mode: 'resume', conversationId: 'fast' })
    expect(result.task.executions).toMatchObject([{ conversationId: 'fast', result: 'succeeded' }])
    expect(result.task.conversations).toMatchObject([{ conversationId: 'fast', role: 'primary' }])
  })

  it.each(['pause', 'close', 'cancel'])('keeps an unexpected host reply after %s read-only through its own Stop', async (action) => {
    const { id } = service.createTask({ title: 'Prepare notes', workspaceId: 'fixture' })
    const gate = barrier()
    const admitted = barrier()
    fx.bridge.startConversation = async () => {
      admitted.release()
      await gate.wait
      return { conversationId: 'retired', raw: {} }
    }
    const launch = service.dispatchTask(id)
    await admitted.wait
    if (action === 'pause') service.transitionPhase(id, 'on_hold', { force: true })
    if (action === 'close') service.transitionPhase(id, 'closed', { subPhase: 'done', force: true })
    if (action === 'cancel') service.settleExecution(id, 'cancelled')
    gate.release()
    await expect(launch).rejects.toThrow(/dispatch-changed/)
    const write = () => service.handleHookEvent({ hookEventName: 'PreToolUse', conversationId: 'retired',
      toolCall: { name: 'write_to_file', args: { TargetFile: 'result.txt' } } }).decision
    expect(fx.get(id).conversations).toEqual([])
    expect(write()).toBe('deny')
    fx.stop('unrelated')
    expect(write()).toBe('deny')
    fx.stop('retired')
    expect(write()).toBe('allow')
    expect(fx.get(id).executions[0].result).toBe('cancelled')
  })
})
