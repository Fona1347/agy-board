import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import type { TaskRecord } from '../src/core/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Actions on an approved plan use the version that was displayed', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  const fixed = Date.now()
  const plan = {
    title: 'Prepare totals', description: 'Review the weekly report', prompt: 'Summarise the table',
    workspaceId: 'fixture', nextAction: 'Check data',
    subgoals: [
      { id: 'a', title: 'Read', detail: 'Use the last row', stepPrompt: 'Check units' },
      { id: 'b', title: 'Write', dependencies: ['a'] },
    ],
  }
  const shown = (task: TaskRecord) => ({
    taskId: task.id, approvalDigest: task.approvalDigest, planReceipt: task.planReceipt,
  })
  const range = { startSubgoalId: 'a', endSubgoalId: 'b', expectedStepIds: ['a', 'b'] }
  const post = async (path: string, input: Record<string, unknown>) =>
    buildBoardApiRoutes(fx.service).find(r => r.path === '/api/tasks/' + path)!.handler(input)

  beforeEach(() => { fx = createRunnerFixture({ now: () => fixed }) })
  afterEach(async () => { vi.restoreAllMocks(); await fx.cleanup() })

  it.each(['prompt', 'notes', 'step', 'add', 'model', 'prefix', 'cycle'] as const)(
    'blocks direct, inline and scoped launches and grants after a same-tick change to %s', async change => {
      const { service, get, call } = fx
      for (const grant of [false, true]) {
        const task = service.createTask({ ...plan, permission: grant ? 'workspace-write' : 'read-only' })
        const { id } = task
        const args = shown(task)
        switch (change) {
          case 'prompt': service.updateTask(id, { prompt: 'Use a different table' }); break
          case 'notes': service.updateTask(id, { userNotes: 'Add a table' }); break
          case 'step': service.updateSubgoal(id, 'a', { stepPrompt: 'Use different units' }); break
          case 'add': service.addSubgoal(id, { title: 'Publish' }); break
          case 'model': service.updateTask(id, { model: 'different' }); break
          case 'prefix': service.updateTask(id, { tags: [{ name: 'dev', promptPrefix: 'Add a chart' }] }); break
          case 'cycle':
            service.transitionPhase(id, 'todo', { subPhase: 'draft' })
            service.transitionPhase(id, 'todo', { subPhase: 'ready', approvalDigest: task.approvalDigest })
        }
        const current = get(id)
        expect(current.updatedAt).toBe(task.updatedAt)
        expect(current.approvedAt).toBe(task.approvedAt)
        expect(current.approvalDigest).toBe(task.approvalDigest)
        expect(current.planReceipt).not.toBe(task.planReceipt)
        if (grant) {
          await expect(post('confirm-permission', args)).rejects.toThrow(/approval-changed/)
          expect((await call('board_app_confirm_permission', args)).error).toContain('approval-changed')
        } else {
          await expect(post('dispatch', args)).rejects.toThrow(/approval-changed/)
          expect((await call('board_dispatch', args)).error).toContain('approval-changed')
          await expect(post('run-scope', { ...args, ...range })).rejects.toThrow(/approval-changed/)
        }
        expect(get(id).permissionConfirmedAt).toBeUndefined()
        expect(get(id).runScope).toBeUndefined()
        expect(get(id).executions).toEqual([])
        expect(fx.launches).toEqual([])
      }
    },
  )

  it('rejects missing receipts in the UI but preserves automation and pin-only changes', async () => {
    const { service, call } = fx
    const task = service.createTask(plan)
    await expect(post('dispatch', { taskId: task.id })).rejects.toThrow(/approval-changed/)
    await expect(post('run-scope', { taskId: task.id, ...range })).rejects.toThrow(/approval-changed/)
    service.setUserMarks(task.id, { pin: true })
    await post('dispatch', shown(task))
    const other = service.createTask(plan)
    expect((await call('board_dispatch', { taskId: other.id })).ok).toBe(true)
    expect(fx.launches).toHaveLength(2)
  })

  it('a draft action cannot confirm the permission of a different phase', async () => {
    const task = fx.service.createTask({ ...plan, permission: 'workspace-write' })
    for (const name of ['board_app_approve_and_dispatch', 'board_app_approve_draft']) {
      expect((await fx.call(name, shown(task))).error).toContain('draft-required')
    }
    expect(fx.get(task.id).permissionConfirmedAt).toBeUndefined()
    expect(fx.launches).toEqual([])
  })

  it.each(['approve', 'permission', 'range', 'reserve'] as const)(
    'does not follow a second writer after the %s check', async mode => {
      const { db, paths, service, get, bridge } = fx
      const task = service.createTask({ ...plan, permission: mode === 'permission' ? 'workspace-write' : 'read-only' },
        mode === 'approve' ? 'mcp' : 'ui')
      const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
      try {
        const other = new BoardService(peer, paths, { agentBridge: bridge, now: () => fixed })
        const replace = () => { other.updateTask(task.id, { prompt: 'Replaced before launch' }) }
        if (mode === 'reserve') {
          const begin = db.inTransaction.bind(db)
          vi.spyOn(db, 'inTransaction').mockImplementationOnce(fn => { replace(); return begin(fn) })
          await expect(post('dispatch', shown(task))).rejects.toThrow(/dispatch-changed/)
        } else {
          vi.spyOn(service, 'syncTaskSpaceProjection').mockImplementationOnce(replace)
          if (mode === 'approve') {
            expect((await fx.call('board_app_approve_and_dispatch', shown(task))).error).toContain('approval-changed')
          } else if (mode === 'range') {
            await expect(post('run-scope', { ...shown(task), ...range })).rejects.toThrow(/approval-changed/)
          } else {
            const confirmed = service.confirmPermission(task.id, task.approvalDigest, task.planReceipt)
            expect(confirmed.prompt).toBe(task.prompt)
            await expect(post('dispatch', shown(confirmed))).rejects.toThrow(/approval-changed/)
          }
        }
        expect(get(task.id).prompt).toBe('Replaced before launch')
        expect(get(task.id).executions).toEqual([])
        expect(fx.launches).toEqual([])
      } finally { peer.close() }
    },
  )

  it('allows the other selected branch to reserve after the first one starts', async () => {
    const task = fx.service.createTask({
      ...plan, runnerMode: 'parallel', subgoals: [{ id: 'left', title: 'Left' }, { id: 'right', title: 'Right' }],
    })
    await post('dispatch', { ...shown(task), reasoningEffort: 'high' })
    expect(fx.launches).toHaveLength(2)
    expect(fx.get(task.id).executions.map(e => e.subgoalId).sort()).toEqual(['left', 'right'])
  })
})
