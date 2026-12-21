import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_NOTIFICATIONS, inQuietHours } from '../src/core/notifications.ts'
import { BoardDatabase, BoardScheduler, BoardService } from '../src/host/index.ts'
import { desktopCommand, type DesktopMessage, type DesktopNotifier } from '../src/host/desktop-notifier.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Desktop notification preferences and scheduler ownership', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let service: BoardService
  let now: number
  let messages: DesktopMessage[]
  const hour = 3_600_000
  const local = (h: number, m = 0) => new Date(2031, 3, 16, h, m, 0, 0).getTime()
  const createService = (db: BoardDatabase) => new BoardService(db, fx.paths, { agentBridge: fx.bridge, now: () => now })
  const record: DesktopNotifier = async (message) => { messages.push(message) }
  const scheduler = (target = service, notify = record) => new BoardScheduler(target, 15_000, { now: () => now, notify })
  beforeEach(() => {
    fx = createRunnerFixture()
    now = local(12)
    service = createService(fx.db)
    messages = []
  })
  afterEach(async () => { await fx.cleanup() })

  it('defaults to off, validates partial writes and shares preferences across database connections', async () => {
    const routes = buildBoardApiRoutes(service)
    const update = routes.find((r) => r.path === '/api/notifications/update')!.handler
    const read = routes.find((r) => r.path === '/api/notifications')!.handler
    expect(read({})).toMatchObject({ notifications: { preferences: { enabled: false, leadHours: 24, showTitle: false } } })
    service.createTask({ title: 'Review', phase: 'needs_you', subPhase: 'review' })
    const owner = scheduler()
    await owner.tick()
    expect(messages).toEqual([])
    const revision = fx.db.getRevision()
    for (const invalid of [{ enabled: 'false' }, { quietStart: '24:00' }, { leadHours: 0 }, { leadHours: 1.5 },
      { leadHours: 721 }, { other: true }, { locale: 'other' }, { enabled: true, quietEnd: '' }]) {
      expect(() => update(invalid)).toThrow(/invalid-notifications/)
    }
    expect(fx.db.getRevision()).toBe(revision)
    update({ enabled: true, leadHours: 4, locale: 'en' })
    update({ upstream: true, quietStart: '19:00' })
    const db = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    try {
      expect(createService(db).getSnapshot().notifications?.preferences).toMatchObject({
        enabled: true, upstream: true, leadHours: 4, quietStart: '19:00', locale: 'en',
      })
    } finally { db.close() }
    await owner.tick()
    expect(messages[0].title).toContain('Ready for review')
    expect(messages[0].body).not.toContain('Review')
    owner.stop()
  })

  it('claims a reminder once across two windows, including a simultaneous schedule and owner handover', async () => {
    service.updateNotifications({ enabled: true, showTitle: true })
    const at = now + 60_000
    const task = service.createTask({ title: 'Handover', reminderAt: at,
      schedule: { mode: 'once', action: 'remind', at, enabled: true } })
    const db = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    const secondService = createService(db)
    const first = scheduler()
    const second = scheduler(secondService)
    try {
      first.start(12345)
      second.start(12346)
      await first.tick()
      expect(messages).toHaveLength(0)
      now = at
      const [tick, skipped] = await Promise.all([first.tick(), second.tick()])
      expect(skipped).toEqual({ firedReminders: [], firedSchedules: [] })
      expect(tick.firedReminders).toContain(task.id)
      expect(tick.firedSchedules).toContain(task.id)
      expect(messages).toMatchObject([{ taskId: task.id, port: 12345, body: 'Handover' }])
      expect(fx.launches).toEqual([])
      first.stop()
      await second.tick()
      expect(messages).toHaveLength(1)
      expect(secondService.claimDesktopNotifications()).toBeUndefined()
      secondService.setTaskReminder(task.id, now + 60_000)
      now += 60_000
      await second.tick()
      expect(messages).toHaveLength(2)
      expect(messages[1].port).toBe(12346)
    } finally { first.stop(); second.stop(); db.close() }
  })

  it('keeps the live owner during a long asynchronous input scan without starting a second tick', async () => {
    const first = scheduler()
    const second = scheduler()
    let scans = 0
    let release!: () => void
    const waitForRead = new Promise<void>((resolve) => { release = resolve })
    service.runSchedulerTick = async () => {
      scans++
      await waitForRead
      return { firedReminders: [], firedSchedules: [] }
    }
    first.start()
    const pending = first.tick()
    try {
      for (let i = 0; i < 4; i++) {
        now += 15_000
        await first.tick()
        expect(second.owner.tryAcquireOrRenew()).toBe(false)
      }
      expect(scans).toBe(1)
      first.stop()
      expect(second.owner.tryAcquireOrRenew()).toBe(true)
      await first.tick()
      expect(second.owner.isOwner()).toBe(true)
    } finally {
      release()
      await pending
      first.stop()
      second.stop()
    }
  })

  it('rechecks ownership after a slow tick, and never replays a reserved attempt under a new leader', async () => {
    service.updateNotifications({ enabled: true })
    service.createTask({ title: 'Wait for input', phase: 'needs_you', subPhase: 'needs_input' })
    const first = scheduler()
    const second = scheduler()
    const tick = service.runSchedulerTick.bind(service)
    service.runSchedulerTick = async () => {
      now += 46_000
      expect(second.owner.tryAcquireOrRenew()).toBe(true)
      return tick(now)
    }
    await first.tick()
    expect(messages).toEqual([])
    service.runSchedulerTick = tick
    const reserved = service.claimDesktopNotifications()
    expect(reserved?.messages).toHaveLength(1)
    second.stop()
    await first.tick()
    expect(messages).toHaveLength(0)
    first.stop()
  })

  it('uses local half-open quiet intervals, defers still-relevant work and drops expired warnings', async () => {
    const options = { ...DEFAULT_NOTIFICATIONS, quietEnabled: true }
    expect([local(21, 59), local(22), local(23, 59), local(0), local(7, 59), local(8)].map((t) => inQuietHours(options, t)))
      .toEqual([false, true, true, true, true, false])
    expect(inQuietHours({ ...options, quietStart: '12:00', quietEnd: '13:00' }, local(12, 30))).toBe(true)
    expect(inQuietHours({ ...options, quietStart: '08:00' }, local(18))).toBe(true)
    now = local(7)
    service.updateNotifications({ enabled: true, quietEnabled: true })
    service.createTask({ title: 'Expired', dueAt: local(7, 30) })
    const task = service.createTask({ title: 'Remind', reminderAt: local(7, 10) })
    const owner = scheduler()
    now = local(7, 10)
    expect((await owner.tick()).firedReminders).toEqual([task.id])
    expect(messages).toHaveLength(0)
    now = local(8)
    await owner.tick()
    await owner.tick()
    expect(messages.map((m) => m.taskId)).toEqual([task.id])
    owner.stop()
  })

  it('suppresses a reminder cleared during quiet hours even if the visible phase was retained', async () => {
    now = local(6)
    service.updateNotifications({ enabled: true, quietEnabled: true })
    const task = service.createTask({ title: 'Cancel before 8', reminderAt: local(6, 1) })
    const owner = scheduler()
    now = local(6, 1)
    expect((await owner.tick()).firedReminders).toContain(task.id)
    service.setTaskReminder(task.id, null)
    expect(service.getTask(task.id)?.remindedAt).toBeUndefined()
    now = local(8)
    await owner.tick()
    expect(messages).toEqual([])
    owner.stop()
  })

  it.each(['clear', 'disable', 'reschedule', 'switch', 'archive', 'pause', 'dismiss',
    'daily-clear', 'daily-disable', 'one-off-pause', 'one-off-edit', 'one-off-clear', 'one-off-dismiss', 'edit-step', 'delete-step',
    'complete-step', 'clear-step'])('does not replay or keep a cancelled reminder after quiet hours: %s', async (change) => {
    now = local(6)
    service.updateNotifications({ enabled: true, quietEnabled: true, attention: false, review: false, handoff: false })
    const at = local(6, 1)
    const later = local(9)
    const oneOff = change.startsWith('one-off-')
    const step = change.endsWith('-step')
    const { id } = service.createTask({ title: 'Appointment',
      ...(oneOff ? { reminderAt: at } : {}),
      ...(step ? { taskKind: 'human', subgoals: [{ id: 'a', title: 'Appointment', assignee: 'human', reminderTime: '06:01' }] } : {}),
    })
    if (!oneOff && !step) service.setTaskSchedule(id, change.startsWith('daily')
      ? { enabled: true, mode: 'cron', action: 'remind', cron: '1 6 * * *' }
      : { enabled: true, mode: 'once', action: 'remind', at })
    const owner = scheduler()
    const peerDb = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    const peer = createService(peerDb)
    const successor = scheduler(peer)
    try {
      now = at
      await owner.tick()
      expect(peer.getTask(id)?.subPhase).toBe('reminder_due')
      now = local(7, 40)
      if (change.endsWith('pause')) peer.transitionPhase(id, 'on_hold')
      if (change.endsWith('dismiss')) peer.transitionPhase(id, 'todo', { subPhase: 'ready' })
      if (change === 'archive') peer.archiveTask(id)
      if (change.endsWith('disable')) peer.setTaskSchedule(id, { enabled: false })
      if (change === 'clear' || change === 'daily-clear') peer.setTaskSchedule(id, null)
      if (change === 'one-off-clear') peer.setTaskReminder(id, null)
      if (change === 'one-off-edit') peer.updateTask(id, { reminderAt: later })
      if (change === 'reschedule' || change === 'switch') peer.setTaskSchedule(id,
        { enabled: true, mode: 'once', action: change === 'switch' ? 'dispatch' : 'remind', at: later })
      if (change === 'edit-step') peer.updateSubgoal(id, 'a', { reminderTime: '09:00' })
      if (change === 'delete-step') peer.deleteSubgoal(id, 'a')
      if (change === 'complete-step') peer.updateSubgoal(id, 'a', { status: 'done' })
      if (change === 'clear-step') peer.updateSubgoal(id, 'a', { reminderTime: null })
      owner.stop()
      now = local(8)
      await successor.tick()
      expect(messages).toEqual([])
      if (change !== 'archive') expect(peer.getTask(id)?.subPhase).not.toBe('reminder_due')
      if (['one-off-edit', 'edit-step', 'reschedule'].includes(change)) {
        now = later
        await successor.tick()
        await successor.tick()
        expect(messages.map((m) => m.taskId)).toEqual([id])
      }
    } finally { owner.stop(); successor.stop(); peerDb.close() }
  })

  it.each(['one-off', 'schedule'])('keeps the other source when the %s is cleared before or after delivery', async (source) => {
    now = local(6)
    service.updateNotifications({ enabled: true, quietEnabled: true })
    const at = local(6, 1)
    const ids = [0, 1].map((i) => service.createTask({ title: 'Joint ' + i, reminderAt: at,
      schedule: { enabled: true, mode: 'once', action: 'remind', at } }).id)
    const clear = (id: string) => source === 'one-off' ? service.setTaskReminder(id, null) : service.setTaskSchedule(id, null)
    const owner = scheduler()
    try {
      now = at
      await owner.tick()
      // Even edits with identical wall times have a definite order in the event log.
      expect(clear(ids[0]).subPhase).toBe('reminder_due')
      now = local(8)
      await owner.tick()
      expect(messages.map((m) => m.taskId).sort()).toEqual([...ids].sort())
      expect(clear(ids[1]).subPhase).toBe('reminder_due')
      await owner.tick()
      expect(messages).toHaveLength(2)
    } finally { owner.stop() }
  })

  it('keeps the old desktop reservation across an upgrade and re-alerts only for the next occurrence', async () => {
    service.updateNotifications({ enabled: true })
    const at = now + hour
    const { id } = service.createTask({ title: 'Already delivered', reminderAt: at,
      schedule: { mode: 'once', action: 'remind', at, enabled: true } })
    now = at
    await service.runSchedulerTick()
    expect(service.claimDesktopNotifications()?.messages).toHaveLength(1)
    const key = 'desktop_notifications_seen_v1'
    const ledger = JSON.parse(String(fx.db.db.prepare('SELECT value FROM board_meta WHERE key=?').get(key)!.value))
    ledger.seen = { ['reminder:' + id]: ledger.seen['scheduled:' + id] }
    fx.db.db.prepare('UPDATE board_meta SET value=? WHERE key=?').run(JSON.stringify(ledger), key)
    expect(service.claimDesktopNotifications()).toBeUndefined()
    service.setTaskSchedule(id, null)
    expect(service.claimDesktopNotifications()).toBeUndefined()
    service.setTaskReminder(id, now + hour)
    now += hour
    await service.runSchedulerTick()
    expect(service.claimDesktopNotifications()?.messages.map((m) => m.taskId)).toEqual([id])
    expect(service.claimDesktopNotifications()).toBeUndefined()
  })

  it('honors an explicit manual reminder state after an earlier alarm was dismissed', async () => {
    service.updateNotifications({ enabled: true })
    const at = now + hour
    const { id } = service.createTask({ title: 'Manual reminder', reminderAt: at })
    now = at
    await service.runSchedulerTick()
    expect(service.claimDesktopNotifications()?.messages).toHaveLength(1)
    service.transitionPhase(id, 'todo', { subPhase: 'ready' })
    service.transitionPhase(id, 'needs_you', { subPhase: 'reminder_due' })
    expect(service.claimDesktopNotifications()?.messages.map((m) => m.taskId)).toEqual([id])
    expect(service.claimDesktopNotifications()).toBeUndefined()
  })

  it('applies the lead threshold only to unstarted work and keys changes by the due date', async () => {
    service.updateNotifications({ enabled: true, leadHours: 2 })
    const tasks = (['draft', 'backlog', 'ready'] as const).map((subPhase) =>
      service.createTask({ title: subPhase, phase: 'todo', subPhase, dueAt: now + 2 * hour + 1 }))
    service.createTask({ title: 'Past', dueAt: now - hour })
    service.createTask({ title: 'Paused', phase: 'on_hold', subPhase: 'paused', dueAt: now + 1 })
    service.createTask({ title: 'Idea', subPhase: 'idea', dueAt: now + hour })
    const muted = service.createTask({ title: 'Muted', dueAt: now + hour })
    const snooze = service.createTask({ title: 'Snoozed', dueAt: now + hour })
    const archived = service.createTask({ title: 'Archived', dueAt: now + hour })
    service.setUserMarks(muted.id, { ignore: true })
    service.setUserMarks(snooze.id, { snoozeUntil: now + hour })
    service.archiveTask(archived.id)
    const owner = scheduler()
    await owner.tick()
    expect(messages).toHaveLength(0)
    now++
    await owner.tick()
    expect(messages.map((m) => m.taskId).sort()).toEqual(tasks.map((task) => task.id).sort())
    service.updateTask(tasks[0].id, { title: 'Revised', userNotes: 'Private note' })
    service.updateNotifications({ leadHours: 24 })
    await owner.tick()
    expect(messages).toHaveLength(3)
    service.updateTask(tasks[0].id, { dueAt: now + hour })
    await owner.tick()
    expect(messages).toHaveLength(4)
    owner.stop()
  })

  it('alerts only for enabled handoff, review, and input states, with a fresh notice upon re-entry', async () => {
    service.updateNotifications({ enabled: true, handoff: false, review: false })
    const task = service.createTask({ title: 'Another turn', phase: 'needs_you', subPhase: 'human_turn' })
    const owner = scheduler()
    await owner.tick()
    expect(messages).toHaveLength(0)
    service.updateNotifications({ handoff: true })
    await owner.tick()
    expect(messages).toHaveLength(1)
    for (const subPhase of ['review', 'blocked', 'needs_input', 'review', 'human_turn'] as const) {
      now++
      service.transitionPhase(task.id, 'needs_you', { subPhase })
      await owner.tick()
      await owner.tick()
    }
    expect(messages).toHaveLength(4)
    expect(service.getNotifications().recent).toEqual([{ taskId: task.id, kind: 'handoff', at: now }])
    expect(JSON.stringify(messages)).not.toContain(task.title)
    service.updateNotifications({ enabled: false })
    service.transitionPhase(task.id, 'needs_you', { subPhase: 'blocked' })
    await owner.tick()
    expect(messages).toHaveLength(4)
    owner.stop()
  })

  it('groups wake-up bursts, surfaces failed transport in the board and preserves quick focus', async () => {
    service.updateNotifications({ enabled: true })
    for (let i = 0; i < 6; i++) service.createTask({ title: 'Check ' + i, phase: 'needs_you', subPhase: 'review' })
    const first = scheduler(service, async (message) => {
      messages.push(message)
      throw new Error('missing notifier')
    })
    await first.tick()
    await first.tick()
    expect(messages).toHaveLength(1)
    const state = service.getNotifications()
    expect(state.unavailable).toBe(true)
    expect(state.recent).toHaveLength(6)
    const focus = buildBoardApiRoutes(service).find((r) => r.path === '/api/tasks/focus')!.handler
    expect(focus({ taskId: state.recent[0].taskId })).toMatchObject({ focus: { taskId: messages[0].taskId } })
    first.stop()
    const second = scheduler()
    now++
    service.createTask({ title: 'Recovered', phase: 'needs_you', subPhase: 'review' })
    await second.tick()
    expect(messages).toHaveLength(2)
    expect(service.getNotifications().unavailable).toBe(false)
    second.stop()
  })

  it('passes task text as data on all three desktops and builds a loopback-only Windows link', () => {
    const body = '标题 <a>& "\'$()'
    const message = { taskId: 'task & ?#', title: 'Agy Board', body, port: 12345 }
    const win = desktopCommand(message, 'win32')
    expect(win.args.join(' ')).not.toContain(body)
    expect(win.env).toMatchObject({ AGY_TOAST_BODY: body, AGY_TOAST_URL: 'http://127.0.0.1:12345/?taskId=task%20%26%20%3F%23' })
    expect(desktopCommand({ ...message, port: -1 }, 'win32').env?.AGY_TOAST_URL).toBe('')
    const mac = desktopCommand(message, 'darwin')
    expect(mac.args.at(-1)).toBe(body)
    expect(mac.args[1]).not.toContain(body)
    const linux = desktopCommand(message, 'linux')
    expect(linux.args.slice(-3, -1)).toEqual(['--', message.title])
    expect(linux.args.at(-1)).toContain('&lt;a&gt;&amp;')
    expect(() => desktopCommand(message, 'aix')).toThrow(/unavailable/)
  })
})
