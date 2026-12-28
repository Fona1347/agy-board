import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskRecord } from '../src/core/types.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Human steps apply to the plan shown in the board or inline card', () => {
  const fixed = Date.now()
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture({ now: () => fixed }) })
  afterEach(async () => { vi.restoreAllMocks(); await fx.cleanup() })

  function relay(manual = false) {
    return fx.service.createTask({
      title: 'Check totals', taskKind: 'relay', workspaceId: 'fixture',
      subgoals: [
        { id: 'read', title: 'Read table A', assignee: manual ? 'agent' : 'human', gateMode: manual ? 'manual' : 'auto' },
        { id: 'write', title: 'Publish report', assignee: 'agent', handoffTrigger: 'auto', dependencies: ['read'] },
      ],
    })
  }

  const change = (task: TaskRecord, status: 'done' | 'open' = 'done', receipt = task.planReceipt) =>
    buildBoardApiRoutes(fx.service).find(r => r.path === '/api/tasks/subgoal/update')!.handler({
      taskId: task.id, subgoalId: 'read', planReceipt: receipt, patch: { status },
    })

  const inline = (task: TaskRecord, status: 'done' | 'open' = 'done', receipt = task.planReceipt) =>
    fx.call('board_app_human_step', { taskId: task.id, subgoalId: 'read', planReceipt: receipt, status })

  it.each(['step', 'successor', 'notes', 'additional step', 'approval cycle'])(
    'does not complete or hand off after a change to the %s in the same millisecond', async edit => {
      const { service, get, launches } = fx
      const shown = relay(edit === 'successor')
      const { id } = shown
      if (edit === 'step') service.updateSubgoal(id, 'read', { title: 'Read table B' })
      if (edit === 'successor') service.updateSubgoal(id, 'write', { stepPrompt: 'Publish chart instead' })
      if (edit === 'notes') service.updateTask(id, { userNotes: 'Use the archived copy' })
      if (edit === 'additional step') service.addSubgoal(id, { title: 'Verify dates' })
      if (edit === 'approval cycle') {
        service.transitionPhase(id, 'todo', { subPhase: 'draft' })
        service.transitionPhase(id, 'todo', { subPhase: 'ready' })
      }
      const fresh = get(id)
      expect(fresh.updatedAt).toBe(shown.updatedAt)
      await expect(change(shown)).rejects.toThrow(/approval-changed/)
      expect((await inline(shown)).error).toContain('approval-changed')
      expect(await service.drainBatons(id)).toEqual([])
      expect(get(id).planReceipt).toBe(fresh.planReceipt)
      expect(get(id).subgoals[0].status).toBe('open')
      expect(launches).toHaveLength(0)
      service.setUserMarks(id, { pin: true })
      expect((await inline(fresh)).ok).toBe(true)
      await service.drainBatons(id)
      expect(launches).toHaveLength(1)
    },
  )

  it('requires a displayed plan for either control, even with a manual gate', async () => {
    const shown = relay(true)
    await expect(change(shown, 'done', '')).rejects.toThrow(/approval-changed/)
    expect((await inline(shown, 'done', '')).ok).toBe(false)
    expect(fx.launches).toHaveLength(0)
    await change(shown)
    expect(fx.get(shown.id).subgoals[0].status).toBe('done')
    expect(fx.launches).toHaveLength(1)
  })

  it('rechecks a human decision inside the write transaction', async () => {
    const { service, db, paths, bridge, get } = fx
    const shown = relay()
    const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(peer, paths, { agentBridge: bridge, now: () => fixed })
      const begin = db.inTransaction.bind(db)
      vi.spyOn(db, 'inTransaction').mockImplementationOnce(fn => {
        other.updateTask(shown.id, { userNotes: 'Hold this report' })
        return begin(fn)
      })
      await expect(change(shown)).rejects.toThrow(/approval-changed/)
      expect(get(shown.id).userNotes).toBe('Hold this report')
      expect(get(shown.id).subgoals[0].status).toBe('open')
      expect(await service.drainBatons(shown.id)).toEqual([])
      expect(fx.launches).toHaveLength(0)
    } finally { peer.close() }
  })

  it.each(['direct', 'indirect', 'unrelated'])('protects a %s prerequisite during an active handoff', async relation => {
    const { service, get } = fx
    const { id } = service.createTask({
      title: 'Report', taskKind: 'relay', workspaceId: 'fixture', subgoals: [
        { id: 'read', title: 'Read A', assignee: 'human' },
        { id: 'check', title: 'Check B', assignee: 'human', dependencies: relation === 'indirect' ? ['read'] : [] },
        { id: 'write', title: 'Publish', assignee: 'agent', handoffTrigger: 'auto',
          dependencies: relation === 'direct' ? ['read', 'check'] : ['check'] },
      ],
    })
    await change(get(id))
    await service.updateSubgoalAndHandoff(id, 'check', { status: 'done' })
    const shown = get(id)
    expect(fx.launches).toHaveLength(1)
    if (relation === 'unrelated') {
      await change(shown, 'open')
      expect(get(id).subgoals[0].status).toBe('open')
    } else {
      await expect(change(shown, 'open')).rejects.toThrow(/step-in-use/)
      expect((await inline(shown, 'open')).error).toContain('step-in-use')
      expect(() => service.updateSubgoal(id, 'read', { expectedRefs: ['replacement.csv'] })).toThrow(/step-in-use/)
      expect(() => service.deleteSubgoal(id, 'read')).toThrow(/step-in-use/)
      expect(get(id).planReceipt).toBe(shown.planReceipt)
      const worker = shown.executions[0].conversationId
      if (!worker) throw new Error('Expected a confirmed handoff to the report worker')
      fx.asCaller(worker)
      expect((await fx.call('board_subgoal_update', { taskId: id, subgoalId: 'write', status: 'done' })).ok).toBe(true)
      fx.stop(worker)
      fx.asCaller()
      expect((await inline(get(id), 'open')).ok).toBe(true)
    }
  })
})
