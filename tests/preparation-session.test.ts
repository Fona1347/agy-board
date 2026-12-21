import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

function barrier() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => { release = resolve })
  return { wait, release }
}

describe('Pre-work assistance on a human-owned task', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let id: string
  const prompt = 'Create a short comparison checklist'
  const step = { subgoalId: 'confirm', prompt }
  beforeEach(() => {
    fx = createRunnerFixture()
    id = fx.service.createTask({ title: 'Verify monthly totals', taskKind: 'human', workspaceId: 'fixture',
      userNotes: 'Keep the source columns', subgoals: [
        { id: 'confirm', title: 'Check totals', detail: 'Compare invoice dates', assignee: 'human' },
      ] }).id
  })
  afterEach(async () => fx.cleanup())

  const write = (conversationId: string, parentConversationId?: string) => fx.service.handleHookEvent({
    hookEventName: 'PreToolUse', conversationId, parentConversationId,
    toolCall: { name: 'board_update', args: { taskId: id, title: 'Claimed' } },
  }).decision

  it('delivers a preparation note without taking ownership or claiming an output', async () => {
    const { service, get, call, asCaller, stop, launches, root } = fx
    const { conversationId } = await service.dispatchPrepConversation(id, step)
    expect(launches[0].prompt).toContain('Compare invoice dates')
    expect(launches[0].prompt).toContain('Keep the source columns')
    expect(write('child', conversationId)).toBe('deny')
    asCaller(conversationId)
    expect((await call('board_get', { taskId: id })).ok).toBe(true)
    const transcriptPath = join(root, 'checklist.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Check month, row count and totals.' }))
    stop(conversationId, { transcriptPath })
    const after = get(id)
    expect(after).toMatchObject({ taskKind: 'human', phase: 'todo', subPhase: 'ready', refs: [], executions: [] })
    expect(after.conversations).toMatchObject([{
      role: 'prep', subgoalId: 'confirm', inspectionState: 'ended', summary: 'Check month, row count and totals.',
    }])
    expect(after.subgoals[0].status).toBe('open')
  })

  it.each([
    ['board_update', { title: 'Claimed' }],
    ['board_transition', { action: 'archive' }],
    ['board_subgoal_update', { subgoalId: 'confirm', status: 'done' }],
    ['board_plan_breakdown', { replace: true, subgoals: [{ title: 'New plan' }] }],
    ['board_ref_add', { kind: 'file', target: 'unverified.txt' }],
    ['board_schedule', { reminderAt: 1_800_000_000_000 }],
  ] as const)('cannot use %s to change the human task', async (tool, args) => {
    const { service, call, asCaller, get } = fx
    const { conversationId } = await service.dispatchPrepConversation(id, { prompt })
    asCaller(conversationId)
    const before = get(id)
    const params = { taskId: id, ...args }
    expect(service.handleHookEvent({ hookEventName: 'PreToolUse', conversationId,
      toolCall: { name: tool, args: params } }).decision).toBe('deny')
    expect((await call(tool, params)).error).toContain('preparation-only')
    expect(get(id)).toEqual(before)
  })

  it('requires a live approved card and the exact requested human step before launching', async () => {
    const { service, launches } = fx
    await expect(service.dispatchPrepConversation(id, { ...step, subgoalId: 'missing' })).rejects.toThrow(/subgoal-not-found/)
    service.transitionPhase(id, 'on_hold', { force: true })
    await expect(service.dispatchPrepConversation(id, step)).rejects.toThrow(/prep-inactive/)
    service.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
    await expect(service.dispatchPrepConversation(id, step)).rejects.toThrow(/draft-not-approved/)
    expect(launches).toHaveLength(0)
  })

  it('requires the elevated setting to be confirmed on the current card', async () => {
    const { service, launches } = fx
    const elevated = service.createTask({ title: 'Compare reports', workspaceId: 'fixture',
      taskKind: 'human', permission: 'workspace-write' })
    await expect(service.dispatchPrepConversation(elevated.id, { prompt })).rejects.toThrow(/confirmation-required/)
    expect(launches).toHaveLength(0)
    service.confirmPermission(elevated.id, elevated.approvalDigest)
    await service.dispatchPrepConversation(elevated.id, { prompt })
    expect(launches).toHaveLength(1)
  })

  it.each(['pause', 'archive', 'restore', 'withdraw', 'reapprove', 'close', 'delete', 'notes', 'edit', 'removed'])(
    'refuses a late preparation reply after %s', async (change) => {
      const { service, bridge, stop } = fx
      const started = barrier(), reply = barrier()
      const target = 'late-prep'
      bridge.startConversation = async () => {
        started.release()
        await reply.wait
        return { conversationId: target, raw: {} }
      }
      const pending = service.dispatchPrepConversation(id, step)
      await started.wait
      try {
        if (change === 'pause') service.transitionPhase(id, 'on_hold', { force: true })
        if (change === 'archive' || change === 'restore') service.archiveTask(id)
        if (change === 'restore') service.restoreTask(id)
        if (change === 'withdraw' || change === 'reapprove') service.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
        if (change === 'reapprove') service.transitionPhase(id, 'todo', { subPhase: 'ready', force: true })
        if (change === 'close') service.transitionPhase(id, 'closed', { subPhase: 'cancelled', force: true })
        if (change === 'delete') service.deleteTask(id)
        if (change === 'notes') service.updateTask(id, { userNotes: 'Use the new invoice list.' })
        if (change === 'edit') service.updateSubgoal(id, 'confirm', { detail: 'Check the refund dates too.' })
        if (change === 'removed') service.deleteSubgoal(id, 'confirm')
      } finally { reply.release() }
      await expect(pending).rejects.toThrow(/prep-changed/)
      expect(write(target)).toBe('deny')
      stop(target)
      expect(write(target)).toBe('allow')
      if (change !== 'delete') expect(fx.get(id).conversations).toEqual([])
    },
  )

  it.each(['archive', 'pause', 'withdraw', 'unlink', 'delete'])('retires an active preparation on %s until its own Stop', async (action) => {
    const { service, stop, get } = fx
    const { conversationId } = await service.dispatchPrepConversation(id, step)
    const other = service.createTask({ title: 'Separate work', workspaceId: 'fixture' })
    await expect(service.dispatchTask(other.id, { mode: 'resume', conversationId })).rejects.toThrow(/session-busy/)
    if (action === 'archive') service.archiveTask(id)
    if (action === 'pause') service.transitionPhase(id, 'on_hold', { force: true })
    if (action === 'withdraw') service.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
    if (action === 'unlink') service.unlinkConversation(id, conversationId, 'confirm')
    if (action === 'delete') service.deleteTask(id)
    stop('unrelated')
    stop(conversationId, { fullyIdle: false })
    expect(write(conversationId)).toBe('deny')
    stop(conversationId)
    expect(write(conversationId)).toBe('allow')
    if (action !== 'delete') {
      expect(get(id).executions).toEqual([])
      expect(get(id).conversations[0]?.inspectionState).not.toBe('open')
    }
  })

  it('prepares in the explicitly approved project and rejects an unregistered target', async () => {
    const { paths, root, service, launches } = fx
    const other = join(root, 'reports')
    mkdirSync(other)
    writeFileSync(join(paths.geminiConfigDir, 'projects', 'other.json'), JSON.stringify({
      id: 'reports', name: 'Reports', projectResources: { resources: [{ folderUri: pathToFileURL(other).href }] },
    }))
    const task = service.createTask({ title: 'Review invoices', workspaceId: 'fixture', taskKind: 'human',
      handover: { workspaceId: 'reports', references: [] } })
    await service.dispatchPrepConversation(task.id, { prompt })
    expect(launches[0].projectId).toBe('reports')
    const missing = service.createTask({ title: 'Review prices', workspaceId: 'fixture', taskKind: 'human',
      handover: { workspaceId: 'missing', references: [] } })
    await expect(service.dispatchPrepConversation(missing.id, { prompt })).rejects.toThrow(/unknown-handover-workspace/)
    expect(launches).toHaveLength(1)
  })

  it('rechecks a queued request, suppresses overlapping duplicates and keeps priority edits', async () => {
    const service = new BoardService(fx.db, fx.paths, { agentBridge: fx.bridge, maxConcurrentLaunches: 1 })
    const db = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    const hold = barrier()
    service.admissionQueue.enqueue({ groupId: 'busy', start: () => hold.wait, abandon: hold.release })
    const pending = service.dispatchPrepConversation(id, step)
    try {
      const peer = new BoardService(db, fx.paths, { agentBridge: fx.bridge })
      await expect(peer.dispatchPrepConversation(id, step)).rejects.toThrow(/prep-pending/)
      peer.updateTask(id, { userNotes: 'Check invoice IDs.' })
      expect(fx.launches).toEqual([])
    } finally {
      db.close()
      hold.release()
    }
    await expect(pending).rejects.toThrow(/prep-changed/)
    expect(fx.launches).toEqual([])
    const next = service.dispatchPrepConversation(id, step)
    fx.service.updateTask(id, { priority: 'urgent' })
    const { conversationId, task } = await next
    expect(fx.launches[0].prompt).toContain('Check invoice IDs.')
    expect(task.priority).toBe('urgent')
    expect(fx.get(id).conversations.map((c) => c.conversationId)).toEqual([conversationId])
  })
})
