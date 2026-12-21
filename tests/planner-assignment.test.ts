import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveTaskCta } from '../src/client/cta.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

const plan = {
  title: 'Check monthly totals',
  description: 'Duplicates inflate totals → group rows by date → compare totals with the source',
  nextAction: 'Read the input rows',
  subgoals: [{ id: 'scan', title: 'Check rows', expectedRefs: ['totals.csv'] }],
}

function barrier() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => { release = resolve })
  return { wait, release }
}

describe('Read-only planner assignment', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let peer: BoardService
  let db: BoardDatabase
  let id: string
  beforeEach(() => {
    fx = createRunnerFixture()
    db = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    peer = new BoardService(db, fx.paths, { agentBridge: fx.bridge })
    id = fx.service.createTask({ title: 'Monthly totals', workspaceId: 'fixture', subPhase: 'idea' }).id
  })
  afterEach(async () => {
    db.close()
    await fx.cleanup()
  })

  function edit(action: string) {
    if (action === 'title') peer.updateTask(id, { title: 'Weekly totals' })
    if (action === 'notes') peer.updateTask(id, { userNotes: 'Check every invoice.' })
    if (action === 'prompt') peer.updateTask(id, { prompt: 'Skip duplicates' })
    if (action === 'step') peer.addSubgoal(id, { title: 'Confirm column headers', assignee: 'human' })
    if (action === 'file') peer.addTaskRef(id, { kind: 'file', target: 'invoices.csv' })
    if (action === 'restore') {
      peer.archiveTask(id)
      peer.restoreTask(id)
    }
    if (action === 'reopen') {
      peer.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
      peer.transitionPhase(id, 'todo', { subPhase: 'idea', force: true })
    }
  }

  const write = (conversationId: string) => fx.service.handleHookEvent({
    hookEventName: 'PreToolUse', conversationId, toolCall: { name: 'write_to_file', args: { TargetFile: 'totals.csv' } },
  }).decision

  const changes = ['title', 'notes', 'prompt', 'step', 'file', 'restore', 'reopen']
  it.each(changes)('discards a delayed launch after %s without granting the late reply authority', async (action) => {
    const arrived = barrier(), finish = barrier()
    fx.bridge.startConversation = async () => {
      arrived.release()
      await finish.wait
      return { conversationId: 'late-planner', raw: {} }
    }
    const pending = fx.service.dispatchPlanner(id)
    await arrived.wait
    try { edit(action) } finally { finish.release() }
    await expect(pending).rejects.toThrow(/plan-changed/)
    expect(fx.get(id).conversations).toEqual([])
    expect(write('late-planner')).toBe('deny')
    fx.asCaller('late-planner')
    expect((await fx.tool('board_update', { taskId: id, title: 'Late' })).isError).toBe(true)
    fx.stop('late-planner', { fullyIdle: false })
    expect(write('late-planner')).toBe('deny')
    fx.stop('late-planner')
    expect(write('late-planner')).toBe('allow')
    expect(fx.get(id).executions).toEqual([])
  })

  it.each(changes)('rejects a stale plan after %s and keeps history read-only', async (action) => {
    const { conversationId } = await fx.service.dispatchPlanner(id)
    expect(resolveTaskCta(fx.get(id)).labelEn).toBe('Open planner')
    edit(action)
    const before = fx.get(id)
    fx.asCaller(conversationId)
    expect((await fx.call('plan_to_board', plan)).error).toContain('planner-mismatch')
    expect(fx.get(id)).toEqual(before)
    expect(resolveTaskCta(before).labelEn).toBe('Plan read-only')
    expect(write(conversationId)).toBe('deny')
    const current = await peer.dispatchPlanner(id)
    expect(current.conversationId).not.toBe(conversationId)
    if (action === 'step') expect(fx.launches.at(-1)?.prompt).toContain('Confirm column headers')
    expect((await fx.call('plan_to_board', plan)).ok).toBe(false)
    fx.stop(conversationId)
    expect(resolveTaskCta(fx.get(id)).labelEn).toBe('Open planner')
    fx.asCaller(current.conversationId)
    expect((await fx.call('plan_to_board', plan)).ok).toBe(true)
    expect(fx.get(id)).toMatchObject({ subPhase: 'draft', title: plan.title })
    expect(fx.get(id).approvedAt).toBeUndefined()
    expect(fx.get(id).executions).toEqual([])
  })

  it('revalidates the exact idea inside the write transaction before replacing human work', async () => {
    const { conversationId } = await fx.service.dispatchPlanner(id)
    const original = fx.service.planBreakdown.bind(fx.service)
    vi.spyOn(fx.service, 'planBreakdown').mockImplementationOnce((...args) => {
      edit('notes')
      return original(...args)
    })
    expect(() => fx.service.publishPlan({ taskId: id, ...plan }, conversationId)).toThrow(/plan-changed/)
    expect(fx.get(id)).toMatchObject({ subPhase: 'idea', title: 'Monthly totals', userNotes: 'Check every invoice.', subgoals: [] })
  })

  it('keeps one planner across connections and preserves an intervening priority edit', async () => {
    const { conversationId } = await fx.service.dispatchPlanner(id)
    peer.updateTask(id, { priority: 'urgent' })
    expect((await peer.dispatchPlanner(id)).conversationId).toBe(conversationId)
    expect(fx.launches).toHaveLength(1)
    fx.asCaller(conversationId)
    expect((await fx.call('plan_to_board', { ...plan, priority: 'low' })).ok).toBe(true)
    expect(fx.get(id).priority).toBe('urgent')
  })

  it('checks a queued request before talking to the host and releases it on cancellation', async () => {
    const service = new BoardService(fx.db, fx.paths, { agentBridge: fx.bridge, maxConcurrentLaunches: 1 })
    const hold = barrier()
    service.admissionQueue.enqueue({ groupId: 'busy', start: () => hold.wait, abandon: hold.release })
    const closed = service.dispatchPlanner(id)
    expect(service.admissionQueue.drain()).toHaveLength(1)
    await expect(closed).rejects.toThrow(/launch-abandoned/)
    const queued = service.dispatchPlanner(id)
    try {
      await expect(peer.dispatchPlanner(id)).rejects.toThrow(/planner-running/)
      edit('notes')
    } finally { hold.release() }
    await expect(queued).rejects.toThrow(/plan-changed/)
    expect(fx.launches).toEqual([])
    await peer.dispatchPlanner(id)
    expect(fx.launches[0].prompt).toContain('Check every invoice.')
  })

  it('keeps a newer claim intact if an older host reply arrives after a quick reassignment', async () => {
    const arrived = barrier(), finish = barrier()
    const original = fx.bridge.startConversation
    fx.bridge.startConversation = async () => {
      arrived.release()
      await finish.wait
      return { conversationId: 'late-planner', raw: {} }
    }
    const pending = fx.service.dispatchPlanner(id)
    await arrived.wait
    fx.bridge.startConversation = original
    edit('notes')
    const newer = await peer.dispatchPlanner(id).finally(finish.release)
    await expect(pending).rejects.toThrow(/plan-changed/)
    expect(write('late-planner')).toBe('deny')
    fx.stop('late-planner')
    expect(fx.get(id).plannerConversationId).toBe(newer.conversationId)
    expect(fx.get(id).conversations).toHaveLength(1)
    fx.asCaller(newer.conversationId)
    expect((await fx.call('plan_to_board', plan)).ok).toBe(true)
    expect(fx.get(id).plannerConversationId).toBeUndefined()
    expect(db.db.prepare('SELECT * FROM task_planner_assignments').all()).toEqual([])
  })

  it('keeps a legacy link read-only without turning history into a fresh assignment', async () => {
    fx.service.linkConversation(id, { role: 'planner', conversationId: 'previous' })
    expect(write('previous')).toBe('deny')
    expect(resolveTaskCta(fx.get(id)).labelEn).toBe('Plan read-only')
    fx.asCaller('previous')
    expect((await fx.call('plan_to_board', plan)).error).toContain('planner-mismatch')
    await peer.dispatchPlanner(id)
    expect(fx.get(id).conversations).toHaveLength(2)
    expect(fx.get(id).plannerConversationId).not.toBe('previous')
  })

  it.each(['origin', 'worker', 'reviewer'])('rejects a %s returned as a new planner without changing that session', async (role) => {
    const target = 'already-bound'
    const other = peer.createTask({ title: 'Separate task', workspaceId: 'fixture' })
    if (role === 'worker') await peer.dispatchTask(other.id, { mode: 'resume', conversationId: target })
    else peer.linkConversation(role === 'origin' ? id : other.id, {
      conversationId: target, role: role === 'origin' ? 'origin' : 'reviewer',
    })
    const before = write(target)
    fx.bridge.startConversation = async () => ({ conversationId: target, raw: {} })
    await expect(fx.service.dispatchPlanner(id)).rejects.toThrow(/planner-conflict/)
    expect(write(target)).toBe(before)
    expect(fx.get(id).conversations.some((c) => c.role === 'planner')).toBe(false)
    expect(fx.get(other.id).executions).toHaveLength(role === 'worker' ? 1 : 0)
  })

  it.each(['NO_TOOL_CALL', 'ERROR', 'USER_CANCELED', 'MAX_INVOCATIONS'])(
    'allows retry after an unpublished %s without creating a run', async (terminationReason) => {
      const { conversationId } = await fx.service.dispatchPlanner(id)
      fx.stop(conversationId, { terminationReason, fullyIdle: false })
      expect(resolveTaskCta(fx.get(id)).labelEn).toBe('Open planner')
      fx.stop(conversationId, { terminationReason })
      expect(resolveTaskCta(fx.get(id)).labelEn).toBe('Plan read-only')
      expect(fx.get(id).executions).toEqual([])
      expect(write(conversationId)).toBe('deny')
      fx.asCaller(conversationId)
      expect((await fx.call('plan_to_board', plan)).ok).toBe(false)
      const next = await peer.dispatchPlanner(id)
      expect(next.conversationId).not.toBe(conversationId)
      fx.stop(conversationId)
      expect(resolveTaskCta(fx.get(id)).labelEn).toBe('Open planner')
    },
  )
})
