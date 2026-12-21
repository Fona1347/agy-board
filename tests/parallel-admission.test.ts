import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import * as isolation from '../src/host/isolation.ts'
import { createRunnerFixture } from './runner-fixture.ts'

function barrier() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => { release = resolve })
  return { release, wait }
}

describe('Parallel launches that wait for an answer', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let service: BoardService
  beforeEach(() => {
    fx = createRunnerFixture()
    service = new BoardService(fx.db, fx.paths, { agentBridge: fx.bridge, maxConcurrentLaunches: 1 })
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await fx.cleanup()
  })

  const question = (conversationId: string, ask = true, parentConversationId?: string) =>
    service.handleHookEvent({ hookEventName: ask ? 'PreToolUse' : 'PostToolUse', conversationId,
      parentConversationId, toolCall: { name: 'ask_question', args: {} } })
  const pending = () => fx.db.db.prepare(`SELECT subgoal_id,kind,claimed_at,claim_token,execution_id,finished_at
    FROM task_baton_queue WHERE state='pending' ORDER BY subgoal_id`).all()

  function holdFirstTwo() {
    const { bridge, launches } = fx
    const start = bridge.startConversation
    const first = barrier(), second = barrier()
    bridge.startConversation = async (request) => {
      const result = await start(request)
      if (launches.length === 1) await first.wait
      else if (launches.length === 2) await second.wait
      return result
    }
    return { first, second }
  }

  async function finish(id: string) {
    for (const run of fx.get(id).executions.filter((e) => !e.endedAt)) {
      await service.updateSubgoalAndHandoff(id, run.subgoalId!, { status: 'done' }, 'mcp')
      fx.stop(run.conversationId!)
    }
    expect(fx.get(id).subPhase).toBe('review')
    expect(await service.drainBatons()).toEqual([])
  }

  it('keeps launches already sent, then admits every unsent branch once across two schedulers', async () => {
    const { bridge, get, launches } = fx
    const { id } = service.createTask({
      title: 'Compare four branches', workspaceId: 'fixture', runnerMode: 'parallel',
      subgoals: ['a', 'b', 'c', 'd'].map((id) => ({ id, title: 'Branch ' + id })),
    })
    const { first, second } = holdFirstTwo()
    const group = service.dispatchTask(id, { model: 'selected', profile: 'focused', extraInstruction: 'Check labels' })
    try {
      await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(3), { timeout: 5000 })
      first.release()
      await vi.waitFor(() => expect(launches).toHaveLength(2))
      question('conv-fixture-1')
      question('nested', true, 'conv-fixture-1')
    } finally {
      first.release()
      second.release()
      await group
    }
    expect((await group).branches).toHaveLength(2)
    expect(get(id).executions).toHaveLength(2)
    expect(get(id).subgoals.filter((s) => s.status === 'open')).toHaveLength(2)
    expect(pending()).toHaveLength(2)
    await expect(service.dispatchTask(id)).rejects.toThrow(/question-pending/)
    question('conv-fixture-1', false)
    expect(await service.drainBatons()).toEqual([])
    expect(get(id).subPhase).toBe('needs_input')
    const peer = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(peer, fx.paths, { agentBridge: bridge })
      question('nested', false, 'conv-fixture-1')
      const resumed = await Promise.all([other.drainBatons(id), service.drainBatons(id)])
      expect(resumed.flat()).toHaveLength(2)
      expect(launches).toHaveLength(4)
      for (const req of launches) {
        expect(req).toMatchObject({ model: 'selected', profile: 'focused' })
        expect(req.prompt).toContain('Check labels')
      }
      expect(get(id).executions.map((e) => e.subgoalId).sort()).toEqual(['a', 'b', 'c', 'd'])
      expect(pending()).toEqual([])
      await finish(id)
    } finally { peer.close() }
  })

  it.each([true, false])('retains the schedule claim through a question (rescheduled %s)', async (replace) => {
    const at = Date.now() + 5000
    const { id } = service.createTask({
      title: 'Timed checks', workspaceId: 'fixture', runnerMode: 'parallel',
      schedule: { enabled: true, mode: 'once', at },
      subgoals: ['a', 'b', 'c', 'd'].map((id) => ({ id, title: 'Branch ' + id })),
    })
    const { first, second } = holdFirstTwo()
    const tick = service.runSchedulerTick(at + 1)
    try {
      await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(3), { timeout: 5000 })
      first.release()
      await vi.waitFor(() => expect(fx.launches).toHaveLength(2))
      question('conv-fixture-1')
    } finally {
      first.release()
      second.release()
      await tick
    }
    expect((await tick).firedSchedules).toEqual([id])
    expect(pending()).toHaveLength(2)
    if (replace) service.setTaskSchedule(id, { enabled: true, mode: 'once', at: at + 30_000 })
    question('conv-fixture-1', false)
    expect(await service.drainBatons()).toHaveLength(replace ? 0 : 2)
    expect(fx.launches).toHaveLength(replace ? 2 : 4)
    expect(fx.get(id).schedule?.runCount).toBe(replace ? 0 : 1)
    expect(pending()).toEqual([])
  })

  it('returns never-started steps to open when another launch fails', async () => {
    const { id } = service.createTask({
      title: 'Service offline', workspaceId: 'fixture', runnerMode: 'parallel',
      subgoals: ['a', 'b', 'c'].map((id) => ({ id, title: id })),
    })
    const busy = barrier()
    service.admissionQueue.enqueue({ groupId: 'busy', start: () => busy.wait, abandon: busy.release })
    fx.bridge.startConversation = async () => { throw new Error('Host offline') }
    const group = service.dispatchTask(id)
    const failed = expect(group).rejects.toThrow(/Host offline/)
    try {
      await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(3), { timeout: 5000 })
    } finally {
      busy.release()
      await failed
    }
    const current = fx.get(id)
    expect(current.subPhase).toBe('blocked')
    expect(current.executions.filter((e) => e.result === 'failed')).toHaveLength(1)
    expect(current.executions.filter((e) => e.result === 'cancelled')).toHaveLength(2)
    expect(current.subgoals.every((s) => s.status === 'open')).toBe(true)
    expect(await service.drainBatons()).toEqual([])
  })

  it.each(['a', 'b', 'c'])('reports the host error when branch %s reaches the queue first', async first => {
    const { id } = service.createTask({
      title: 'Parallel failure cause', workspaceId: 'fixture', runnerMode: 'parallel',
      subgoals: ['a', 'b', 'c'].map(id => ({ id, title: id })),
    })
    const prepare = isolation.prepareStepIsolation
    const siblings = barrier()
    vi.spyOn(isolation, 'prepareStepIsolation').mockImplementation(async (task, step) => {
      if (step.id !== first) await siblings.wait
      return prepare(task, step)
    })
    const blocked = barrier()
    service.admissionQueue.enqueue({ groupId: 'busy', start: () => blocked.wait, abandon: blocked.release })
    const host = vi.fn(async () => { throw new Error('Host offline') })
    fx.bridge.startConversation = host
    const group = service.dispatchTask(id)
    const failed = expect(group).rejects.toThrow('Host offline')
    try {
      await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(1))
      siblings.release()
      await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(3))
    } finally {
      siblings.release()
      blocked.release()
      await failed
    }
    expect(host).toHaveBeenCalledTimes(1)
    const current = fx.get(id)
    expect(current.blockedReason).toContain('Host offline')
    expect(current.executions.find(e => e.result === 'failed')?.subgoalId).toBe(first)
    expect(current.executions.filter(e => e.result === 'cancelled')).toHaveLength(2)
    expect(current.subgoals.every(s => s.status === 'open')).toBe(true)
  })

  it('also retains the grouped launch if isolation preparation finishes during a question', async () => {
    const { id } = service.createTask({
      title: 'Prepare two branches', workspaceId: 'fixture', runnerMode: 'parallel',
      subgoals: ['a', 'b'].map((id) => ({ id, title: id })),
    })
    const prepare = isolation.prepareStepIsolation
    const slow = barrier()
    vi.spyOn(isolation, 'prepareStepIsolation').mockImplementation(async (task, step) => {
      if (step.id === 'b') await slow.wait
      return prepare(task, step)
    })
    const group = service.dispatchTask(id, { extraInstruction: 'Audit both outputs' })
    try {
      await vi.waitFor(() => expect(fx.get(id).executions[0]?.conversationId).toBe('conv-fixture-1'), { timeout: 5000 })
      question('conv-fixture-1')
    } finally {
      slow.release()
      await group
    }
    expect(fx.get(id).executions).toHaveLength(1)
    expect(pending()).toMatchObject([{ subgoal_id: 'b' }])
    question('conv-fixture-1', false)
    expect(await service.drainBatons()).toHaveLength(1)
    expect(fx.launches[1].prompt).toContain('Audit both outputs')
    await finish(id)
  })

  it.each(['dependency', 'overflow', 'overflow twice', 'paused', 'revoked', 'sibling finishes'])(
    'parks the same unclaimed work and preserves overflow limits (%s)', async (kind) => {
      const { get, stop, launches } = fx
      const { id } = service.createTask({
        title: 'Join outputs', workspaceId: 'fixture', runnerMode: 'parallel',
        subgoals: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C', dependencies: ['b'] }],
      })
      await service.dispatchTask(id)
      const active = (step: string) => get(id).executions.find((e) => !e.endedAt && e.subgoalId === step)!
      const a = active('a').conversationId!, b = active('b').conversationId!
      const overflow = kind.startsWith('overflow')
      if (overflow) {
        stop(b, { terminationReason: 'MAX_INVOCATIONS' })
        if (kind === 'overflow twice') {
          expect(await service.drainBatons()).toHaveLength(1)
          stop(active('b').conversationId!, { terminationReason: 'MAX_INVOCATIONS' })
        }
      } else {
        await service.updateSubgoalAndHandoff(id, 'b', { status: 'done' }, 'mcp')
        stop(b)
      }
      const before = launches.length
      await vi.waitFor(() => expect(service.admissionQueue.inFlightCount).toBe(0))
      const busy = barrier()
      service.admissionQueue.enqueue({ groupId: 'busy', start: () => busy.wait, abandon: busy.release })
      const queue = service.drainBatons(id)
      try {
        await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(1), { timeout: 5000 })
        question(a)
      } finally {
        busy.release()
        await queue
      }
      expect(await queue).toEqual([])
      expect(await service.drainBatons()).toEqual([])
      expect(pending()).toEqual([{
        subgoal_id: overflow ? 'b' : 'c', kind: overflow ? 'overflow' : 'parallel',
        claimed_at: null, claim_token: null, execution_id: null, finished_at: null,
      }])
      expect(get(id).executions).toHaveLength(before)
      expect(get(id).subgoals[2].status).toBe('open')
      expect(launches).toHaveLength(before)
      if (kind === 'paused') service.transitionPhase(id, 'on_hold', { subPhase: 'paused', force: true })
      if (kind === 'revoked') service.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
      question(a, false)
      if (kind === 'paused' || kind === 'revoked') {
        expect(await service.drainBatons()).toEqual([])
        expect(launches).toHaveLength(before)
        expect(pending()).toEqual([])
        return
      }
      if (kind === 'sibling finishes') {
        await service.updateSubgoalAndHandoff(id, 'a', { status: 'done' }, 'mcp')
        stop(a)
      }
      expect(await service.drainBatons()).toHaveLength(1)
      expect(launches).toHaveLength(before + 1)
      expect(await service.drainBatons()).toEqual([])
      if (overflow) {
        expect(active('b').continuationCount).toBe(kind === 'overflow twice' ? 2 : 1)
        if (kind === 'overflow twice') {
          stop(active('b').conversationId!, { terminationReason: 'MAX_INVOCATIONS' })
          expect(await service.drainBatons()).toEqual([])
          expect(launches).toHaveLength(before + 1)
          return
        }
        await service.updateSubgoalAndHandoff(id, 'b', { status: 'done' }, 'mcp')
        expect(await service.drainBatons()).toHaveLength(1)
      }
      expect(active('c').conversationId).toBeTruthy()
      await finish(id)
    },
  )
})
