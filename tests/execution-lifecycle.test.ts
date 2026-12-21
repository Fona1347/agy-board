import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRunnerFixture } from './runner-fixture.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

describe('Execution identity across late actions, admission and host responses', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())
  const task = () => fx.service.createTask({ title: 'Compare figures', workspaceId: 'fixture' }).id

  it('does not apply an obsolete, missing or unrelated execution ID to a different round', async () => {
    const id = task()
    expect(() => fx.service.settleExecution(id, 'succeeded')).toThrow(/execution-changed/)
    expect(fx.get(id).phase).toBe('todo')
    const first = await fx.service.dispatchTask(id)
    fx.service.settleExecution(id, 'succeeded', { executionId: first.executionId, summary: 'Original result' })
    expect(() => fx.service.settleExecution(id, 'failed', { executionId: first.executionId })).toThrow(/execution-changed/)
    const next = await fx.service.dispatchTask(id, { mode: 'new' })
    for (const executionId of [first.executionId, 'other-card', '']) {
      expect(() => fx.service.settleExecution(id, 'cancelled', { executionId, summary: 'Wrong result' })).toThrow(/execution-changed/)
    }
    const current = fx.get(id)
    expect(current.phase).toBe('active')
    expect(current.executions[1].endedAt).toBeUndefined()
    expect(current.conversations.find((c) => c.conversationId === first.conversationId)?.summary).toBe('Original result')
    fx.service.settleExecution(id, 'succeeded', { executionId: next.executionId })
    expect(fx.get(id).executions[1].result).toBe('succeeded')
  })

  it.each(['pause', 'withdraw', 'cancel'] as const)('keeps a human %s in force while waiting for a launch slot', async (choice) => {
    const id = task()
    const gate = deferred<void>()
    for (let i = 0; i < 3; i++) fx.service.admissionQueue.enqueue({
      groupId: 'busy', start: () => gate.promise, abandon: () => {},
    })
    const pending = fx.service.dispatchTask(id)
    try {
      await vi.waitFor(() => expect(fx.service.admissionQueue.pendingCount).toBe(1))
      if (choice === 'pause') fx.service.transitionPhase(id, 'on_hold', { force: true })
      if (choice === 'withdraw') fx.service.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
      if (choice === 'cancel') fx.service.transitionPhase(id, 'closed', { subPhase: 'cancelled', force: true })
    } finally { gate.resolve() }
    await expect(pending).rejects.toThrow(/dispatch-changed/)
    expect(fx.launches).toHaveLength(0)
    const current = fx.get(id)
    expect(current.subPhase).toBe(choice === 'pause' ? 'paused' : choice === 'withdraw' ? 'draft' : 'cancelled')
    expect(current.executions[0].result).toBe('cancelled')
    if (choice === 'withdraw') expect(current.approvedAt).toBeUndefined()
  })

  it.each(['success', 'failure', 'retry'] as const)('ignores a delayed host %s after the matching run was cancelled', async (mode) => {
    const id = task()
    const admitted = deferred<void>()
    const response = deferred<Awaited<ReturnType<typeof fx.bridge.startConversation>>>()
    const original = fx.bridge.startConversation
    fx.bridge.startConversation = async () => { admitted.resolve(); return response.promise }
    const pending = fx.service.dispatchTask(id)
    await admitted.promise
    fx.bridge.startConversation = original
    const executionId = fx.get(id).executions[0].id
    expect(() => fx.service.settleExecution(id, 'succeeded', { executionId })).toThrow(/launch-pending/)
    fx.service.settleExecution(id, 'cancelled', { executionId })
    if (mode === 'retry') await fx.service.dispatchTask(id, { mode: 'new' })
    if (mode === 'success') response.resolve({ conversationId: 'retired', raw: {} })
    else response.reject(new Error('Late failure'))
    await expect(pending).rejects.toThrow(/dispatch-changed|Late failure/)
    const current = fx.get(id)
    expect(current.subPhase).toBe(mode === 'retry' ? 'running' : 'paused')
    expect(current.executions[0].result).toBe('cancelled')
    expect(current.conversations.some((c) => c.conversationId === 'retired')).toBe(false)
    if (mode === 'retry') expect(current.executions[1].endedAt).toBeUndefined()
  })

  it('prevents the queue shutdown handler from overwriting a completed cancellation', async () => {
    const id = task()
    const gate = deferred<void>()
    for (let i = 0; i < 3; i++) fx.service.admissionQueue.enqueue({
      groupId: 'busy', start: () => gate.promise, abandon: () => {},
    })
    const pending = fx.service.dispatchTask(id)
    try {
      await vi.waitFor(() => expect(fx.service.admissionQueue.pendingCount).toBe(1))
      fx.service.transitionPhase(id, 'closed', { subPhase: 'cancelled', force: true })
      fx.service.admissionQueue.drain()
      await expect(pending).rejects.toThrow(/launch-abandoned/)
    } finally { gate.resolve() }
    expect(fx.get(id)).toMatchObject({ phase: 'closed', subPhase: 'cancelled', executions: [{ result: 'cancelled' }] })
  })

  it('rejects a delayed automatic launch on a paused card but permits explicit manual resumption', async () => {
    const id = task()
    fx.service.transitionPhase(id, 'on_hold', { subPhase: 'paused' })
    await expect(fx.service.dispatchTask(id, { source: 'scheduler', initiatedBy: 'scheduler' })).rejects.toThrow(/task-paused/)
    expect(fx.get(id).executions).toHaveLength(0)
    expect((await fx.service.dispatchTask(id)).task.phase).toBe('active')
  })

  it('requires an explicit branch when several workers are open and does not settle its siblings', async () => {
    const { id } = fx.service.createTask({
      title: 'Compare outputs', workspaceId: 'fixture', runnerMode: 'parallel',
      subgoals: [{ id: 'left', title: 'First group' }, { id: 'right', title: 'Second group' }],
    })
    const { branches } = await fx.service.dispatchTask(id)
    const [first, second] = branches!
    expect(() => fx.service.settleExecution(id, 'succeeded')).toThrow(/execution-ambiguous/)
    expect(() => fx.service.settleExecution(id, 'succeeded', { executionId: first.executionId, targetPhase: 'closed', force: true }))
      .toThrow(/execution-open/)
    const current = fx.service.settleExecution(id, 'succeeded', { executionId: first.executionId })
    expect(current.phase).toBe('active')
    expect(current.executions.find((r) => r.id === first.executionId)?.result).toBe('succeeded')
    expect(current.executions.find((r) => r.id === second.executionId)?.endedAt).toBeUndefined()
  })

  it('keeps a requested step review when manually settling the worker that submitted it', async () => {
    const { id } = fx.service.createTask({
      title: 'Compare totals', workspaceId: 'fixture', subgoals: [{ id: 'check', title: 'Review', gateMode: 'review' }],
    })
    const { conversationId, executionId } = await fx.service.dispatchTask(id)
    fx.asCaller(conversationId)
    expect((await fx.call('board_subgoal_update', { taskId: id, subgoalId: 'check', status: 'done' })).ok).toBe(true)
    const current = fx.service.settleExecution(id, 'succeeded', { executionId })
    expect(current.subPhase).toBe('verifying')
    expect(await fx.service.drainBatons(id)).toHaveLength(1)
  })
})
