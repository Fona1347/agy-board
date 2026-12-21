import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveTaskCta } from '../src/client/cta.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Repeat personal reminders after completing a checklist', () => {
  const day = (n: number, h = 8) => new Date(2031, 0, n, h).getTime()
  const base = { title: 'Check daily totals', taskKind: 'human', workspaceId: 'fixture' } as const
  const daily = { enabled: true, mode: 'cron', action: 'remind', cron: '0 8 * * *', maxRuns: 3 } as const
  const periodic = { enabled: true, mode: 'after_completion', action: 'remind', intervalDays: 2, atHour: 8, atMinute: 0, maxRuns: 3 } as const
  const steps = Array.from({ length: 3 }, (_, i) => ({ id: 's' + i, title: 'Check ' + (i + 1), assignee: 'human' as const }))
  let fx: ReturnType<typeof createRunnerFixture>
  let now: number
  const tick = (at: number) => fx.service.runSchedulerTick(now = at)
  beforeEach(() => {
    now = day(3, 7)
    fx = createRunnerFixture({ now: () => now })
  })
  afterEach(async () => fx.cleanup())

  for (const schedule of [daily, periodic]) {
    it.each([0, 1, 2, 3])('keeps ' + schedule.mode + ' armed across %i steps and the next round', async count => {
      const { get, service, launches } = fx
      const { id } = service.createTask({ ...base, schedule, subgoals: steps.slice(0, count) })
      const first = schedule.mode === 'cron' ? 3 : 5
      const second = schedule.mode === 'cron' ? 4 : 7
      const actual = () => get(id)
      expect((await tick(day(first))).firedSchedules).toEqual([id])
      expect(actual().subPhase).toBe('reminder_due')
      for (const step of steps.slice(0, count)) {
        expect(resolveTaskCta(actual())).toMatchObject({ action: 'complete_human_baton', disabled: false })
        const { task } = await service.updateSubgoalAndHandoff(id, step.id, { status: 'done' })
        expect(task.schedule).toMatchObject({ ...schedule, runCount: 1 })
        expect(task.schedule?.nextRunAt).toBe(schedule.mode === 'cron' ? day(second) : undefined)
      }
      const before = actual()
      expect(resolveTaskCta(before)).toMatchObject({ action: 'accept_round', disabled: false })
      const ready = service.completeScheduleCycle(id, {}, 'ui', before.scheduleReceipt)
      expect(ready.schedule).toMatchObject({ ...schedule, nextRunAt: day(second), runCount: 1 })
      expect(ready.phase).toBe('todo')
      expect(ready.subgoals.map(s => s.status)).toEqual(Array(count).fill('open'))
      expect(() => service.completeScheduleCycle(id, {}, 'ui', before.scheduleReceipt)).toThrow(/schedule-changed/)
      expect((await tick(day(second))).firedSchedules).toEqual([id])
      expect(actual()).toMatchObject({ subPhase: 'reminder_due', schedule: { runCount: 2 } })
      expect(launches).toEqual([])
    })
  }

  it('keeps the reminder for the next unchecked appointment and never duplicates the last one', () => {
    const { get, service } = fx
    const { id } = service.createTask({ ...base, subgoals: [
      { ...steps[0], reminderTime: '08:00', remindCycle: 'daily' },
      { ...steps[1], reminderTime: '09:00', remindCycle: 'once' },
    ] })
    service.updateSubgoal(id, steps[0].id, { status: 'done' })
    expect(get(id).schedule).toMatchObject({ action: 'remind', reminderStepId: steps[1].id, mode: 'once', nextRunAt: day(3, 9) })
  })

  it('closes a one-time item as before and still offers a deliberate end to a repeating series', async () => {
    const { service, get } = fx
    const single = service.createTask({ ...base, schedule: { enabled: true, mode: 'once', action: 'remind', at: day(3) } })
    expect(resolveTaskCta(single).action).toBe('complete_human')
    const recurring = service.createTask({ ...base, schedule: daily })
    expect(resolveTaskCta(recurring).action).toBe('accept_round')
    service.transitionPhase(recurring.id, 'closed', { subPhase: 'done' })
    expect(get(recurring.id).schedule).toMatchObject({ enabled: false, endedReason: 'closed' })
    expect((await tick(day(3))).firedSchedules).toEqual([single.id])
    expect(resolveTaskCta(get(single.id)).action).toBe('complete_human')
  })

  it('does not change a paused, unreviewed or already closed personal task into a round acceptance', () => {
    const { service } = fx
    const draft = service.createTask({ ...base, schedule: daily }, 'mcp')
    expect(resolveTaskCta(draft).action).toBe('approve_draft')
    const task = service.createTask({ ...base, schedule: daily })
    expect(resolveTaskCta(service.transitionPhase(task.id, 'on_hold', { subPhase: 'paused' })).action).not.toBe('accept_round')
    const closed = service.transitionPhase(task.id, 'closed', { subPhase: 'done' })
    expect(resolveTaskCta(closed).action).toBe('completed')
  })
})
