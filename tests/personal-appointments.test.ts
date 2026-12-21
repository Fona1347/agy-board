import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveTaskCta } from '../src/client/cta.ts'
import { BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('A recurring checklist can have later appointments within each round', () => {
  const day = (n: number, h = 8) => new Date(2031, 0, n, h).getTime()
  const base = { title: 'Check totals', taskKind: 'human', workspaceId: 'fixture' } as const
  const daily = { enabled: true, action: 'remind', mode: 'cron', cron: '0 8 * * *', maxRuns: 4 } as const
  const periodic = { enabled: true, action: 'remind', mode: 'after_completion', intervalDays: 2, atHour: 8, atMinute: 0, maxRuns: 4 } as const
  const first = { id: 'a', title: 'Collect', assignee: 'human', reminderTime: '08:00', remindCycle: 'daily' } as const
  const second = { id: 'b', title: 'Check', assignee: 'human', reminderTime: '10:00', remindCycle: 'once' } as const
  const third = { id: 'c', title: 'Log', assignee: 'human', reminderTime: '11:00', remindCycle: 'daily' } as const
  let fx: ReturnType<typeof createRunnerFixture>
  let now: number
  const tick = (at: number) => fx.service.runSchedulerTick(now = at)
  beforeEach(() => {
    now = day(3, 7)
    fx = createRunnerFixture({ now: () => now })
  })
  afterEach(async () => fx.cleanup())

  for (const schedule of [daily, periodic, undefined]) {
    it.each(['once', 'daily', 'three', 'without-alarm'] as const)(
      'restores ' + (schedule?.mode ?? 'step') + ' after %s and starts with the first step on the next round', async variant => {
        const d = schedule === periodic ? 5 : 3
        const following = schedule === periodic ? 7 : 4
        const subgoals = [first, variant === 'daily' ? { ...second, remindCycle: 'daily' as const } : second,
          ...(variant === 'three' ? [third] : variant === 'without-alarm' ? [{ ...third, reminderTime: undefined }] : [])]
        const { service, get, launches } = fx
        const { id } = service.createTask({ ...base, subgoals, schedule })
        expect((await tick(day(d))).firedSchedules).toEqual([id])
        const original = get(id).schedule
        for (const [i, step] of subgoals.entries()) {
          expect(resolveTaskCta(get(id))).toMatchObject({ action: 'complete_human_baton', disabled: false })
          if (i && step.reminderTime) {
            expect(get(id).schedule).toMatchObject({
              reminderStepId: step.id, deferredReminder: original, nextRunAt: day(d, 9 + i),
            })
            expect((await tick(day(d, 9 + i))).firedSchedules).toEqual([id])
            expect(resolveTaskCta(get(id)).action).toBe('complete_human_baton')
          }
          await service.updateSubgoalAndHandoff(id, step.id, { status: 'done' })
        }
        expect(get(id).schedule).toEqual(original)
        expect(resolveTaskCta(get(id)).action).toBe('accept_round')
        const resumed = service.completeScheduleCycle(id, {}, 'ui', get(id).scheduleReceipt)
        expect(resumed.schedule).toMatchObject({ reminderStepId: 'a', nextRunAt: day(following), runCount: 1 })
        expect((await tick(day(following))).firedSchedules).toEqual([id])
        expect(get(id).schedule?.runCount).toBe(2)
        expect(launches).toEqual([])
      },
    )
  }

  async function advance() {
    const { service, get } = fx
    const { id } = service.createTask({ ...base, subgoals: [first, second], schedule: daily })
    await tick(day(3))
    const original = get(id).schedule
    service.updateSubgoal(id, first.id, { status: 'done' })
    return { id, original, current: get(id) }
  }

  it.each(['edit', 'pause', 'delete', 'withdraw', 'undo', 'restart'] as const)(
    'keeps the parent schedule across %s', async action => {
      const { id, original } = await advance()
      const { service, get, db, paths, bridge } = fx
      const edit = action === 'edit'
      if (edit) service.setTaskSchedule(id, { mode: 'once', at: day(3, 11), action: 'remind' })
      if (action === 'pause') service.setTaskSchedule(id, { enabled: false })
      if (action === 'withdraw') {
        service.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
        expect(get(id).schedule?.enabled).toBe(false)
        service.transitionPhase(id, 'todo', { subPhase: 'ready' })
      }
      if (action === 'delete') service.deleteSubgoal(id, second.id)
      else if (action === 'undo') service.updateSubgoal(id, first.id, { status: 'open' })
      else {
        expect((await tick(day(3, edit ? 11 : 10))).firedSchedules).toEqual(action === 'pause' ? [] : [id])
        const host = action === 'restart' ? new BoardService(db, paths, { now: () => now, agentBridge: bridge }) : service
        host.updateSubgoal(id, second.id, { status: 'done' })
      }
      expect(get(id).schedule).toEqual(original)
    },
  )

  it.each(['discard', 'clear', 'delete-owner', 'remove-time', 'close'] as const)(
    'never reactivates a removed series after %s', async action => {
      const { id, current } = await advance()
      const { service, get } = fx
      if (action === 'close') service.transitionPhase(id, 'closed', { subPhase: 'done', force: true })
      else if (action === 'clear') service.setTaskSchedule(id, null)
      else if (action === 'delete-owner') service.deleteSubgoal(id, first.id)
      else if (action === 'remove-time') service.updateSubgoal(id, first.id, { reminderTime: null })
      else {
        service.setTaskSchedule(id, { discardDeferredReminder: true }, 'ui', current.scheduleReceipt)
        expect(() => service.setTaskSchedule(id, { discardDeferredReminder: true }, 'ui', current.scheduleReceipt)).toThrow(/schedule-changed/)
      }
      expect(get(id).schedule?.deferredReminder).toBeUndefined()
      const keepCurrent = action !== 'clear' && action !== 'close'
      expect((await tick(day(3, 10))).firedSchedules).toEqual(keepCurrent ? [id] : [])
      if (keepCurrent) service.updateSubgoal(id, second.id, { status: 'done' })
      if (action === 'clear' || action === 'discard') {
        expect(get(id).subgoals.find(s => s.id === first.id)?.reminderTime).toBeUndefined()
      }
      expect((await tick(day(4))).firedSchedules).toEqual([])
      expect(get(id).schedule?.enabled).not.toBe(true)
    },
  )

  it('allows changing the first clock without stealing the pending alarm or losing the interval', async () => {
    const { service, get } = fx
    const { id } = service.createTask({ ...base, schedule: periodic, subgoals: [first, second] })
    await tick(day(5))
    service.updateSubgoal(id, first.id, { status: 'done' })
    service.updateSubgoal(id, first.id, { reminderTime: '07:00' })
    expect(get(id).schedule).toMatchObject({ reminderStepId: second.id, nextRunAt: day(5, 10) })
    await tick(day(5, 10))
    service.updateSubgoal(id, second.id, { status: 'done' })
    expect(service.completeScheduleCycle(id).schedule).toMatchObject({
      mode: 'after_completion', intervalDays: 2, atHour: 7, nextRunAt: day(7, 7), runCount: 1, maxRuns: 4,
    })
  })

  it('does not revive a held timer when removing the active appointment from a withdrawn draft', async () => {
    const { id } = await advance()
    const { service, get } = fx
    service.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
    service.deleteSubgoal(id, second.id)
    expect(get(id).schedule?.enabled).not.toBe(true)
    expect((await tick(day(4))).firedSchedules).toEqual([])
    expect(get(id).subPhase).toBe('draft')
  })

  it('allows skipping an optional step without spending or deleting the original series', async () => {
    const { service, get } = fx
    const { id } = service.createTask({ ...base, schedule: daily, subgoals: [{ ...first, required: false }, second] })
    await tick(day(3))
    const original = get(id).schedule
    service.updateSubgoal(id, first.id, { status: 'skipped' })
    expect(get(id).schedule?.reminderStepId).toBe(second.id)
    service.updateSubgoal(id, second.id, { status: 'done' })
    expect(get(id).schedule).toEqual(original)
  })

  it('does not let another repeating appointment renew an exhausted parent', async () => {
    const { service, get } = fx
    const { id } = service.createTask({ ...base, schedule: { ...daily, maxRuns: 1 }, subgoals: [first, third] })
    await tick(day(3))
    expect(resolveTaskCta(get(id)).action).toBe('complete_human_baton')
    service.updateSubgoal(id, first.id, { status: 'done' })
    await tick(day(3, 11))
    expect(resolveTaskCta(get(id)).action).toBe('complete_human_baton')
    service.updateSubgoal(id, third.id, { status: 'done' })
    expect(get(id).schedule).toMatchObject({ enabled: false, endedReason: 'limit', runCount: 1, maxRuns: 1 })
    expect(resolveTaskCta(get(id)).action).toBe('complete_human')
    expect((await tick(day(4, 11))).firedSchedules).toEqual([])
  })
})
