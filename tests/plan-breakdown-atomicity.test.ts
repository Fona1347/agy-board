import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunScope } from '../src/host/run-scope.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Plan creation and replacement commit together', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  const base = { title: 'Prepare report', workspaceId: 'fixture' }
  const a = { id: 'a', title: 'Collect results' }
  const b = { id: 'b', title: 'Write summary', dependencies: ['a'] }
  const invalid = [
    ['empty', []], ['unknown dependency', [b]], ['blank title', [{ ...a, title: '  ' }]],
    ['duplicate id', [a, a]], ['cycle', [{ ...a, dependencies: ['b'] }, b]],
    ['invalid reference', [a, { ...b, expectedRefs: ['../outside.txt'] }]],
    ['invalid directory', [a, { ...b, sandboxDir: '../outside' }]],
    ['invalid command', [a, { ...b, verifyCmd: 'node --version\nnode --version' }]],
    ['invalid clock', [a, { ...b, reminderTime: '28:00' }]],
  ] satisfies Array<[string, Parameters<BoardService['planBreakdown']>[0]['subgoals']]>
  const state = () => ({
    tasks: fx.db.listTasks({ includeArchived: true }),
    events: fx.db.db.prepare('SELECT * FROM task_events ORDER BY rowid').all(),
    revision: fx.db.getRevision(),
  })
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  it.each(invalid)('leaves no task, event, or partial replacement for %s', (_label, subgoals) => {
    const { service } = fx
    const existing = service.createTask({ ...base, subgoals: [a, b] }, 'mcp')
    const before = state()
    const projection = vi.spyOn(service, 'syncTaskSpaceProjection')
    for (const target of [base, { taskId: existing.id, replace: true }]) {
      expect(() => service.planBreakdown({ ...target, subgoals })).toThrow()
      expect(state()).toEqual(before)
    }
    expect(projection).not.toHaveBeenCalled()
  })

  it('rejects bad plans across HTTP and MCP without publishing a task', async () => {
    const before = state()
    const endpoint = buildBoardApiRoutes(fx.service).find(r => r.path === '/api/tasks/plan-breakdown')!
    const body = { ...base, subgoals: [b] }
    expect(() => endpoint.handler(body)).toThrow(/invalid-subgoal-deps/)
    expect((await fx.call('board_plan_breakdown', body)).ok).toBe(false)
    expect(state()).toEqual(before)
    expect(fx.launches).toEqual([])
  })

  it.each(['ui', 'mcp'] as const)('publishes only a complete plan and one revision for %s', source => {
    const { db, paths, bridge } = fx
    const revisions: number[] = []
    const service = new BoardService(db, paths, { agentBridge: bridge, onChanged: n => { revisions.push(n) } })
    const projection = vi.spyOn(service, 'syncTaskSpaceProjection')
    const previous = db.getRevision()
    const task = service.planBreakdown({ ...base, subgoals: [a, b] }, source)
    expect(task.subPhase).toBe(source === 'ui' ? 'ready' : 'draft')
    expect(task.approvedAt !== undefined).toBe(source === 'ui')
    expect(task.subgoals.map(s => s.id)).toEqual(['a', 'b'])
    expect(task.subgoals[1].dependencies).toEqual(['a'])
    expect(service.listTaskEvents(task.id).map(e => e.kind).sort()).toEqual(['plan_breakdown', 'task_created'])
    expect(projection).toHaveBeenCalledTimes(1)
    expect(revisions).toEqual([previous + 1])
    expect(db.getRevision()).toBe(previous + 1)
  })

  it('rolls back a cancelled publication even after assigning a new task ID', () => {
    const before = state()
    expect(() => fx.service.planBreakdown({ ...base, subgoals: [a, b] }, 'mcp', () => {
      throw new Error('Plan superseded')
    })).toThrow(/superseded/)
    expect(state()).toEqual(before)
  })

  it('loads the current dependency graph under the same writer lock as the append', () => {
    const { db, service, paths, get, bridge } = fx
    const { id } = service.createTask({ ...base, subgoals: [a] }, 'mcp')
    const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(peer, paths, { agentBridge: bridge })
      const begin = db.inTransaction.bind(db)
      const change = vi.spyOn(db, 'inTransaction').mockImplementationOnce(fn => {
        other.deleteSubgoal(id, a.id)
        return begin(fn)
      })
      expect(() => service.planBreakdown({ taskId: id, subgoals: [b] })).toThrow(/invalid-subgoal-deps/)
      expect(change).toHaveBeenCalled()
      expect(get(id).subgoals).toEqual([])
    } finally { peer.close() }
  })

  it('does not append across a newly selected range', () => {
    const { db, service, paths, get, bridge } = fx
    const { id } = service.createTask({ ...base, subgoals: [a, b] })
    const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(peer, paths, { agentBridge: bridge })
      const begin = db.inTransaction.bind(db)
      vi.spyOn(db, 'inTransaction').mockImplementationOnce(fn => {
        const scope = createRunScope(other.getTask(id)!, {
          startSubgoalId: 'a', endSubgoalId: 'a', expectedStepIds: ['a'],
        }, Date.now())
        peer.db.prepare('UPDATE tasks SET run_scope=? WHERE id=?').run(JSON.stringify(scope), id)
        return begin(fn)
      })
      expect(() => service.planBreakdown({ taskId: id, subgoals: [{ title: 'Publish' }] })).toThrow(/scope/)
      expect(get(id).runScope?.subgoalIds).toEqual(['a'])
      expect(get(id).subgoals.map(s => s.id)).toEqual(['a', 'b'])
    } finally { peer.close() }
  })
})
