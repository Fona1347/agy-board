import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRunnerFixture } from './runner-fixture.ts'

describe('A scheduled round starts with its actual owner', () => {
  const day = (d: number, h: number, m = 0) => new Date(2031, 0, d, h, m).getTime()
  const human = { id: 'h', title: 'Confirm inputs', assignee: 'human', reminderTime: '09:00', timeSlot: '09:15-10:00' } as const
  const agent = { id: 'w', title: 'Prepare report', assignee: 'agent' as const, dependencies: ['h'], handoffTrigger: 'auto' as const }
  const base = { title: 'Prepare weekly report', workspaceId: 'fixture', taskKind: 'relay' } as const
  const cron = { action: 'dispatch', mode: 'cron', cron: '0 8 * * *', maxRuns: 3, enabled: true, sessionMode: 'new' } as const
  const interval = { action: 'dispatch', mode: 'after_completion', intervalDays: 1, atHour: 8, atMinute: 0, maxRuns: 3, enabled: true } as const
  let now: number
  let fx: ReturnType<typeof createRunnerFixture>
  const tick = (at: number) => fx.service.runSchedulerTick(now = at)
  beforeEach(() => {
    now = day(3, 7)
    fx = createRunnerFixture({ now: () => now })
  })
  afterEach(async () => fx.cleanup())

  async function finish(id: string) {
    await fx.service.updateSubgoalAndHandoff(id, human.id, { status: 'done' })
    await fx.service.drainBatons()
    const worker = fx.get(id).executions.find(e => e.endedAt === undefined)?.conversationId
    if (!worker) throw new Error('Missing worker after handing over the report.')
    fx.asCaller(worker)
    expect((await fx.call('board_subgoal_update', { taskId: id, subgoalId: agent.id, status: 'done' })).ok).toBe(true)
    await fx.stop(worker)
    fx.asCaller(undefined)
    expect(fx.get(id).subPhase).toBe('review')
  }

  for (const schedule of [cron, interval]) {
    it.each(['normal', 'without-alarm', 'parallel', 'manual', 'same-minute', 'last-run'] as const)(
      'holds ' + schedule.mode + ' at the next human step, including %s', async variant => {
        const alarm = variant !== 'without-alarm' && variant !== 'manual'
        const first = variant === 'manual' ? { id: human.id, title: 'Check output', assignee: 'agent' as const, gateMode: 'manual' as const }
          : { ...human, reminderTime: !alarm ? undefined : variant === 'same-minute' ? '08:00' : '09:00' }
        const { service, launches, get } = fx
        const { id } = service.createTask({
          ...base, runnerMode: variant === 'parallel' ? 'parallel' : 'goal_continuous', subgoals: [first, agent],
          schedule: { ...schedule, maxRuns: variant === 'last-run' ? 1 : 3 },
        })
        now = day(3, 10)
        await finish(id)
        const next = service.completeScheduleCycle(id)
        expect(next).toMatchObject({ subPhase: 'ready', schedule: { action: 'dispatch', nextRunAt: day(4, 8) } })
        expect((await tick(day(4, 8) - 1)).firedSchedules).toEqual([])
        expect(get(id).subPhase).toBe('ready')
        const start = day(4, 8) + 42_000
        expect((await tick(start)).firedSchedules).toEqual([id])
        const turn = get(id)
        expect(turn.subPhase).toBe('human_turn')
        const rule = turn.schedule!
        expect(rule.deferredDispatch ?? rule).toMatchObject({
          action: 'dispatch', mode: schedule.mode, lastTriggeredAt: start, runCount: 1, consecutiveFailures: 0,
        })
        if (variant === 'same-minute') {
          expect(rule).toMatchObject({ reminderStepId: human.id, enabled: false, lastTriggeredAt: start, runCount: 1 })
        } else if (alarm) {
          expect(rule).toMatchObject({ action: 'remind', reminderStepId: human.id, nextRunAt: day(4, 9) })
          expect((await tick(day(4, 9))).firedSchedules).toEqual([id])
        }
        expect((await tick(now + 1)).firedSchedules).toEqual([])
        expect(get(id).subPhase).toBe('human_turn')
        expect(launches).toHaveLength(1)
        now = day(4, 10)
        await finish(id)
        expect(launches).toHaveLength(2)
        expect(get(id).schedule).toMatchObject({ action: 'dispatch', mode: schedule.mode, runCount: 1, enabled: variant !== 'last-run' })
      },
    )
  }

  it.each(['now', 'prompt', 'catch-up', 'skip', 'edit'] as const)('uses the same owner after %s', async action => {
    const { service, launches, get } = fx
    const { id } = service.createTask({ ...base, subgoals: [human, agent], schedule: {
      ...cron, misfirePolicy: action === 'catch-up' ? 'catch_up_once' : 'prompt',
    } })
    now = day(3, 10)
    await finish(id)
    service.completeScheduleCycle(id)
    if (action === 'now') await service.runScheduleNow(id)
    else if (action === 'edit') {
      service.updateSubgoal(id, human.id, { reminderTime: '10:45' })
      expect(get(id)).toMatchObject({ subPhase: 'ready', schedule: { action: 'dispatch', nextRunAt: day(4, 8) } })
      await tick(day(4, 8))
    } else {
      await tick(day(4, 8, 20))
      if (action !== 'catch-up') {
        expect(get(id).schedule?.missedSlotAt).toBe(day(4, 8))
        await service.handleMissedSchedule(id, action === 'skip' ? 'skip' : 'run')
      }
    }
    expect(launches).toHaveLength(1)
    if (action === 'skip') {
      expect(get(id)).toMatchObject({ subPhase: 'ready', schedule: { action: 'dispatch', runCount: 0, nextRunAt: day(5, 8) } })
    } else {
      expect(get(id)).toMatchObject({
        subPhase: 'human_turn', schedule: { reminderStepId: human.id, nextRunAt: action === 'edit' ? day(4, 10, 45) : day(4, 9),
          deferredDispatch: { runCount: 1, action: 'dispatch' } },
      })
    }
  })

  it.each(['late-tick', 'catch-up', 'prompt'] as const)('combines both due alerts on a %s', async action => {
    const { service, get, launches } = fx
    const { id } = service.createTask({ ...base, subgoals: [{ ...human, reminderTime: '08:02' }, agent], schedule: {
      ...cron, misfirePolicy: action === 'catch-up' ? 'catch_up_once' : 'prompt',
    } })
    now = day(3, 10)
    await finish(id)
    service.completeScheduleCycle(id)
    service.updateNotifications({ enabled: true, quietEnabled: false })
    await tick(day(4, 8, action === 'late-tick' ? 4 : 20))
    if (action === 'prompt') await service.handleMissedSchedule(id, 'run')
    expect(get(id)).toMatchObject({ subPhase: 'human_turn', schedule: {
      reminderStepId: human.id, lastTriggeredAt: now, runCount: 1, deferredDispatch: { runCount: 1 },
    } })
    expect(service.listTaskEvents(id).filter(e => e.kind === 'schedule_reminder_due')).toHaveLength(1)
    expect(service.claimDesktopNotifications()?.messages.map(m => m.taskId)).toEqual([id])
    expect((await tick(now + 15_000)).firedSchedules).toEqual([])
    expect(service.claimDesktopNotifications()).toBeUndefined()
    expect(launches).toHaveLength(1)
  })

  it('still starts an unblocked parallel worker before the human handoff', async () => {
    const { service, get, launches } = fx
    const { id } = service.createTask({
      ...base, runnerMode: 'parallel', schedule: cron, subgoals: [human, { ...agent, dependencies: [] }],
    })
    expect((await tick(day(3, 8))).firedSchedules).toEqual([id])
    expect(get(id).subPhase).toBe('running')
    expect(get(id).executions[0].subgoalId).toBe(agent.id)
    expect(launches).toHaveLength(1)
  })
})
