import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Human review of elevated access without verification commands', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  for (const action of ['approve_draft', 'approve_and_dispatch', 'confirm_permission']) {
    it.each(['permission', 'handover', 'higher', 'lower', 'workspace', 'missing'])(
      'requires the displayed settings on ' + action + ' (%s)', async (change) => {
        const { service, call, get, launches } = fx
        const original = service.createTask({
          title: 'Compare two drafts', workspaceId: 'fixture',
          permission: change === 'higher' ? 'workspace-write'
            : ['lower', 'workspace', 'missing'].includes(change) ? 'danger-full-access' : 'read-only',
        }, 'mcp')
        const taskId = original.id
        const tool = 'board_app_' + action
        if (change !== 'missing') {
          service.updateTask(taskId, change === 'handover'
            ? { handover: { permission: 'danger-full-access', references: [] } }
            : change === 'workspace' ? { handover: { workspaceId: 'fixture', references: [] } }
              : { permission: change === 'lower' ? 'workspace-write' : 'danger-full-access' }, 'mcp')
        }
        const result = await call(tool, { taskId, planReceipt: get(taskId).planReceipt, approvalDigest: change === 'missing' ? undefined : original.approvalDigest })
        expect(result.error).toContain('approval-changed')
        const current = get(taskId)
        expect(current.permissionConfirmedAt).toBeUndefined()
        expect(current.approvedAt).toBeUndefined()
        expect(current.subPhase).toBe('draft')
        expect(launches).toEqual([])
        expect(current.approvalDigest).toMatch(/^[0-9a-f]{64}$/)
        expect((await call(tool, { taskId, planReceipt: current.planReceipt, approvalDigest: current.approvalDigest })).ok).toBe(true)
        const confirmed = get(taskId)
        expect(confirmed.permissionConfirmedAt).toBeDefined()
        expect(confirmed.approvedAt !== undefined).toBe(action !== 'confirm_permission')
        expect(launches.length).toBe(action === 'approve_and_dispatch' ? 1 : 0)
      },
    )
  }

  it('does not accept an elevated grant copied from another draft', async () => {
    const make = () => fx.service.createTask({ title: 'Two reports', workspaceId: 'fixture', permission: 'workspace-write' }, 'mcp')
    const first = make(), second = make()
    const response = await fx.call('board_app_approve_and_dispatch', { taskId: second.id, planReceipt: second.planReceipt, approvalDigest: first.approvalDigest })
    expect(response.error).toContain('approval-changed')
    expect(fx.get(second.id).permissionConfirmedAt).toBeUndefined()
    expect(fx.launches).toEqual([])
  })

  it('checks the same workspace in the write transaction while preserving an unrelated edit', () => {
    const { service, get, paths } = fx
    const original = service.createTask({ title: 'Read the report', permission: 'workspace-write', workspaceId: 'fixture' })
    const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      const another = new BoardService(peer, paths, { agentBridge: fx.bridge })
      another.updateTask(original.id, { permission: 'danger-full-access' })
      expect(() => service.confirmPermission(original.id, original.approvalDigest ?? null)).toThrow(/approval-changed/)
      const current = get(original.id)
      expect(current.permissionConfirmedAt).toBeUndefined()
      another.updateTask(original.id, { userNotes: 'Keep the footnote.' })
      const confirmed = service.confirmPermission(original.id, current.approvalDigest)
      expect(confirmed.userNotes).toBe('Keep the footnote.')
      expect(confirmed.permissionConfirmedAt).toBeDefined()
    } finally { peer.close() }
  })

  it('keeps ordinary read-only approval available without a special access prompt', async () => {
    const task = fx.service.createTask({ title: 'Read the report', workspaceId: 'fixture', permission: 'read-only' }, 'mcp')
    expect(task.approvalDigest).toBeUndefined()
    expect((await fx.call('board_app_approve_draft', { taskId: task.id, planReceipt: task.planReceipt })).ok).toBe(true)
    expect(fx.get(task.id).approvedAt).toBeDefined()
    expect(fx.get(task.id).permissionConfirmedAt).toBeUndefined()
  })
})
