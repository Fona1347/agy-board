import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commandDetails } from '../src/client/runner-display.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Workspace and permission changes during approval and dispatch', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let second: string
  beforeEach(() => {
    fx = createRunnerFixture()
    second = join(fx.root, 'second')
    mkdirSync(second)
    writeFileSync(join(fx.paths.geminiConfigDir, 'projects', 'second.json'), JSON.stringify({
      id: 'alternate', name: 'Alternate project',
      projectResources: { resources: [{ folderUri: pathToFileURL(second).href }] },
    }))
  })
  afterEach(async () => { await fx.cleanup() })

  const handover = { workspaceId: 'alternate', references: [] }
  const make = (verify = false, parallel = false) => fx.service.createTask({
    title: 'Verify project', workspaceId: 'fixture', runnerMode: parallel ? 'parallel' : 'goal_continuous',
    subgoals: [
      { id: 'check', title: 'Check files', verifyCmd: verify ? 'node --version' : undefined, gateMode: 'auto' },
      { id: 'next', title: 'Read output', gateMode: 'auto' },
    ],
  })

  it('includes a handover project in the displayed approval and retains the original command directory', async () => {
    const { service, workspace, call, get, launches } = fx
    const original = make(true)
    const taskId = original.id
    expect((await call('board_update', { taskId, handover })).ok).toBe(true)
    const draft = get(taskId)
    expect(draft.subPhase).toBe('draft')
    expect(draft.approvalDigest).not.toBe(original.approvalDigest)
    await expect(service.dispatchTask(taskId)).rejects.toThrow(/draft-not-approved/)
    for (const zh of [true, false]) {
      const details = commandDetails(draft, zh)
      expect(details).toContain(workspace)
      expect(details).toContain('alternate')
    }
    const stale = await call('board_app_approve_and_dispatch', { taskId, approvalDigest: original.approvalDigest })
    expect(stale.error).toContain('approval-changed')
    expect(launches).toHaveLength(0)
    service.transitionPhase(taskId, 'todo', { subPhase: 'ready', approvalDigest: draft.approvalDigest })
    const launch = await service.dispatchTask(taskId)
    expect(launches[0].projectId).toBe('alternate')
    expect(launch.task.workspacePath).toBe(workspace)
    expect(launch.task.executions[0].workspaceId).toBe('alternate')
    const changed = service.updateTask(taskId, { handover: null })
    expect(changed.subPhase).toBe('draft')
    expect(changed.executions[0].result).toBe('cancelled')
  })

  it('preserves the approval for references only and requires review when the effective permission changes', () => {
    const { service } = fx
    const task = make(true)
    const refs = service.updateTask(task.id, { handover: { references: ['notes.md'] } }, 'mcp')
    expect(refs.approvedAt).toBe(task.approvedAt)
    expect(refs.approvalDigest).toBe(task.approvalDigest)
    const raised = service.updateTask(task.id, { handover: { permission: 'workspace-write', references: [] } }, 'mcp')
    expect(raised.subPhase).toBe('draft')
    expect(raised.approvedAt).toBeUndefined()
    expect(raised.approvalDigest).not.toBe(refs.approvalDigest)
    expect(commandDetails(raised, false)).toContain('workspace-write')
  })

  it('resolves the matching folder or project on single-field changes and rejects conflicting project bindings', () => {
    const { service } = fx
    const { id } = make()
    const other = service.updateTask(id, { workspaceId: 'alternate' })
    expect(other.workspacePath).toBe(second)
    const original = service.updateTask(id, { workspacePath: fx.workspace })
    expect(original.workspaceId).toBe('fixture')
    expect(() => service.updateTask(id, { workspaceId: 'fixture', workspacePath: second })).toThrow(/workspace-mismatch/)
    expect(() => service.createTask({ title: 'Conflict', workspaceId: 'fixture', workspacePath: second })).toThrow(/workspace-mismatch/)
    expect(fx.get(id).workspacePath).toBe(fx.workspace)
  })

  it.each([false, true])('does not move an in-flight task in a bulk edit (parallel=%s)', async (parallel) => {
    const { service, get } = fx
    const running = make(false, parallel)
    const idle = service.createTask({ title: 'Pending run', workspaceId: 'fixture', permission: 'workspace-write' })
    service.confirmPermission(idle.id)
    await service.dispatchTask(running.id)
    const batch = service.batchTasks({ taskIds: [running.id, idle.id], action: 'set_workspace', workspaceId: 'alternate' })
    expect(batch.affectedIds).toEqual([idle.id])
    expect(batch.skippedIds).toEqual([running.id])
    expect(get(running.id).workspaceId).toBe('fixture')
    expect(get(idle.id).workspacePath).toBe(second)
    expect(get(idle.id).permissionConfirmedAt).toBeUndefined()
    if (parallel) expect(() => service.updateTask(running.id, { handover })).toThrow(/isolation-running/)
  })

  it.each(['permission', 'handover', 'project', 'runner'])('cancels a queued launch on a change of %s', async (change) => {
    const { service, launches, get } = fx
    const task = make()
    let release!: () => void
    const hold = new Promise<void>((done) => { release = done })
    const width = service.getSnapshot().maxConcurrentLaunches
    for (let i = 0; i < width; i++) {
      service.admissionQueue.enqueue({ groupId: 'busy', async start() { await hold }, abandon() {} })
    }
    const launching = service.dispatchTask(task.id)
    try {
      expect(service.admissionQueue.pendingCount).toBe(1)
      if (change === 'permission') service.updateTask(task.id, { permission: 'workspace-write' }, 'mcp')
      if (change === 'handover') service.updateTask(task.id, { handover }, 'mcp')
      if (change === 'project') service.updateTask(task.id, { workspaceId: 'alternate' })
      if (change === 'runner') service.updateTask(task.id, { runnerMode: 'manual' })
    } finally { release() }
    await expect(launching).rejects.toThrow(/dispatch-changed/)
    const draft = get(task.id)
    expect(draft.subPhase).toBe('draft')
    expect(draft.executions[0].result).toBe('cancelled')
    expect(launches).toHaveLength(0)
  })

  it('will not redirect a pending handoff after the previous worker has already stopped', async () => {
    const { service, db, stop, get } = fx
    const { id } = service.createTask({ title: 'Report', taskKind: 'relay', workspaceId: 'fixture', subgoals: [
      { id: 'one', title: 'Read' }, { id: 'two', title: 'Summarize', dependencies: ['one'], handoffTrigger: 'auto' },
    ] })
    const run = await service.dispatchTask(id)
    await service.updateSubgoalAndHandoff(id, 'one', { status: 'done' }, 'mcp')
    stop(run.conversationId)
    expect(get(id).executions[0].endedAt).toBeDefined()
    expect(db.db.prepare('SELECT state FROM task_baton_queue').get()?.state).toBe('pending')
    const batch = service.batchTasks({ taskIds: [id], action: 'set_workspace', workspaceId: 'alternate' })
    expect(batch.skippedIds).toEqual([id])
    const changed = service.updateTask(id, { workspaceId: 'alternate' })
    expect(changed.subPhase).toBe('draft')
    expect(db.db.prepare('SELECT state FROM task_baton_queue').get()?.state).toBe('cancelled')
    expect(await service.drainBatons()).toEqual([])
    expect(fx.launches).toHaveLength(1)
  })

  it('retains concurrent notes and a withdrawn approval during a metadata-only update', () => {
    const { service, get } = fx
    const { id } = make(true)
    const peer = new BoardDatabase(fx.paths.dbPath)
    try {
      const secondWindow = new BoardService(peer, fx.paths, { agentBridge: fx.bridge })
      const write = fx.db.inTransaction.bind(fx.db)
      const patch = vi.spyOn(fx.db, 'inTransaction').mockImplementationOnce((fn) => {
        secondWindow.updateTask(id, { userNotes: 'Keep my notes', handover })
        return write(fn)
      })
      service.updateTask(id, { title: 'New description' }, 'mcp')
      patch.mockRestore()
      const fresh = get(id)
      expect(fresh.userNotes).toBe('Keep my notes')
      expect(fresh.handover?.workspaceId).toBe('alternate')
      expect(fresh.approvedAt).toBeUndefined()
      expect(fresh.title).toBe('New description')
    } finally { peer.close() }
  })
})
