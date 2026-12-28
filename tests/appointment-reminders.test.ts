import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { computeNextRunPreviews, formatScheduleSummary } from '../src/core/schedule.ts'
import type { RemindCycle } from '../src/core/types.ts'
import { BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Appointment reminders in the chosen time zone', () => {
  const offset = 'offset:-30m'
  const time = (value: string) => Date.parse(value + ':00Z')
  let fx: ReturnType<typeof createRunnerFixture>
  let service: BoardService
  let now: number
  const get = (id: string) => service.getTask(id)!
  const tick = (at: number) => service.runSchedulerTick(now = at)
  const create = (zone = 'UTC') => service.createTask({ title: 'Calendar', workspaceId: 'fixture',
    taskKind: 'human', subgoals: [{ title: 'Visit', id: 'a', assignee: 'human' }],
    schedule: { enabled: false, mode: 'once', action: 'remind', timeZone: zone, at: now + 60_000 },
  }).id
  const set = (id: string, timeSlot: string, remindCycle: RemindCycle = 'once') =>
    service.updateSubgoal(id, 'a', { timeSlot, reminderTime: offset, remindCycle })
  beforeEach(() => {
    now = time('2031-01-03T07:00')
    fx = createRunnerFixture()
    service = new BoardService(fx.db, fx.paths, { agentBridge: fx.bridge, now: () => now })
  })
  afterEach(async () => { await fx.cleanup() })

  it.each(['09:00-11:00', '9:00 – 11:00', '09:00—11:00', '09:00 至 11:00', '09:00', '09:00～11:00'])(
    'schedules half an hour before %s and follows edits without creating a second alarm', async (timeSlot) => {
      const id = create()
      const first = set(id, timeSlot)
      const initial = time('2031-01-03T08:30')
      expect(first.schedule).toMatchObject({ mode: 'once', action: 'remind', reminderStepId: 'a', at: initial, nextRunAt: initial })
      expect(first.subgoals[0].reminderTime).toBe(offset)
      const moved = service.updateSubgoal(id, 'a', { timeSlot: '14:30 - 16:15' })
      const later = time('2031-01-03T14:00')
      expect(moved.reminderAt).toBe(later)
      expect(await tick(initial)).toEqual({ firedSchedules: [], firedReminders: [] })
      expect(await tick(later)).toEqual({ firedSchedules: [id], firedReminders: [] })
      expect(fx.launches).toEqual([])
    })

  it('clears a relative alarm with its slot but leaves a fixed-time reminder alone', () => {
    const id = create()
    set(id, '09:00–11:00')
    const cancelled = service.updateSubgoal(id, 'a', { timeSlot: null })
    expect(cancelled.schedule?.enabled).toBe(false)
    expect(cancelled.subgoals[0].reminderTime).toBeUndefined()
    expect(cancelled.reminderAt).toBeUndefined()
    service.updateSubgoal(id, 'a', { reminderTime: '11:15' })
    const before = get(id).schedule
    service.updateSubgoal(id, 'a', { timeSlot: '10:00-11:00' })
    expect(service.updateSubgoal(id, 'a', { timeSlot: null }).schedule).toEqual(before)
  })

  it.each(['', '24:01', '99:35-11:00', '14:00-17:83', 'at lunch', '09:15-'])(
    'rejects an unusable relative slot (%s) even on a future baton', (timeSlot) => {
      const id = create()
      const before = get(id)
      expect(() => set(id, timeSlot)).toThrow(/invalid-reminder/)
      expect(get(id)).toEqual(before)
      const future = { id: 'b', title: 'Meet', assignee: 'human' as const, reminderTime: offset, timeSlot }
      expect(() => service.createTask({ title: 'Future', taskKind: 'relay',
        subgoals: [{ id: 'a', title: 'Prepare', assignee: 'agent' }, future] })).toThrow(/invalid-reminder/)
      expect(() => service.addSubgoal(id, future)).toThrow(/invalid-reminder/)
      expect(() => service.planBreakdown({ taskId: id, subgoals: [future] })).toThrow(/invalid-reminder/)
    })

  it('places the reminder for a Monday-after-midnight appointment on Sunday night', async () => {
    const id = create()
    const first = set(id, '00:15-01:30', 'weekdays')
    const sunday = time('2031-01-05T23:45')
    const monday = time('2031-01-06T23:45')
    expect(first.schedule).toMatchObject({ cron: '45 23 * * 0-4', nextRunAt: sunday })
    expect(computeNextRunPreviews(first.schedule!, 2, now)).toEqual([sunday, monday])
    expect(await tick(sunday)).toEqual({ firedSchedules: [id], firedReminders: [] })
    expect(get(id).schedule?.nextRunAt).toBe(monday)
    const moved = service.updateSubgoal(id, 'a', { timeSlot: '00:45-01:30' })
    expect(moved.schedule).toMatchObject({ cron: '15 0 * * 1-5', nextRunAt: time('2031-01-06T00:15') })
  })

  it('chooses the weekday in the appointment zone and keeps it when the slot is edited a day later', () => {
    now = time('2031-01-05T11:00')
    const id = create('Pacific/Kiritimati')
    const first = set(id, '12:00-13:00', 'weekly')
    expect(first.schedule).toMatchObject({ cron: '30 11 * * 1', nextRunAt: time('2031-01-05T21:30') })
    now += 86_400_000
    const edit = service.updateSubgoal(id, 'a', { timeSlot: '00:05-00:45' })
    expect(edit.schedule).toMatchObject({ cron: '35 23 * * 0', nextRunAt: time('2031-01-12T09:35') })
  })

  it('preserves thirty minutes of elapsed time across a spring-forward gap in previews and recurring ticks', async () => {
    now = time('2031-03-08T04:30')
    const id = create('America/New_York')
    const first = set(id, '03:15-04:30', 'daily')
    const expected = ['2031-03-08T07:45', '2031-03-09T06:45', '2031-03-10T06:45'].map(time)
    expect(computeNextRunPreviews(first.schedule!, 3, now)).toEqual(expected)
    for (const at of expected) {
      expect(get(id).schedule?.nextRunAt).toBe(at)
      expect((await tick(at)).firedSchedules).toEqual([id])
    }
  })

  it.each(['once', 'weekdays'] as const)('retains %s relative timing on policy changes until the clock is explicitly replaced', (cycle) => {
    const id = create()
    set(id, '00:15-00:45', cycle)
    const changed = service.setTaskSchedule(id, { misfirePolicy: 'skip' })
    expect(changed.subgoals[0]).toMatchObject({ reminderTime: offset, remindCycle: cycle })
    service.setTaskSchedule(id, { enabled: false })
    const resumed = service.setTaskSchedule(id, { enabled: true })
    expect(resumed.subgoals[0]).toMatchObject({ reminderTime: offset, remindCycle: cycle })
    expect(resumed.schedule?.nextRunAt).toBe(changed.schedule?.nextRunAt)
    const moved = service.updateSubgoal(id, 'a', { timeSlot: '09:00-11:00' })
    expect(moved.schedule?.nextRunAt).toBe(time('2031-01-03T08:30'))
    const fixed = service.setTaskSchedule(id, { enabled: true, mode: 'cron', cron: '30 15 * * *' })
    expect(fixed.subgoals[0]).toMatchObject({ reminderTime: '15:30', remindCycle: 'daily' })
    expect(fixed.schedule?.appointmentCron).toBeUndefined()
  })

  it('evaluates the actual appointment when skipping across a time change', () => {
    now = time('2031-03-08T04:30')
    const id = create('America/New_York')
    set(id, '03:15–04:00', 'daily')
    const skipped = service.skipScheduleCycle(id)
    expect(skipped.schedule?.nextRunAt).toBe(time('2031-03-09T06:45'))
    expect(skipped.schedule?.runCount).toBe(0)
  })

  it('resolves the next calendar day instead of scheduling in the past on a 25-hour day', () => {
    now = time('2031-11-02T04:20')
    const id = create('America/New_York')
    const task = service.updateSubgoal(id, 'a', { reminderTime: '00:10' })
    expect(task.schedule?.at).toBe(time('2031-11-03T05:10'))
    expect(formatScheduleSummary(task.schedule!, 'zh', now)).toContain('明天 00:10')
  })
})
