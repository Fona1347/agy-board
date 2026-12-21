import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type RunScopeRequest, type RunnerMode } from '../src/core/index.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Selected run boundaries on the native runner', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => { await fx.cleanup() })

  const span: RunScopeRequest = { startSubgoalId: 'b', endSubgoalId: 'c' }
  const plan = (runnerMode: RunnerMode = 'goal_continuous') => fx.service.createTask({
    title: 'Range trial', workspaceId: 'fixture', runnerMode, subgoals: [
      { id: 'a', title: 'Unselected setup' },
      { id: 'b', title: 'Check data', detail: 'Inspect units' },
      { id: 'c', title: 'Plot', stepPrompt: 'Show both axes' },
      { id: 'd', title: 'Unselected writeup', handoffTrigger: 'auto' },
    ],
  })
  const done = (taskId: string, subgoalId: string) => fx.call('board_subgoal_update', { taskId, subgoalId, status: 'done' })
  const expectParked = async (taskId: string) => {
    const task = fx.get(taskId)
    expect(task).toMatchObject({ phase: 'needs_you', subPhase: 'needs_input', runScope: { finishedAt: expect.any(Number) } })
    expect(task.subgoals.at(-1)?.status).toBe('open')
    expect(task.executions.every((e) => e.endedAt !== undefined)).toBe(true)
    expect(await fx.service.drainBatons()).toEqual([])
    await expect(fx.service.dispatchTask(taskId)).rejects.toThrow(/scope-parked/)
    expect((await fx.call('next_ready_task', { includeNeedsYou: true })).task).toBeNull()
  }

  it('filters the next instruction, persists the same inclusive boundary across processes and stops before unrelated work', async () => {
    const task = plan()
    const scoped = await fx.service.startRunScope(task.id, span)
    const worker = scoped.executions[0].conversationId!
    expect(scoped.runScope?.subgoalIds).toEqual(['b', 'c'])
    expect(scoped.executions[0].runScope).toEqual(scoped.runScope)
    expect(scoped.executions[0].contractSnapshot?.subgoals.map((s) => s.id)).toEqual(['b', 'c'])
    expect(fx.launches[0].prompt).toContain('Stop after c')
    expect(fx.launches[0].prompt).toContain('Inspect units')
    expect(fx.launches[0].prompt).not.toContain('Unselected')
    fx.asCaller(worker)
    const session = JSON.stringify(fx.service.handleHookEvent({ hookEventName: 'SessionStart', conversationId: worker }))
    expect(session).toContain('Stop after c')
    expect(session).toContain('Inspect units')
    expect(session).not.toContain('Unselected')
    const first = await done(task.id, 'b')
    expect(first.nextStep.id).toBe('c')
    expect(first.instruction).toContain('Show both axes')
    expect(first.instruction).not.toContain('Unselected')
    const otherDb = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(otherDb, fx.paths, { agentBridge: fx.bridge })
      const verdict = other.handleHookEvent({ hookEventName: 'Stop', conversationId: worker, terminationReason: 'NO_TOOL_CALL' })
      expect(verdict).toMatchObject({ decision: 'continue', reason: expect.stringContaining('Stop after c') })
      expect(JSON.stringify(verdict)).not.toContain('Unselected')
    } finally { otherDb.close() }
    const result = await done(task.id, 'c')
    expect(result).toMatchObject({ ok: true, stop: true })
    expect(result.nextStep).toBeUndefined()
    expect(fx.stop(worker, { terminationReason: 'MAX_INVOCATIONS' }).decision).toBe('allow')
    expect(fx.get(task.id).subgoals.map((s) => s.status)).toEqual(['open', 'done', 'done', 'open'])
    await expectParked(task.id)
    expect((await done(task.id, 'd')).ok).toBe(false)
    expect(fx.service.handleHookEvent({ hookEventName: 'PreToolUse', conversationId: worker,
      toolCall: { name: 'write_to_file', args: { TargetFile: 'later.md' } },
    }).decision).toBe('deny')
    expect(() => fx.service.releaseRunScope(task.id, 'stale')).toThrow(/scope-changed/)
    const restored = fx.service.releaseRunScope(task.id, scoped.runScope!.id)
    expect(restored.runScope).toBeUndefined()
    expect(fx.launches).toHaveLength(1)
    expect((await done(task.id, 'd')).ok).toBe(false)
  })

  it('does not leak a selection through dispatch, plan edits, a stale UI, MCP or an automatic schedule', async () => {
    const task = plan()
    await expect(fx.service.startRunScope(task.id, { ...span, endSubgoalId: 'a' })).rejects.toThrow(/invalid-run-scope/)
    await expect(fx.service.startRunScope(task.id, { ...span, expectedStepIds: ['b'] })).rejects.toThrow(/scope-changed/)
    fx.service.updateSubgoal(task.id, 'b', { dependencies: ['a'] })
    await expect(fx.service.startRunScope(task.id, span)).rejects.toThrow(/subgoal-blocked/)
    expect(fx.get(task.id).runScope).toBeUndefined()
    fx.service.updateSubgoal(task.id, 'a', { status: 'done' })
    const running = await fx.service.startRunScope(task.id, span)
    const id = running.executions.at(-1)!.conversationId!
    fx.asCaller(id)
    expect((await done(task.id, 'c')).ok).toBe(false)
    expect((await done(task.id, 'd')).ok).toBe(false)
    expect(() => fx.service.addSubgoal(task.id, { title: 'Unexpected' })).toThrow(/scope-active/)
    expect(() => fx.service.deleteSubgoal(task.id, 'c')).toThrow(/scope-active/)
    expect(() => fx.service.updateTask(task.id, { runnerMode: 'parallel' })).toThrow(/scope-active/)
    expect(() => fx.service.updateTask(task.id, { taskKind: 'human' })).toThrow(/scope-active/)
    expect(() => fx.service.reorderSubgoals(task.id, ['c', 'b'])).toThrow(/scope-active/)
    expect(() => fx.service.releaseRunScope(task.id, running.runScope!.id)).toThrow(/scope-busy/)
    await expect(fx.service.dispatchTask(task.id, { subgoalId: 'd' })).rejects.toThrow(/outside-run-scope/)
    await expect(fx.service.dispatchTask(task.id, { source: 'scheduler' })).rejects.toThrow(/scope-parked/)
    expect(fx.launches).toHaveLength(1)
  })

  it('refuses to reopen previous results or execute a draft without explicit human authorization', async () => {
    const task = plan()
    fx.service.transitionPhase(task.id, 'todo', { subPhase: 'draft' })
    await expect(fx.service.startRunScope(task.id, span)).rejects.toThrow(/draft-not-approved/)
    fx.service.transitionPhase(task.id, 'todo', { subPhase: 'ready' })
    for (const sg of task.subgoals) fx.service.updateSubgoal(task.id, sg.id, { status: 'done' })
    await expect(fx.service.startRunScope(task.id, span)).rejects.toThrow(/rerun-confirmation-required/)
    fx.service.transitionPhase(task.id, 'closed', { subPhase: 'done' })
    const running = await fx.service.startRunScope(task.id, { ...span, rerun: true })
    expect(running.subgoals.map((s) => s.status)).toEqual(['done', 'open', 'open', 'done'])
    expect(running.completedAt).toBeUndefined()
    fx.asCaller(running.executions.at(-1)!.conversationId)
    await done(task.id, 'b')
    await done(task.id, 'c')
    expect(fx.get(task.id).subPhase).toBe('review')
    expect(fx.get(task.id).runScope?.finishedAt).toBeDefined()
  })

  it('requires the displayed command and complete range in the HTTP action, including on a manual end step', async () => {
    const task = fx.service.createTask({ title: 'Verify selection', taskKind: 'relay', workspaceId: 'fixture',
      subgoals: [{ id: 'b', title: 'Inspect', assignee: 'human' }, { id: 'c', title: 'Check', verifyCmd: 'node --version' }] })
    expect(task.approvalDigest).toBeTruthy()
    const routes = buildBoardApiRoutes(fx.service)
    const start = routes.find((r) => r.path === '/api/tasks/run-scope')!.handler
    const args = { taskId: task.id, startSubgoalId: 'b', endSubgoalId: 'b', expectedStepIds: ['b'] }
    await expect(start(args)).rejects.toThrow(/approval-changed/)
    await expect(start({ ...args, approvalDigest: task.approvalDigest, expectedStepIds: [] })).rejects.toThrow(/scope-changed/)
    await expect(start({ ...args, approvalDigest: task.approvalDigest })).rejects.toThrow(/approval-changed/)
    await start({ ...args, approvalDigest: task.approvalDigest, planReceipt: task.planReceipt })
    const scoped = fx.get(task.id)
    expect(scoped.subPhase).toBe('human_turn')
    await fx.service.updateSubgoalAndHandoff(task.id, 'b', { status: 'done' })
    await expectParked(task.id)
    routes.find((r) => r.path === '/api/tasks/run-scope/release')!.handler({ taskId: task.id, scopeId: scoped.runScope!.id })
    expect(fx.get(task.id).runScope).toBeUndefined()
    expect(fx.launches).toHaveLength(0)
  })

  it('respects live verification and recovers an abandoned lease under the same write lock', async () => {
    const task = plan()
    const claim = fx.db.db.prepare("UPDATE task_subgoals SET gate_lease='claim', gate_started_at=? WHERE task_id=? AND id='a'")
    claim.run(Date.now(), task.id)
    await expect(fx.service.startRunScope(task.id, span)).rejects.toThrow(/scope-busy/)
    claim.run(1, task.id)
    const running = await fx.service.startRunScope(task.id, span)
    expect(running.runScope?.subgoalIds).toEqual(['b', 'c'])
    expect(fx.db.db.prepare('SELECT 1 FROM task_subgoals WHERE gate_lease IS NOT NULL').get()).toBeUndefined()
  })

  it('carries a boundary across hard-limit recovery without resuming an earlier step', async () => {
    const task = plan()
    const running = await fx.service.startRunScope(task.id, span)
    const worker = running.executions.at(-1)!.conversationId!
    fx.asCaller(worker)
    await done(task.id, 'b')
    fx.stop(worker, { terminationReason: 'MAX_FORCED_INVOCATIONS' })
    const [resumed] = await fx.service.drainBatons()
    expect(resumed).toBeDefined()
    expect(fx.launches.at(-1)?.prompt).toContain('Show both axes')
    expect(fx.launches.at(-1)?.prompt).not.toContain('Unselected')
    fx.asCaller(resumed)
    expect((await done(task.id, 'c')).stop).toBe(true)
    await expectParked(task.id)
  })

  it('waits for a human, then launches only the selected relay worker and parks at the end', async () => {
    const task = fx.service.createTask({ title: 'Visit', taskKind: 'relay', workspaceId: 'fixture', subgoals: [
      { id: 'b', title: 'Appointment', assignee: 'human', reminderTime: '09:15' },
      { id: 'c', title: 'Summarize', handoffTrigger: 'auto', dependencies: ['b'] },
      { id: 'd', title: 'Submit', handoffTrigger: 'auto', dependencies: ['c'] },
    ] })
    expect((await fx.service.startRunScope(task.id, span)).subPhase).toBe('human_turn')
    expect(fx.launches).toHaveLength(0)
    expect((await fx.service.runScheduleNow(task.id)).subPhase).toBe('human_turn')
    await fx.service.updateSubgoalAndHandoff(task.id, 'b', { status: 'done' })
    await fx.service.drainBatons()
    const worker = fx.get(task.id).executions.at(-1)!
    expect(worker.subgoalId).toBe('c')
    fx.asCaller(worker.conversationId)
    expect((await done(task.id, 'c')).stop).toBe(true)
    fx.stop(worker.conversationId!)
    await expectParked(task.id)
    expect(fx.launches).toHaveLength(1)
  })

  it('retries the designated review step and parks only after its independent pass', async () => {
    const task = fx.service.createTask({ title: 'Review a plot', workspaceId: 'fixture', subgoals: [
      { id: 'b', title: 'Plot', gateMode: 'review' }, { id: 'd', title: 'Write report' },
    ] })
    const scoped = await fx.service.startRunScope(task.id, { startSubgoalId: 'b', endSubgoalId: 'b' })
    let worker = scoped.executions[0].conversationId!
    for (const pass of [false, true]) {
      fx.asCaller(worker)
      expect((await done(task.id, 'b')).stop).toBe(true)
      expect(fx.get(task.id).runScope?.finishedAt).toBeUndefined()
      fx.stop(worker)
      const [reviewer] = await fx.service.drainBatons()
      expect(reviewer).toBeDefined()
      fx.asCaller(reviewer)
      const verdict = await fx.call('board_subgoal_verdict', { taskId: task.id, subgoalId: 'b', pass,
        ...(pass ? { summary: 'Units match the source' } : { issues: ['Check the units'] }) })
      expect(verdict.ok).toBe(true)
      if (!pass) [worker] = await fx.service.drainBatons()
    }
    await expectParked(task.id)
    expect(fx.launches).toHaveLength(4)
  })

  it('holds the final boundary until its selected parallel predecessors finish', async () => {
    const task = plan('parallel')
    const started = await fx.service.startRunScope(task.id, { ...span, startSubgoalId: 'a' })
    expect(started.executions.map((e) => e.subgoalId).sort()).toEqual(['a', 'b'])
    await expect(fx.service.dispatchTask(task.id, { subgoalId: 'c' })).rejects.toThrow(/subgoal-blocked/)
    for (const e of started.executions) {
      fx.asCaller(e.conversationId)
      expect((await done(task.id, e.subgoalId!)).ok).toBe(true)
    }
    const [join] = await fx.service.drainBatons()
    expect(fx.get(task.id).executions.at(-1)?.subgoalId).toBe('c')
    fx.asCaller(join)
    expect((await done(task.id, 'c')).stop).toBe(true)
    await expectParked(task.id)
    expect(fx.launches).toHaveLength(3)
  })
})
