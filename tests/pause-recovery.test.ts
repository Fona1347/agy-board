import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Interrupting a gate or queued handoff', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => {
    fx = createRunnerFixture({ defaultModel: 'requested' })
    writeFileSync(join(fx.workspace, 'totals.txt'), '23')
  })
  afterEach(async () => fx.cleanup())

  function task(review = true) {
    return fx.service.createTask({
      title: 'Report totals', workspaceId: 'fixture', taskKind: 'relay', subgoals: [
        { id: 'check', title: 'Verify counts', gateMode: review ? 'review' : 'auto', expectedRefs: ['totals.txt'] },
        { id: 'report', title: 'Write report', dependencies: ['check'], handoffTrigger: 'auto' },
      ],
    }).id
  }

  async function submit(review = true) {
    const id = task(review)
    const { conversationId } = await fx.service.dispatchTask(id)
    fx.asCaller(conversationId)
    expect((await fx.call('board_subgoal_update', { taskId: id, subgoalId: 'check', status: 'done' })).ok).toBe(true)
    return { id, conversationId }
  }

  async function review() {
    const { id, conversationId } = await submit()
    fx.stop(conversationId)
    const [reviewer] = await fx.service.drainBatons(id)
    expect(reviewer).toBeTruthy()
    fx.asCaller(reviewer)
    return { id, reviewer }
  }

  const pause = (id: string) => fx.service.transitionPhase(id, 'on_hold', { subPhase: 'paused' })
  const resume = (id: string) => fx.service.transitionPhase(id, 'todo', { subPhase: 'ready' })
  const vote = (id: string, pass: boolean) => fx.call('board_subgoal_verdict', {
    taskId: id, subgoalId: 'check', pass, issues: pass ? [] : ['Sum is wrong.'],
  })
  const pending = (id: string) => fx.db.db.prepare(
    "SELECT kind FROM task_baton_queue WHERE task_id=? AND state IN ('claimed','pending')",
  ).all(id)

  it.each([true, false])('drops late file checks, even without an execution or after resuming (review %s)', async (independent) => {
    const id = task(independent)
    const checking = fx.service.updateSubgoalAndHandoff(id, 'check', { status: 'done' })
    pause(id)
    if (!independent) resume(id)
    await expect(checking).rejects.toThrow(/gate-(changed|inactive)/)
    expect(fx.get(id).subgoals[0]).toMatchObject({ status: 'open', attemptCount: 0 })
    if (independent) {
      await expect(fx.service.updateSubgoalAndHandoff(id, 'check', { status: 'done' })).rejects.toThrow(/gate-inactive/)
    }
    expect(await fx.service.drainBatons(id)).toEqual([])
    expect(fx.launches).toHaveLength(0)
  })

  it.each(['pause', 'cancel', 'close', 'settle'] as const)('retires a queued review on %s before another host can claim it', async (action) => {
    const { id, conversationId } = await submit()
    if (action === 'cancel') fx.stop(conversationId, { terminationReason: 'USER_CANCELLED' })
    else if (action === 'settle') fx.service.settleExecution(id, 'cancelled')
    else {
      fx.stop(conversationId)
      if (action === 'pause') pause(id)
      else fx.service.transitionPhase(id, 'closed', { subPhase: 'cancelled' })
    }
    expect(fx.get(id).subPhase).toBe(action === 'close' ? 'cancelled' : 'paused')
    expect(pending(id)).toHaveLength(0)
    expect(fx.get(id).subgoals[0]).toMatchObject({ status: 'open', attemptCount: 0 })
    resume(id)
    expect(await fx.service.drainBatons(id)).toEqual([])
    expect(fx.launches).toHaveLength(1)
    expect((await fx.service.dispatchTask(id)).task.executions.at(-1)?.subgoalId).toBe('check')
  })

  it.each([true, false])('does not accept late verdicts or launch rework while paused (pass %s)', async (pass) => {
    const { id, reviewer } = await review()
    pause(id)
    expect((await vote(id, pass)).ok).toBe(false)
    fx.stop(reviewer)
    expect(await fx.service.drainBatons(id)).toEqual([])
    expect(fx.get(id).subPhase).toBe('paused')
    expect(fx.get(id).subgoals[0]).toMatchObject({ status: 'open', attemptCount: 0 })
    expect(fx.launches).toHaveLength(2)
  })

  it('keeps a submitted opinion for human confirmation after resuming and ignores the old Stop', async () => {
    const { id, reviewer } = await review()
    expect((await vote(id, true)).ok).toBe(true)
    pause(id)
    fx.stop(reviewer)
    const held = fx.get(id)
    expect(held.subPhase).toBe('paused')
    expect(held.subgoals[0].lastGateReceipt?.reviewState).toBe('needs_human')
    await expect(fx.service.confirmStepReview(id, 'check', { pass: true })).rejects.toThrow(/gate-inactive/)
    expect(await fx.service.drainBatons(id)).toEqual([])
    fx.service.transitionPhase(id, 'needs_you', { subPhase: 'needs_input', blockedReason: null })
    await fx.service.confirmStepReview(id, 'check', { pass: true })
    expect(await fx.service.drainBatons(id)).toHaveLength(1)
    expect(fx.get(id).executions.at(-1)?.subgoalId).toBe('report')
  })

  it('discards the old relay even when a task is resumed before the next poll', async () => {
    const { id, conversationId } = await submit(false)
    fx.stop(conversationId)
    expect(pending(id)).toHaveLength(1)
    pause(id)
    resume(id)
    expect(await fx.service.drainBatons(id)).toEqual([])
    expect(fx.get(id).subPhase).toBe('ready')
    expect((await fx.service.dispatchTask(id)).task.executions.at(-1)?.subgoalId).toBe('report')
  })

  it('keeps a forced pause cancelled even when the worker later exits normally', async () => {
    const id = task(false)
    const { conversationId } = await fx.service.dispatchTask(id)
    expect(() => pause(id)).toThrow(/execution-open/)
    fx.service.transitionPhase(id, 'on_hold', { subPhase: 'paused', force: true })
    fx.stop(conversationId)
    expect(fx.get(id)).toMatchObject({ phase: 'on_hold', executions: [{ result: 'cancelled' }] })
  })

  it('does not let a reminder turn an explicit pause back into automatic work', async () => {
    const id = fx.service.createTask({ title: 'Due while paused', workspaceId: 'fixture', reminderAt: Date.now() - 1000 }).id
    pause(id)
    await fx.service.runSchedulerTick()
    expect(fx.get(id).phase).toBe('on_hold')
    resume(id)
    expect((await fx.service.runSchedulerTick()).firedReminders).toContain(id)
  })
})
