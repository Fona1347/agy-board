import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import type { TaskRecord } from '../src/core/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('List approval is bound to the selected plans', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  const base = { title: 'Prepare results', workspaceId: 'fixture', permission: 'read-only' } as const
  const draft = () => fx.service.createTask(base, 'mcp')
  const ready = (...tasks: TaskRecord[]) => ({
    action: 'set_sub_phase' as const, subPhase: 'ready' as const,
    taskIds: tasks.map(t => t.id), planReceipts: Object.fromEntries(tasks.map(t => [t.id, t.planReceipt])),
  })
  const post = (input: Record<string, unknown>) =>
    buildBoardApiRoutes(fx.service).find(r => r.path === '/api/tasks/batch')!.handler(input)
  beforeEach(() => { fx = createRunnerFixture({ now: () => 1_900_000_000_000 }) })
  afterEach(async () => fx.cleanup())

  it.each(['service', 'http'])('only approves fresh, ordinary drafts through %s', async via => {
    const { service, get } = fx
    const ordinary = draft()
    const changed = draft()
    const elevated = service.createTask({ ...base, permission: 'workspace-write' }, 'mcp')
    const inherited = service.createTask({
      ...base, handover: { references: [], permission: 'danger-full-access' },
    }, 'mcp')
    const handover = service.createTask({ ...base, handover: { references: [], workspaceId: 'fixture' } }, 'mcp')
    const command = service.createTask({ ...base, subgoals: [{ title: 'Check runtime', verifyCmd: 'node --version' }] }, 'mcp')
    const skipped = [changed, elevated, inherited, handover, command]
    service.updateTask(changed.id, { prompt: 'Include a second period' }, 'mcp')
    service.setUserMarks(ordinary.id, { pin: true })
    const input = ready(ordinary, ...skipped, ordinary)
    const result = via === 'http' ? await post(input) : service.batchTasks(input)
    expect(result).toMatchObject({ affectedIds: [ordinary.id], skippedIds: skipped.map(t => t.id) })
    expect(get(ordinary.id).approvedAt).toBeDefined()
    for (const task of skipped) {
      expect(get(task.id).subPhase).toBe('draft')
      expect(get(task.id).approvedAt).toBeUndefined()
      expect(get(task.id).permissionConfirmedAt).toBeUndefined()
    }
    expect(fx.launches).toEqual([])
    expect(await post(ready(get(changed.id)))).toMatchObject({ affectedIds: [changed.id], skippedIds: [] })
  })

  it.each(['missing', 'wrong task', 'array', 'number', 'old cycle', 'same request twice'])(
    'skips an invalid selection (%s) without silently minting a fresh receipt', async issue => {
      const task = draft()
      const input = ready(task)
      if (issue === 'old cycle' || issue === 'same request twice') {
        expect(fx.service.batchTasks(input).affectedIds).toEqual([task.id])
        if (issue === 'old cycle') fx.service.transitionPhase(task.id, 'todo', { subPhase: 'draft' })
      }
      const planReceipts = issue === 'missing' ? undefined : issue === 'wrong task' ? { [task.id]: draft().planReceipt }
        : issue === 'number' ? 42 : issue === 'array' ? [task.planReceipt] : input.planReceipts
      const before = fx.get(task.id)
      expect(await post({ ...input, planReceipts })).toMatchObject({ affectedIds: [], skippedIds: [task.id] })
      expect(fx.get(task.id)).toEqual(before)
    },
  )

  it('preserves the human-only boundary, ideas and ordinary Backlog transitions', () => {
    const { service, get } = fx
    const task = draft()
    expect(service.batchTasks(ready(task), 'mcp').skippedIds).toEqual([task.id])
    const idea = service.createTask({ ...base, subPhase: 'idea' })
    expect(service.batchTasks(ready(idea)).skippedIds).toEqual([idea.id])
    expect(service.batchTasks({ taskIds: [task.id], action: 'set_sub_phase', subPhase: 'backlog' }).affectedIds).toEqual([task.id])
    expect(service.batchTasks(ready(task)).skippedIds).toEqual([task.id])
    expect(service.batchTasks(ready(get(task.id))).affectedIds).toEqual([task.id])
    expect(get(task.id).subPhase).toBe('ready')
  })

  it.each(['close', 'archive', 'unarchive', 'delete', 'set_sub_phase', 'set_workspace'])(
    'checks the whole selection before %s, including repeated archive cycles', action => {
      const { service, get } = fx
      const create = () => {
        const task = service.createTask(base)
        return action === 'unarchive' ? service.archiveTask(task.id) : task
      }
      const a = create()
      const b = create()
      const input = { ...ready(a, b), action, subPhase: 'backlog', workspaceId: null, workspacePath: null }
      expect(() => post({ ...input, planReceipts: undefined })).toThrow(/approval-changed/)
      expect(() => post({ ...input, planReceipts: { [a.id]: a.planReceipt } })).toThrow(/approval-changed/)
      if (action === 'unarchive') {
        service.restoreTask(b.id)
        service.archiveTask(b.id)
      } else {
        service.archiveTask(b.id)
        service.restoreTask(b.id)
      }
      const b2 = get(b.id)
      expect(b2.archivedAt).toBe(b.archivedAt)
      expect(b2.planReceipt).not.toBe(b.planReceipt)
      expect(() => post(input)).toThrow(/approval-changed/)
      expect(get(a.id).planReceipt).toBe(a.planReceipt)
      expect(get(b.id).planReceipt).toBe(b2.planReceipt)
      service.setUserMarks(a.id, { pin: true })
      expect(post({ ...input, planReceipts: ready(a, b2).planReceipts })).toMatchObject({ affectedIds: [a.id, b.id] })
    },
  )

  it.each(['delete', 'archive', 'restore'])('prevents stale single-card %s at the write boundary', action => {
    const { service, db, paths, get, bridge } = fx
    const created = service.createTask(base)
    const task = action === 'restore' ? service.archiveTask(created.id) : created
    const apply = buildBoardApiRoutes(service).find(r => r.path === '/api/tasks/' + action)!.handler
    const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      expect(() => apply({ taskId: task.id })).toThrow(/approval-changed/)
      const other = new BoardService(peer, paths, { agentBridge: bridge })
      const begin = db.inTransaction.bind(db)
      vi.spyOn(db, 'inTransaction').mockImplementationOnce(fn => {
        other.addTaskRef(task.id, { kind: 'file', target: 'totals.csv' })
        return begin(fn)
      })
      expect(() => apply({ taskId: task.id, planReceipt: task.planReceipt })).toThrow(/approval-changed/)
      const live = get(task.id)
      expect(live.archivedAt).toBe(task.archivedAt)
      expect(live.refs).toHaveLength(1)
      expect(apply({ taskId: task.id, planReceipt: live.planReceipt })).toMatchObject({ ok: true })
    } finally { peer.close() }
  })

  it('checks each receipt after taking the write lock, including a changed appointment', () => {
    const { db, paths, bridge, service, get } = fx
    const task = draft()
    const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(peer, paths, { agentBridge: bridge })
      const begin = db.inTransaction.bind(db)
      vi.spyOn(db, 'inTransaction').mockImplementationOnce(fn => {
        other.setTaskSchedule(task.id, { enabled: true, mode: 'cron', cron: '0 9 * * *', action: 'dispatch' })
        return begin(fn)
      })
      expect(service.batchTasks(ready(task)).skippedIds).toEqual([task.id])
      expect(get(task.id).approvedAt).toBeUndefined()
      expect(get(task.id).subPhase).toBe('draft')
    } finally { peer.close() }
  })
})
