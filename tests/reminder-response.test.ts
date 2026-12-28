import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildBoardApiRoutes, formatApiError } from '../src/entry/router.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import type { TaskRecord } from '../src/core/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Responding to the displayed reminder', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let service: BoardService
  let peer: BoardService
  let peerDb: BoardDatabase
  const hour = 3_600_000
  const start = new Date(2031, 10, 15, 9, 0).getTime()
  let now: number
  const rule = { action: 'remind', enabled: true, mode: 'once', at: start + hour } as const
  const get = (id: string) => service.getTask(id)!
  const respond = (task: TaskRecord, action: string) => buildBoardApiRoutes(service)
    .find((route) => route.path === '/api/tasks/reminder/respond')!.handler({
      taskId: task.id, receipt: task.reminderReceipt, action,
    })
  const tick = (at: number) => service.runSchedulerTick(now = at)
  beforeEach(() => {
    now = start
    fx = createRunnerFixture()
    peerDb = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    service = new BoardService(fx.db, fx.paths, { agentBridge: fx.bridge, now: () => now })
    peer = new BoardService(peerDb, fx.paths, { agentBridge: fx.bridge, now: () => now })
    service.updateNotifications({ enabled: true })
  })
  afterEach(async () => { peerDb.close(); await fx.cleanup() })

  it.each(['draft', 'backlog', 'review', 'pause', 'replace', 'archive', 'dismiss', 'same-time'])(
    'rejects stale actions after %s in a second window without changing the current decision', async (change) => {
      const { id } = service.createTask({ title: 'Review totals', workspaceId: 'fixture', schedule: rule })
      await tick(rule.at)
      const displayed = get(id)
      expect(displayed.subPhase).toBe('reminder_due')
      expect(displayed.reminderReceipt).toBeTruthy()
      if (change === 'draft' || change === 'backlog') peer.transitionPhase(id, 'todo', { subPhase: change })
      if (change === 'review') peer.transitionPhase(id, 'needs_you', { subPhase: 'review' })
      if (change === 'pause') peer.transitionPhase(id, 'on_hold')
      if (change === 'archive') peer.archiveTask(id)
      if (change === 'replace') peer.setTaskSchedule(id, { ...rule, at: now + hour })
      if (change === 'dismiss') peer.respondToReminder(id, displayed.reminderReceipt, 'ack')
      if (change === 'same-time') await peer.runScheduleNow(id)
      const before = get(id)
      const rev = service.db.getRevision()
      for (const action of ['ack', 'snooze']) {
        expect(() => respond(displayed, action)).toThrow(/reminder-changed/)
        try { respond(displayed, action) } catch (error) { expect(formatApiError(error).status).toBe(409) }
      }
      expect(get(id)).toEqual(before)
      expect(service.db.getRevision()).toBe(rev)
      if (change === 'draft' || change === 'backlog') expect(before.approvedAt).toBeUndefined()
      expect(fx.launches).toEqual([])
    })

  it('requires a current receipt and a known action', async () => {
    const task = service.createTask({ title: 'Review data', reminderAt: start + hour })
    expect(() => respond(task, 'ack')).toThrow(/reminder-changed/)
    await tick(rule.at)
    expect(() => respond({ ...get(task.id), reminderReceipt: undefined }, 'ack')).toThrow(/reminder-changed/)
    expect(() => respond(get(task.id), 'accept')).toThrow(/invalid-reminder/)
    expect(get(task.id).subPhase).toBe('reminder_due')
  })

  it.each(['ordinary', 'manual', 'scheduled', 'combined'])('acknowledges the %s alert in a single edit', async (kind) => {
    const { id } = service.createTask({ title: 'Call the lab',
      ...(kind === 'manual' ? { phase: 'needs_you', subPhase: 'reminder_due' } : {}),
      ...(kind === 'ordinary' || kind === 'combined' ? { reminderAt: rule.at } : {}),
      ...(kind === 'scheduled' || kind === 'combined' ? { schedule: rule } : {}),
    })
    await tick(rule.at)
    const rev = service.db.getRevision()
    expect(respond(get(id), 'ack')).toMatchObject({ ok: true, task: { phase: 'todo', subPhase: 'ready' } })
    expect(service.db.getRevision()).toBe(rev + 1)
    expect(get(id).reminderAt).toBeUndefined()
    expect(get(id).blockedReason).toBeUndefined()
    expect(service.claimDesktopNotifications()).toBeUndefined()
    expect(await tick(now + 1)).toEqual({ firedReminders: [], firedSchedules: [] })
    expect(fx.launches).toEqual([])
  })

  it.each(['draft', 'human_turn', 'review'] as const)('does not change %s when acknowledged before the next tick', (subPhase) => {
    const task = service.createTask({ title: 'Preserve work',
      phase: subPhase === 'draft' ? 'todo' : 'needs_you', subPhase, reminderAt: start - 1 })
    respond(task, 'ack')
    expect(get(task.id).subPhase).toBe(subPhase)
    expect(get(task.id).approvedAt).toBe(task.approvedAt)
    expect(get(task.id).reminderAt).toBeUndefined()
  })

  it('keeps a later, independent alarm after acknowledgement', async () => {
    const at = rule.at + hour
    const { id } = service.createTask({ title: 'Two alerts', schedule: rule, reminderAt: at })
    await tick(rule.at)
    respond(get(id), 'ack')
    expect(get(id)).toMatchObject({ reminderAt: at, subPhase: 'ready' })
    expect(await tick(at)).toEqual({ firedReminders: [id], firedSchedules: [] })
  })

  it('snoozes an ordinary alert for exactly four hours and preserves an unrelated missed schedule', async () => {
    const { id } = service.createTask({ title: 'Independent alerts', reminderAt: rule.at + hour, schedule: rule })
    await tick(rule.at + hour)
    const before = get(id)
    expect(before.schedule?.missedSlotAt).toBe(rule.at)
    respond(before, 'snooze')
    const later = now + 4 * hour
    expect(get(id)).toMatchObject({ subPhase: 'ready', reminderAt: later, schedule: before.schedule })
    expect(await tick(later - 1)).toEqual({ firedReminders: [], firedSchedules: [] })
    expect(await tick(later)).toEqual({ firedReminders: [id], firedSchedules: [] })
    expect(get(id).schedule).toEqual(before.schedule)
  })

  it.each(['once', 'daily'])('defers a %s slot independently of both its next round and another alarm', async (kind) => {
    const later = rule.at + 6 * hour
    const { id } = service.createTask({ title: 'Two clocks', reminderAt: later, schedule: kind === 'once'
      ? rule : { enabled: true, action: 'remind', mode: 'cron', cron: '0 10 * * *' } })
    await tick(rule.at)
    const current = get(id)
    respond(current, 'snooze')
    const at = rule.at + 4 * hour
    expect(get(id)).toMatchObject({ subPhase: 'ready', reminderAt: later, schedule: { snoozedReminderAt: at, runCount: 1 } })
    expect(get(id).schedule?.nextRunAt).toBe(current.schedule?.nextRunAt)
    expect(await tick(at - 1)).toEqual({ firedReminders: [], firedSchedules: [] })
    expect(service.claimDesktopNotifications()).toBeUndefined()
    expect(await tick(at)).toEqual({ firedReminders: [], firedSchedules: [id] })
    expect(await peer.runSchedulerTick(at)).toEqual({ firedReminders: [], firedSchedules: [] })
    expect(get(id).schedule?.snoozedReminderAt).toBeUndefined()
    expect(get(id).schedule?.runCount).toBe(1)
    expect(service.claimDesktopNotifications()?.messages.map((message) => message.taskId)).toEqual([id])
    respond(get(id), 'ack')
    expect(await tick(later)).toEqual({ firedReminders: [id], firedSchedules: [] })
    expect(fx.launches).toEqual([])
  })

  it('rejects an old clear button after a second window moves a standalone alarm', () => {
    const { id } = service.createTask({ title: 'Meeting', reminderAt: rule.at })
    const clear = buildBoardApiRoutes(service).find((r) => r.path === '/api/tasks/reminder')!.handler
    const before = { taskId: id, reminderAt: null, expectedAt: rule.at }
    peer.setTaskReminder(id, rule.at + hour)
    expect(() => clear(before)).toThrow(/reminder-changed/)
    expect(() => clear({ ...before, expectedAt: 'invalid' })).toThrow(/invalid-reminder/)
    expect(get(id).reminderAt).toBe(rule.at + hour)
    clear({ ...before, expectedAt: rule.at + hour })
    expect(get(id).reminderAt).toBeUndefined()
  })

  it('coalesces a deferred alert which coincides with the next regular slot', async () => {
    const { id } = service.createTask({ title: 'Two occurrences',
      schedule: { action: 'remind', enabled: true, mode: 'cron', cron: '0 10,14 * * *' } })
    await tick(rule.at)
    respond(get(id), 'snooze')
    expect(await tick(rule.at + 4 * hour)).toEqual({ firedSchedules: [id], firedReminders: [] })
    expect(get(id).schedule).toMatchObject({ runCount: 2, nextRunAt: rule.at + 24 * hour })
    expect(get(id).schedule?.snoozedReminderAt).toBeUndefined()
    expect(service.claimDesktopNotifications()?.messages.map((m) => m.taskId)).toEqual([id])
    expect(peer.claimDesktopNotifications()).toBeUndefined()
    expect(fx.db.db.prepare(`SELECT COUNT(*) AS n FROM task_events
      WHERE task_id=? AND kind='schedule_reminder_due' AND created_at=?`).get(id, now)?.n).toBe(1)
  })

  it('cancels only the delayed occurrence on completion of a repeating appointment', async () => {
    const { id } = service.createTask({ title: 'Recurring appointment', taskKind: 'human',
      subgoals: [{ id: 'a', title: 'Review', assignee: 'human', reminderTime: '10:00', remindCycle: 'daily' }] })
    await tick(rule.at)
    respond(get(id), 'snooze')
    peer.updateSubgoal(id, 'a', { status: 'done' })
    expect(get(id).schedule).toMatchObject({ enabled: true, nextRunAt: rule.at + 24 * hour })
    expect(get(id).schedule?.snoozedReminderAt).toBeUndefined()
    expect(await tick(rule.at + 4 * hour)).toEqual({ firedSchedules: [], firedReminders: [] })
  })

  it.each(['cancel', 'clear', 'close', 'move', 'complete'])('retires a snoozed appointment on %s', async (operation) => {
    const { id } = service.createTask({ title: 'Appointment', taskKind: 'human',
      subgoals: [{ id: 'a', title: 'Appointment', assignee: 'human', reminderTime: '10:00' }] })
    await tick(rule.at)
    respond(get(id), 'snooze')
    expect(get(id).schedule?.snoozedReminderAt).toBe(rule.at + 4 * hour)
    if (operation === 'clear') peer.setTaskSchedule(id, null)
    if (operation === 'cancel') respond(get(id), 'cancel-snooze')
    if (operation === 'close') peer.transitionPhase(id, 'closed', { subPhase: 'cancelled', force: true })
    if (operation === 'complete') peer.updateSubgoal(id, 'a', { status: 'done' })
    if (operation === 'move') peer.updateSubgoal(id, 'a', { reminderTime: '17:00' })
    expect(get(id).schedule?.snoozedReminderAt).toBeUndefined()
    expect(await tick(rule.at + 4 * hour)).toEqual({ firedReminders: [], firedSchedules: [] })
  })
})
