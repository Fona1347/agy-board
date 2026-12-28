import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ScheduleRule } from '../src/core/index.ts'
import { BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Human appointments inside recurring dispatches', () => {
  let now: number
  let fx: ReturnType<typeof createRunnerFixture>
  const day = (d: number, h: number, m = 0) => new Date(2031, 0, d, h, m).getTime()
  const worker = { id: 'w', title: 'Collect totals', assignee: 'agent' } as const
  const human = { id: 'h', title: 'Check totals', assignee: 'human', reminderTime: '09:00', timeSlot: '09:15-10:00' } as const
  const later = { ...human, id: 'next', title: 'Check draft', reminderTime: '11:00' }
  const schedule = {
    mode: 'cron', cron: '0 8 * * *', enabled: true, action: 'dispatch',
    maxRuns: 3, misfirePolicy: 'catch_up_once', sessionMode: 'new',
  } as const
  const base = { title: 'Review package', taskKind: 'relay', workspaceId: 'fixture', schedule } as const
  const tick = (at: number) => fx.service.runSchedulerTick(now = at)
  beforeEach(() => {
    now = day(3, 7)
    fx = createRunnerFixture({ now: () => now })
  })
  afterEach(async () => fx.cleanup())

  async function handoff(mode: 'cron' | 'after_completion' = 'cron', two = false, maxRuns = 3) {
    const { service, get, launches } = fx
    const d = mode === 'cron' ? 3 : 4
    const { id } = service.createTask({
      ...base, subgoals: two ? [worker, human, later] : [worker, human],
      schedule: { ...schedule, mode, maxRuns, intervalDays: 1, atHour: 8, atMinute: 0 },
    })
    expect((await tick(day(d, 8))).firedSchedules).toEqual([id])
    expect(launches).toHaveLength(1)
    const dispatch = get(id).schedule!
    expect(dispatch.runCount).toBe(1)
    const session = get(id).executions.find(e => e.endedAt === undefined)?.conversationId
    if (!session) throw new Error('The scheduler did not bind a worker session.')
    fx.asCaller(session)
    expect((await fx.call('board_subgoal_update', { taskId: id, subgoalId: 'w', status: 'done' })).ok).toBe(true)
    await fx.stop(session)
    expect(get(id)).toMatchObject({ subPhase: 'human_turn', schedule: {
      reminderStepId: 'h', action: 'remind', mode: 'once', nextRunAt: day(d, 9), runCount: 0,
    } })
    return { id, d, dispatch }
  }

  for (const mode of ['cron', 'after_completion'] as const) {
    it.each(['early', 'reminded', 'late', 'delete', 'clear', 'pause', 'edit', 'two'])(
      'resumes ' + mode + ' with its own clock and budget after %s handoff', async action => {
        const { service, get, launches } = fx
        const { id, d, dispatch } = await handoff(mode, action === 'two')
        if (action === 'reminded' || action === 'late') {
          expect((await tick(day(d, 9))).firedSchedules).toEqual([id])
          expect(get(id).subPhase).toBe('human_turn')
        }
        if (action === 'late') {
          expect((await tick(day(d + 1, 8))).firedSchedules).toEqual([])
          expect(launches).toHaveLength(1)
        }
        if (action === 'clear') service.updateSubgoal(id, human.id, { reminderTime: null })
        if (action === 'pause') service.setTaskSchedule(id, { enabled: false })
        if (action === 'edit') {
          service.updateSubgoal(id, human.id, { reminderTime: '10:00' })
          service.setTaskSchedule(id, { misfirePolicy: 'skip', maxRuns: 1 })
        }
        if (action === 'delete') service.deleteSubgoal(id, human.id)
        else await service.updateSubgoalAndHandoff(id, human.id, { status: 'done' })
        if (action === 'two') {
          expect(get(id).schedule).toMatchObject({ reminderStepId: later.id, nextRunAt: day(d, 11) })
          await service.updateSubgoalAndHandoff(id, later.id, { status: 'done' })
        }
        expect(get(id).subPhase).toBe('review')
        expect(get(id).schedule).toEqual(dispatch)
        const next = day(d + (action === 'late' ? 2 : 1), 8)
        const resumed = service.completeScheduleCycle(id, {}, 'ui', get(id).scheduleReceipt)
        expect(resumed.schedule).toMatchObject({ mode, action: 'dispatch', enabled: true, runCount: 1, nextRunAt: next })
        expect(resumed.subgoals.every(s => s.status === 'open')).toBe(true)
        expect((await tick(next)).firedSchedules).toEqual([id])
        expect(get(id).schedule?.runCount).toBe(2)
        expect(launches).toHaveLength(2)
      },
    )
  }

  it('does not reactivate a completed budget', async () => {
    const { id, dispatch } = await handoff('cron', false, 1)
    await fx.service.updateSubgoalAndHandoff(id, human.id, { status: 'done' })
    expect(fx.get(id).schedule).toEqual(dispatch)
    expect(dispatch).toMatchObject({ enabled: false, endedReason: 'limit', runCount: 1 })
    await tick(day(4, 8))
    expect(fx.launches).toHaveLength(1)
  })

  it('recovers the original rule across a service restart and delivery of the human reminder', async () => {
    const { id, dispatch } = await handoff()
    const reopened = new BoardService(fx.db, fx.paths, { now: () => now, agentBridge: fx.bridge })
    const read = () => reopened.getTask(id)!
    expect(read().schedule?.deferredDispatch).toEqual(dispatch)
    await tick(day(3, 9))
    expect(read().schedule?.deferredDispatch).toEqual(dispatch)
    reopened.updateSubgoal(id, human.id, { status: 'done' })
    expect(read().schedule).toEqual(dispatch)
  })

  it.each(['close', 'clear', 'discard', 'replace'])('never resurrects a cancelled dispatch after %s', async action => {
    const { service, get } = fx
    const { id } = await handoff()
    expect(get(id).schedule?.deferredDispatch?.mode).toBe('cron')
    if (action === 'close') {
      service.setTaskSchedule(id, { enabled: false })
      service.transitionPhase(id, 'closed', { subPhase: 'done', force: true })
    } else if (action === 'replace') {
      service.planBreakdown({ taskId: id, replace: true, subgoals: [{ ...worker, id: 'replacement' }] })
    } else {
      const receipt = get(id).scheduleReceipt
      service.setTaskSchedule(id, action === 'clear' ? null : { discardDeferredDispatch: true }, 'ui', receipt)
      if (action === 'discard') {
        expect(get(id).schedule?.nextRunAt).toBe(day(3, 9))
        expect(() => service.setTaskSchedule(id, { discardDeferredDispatch: true }, 'ui', receipt)).toThrow(/schedule-changed/)
        expect((await tick(day(3, 9))).firedSchedules).toEqual([id])
      }
      service.updateSubgoal(id, human.id, { status: 'done' })
    }
    expect(get(id).schedule?.deferredDispatch).toBeUndefined()
    expect(get(id).schedule?.enabled).not.toBe(true)
    await tick(day(4, 8))
    expect(fx.launches).toHaveLength(1)
  })

  it('keeps a schedule from an old contract disabled after a reapproval', async () => {
    const { id, dispatch } = await handoff()
    const { service, get } = fx
    service.transitionPhase(id, 'todo', { subPhase: 'draft' })
    expect(get(id).approvedAt).toBeUndefined()
    expect(get(id).schedule?.deferredDispatch).toMatchObject({ enabled: false, runCount: 1 })
    service.transitionPhase(id, 'todo', { subPhase: 'ready' })
    service.updateSubgoal(id, human.id, { status: 'done' })
    const r = get(id).schedule
    expect(r).toMatchObject({ enabled: false, cron: dispatch.cron, runCount: 1 })
    expect(r?.nextRunAt).toBeUndefined()
    expect((await tick(day(4, 8))).firedSchedules).toEqual([])
  })

  it('keeps personal and one-shot reminders free of a deferred dispatch', () => {
    for (const taskKind of ['human', 'relay'] as const) {
      const rule: ScheduleRule = { enabled: true, mode: 'once', at: day(3, 8), action: 'dispatch', runCount: 0 }
      const task = fx.service.createTask({ ...base, taskKind, schedule: rule, subgoals: [human, worker] })
      expect(task.schedule?.deferredDispatch).toBeUndefined()
    }
  })
})
