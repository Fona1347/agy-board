import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Ownership of one-time, scheduled and step reminders', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let service: BoardService
  const local = (day: number, hour: number, minute = 0) => new Date(2032, 11, day, hour, minute).getTime()
  const due = local(16, 0, 5)
  const later = local(16, 8, 30)
  let now: number
  const reminder = { enabled: true, mode: 'once', at: due, action: 'remind' } as const
  const step = { id: 'confirm', title: 'Check records', assignee: 'human' as const }
  const make = (reminderAt?: number) => service.createTask({ title: 'Check records', workspaceId: 'fixture',
    taskKind: 'human', reminderAt, subgoals: [step] }).id
  const get = (id: string) => service.getTask(id)!
  const tick = (at: number) => service.runSchedulerTick(now = at)
  beforeEach(() => {
    fx = createRunnerFixture()
    now = local(15, 21)
    service = new BoardService(fx.db, fx.paths, { agentBridge: fx.bridge, now: () => now })
  })
  afterEach(async () => fx.cleanup())

  it.each(['clear', 'disable', 'dispatch', 'move'])('does not keep a second alarm after %s', async (action) => {
    const id = make()
    const scheduled = service.setTaskSchedule(id, reminder)
    expect(scheduled.subgoals[0].reminderTime).toBe('00:05')
    if (action === 'clear') service.setTaskSchedule(id, null)
    if (action === 'disable') service.setTaskSchedule(id, { enabled: false })
    if (action === 'dispatch') service.setTaskSchedule(id, { ...reminder, at: later, action: 'dispatch' })
    if (action === 'move') service.setTaskSchedule(id, { ...reminder, at: later })
    expect(get(id).subgoals[0].reminderTime).toBe(action === 'move' ? '08:30' : undefined)
    expect(get(id).reminderAt).not.toBe(due)
    expect(await tick(due)).toEqual({ firedReminders: [], firedSchedules: [] })
    expect(get(id).subPhase).toBe('ready')
    if (action === 'move') expect(await tick(later)).toEqual({ firedReminders: [], firedSchedules: [id] })
    expect(fx.launches).toEqual([])
  })

  it.each(['before', 'after'])('keeps an independent reminder created %s the recurring rule', async (when) => {
    const id = make(when === 'before' ? later : undefined)
    service.setTaskSchedule(id, { enabled: true, action: 'remind', mode: 'cron', cron: '5 0 * * *' })
    if (when === 'after') service.setTaskReminder(id, later)
    expect(get(id).subgoals[0].reminderTime).toBe('00:05')
    expect(get(id).reminderAt).toBe(later)
    expect(await tick(due)).toEqual({ firedReminders: [], firedSchedules: [id] })
    expect(service.setTaskSchedule(id, null).reminderAt).toBe(later)
    expect(await tick(later)).toEqual({ firedReminders: [id], firedSchedules: [] })
    expect(await tick(later + 100)).toEqual({ firedReminders: [], firedSchedules: [] })
  })

  it('preserves two explicit reminders even at the same time and delivers one notification', async () => {
    service.updateNotifications({ enabled: true })
    const id = make(due)
    service.setTaskSchedule(id, reminder)
    expect(await tick(due)).toEqual({ firedReminders: [id], firedSchedules: [id] })
    expect(service.claimDesktopNotifications()?.messages.map((m) => m.taskId)).toEqual([id])
    expect(service.claimDesktopNotifications()).toBeUndefined()
  })

  it('keeps the step appointment visible without cloning it into a one-off when other fields are edited', async () => {
    const id = make()
    const scheduled = service.updateSubgoal(id, step.id, { reminderTime: '00:05', remindCycle: 'daily' })
    expect(scheduled.reminderAt).toBe(due)
    service.updateTask(id, { title: 'Check invoices', userNotes: 'Compare all totals' })
    expect(await tick(due)).toEqual({ firedReminders: [], firedSchedules: [id] })
    expect(get(id).reminderAt).toBe(local(17, 0, 5))
    expect(fx.db.db.prepare('SELECT reminder_at FROM tasks WHERE id=?').get(id)?.reminder_at).toBeNull()
    service.setTaskReminder(id, later)
    service.setTaskReminder(id, null)
    expect(get(id).subgoals[0].reminderTime).toBe('00:05')
    expect(await tick(local(17, 0, 5))).toEqual({ firedReminders: [], firedSchedules: [id] })
  })

  it.each(['human_turn', 'review', 'needs_input', 'blocked', 'permission_pending'] as const)(
    'delivers the reminder while keeping %s and its reason', async (subPhase) => {
      service.updateNotifications({ enabled: true, attention: false, handoff: false, review: false })
      const { id } = service.createTask({ title: 'Awaiting a decision', workspaceId: 'fixture',
        phase: 'needs_you', subPhase })
      service.updateTask(id, { blockedReason: 'Keep this request' })
      service.setTaskSchedule(id, reminder)
      expect(await tick(due)).toEqual({ firedReminders: [], firedSchedules: [id] })
      expect(get(id)).toMatchObject({ phase: 'needs_you', subPhase, blockedReason: 'Keep this request', executions: [] })
      expect(service.claimDesktopNotifications()?.messages.map((m) => m.taskId)).toEqual([id])
      expect(fx.launches).toEqual([])
    })

  it.each(['tick', 'now', 'catch-up'])('keeps the ongoing execution when a reminder fires via %s', async (mode) => {
    const { id } = service.createTask({ title: 'Working', workspaceId: 'fixture' })
    await service.dispatchTask(id)
    const running = get(id)
    service.setTaskSchedule(id, reminder)
    if (mode === 'now') await service.runScheduleNow(id)
    if (mode === 'tick') expect((await tick(due)).firedSchedules).toEqual([id])
    if (mode === 'catch-up') {
      await tick(later)
      await service.handleMissedSchedule(id, 'run')
    }
    expect(get(id)).toMatchObject({ phase: 'active', subPhase: running.subPhase, executions: running.executions,
      schedule: { lastTriggeredAt: now, runCount: 1 } })
    expect(fx.launches).toHaveLength(1)
  })

  it('never re-arms a delivered one-off when editing the schedule', async () => {
    const id = make(due)
    expect(await tick(due)).toEqual({ firedReminders: [id], firedSchedules: [] })
    service.setTaskSchedule(id, { ...reminder, at: later })
    expect(get(id)).toMatchObject({ reminderAt: due, remindedAt: due })
    expect(await tick(due + 1)).toEqual({ firedReminders: [], firedSchedules: [] })
    expect(await tick(later)).toEqual({ firedReminders: [], firedSchedules: [id] })
  })

  it.each(['skip', 'prompt', 'catch_up_once'] as const)('obeys the schedule misfire policy %s after sleep', async (misfirePolicy) => {
    const id = make()
    service.setTaskSchedule(id, { ...reminder, misfirePolicy })
    expect(await tick(local(16, 7))).toEqual({ firedReminders: [], firedSchedules: misfirePolicy === 'catch_up_once' ? [id] : [] })
    expect(get(id).subPhase).toBe(misfirePolicy === 'catch_up_once' ? 'reminder_due' : 'ready')
    expect(await tick(local(16, 7, 1))).toEqual({ firedReminders: [], firedSchedules: [] })
  })

  it.each(['complete', 'delete', 'reassign', 'clear'])('retires the one-shot appointment on %s without losing an unrelated alarm', async (change) => {
    const id = make(later)
    service.updateSubgoal(id, step.id, { reminderTime: '00:05' })
    if (change === 'complete') service.updateSubgoal(id, step.id, { status: 'done' })
    if (change === 'delete') service.deleteSubgoal(id, step.id)
    if (change === 'reassign') service.updateSubgoal(id, step.id, { assignee: 'agent' })
    if (change === 'clear') service.updateSubgoal(id, step.id, { reminderTime: null })
    expect(get(id).schedule?.enabled).not.toBe(true)
    expect(get(id).reminderAt).toBe(later)
    expect(await tick(due)).toEqual({ firedReminders: [], firedSchedules: [] })
    expect(await tick(later)).toEqual({ firedReminders: [id], firedSchedules: [] })
  })

  it('does not disable a dispatch rule when clearing an unrelated step reminder', () => {
    const task = service.createTask({ title: 'Process invoices', workspaceId: 'fixture', taskKind: 'relay',
      subgoals: [{ id: 'worker', title: 'Collect totals', assignee: 'agent' }, step] })
    const armed = service.setTaskSchedule(task.id, { ...reminder, action: 'dispatch' })
    service.updateSubgoal(task.id, step.id, { reminderTime: null })
    expect(get(task.id).schedule).toEqual(armed.schedule)
  })
})
