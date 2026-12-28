import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveTaskCta } from '../src/client/cta.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

function barrier() {
  let release!: () => void
  const waiting = new Promise<void>((ok) => { release = ok })
  return { release, waiting }
}

describe('Changes while a due schedule waits for a worker', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let at: number
  beforeEach(() => {
    fx = createRunnerFixture()
    at = Date.now() + 10_000
  })
  afterEach(async () => fx.cleanup())

  const once = () => fx.service.createTask({
    title: 'Compare figures', workspaceId: 'fixture', schedule: { enabled: true, mode: 'once', at },
  }).id

  it.each(['clear', 'snooze', 'ignore', 'pause', 'reschedule', 'archive'] as const)(
    'respects %s before a queued schedule reaches the front', async (choice) => {
      const { service, get, bridge } = fx
      const ids = Array.from({ length: 4 }, once)
      const gate = barrier()
      const full = barrier()
      let calls = 0
      bridge.startConversation = async () => {
        const n = ++calls
        if (n === 3) full.release()
        await gate.waiting
        return { conversationId: 'worker-' + n, raw: {} }
      }
      const pending = service.runSchedulerTick(at + 10)
      await full.waiting
      const id = ids.find((key) => !get(key).executions.length)!
      try {
        if (choice === 'clear') service.setTaskSchedule(id, null)
        if (choice === 'snooze') service.setUserMarks(id, { snoozeUntil: at + 50_000 })
        if (choice === 'ignore') service.setUserMarks(id, { ignore: true })
        if (choice === 'pause') service.transitionPhase(id, 'on_hold')
        if (choice === 'archive') service.archiveTask(id)
        if (choice === 'reschedule') service.setTaskSchedule(id, { enabled: true, mode: 'once', at: at + 30_000 })
      } finally { gate.release() }
      const tick = await pending
      expect(tick.firedSchedules).not.toContain(id)
      expect(calls).toBe(3)
      const untouched = get(id)
      expect(untouched.executions).toHaveLength(0)
      if (choice === 'clear') expect(untouched.schedule).toBeUndefined()
      else {
        expect(untouched.schedule?.nextRunAt).toBe(choice === 'reschedule' ? at + 30_000 : at)
        expect(untouched.schedule?.runCount).toBe(0)
        expect(untouched.schedule?.consecutiveFailures ?? 0).toBe(0)
      }
      if (choice === 'reschedule') {
        expect((await service.runSchedulerTick(at + 20)).firedSchedules).toHaveLength(0)
        expect((await service.runSchedulerTick(at + 30_010)).firedSchedules).toEqual([id])
      }
    },
  )

  it.each(['clear', 'move'] as const)('does not undo a schedule %s if the host fails late', async (choice) => {
    const { service, get, bridge } = fx
    const id = once()
    const reply = barrier()
    const started = barrier()
    const original = bridge.startConversation
    bridge.startConversation = async () => {
      started.release()
      await reply.waiting
      throw new Error('Old launch failed')
    }
    const tick = service.runSchedulerTick(at + 10)
    await started.waiting
    const edited = service.setTaskSchedule(id, choice === 'clear' ? null : {
      enabled: true, mode: 'once', at: at + 30_000,
    })
    reply.release()
    expect((await tick).firedSchedules).toEqual([])
    expect(get(id).schedule).toEqual(edited.schedule)
    expect(get(id).executions[0].result).toBe('failed')
    bridge.startConversation = original
    if (choice === 'move') {
      expect((await service.runSchedulerTick(at + 30_010)).firedSchedules).toEqual([id])
      expect(get(id).schedule?.runCount).toBe(1)
    }
  })

  it.each(['clear', 'snooze'] as const)('rechecks the claimed rule after waiting for host admission (%s)', async (choice) => {
    const { service, get } = fx
    const id = once()
    const gate = barrier()
    for (let i = 0; i < 3; i++) service.admissionQueue.enqueue({
      groupId: 'busy', start: () => gate.waiting, abandon: () => {},
    })
    const tick = service.runSchedulerTick(at + 10)
    try {
      await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(1))
      if (choice === 'clear') service.setTaskSchedule(id, null)
      else service.setUserMarks(id, { snoozeUntil: at + 60_000 })
    } finally { gate.release() }
    expect((await tick).firedSchedules).toEqual([])
    expect(fx.launches).toHaveLength(0)
    expect(get(id).subPhase).toBe('ready')
    expect(get(id).executions.every((e) => e.result === 'cancelled')).toBe(true)
    if (choice === 'clear') expect(get(id).schedule).toBeUndefined()
    else {
      expect(get(id).schedule).toMatchObject({ runCount: 0, enabled: true, nextRunAt: at })
      expect(get(id).userMarks?.snoozedUntil).toBe(at + 60_000)
      expect((await service.runSchedulerTick(at + 61_000)).firedSchedules).toEqual([id])
    }
  })

  it('does not count one slot twice if a replacement scheduler takes over mid-tick', async () => {
    const ids = Array.from({ length: 6 }, once)
    const db = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    const replacement = new BoardService(db, fx.paths, { agentBridge: fx.bridge })
    try {
      const [first, second] = await Promise.all([
        fx.service.runSchedulerTick(at + 1), replacement.runSchedulerTick(at + 2),
      ])
      expect([...first.firedSchedules, ...second.firedSchedules].sort()).toEqual(ids.sort())
      expect(fx.launches).toHaveLength(ids.length)
      for (const id of ids) {
        const task = fx.get(id)
        expect(task.executions).toHaveLength(1)
        expect(task.schedule?.runCount).toBe(1)
      }
    } finally { db.close() }
  })

  it('still opens the failure circuit after three real launch errors, with no automatic fourth attempt', async () => {
    const id = once()
    let calls = 0
    fx.bridge.startConversation = async () => {
      calls++
      throw new Error('Host unavailable')
    }
    for (let i = 0; i < 4; i++) await fx.service.runSchedulerTick(at + i + 1)
    const task = fx.get(id)
    expect(calls).toBe(3)
    expect(task.subPhase).toBe('blocked')
    expect(task.schedule).toMatchObject({ consecutiveFailures: 3, endedReason: 'launch-failed', enabled: false, runCount: 0 })
  })

  it.each(['draft', 'backlog'] as const)('preserves the %s approval state when reminders fire', async (subPhase) => {
    const create = (scheduled: boolean) => fx.service.createTask({
      title: 'Remind me to check totals', createdBy: 'ai', taskKind: 'agent', subPhase,
      ...(scheduled ? { schedule: { enabled: true, mode: 'once', at, action: 'remind' } as const } : { reminderAt: at }),
    }).id
    fx.service.updateNotifications({ enabled: true, quietEnabled: false })
    const scheduled = create(true)
    const direct = create(false)
    const first = await fx.service.runSchedulerTick(at + 10)
    expect(first).toEqual({ firedSchedules: [scheduled], firedReminders: [direct] })
    const second = await fx.service.runSchedulerTick(at + 20)
    expect(second).toEqual({ firedSchedules: [], firedReminders: [] })
    expect(fx.launches).toHaveLength(0)
    const batch = fx.service.claimDesktopNotifications(undefined, at + 20)
    expect(batch?.messages.map((m) => m.taskId).sort()).toEqual([scheduled, direct].sort())
    expect(fx.service.claimDesktopNotifications(undefined, at + 21)).toBeUndefined()
    for (const id of [scheduled, direct]) {
      const task = fx.get(id)
      expect(task).toMatchObject({ phase: 'todo', subPhase })
      expect(task.approvedAt).toBeUndefined()
      if (subPhase === 'draft') expect(resolveTaskCta(task).action).toBe('approve_draft')
      await expect(fx.service.dispatchTask(id)).rejects.toThrow(/draft-not-approved/)
    }
  })
})
