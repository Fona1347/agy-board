import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import type { TaskRecord } from '../src/core/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Human approval is bound to the draft that was displayed', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  const base = {
    title: 'Read totals', description: 'Prepare the report', prompt: 'Summarise weekly results',
    workspaceId: 'fixture', nextAction: 'Check the table', permission: 'read-only',
  } as const
  const step = { id: 'read', title: 'Read results', detail: 'Use last week', stepPrompt: 'Check the units' }
  const second = { id: 'write', title: 'Write', dependencies: ['read'] }
  const shown = (task: TaskRecord) => ({ taskId: task.id, planReceipt: task.planReceipt, approvalDigest: task.approvalDigest })
  const promote = (input: Record<string, unknown>) =>
    buildBoardApiRoutes(fx.service).find(r => r.path === '/api/tasks/transition')!.handler({
      ...input, phase: 'todo', subPhase: 'ready',
    })
  beforeEach(() => { fx = createRunnerFixture({ now: () => 1_900_000_000_000 }) })
  afterEach(async () => fx.cleanup())

  it.each(['title', 'prompt', 'description', 'nextAction', 'userNotes', 'stepPrompt', 'detail', 'add', 'schedule', 'workspace', 'mode', 'prefix', 'comment', 'ref'] as const)(
    'rejects a changed %s even at the same timestamp and with unchanged commands', async field => {
      const { get, service, call } = fx
      const t = service.createTask({ ...base, subgoals: [step, second] }, 'mcp')
      const args = shown(t)
      if (field === 'add') service.addSubgoal(t.id, { title: 'Add totals' }, 'mcp')
      else if (field === 'prefix') service.updateTask(t.id, { tags: [{ name: 'Totals', promptPrefix: 'Include Q4.' }] })
      else if (field === 'comment') service.addTaskComment(t.id, { bodyMd: 'Include Q4.' })
      else if (field === 'ref') service.addTaskRef(t.id, { kind: 'file', target: 'totals.csv' })
      else if (field === 'workspace') service.updateTask(t.id, { workspacePath: fx.root })
      else if (field === 'schedule') service.setTaskSchedule(t.id, { action: 'dispatch', mode: 'cron', cron: '0 8 * * *', enabled: true })
      else if (field === 'stepPrompt' || field === 'detail') service.updateSubgoal(t.id, step.id, { [field]: 'Use next week' }, 'mcp')
      else service.updateTask(t.id, { [field]: 'Different instructions' }, field === 'userNotes' ? 'ui' : 'mcp')
      const current = get(t.id)
      expect(current.updatedAt).toBe(t.updatedAt)
      expect(current.approvalDigest).toBe(t.approvalDigest)
      expect(() => promote(args)).toThrow(/approval-changed/)
      for (const tool of ['board_app_approve_draft', 'board_app_approve_and_dispatch']) {
        expect((await call(tool, args)).error).toContain('approval-changed')
      }
      expect(fx.launches).toEqual([])
      expect(get(t.id).approvedAt).toBeUndefined()
      expect(get(t.id).subPhase).toBe('draft')
      expect(args.planReceipt).toMatch(/^[0-9a-f]{64}$/)
      expect(current.planReceipt).not.toBe(args.planReceipt)
      expect(promote(shown(current))).toMatchObject({ task: { subPhase: 'ready' } })
    },
  )

  it.each(['http', 'approve', 'dispatch', 'grant'] as const)(
    'checks %s before granting elevated permissions or accepting a command', async action => {
      const { service, call, get } = fx
      const task = service.createTask({
        ...base, permission: 'workspace-write', subgoals: [{ ...step, verifyCmd: 'node --version' }],
      }, 'mcp')
      const current = service.updateTask(task.id, { prompt: 'Include another folder' }, 'mcp')
      expect(task.approvalDigest).toEqual(current.approvalDigest)
      const args = shown(task)
      if (action === 'http') expect(() => promote(args)).toThrow(/approval-changed/)
      else {
        const name = action === 'approve' ? 'approve_draft' : action === 'dispatch' ? 'approve_and_dispatch' : 'confirm_permission'
        expect((await call('board_app_' + name, args)).error).toContain('approval-changed')
      }
      expect(get(task.id).permissionConfirmedAt).toBeUndefined()
      expect(get(task.id).approvedAt).toBeUndefined()
      expect(fx.launches).toEqual([])
      const row = fx.db.db.prepare('SELECT approved_command_hash FROM task_subgoals WHERE task_id=?').get(task.id)
      expect(row?.approved_command_hash).toBeNull()
      const result = await call('board_app_approve_draft', shown(get(task.id)))
      expect(result.ok).toBe(true)
      expect(get(task.id).permissionConfirmedAt).toBeDefined()
      expect(get(task.id).approvedAt).toBeDefined()
    },
  )

  it('requires a current receipt for a plain draft, including a newly withdrawn copy', async () => {
    const { service, get, call } = fx
    const t = service.createTask(base, 'mcp')
    const sibling = service.createTask(base, 'mcp')
    expect(t.approvalDigest).toBeUndefined()
    expect(() => promote({ taskId: t.id })).toThrow(/approval-changed/)
    expect(() => promote({ ...shown(sibling), taskId: t.id })).toThrow(/approval-changed/)
    expect((await call('board_app_approve_and_dispatch', { taskId: t.id })).error).toContain('approval-changed')
    expect(promote(shown(t))).toMatchObject({ task: { subPhase: 'ready' } })
    const withdrawn = service.transitionPhase(t.id, 'todo', { subPhase: 'draft' })
    expect(withdrawn.planReceipt).not.toBe(t.planReceipt)
    expect(() => promote(shown(t))).toThrow(/approval-changed/)
    expect((await call('board_app_approve_draft', shown(t))).error).toContain('approval-changed')
    expect(get(t.id).approvedAt).toBeUndefined()
    expect((await call('board_app_approve_draft', shown(withdrawn))).ok).toBe(true)
  })

  it('accepts the displayed version after a pin, without showing an access prompt', async () => {
    const { service, get, call } = fx
    const t = service.createTask(base, 'mcp')
    service.setUserMarks(t.id, { pin: true })
    expect(get(t.id).planReceipt).toBe(t.planReceipt)
    expect((await call('board_app_approve_and_dispatch', shown(t))).ok).toBe(true)
    expect(fx.launches).toHaveLength(1)
    expect(get(t.id).permissionConfirmedAt).toBeUndefined()
  })

  it('cannot inject a different next action in the approval request', () => {
    const task = fx.service.createTask(base, 'mcp')
    expect(() => promote({ ...shown(task), nextAction: 'New scope' })).toThrow(/approval-changed/)
    expect(fx.get(task.id).nextAction).toBe(base.nextAction)
    expect(fx.get(task.id).subPhase).toBe('draft')
  })

  it.each(['http', 'app', 'grant'] as const)('checks the live draft under the same writer lock on %s', async action => {
    const { db, paths, service, bridge, call, get } = fx
    const task = service.createTask({ ...base, permission: 'workspace-write' }, 'mcp')
    const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(peer, paths, { agentBridge: bridge })
      const begin = db.inTransaction.bind(db)
      vi.spyOn(db, 'inTransaction').mockImplementationOnce(fn => {
        other.updateTask(task.id, { prompt: 'Replace the plan' }, 'mcp')
        return begin(fn)
      })
      if (action === 'http') expect(() => promote(shown(task))).toThrow(/approval-changed/)
      else {
        const result = await call(action === 'grant' ? 'board_app_confirm_permission' : 'board_app_approve_and_dispatch', shown(task))
        expect(result.error).toContain('approval-changed')
      }
      expect(get(task.id)).toMatchObject({ subPhase: 'draft', prompt: 'Replace the plan' })
      expect(get(task.id).approvedAt).toBeUndefined()
      expect(get(task.id).permissionConfirmedAt).toBeUndefined()
      expect(fx.launches).toEqual([])
    } finally { peer.close() }
  })
})
