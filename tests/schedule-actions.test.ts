import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildBoardApiRoutes, formatApiError } from '../src/entry/router.ts'
import { BoardService } from '../src/host/index.ts'
import type { TaskRecord } from '../src/core/types.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Schedule controls operate on the displayed rule', () => {
  const minute = 60_000
  let now: number
  let fx: ReturnType<typeof createRunnerFixture>
  let service: BoardService
  let peer: BoardService
  let routes: ReturnType<typeof buildBoardApiRoutes>
  const rule = (action: 'dispatch' | 'remind', offset = 10) => ({
    mode: 'once' as const, enabled: true, at: now + offset * minute, action,
  })
  const create = (action: 'remind' | 'dispatch' = 'remind') => service.createTask({
    title: 'Compare totals', workspaceId: 'fixture', taskKind: 'agent', schedule: rule(action),
  })
  const get = (id: string) => service.getTask(id)!
  const tickLater = () => service.runSchedulerTick(now += 30 * minute)
  const pending = async (action: 'remind' | 'dispatch' = 'remind') => {
    const { id } = create(action)
    await tickLater()
    expect(get(id).schedule?.missedSlotAt).toBeDefined()
    return get(id)
  }
  const post = async (task: TaskRecord, path: string, fields: Record<string, unknown> = {}) => {
    const route = routes.find(r => r.path === '/api/tasks/schedule' + path)!
    try {
      const body = await route.handler({ taskId: task.id, scheduleReceipt: task.scheduleReceipt, ...fields })
      return { status: 200, body }
    } catch (error) {
      return formatApiError(error)
    }
  }
  const conflict = { status: 409, body: { code: 'schedule-changed' } }
  beforeEach(() => {
    now = new Date(2032, 3, 12, 9, 0).getTime()
    fx = createRunnerFixture()
    const opts = { agentBridge: fx.bridge, now: () => now, maxConcurrentLaunches: 1 }
    service = new BoardService(fx.db, fx.paths, opts)
    peer = new BoardService(fx.db, fx.paths, opts)
    routes = buildBoardApiRoutes(service)
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await fx.cleanup()
  })

  const actions: Array<[string, string, Record<string, unknown>]> = [
    ['test run', '/run-now', {}],
    ['catch-up', '/catch-up', { action: 'run' }],
    ['dismiss', '/catch-up', { action: 'skip' }],
    ['skip', '/skip-cycle', {}],
    ['accept round', '/complete-cycle', { force: true }],
    ['pause', '', { patch: { enabled: false } }],
    ['clear', '', { patch: { clear: true } }],
    ['save', '', { patch: { mode: 'cron', cron: '0 9 * * *', enabled: true, action: 'remind' } }],
  ]
  it.each(actions)('rejects stale %s even after a reminder was replaced with an AI launch', async (_, path, fields) => {
    const shown = path === '/catch-up' ? await pending() : create()
    const replacement = peer.setTaskSchedule(shown.id, rule('dispatch', 90))
    const revision = fx.db.getRevision()
    expect(await post(shown, path, fields)).toMatchObject(conflict)
    expect(get(shown.id)).toEqual(replacement)
    expect(fx.db.getRevision()).toBe(revision)
    expect(fx.launches).toEqual([])
  })

  it.each(['same', 'other', 'withdraw', 'delete', 'missing', 'archive', 'hold'])(
    'rejects a missing or outdated run action after %s', async kind => {
      const shown = create('dispatch')
      if (kind === 'same') peer.setTaskSchedule(shown.id, rule('dispatch'))
      if (kind === 'other') shown.scheduleReceipt = create('dispatch').scheduleReceipt
      if (kind === 'withdraw') {
        peer.transitionPhase(shown.id, 'todo', { subPhase: 'draft' })
        peer.transitionPhase(shown.id, 'todo', { subPhase: 'ready' })
      }
      if (kind === 'hold') peer.transitionPhase(shown.id, 'on_hold', { subPhase: 'paused' })
      if (kind === 'delete') peer.setTaskSchedule(shown.id, null)
      if (kind === 'missing') delete shown.scheduleReceipt
      if (kind === 'archive') peer.archiveTask(shown.id)
      const live = get(shown.id)
      expect(await post(shown, '/run-now')).toMatchObject(conflict)
      expect(get(shown.id)).toEqual(live)
      expect(fx.launches).toEqual([])
    })

  it.each(['run-now', 'catch-up'] as const)('counts the same %s reminder only once even within one millisecond', async path => {
    const shown = path === 'run-now' ? create() : await pending()
    expect((await post(shown, '/' + path, { action: 'run' })).status).toBe(200)
    expect(await post(shown, '/' + path, { action: 'run' })).toMatchObject(conflict)
    const live = get(shown.id)
    expect(live.schedule?.runCount).toBe(1)
    expect(live.subPhase).toBe('reminder_due')
    expect(service.listTaskEvents(shown.id, 12).filter(e => e.kind === 'schedule_reminder_due')).toHaveLength(1)
    if (path === 'catch-up') expect(await post(live, '/catch-up', { action: 'run' })).toMatchObject(conflict)
    expect(fx.launches).toEqual([])
  })

  it('rejects editing from an empty schedule when another window has already armed one', async () => {
    const empty = service.createTask({ title: 'New task', workspaceId: 'fixture' })
    expect((await post(empty, '', { patch: rule('remind') })).status).toBe(200)
    expect(await post(empty, '', { patch: rule('dispatch') })).toMatchObject(conflict)
    expect(get(empty.id).schedule?.action).toBe('remind')
  })

  it.each(['run-now', 'catch-up'] as const)('runs a current confirmed %s dispatch once', async path => {
    const shown = path === 'run-now' ? create('dispatch') : await pending('dispatch')
    expect((await post(shown, '/' + path, { action: 'run' })).status).toBe(200)
    expect(await post(shown, '/' + path, { action: 'run' })).toMatchObject(conflict)
    expect(fx.launches).toHaveLength(1)
    expect(get(shown.id).schedule?.runCount).toBe(1)
    expect(get(shown.id).schedule?.enabled).toBe(path === 'run-now')
  })

  it.each(['run-now', 'catch-up'] as const)('rechecks ownership of a %s dispatch after waiting for admission', async path => {
    const shown = path === 'run-now' ? create('dispatch') : await pending('dispatch')
    let release!: () => void
    const busy = new Promise<void>(resolve => { release = resolve })
    service.admissionQueue.enqueue({ groupId: 'busy', start: () => busy, abandon: release })
    const attempt = post(shown, '/' + path, { action: 'run' })
    try {
      await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(1))
      peer.setTaskSchedule(shown.id, rule('remind', 90))
    } finally { release() }
    expect(await attempt).toMatchObject(conflict)
    expect(fx.launches).toHaveLength(0)
    expect(get(shown.id).schedule).toMatchObject({ action: 'remind', runCount: 0, nextRunAt: now + 90 * minute })
    expect(get(shown.id).executions.map(e => e.result)).toEqual(['cancelled'])
  })

  it.each(['run-now', 'catch-up'] as const)('refunds a %s launch failure without losing the original occurrence', async path => {
    const shown = path === 'run-now' ? create('dispatch') : await pending('dispatch')
    fx.bridge.startConversation = async () => { throw new Error('Host offline') }
    expect((await post(shown, '/' + path, { action: 'run' })).status).toBe(500)
    const live = get(shown.id)
    expect(live.schedule).toEqual(shown.schedule)
    expect(live.executions.map(e => e.result)).toEqual(['failed'])
    expect(live.subPhase).toBe('blocked')
    expect(await post(shown, '/' + path, { action: 'run' })).toMatchObject(conflict)
  })

  it.each(['run-now', 'skip-cycle', 'catch-up', 'dismiss', 'complete-cycle'])(
    'does not overwrite a new rule between the initial read and the %s write', async kind => {
      const shown = kind === 'catch-up' || kind === 'dismiss' ? await pending() : create()
      const original = service.getTask.bind(service)
      const write = rule('dispatch', 180)
      vi.spyOn(service, 'getTask').mockImplementationOnce(id => {
        const snapshot = original(id)
        peer.setTaskSchedule(id, write)
        return snapshot
      })
      const path = kind === 'dismiss' ? 'catch-up' : kind
      expect(await post(shown, '/' + path, { action: kind === 'dismiss' ? 'skip' : 'run' })).toMatchObject(conflict)
      expect(get(shown.id).schedule).toMatchObject({ ...write, runCount: 0, nextRunAt: write.at })
      expect(fx.launches).toHaveLength(0)
    })

  it('leaves a real replacement intact if the first host call fails after the edit', async () => {
    const shown = create('dispatch')
    const replacement = rule('remind', 120)
    fx.bridge.startConversation = async () => {
      peer.setTaskSchedule(shown.id, replacement)
      throw new Error('Host stopped')
    }
    expect((await post(shown, '/run-now')).status).toBe(500)
    expect(get(shown.id).schedule).toMatchObject({ ...replacement, runCount: 0 })
    expect(get(shown.id).subPhase).toBe('ready')
  })
})
