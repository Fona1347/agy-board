import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { BOARD_MIGRATIONS } from '../src/host/db.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Wave 1 · approved gates, execution ownership and durable relay', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture({ defaultModel: 'requested-pro' }) })
  afterEach(async () => fx.cleanup())

  it('migrates exactly once and defaults only the terminal acceptance to independent review', () => {
    const { db, service, paths } = fx
    const task = service.createTask({ title: 'Check report', subgoals: [
      { title: 'Draft' }, { title: 'Accept', kind: 'acceptance' },
    ] })
    expect(task).toMatchObject({ runnerMode: 'goal_continuous', defaultGateMode: 'auto', maxSubgoalAttempts: 3 })
    expect(task.subgoals.map((s) => s.gateMode)).toEqual(['auto', 'review'])
    expect(db.db.prepare('SELECT max(version) AS version FROM schema_migrations').get()?.version).toBe(BOARD_MIGRATIONS.at(-1)!.version)
    const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      expect(peer.getTask(task.id)?.approvedAt).toBe(task.approvedAt)
      expect(peer.db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE version=7').get()?.n).toBe(1)
    } finally { peer.close() }
    expect(() => service.updateSubgoal(task.id, task.subgoals[1].id, { status: 'done' })).toThrow(/review-required/)
  })

  it('never adopts a source chat as the execution owner, even while it is working on another card', async () => {
    const { service, get, stop, workspace } = fx
    const a = service.createTask({ title: 'Active work', workspaceId: 'fixture' })
    const { conversationId } = await service.dispatchTask(a.id)
    const b = service.createTask({ title: 'Captured later', originConversationId: conversationId, workspaceId: 'fixture' }, 'mcp')
    service.linkConversation(b.id, { conversationId, role: 'origin' })
    const path = join(workspace, 'result.txt')
    service.handleHookEvent({ hookEventName: 'PostToolUse', conversationId, toolCall: { name: 'write_file', args: { path } } })
    const ask = { conversationId, toolCall: { name: 'ask_question', args: {} } }
    service.handleHookEvent({ hookEventName: 'PreToolUse', ...ask })
    expect(get(a.id).subPhase).toBe('needs_input')
    expect(get(b.id).subPhase).toBe('draft')
    service.handleHookEvent({ hookEventName: 'PostToolUse', ...ask })
    stop(conversationId)
    stop(conversationId)
    expect(get(a.id).executions).toHaveLength(1)
    expect(get(a.id).refs).toHaveLength(1)
    expect(get(b.id)).toMatchObject({ phase: 'todo', subPhase: 'draft', executions: [], refs: [] })
    expect(get(b.id).approvedAt).toBeUndefined()
  })

  it('prevents forged Ready, auto handoff, early schedules and discovery from bypassing human approval', async () => {
    const { service, get, call, launches, db } = fx
    const task = service.createTask({
      title: 'Staged', phase: 'active', subPhase: 'ready', createdBy: 'user', workspaceId: 'fixture', taskKind: 'relay',
      subgoals: [{ id: 'a', title: 'Start' }, { id: 'b', title: 'Next', handoffTrigger: 'auto' }],
      schedule: { enabled: true, mode: 'once', at: Date.now() + 60_000, action: 'dispatch' },
    }, 'mcp')
    expect(task).toMatchObject({ phase: 'todo', subPhase: 'draft', createdBy: 'ai' })
    await service.updateSubgoalAndHandoff(task.id, 'a', { status: 'done' }, 'mcp')
    await service.runSchedulerTick(Date.now() + 61_000)
    expect(get(task.id).subPhase).toBe('draft')
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM task_baton_queue').get()?.n).toBe(0)
    await expect(service.dispatchTask(task.id)).rejects.toThrow(/draft-not-approved/)
    await expect(service.runScheduleNow(task.id)).rejects.toThrow(/draft-not-approved/)
    service.createTask({ title: 'Backlog', subPhase: 'backlog' })
    service.createTask({ title: 'Human', taskKind: 'human' })
    service.setUserMarks(service.createTask({ title: 'Ignored' }).id, { ignore: true })
    service.setUserMarks(service.createTask({ title: 'Delayed' }).id, { snoozeUntil: Date.now() + 60_000 })
    expect((await call('next_ready_task')).task).toBeNull()
    expect(launches).toHaveLength(0)
    service.transitionPhase(task.id, 'todo', { subPhase: 'ready' })
    expect((await call('next_ready_task')).task.id).toBe(task.id)
  })

  it('keeps human_turn across Stop, rejects dependency jumps and forbids AI completing the human step', async () => {
    const { service, get, stop, launches } = fx
    const task = service.createTask({ title: 'Sequence', taskKind: 'relay', workspaceId: 'fixture', subgoals: [
      { id: 'a', title: 'Prepare' },
      { id: 'c', title: 'Finish', dependencies: ['b'], handoffTrigger: 'auto' },
      { id: 'b', title: 'Inspect', assignee: 'human' },
    ] })
    await expect(service.dispatchTask(task.id, { subgoalId: 'c' })).rejects.toThrow(/subgoal-blocked/)
    const run = await service.dispatchTask(task.id)
    await service.updateSubgoalAndHandoff(task.id, 'a', { status: 'done' }, 'mcp')
    expect(get(task.id).subPhase).toBe('human_turn')
    stop(run.conversationId)
    expect(get(task.id)).toMatchObject({ phase: 'needs_you', subPhase: 'human_turn' })
    await expect(service.updateSubgoalAndHandoff(task.id, 'b', { status: 'done' }, 'mcp')).rejects.toThrow(/human/)
    await expect(service.updateSubgoalAndHandoff(task.id, 'c', { status: 'done' }, 'mcp')).rejects.toThrow(/subgoal-blocked/)
    expect(launches).toHaveLength(1)
    await service.updateSubgoalAndHandoff(task.id, 'b', { status: 'done' })
    expect(launches).toHaveLength(2)
    expect(get(task.id).executions.at(-1)?.subgoalId).toBe('c')
  })

  it('durably queues an MCP handoff before Stop and reserves the next execution once across two consumers', async () => {
    const { service, call, db, stop, paths, bridge, launches } = fx
    const task = service.createTask({ title: 'Relay race', taskKind: 'relay', workspaceId: 'fixture', subgoals: [
      { id: 'a', title: 'First' }, { id: 'b', title: 'Second', dependencies: ['a'], handoffTrigger: 'auto' },
    ] })
    const run = await service.dispatchTask(task.id)
    fx.asCaller(run.conversationId)
    const args = { taskId: task.id, subgoalId: 'a', status: 'done' }
    expect((await call('board_subgoal_update', args)).ok).toBe(true)
    await call('board_subgoal_update', args)
    expect(await service.drainBatons()).toEqual([])
    expect(db.db.prepare('SELECT state FROM task_baton_queue').all()).toEqual([{ state: 'pending' }])
    const otherDb = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(otherDb, paths, { agentBridge: bridge })
      stop(run.conversationId)
      await Promise.all([service.drainBatons(), other.drainBatons()])
      expect(launches).toHaveLength(2)
      expect(other.getTask(task.id)?.executions.at(-1)?.subgoalId).toBe('b')
      expect(db.db.prepare('SELECT state FROM task_baton_queue').all()).toEqual([{ state: 'done' }])
    } finally { otherDb.close() }
  })

  it('records requested and actual models using hook or transcript evidence, with no synthetic success at a limit', async () => {
    const { service, launches, get, root, stop } = fx
    const task = service.createTask({ title: 'Model check', runnerMode: 'manual', workspaceId: 'fixture' })
    const run = await service.dispatchTask(task.id)
    expect(launches[0].model).toBe('requested-pro')
    service.handleHookEvent({ hookEventName: 'SessionStart', conversationId: run.conversationId, modelName: 'actual-light' })
    stop(run.conversationId, { terminationReason: 'MAX_INVOCATIONS' })
    expect(get(task.id).executions[0]).toMatchObject({
      requestedModel: 'requested-pro', actualModel: 'actual-light', modelDowngraded: true, result: 'failed',
    })
    const retry = await service.dispatchTask(task.id, { model: 'custom-model' })
    const transcriptPath = join(root, 'run.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', modelName: 'custom-model', response: 'Done' }))
    stop(retry.conversationId, { transcriptPath })
    expect(get(task.id).executions.at(-1)).toMatchObject({ requestedModel: 'custom-model', actualModel: 'custom-model', modelDowngraded: false })
  })

  it.each(['hook', 'transcript'])('keeps a worker model mismatch from %s for the same execution only', async (signal) => {
    const { service, root, get, stop } = fx
    const { id } = service.createTask({ title: 'Model evidence', runnerMode: 'manual', workspaceId: 'fixture' })
    const { conversationId } = await service.dispatchTask(id)
    if (signal === 'hook') {
      service.handleHookEvent({ hookEventName: 'SessionStart', conversationId, modelName: 'light' })
      service.handleHookEvent({ hookEventName: 'PreToolUse', conversationId, modelName: 'requested-pro', toolCall: { name: 'view_file' } })
    }
    const transcriptPath = join(root, 'signals.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Report', modelName: signal === 'hook' ? 'requested-pro' : 'light' }))
    stop(conversationId, { modelName: 'requested-pro', transcriptPath })
    expect(get(id).executions[0]).toMatchObject({ actualModel: 'light', modelDowngraded: true })
    const next = await service.dispatchTask(id)
    stop(next.conversationId, { modelName: 'requested-pro' })
    expect(get(id).executions[1]).toMatchObject({ actualModel: 'requested-pro', modelDowngraded: false })
  })

  it('requires exact approval after an MCP command change and runs with CI and a nonempty deliverable', async () => {
    const { workspace, call, get, service } = fx
    const verifyCmd = "node -e \"require('fs').writeFileSync('proof.txt',process.env.CI)\""
    const staged = await call('board_create', {
      title: 'Check CI', subPhase: 'ready', workspaceId: 'fixture',
      subgoals: [{ id: 'proof', title: 'Verify', verifyCmd, expectedRefs: ['proof.txt'] }],
    })
    const taskId = staged.task.id
    const args = { taskId, subgoalId: 'proof' }
    const submit = () => call('board_subgoal_update', { ...args, status: 'done' })
    expect((await submit()).error).toContain('approval-required')
    expect(existsSync(join(workspace, 'proof.txt'))).toBe(false)
    service.transitionPhase(taskId, 'todo', { subPhase: 'ready' })
    fx.asCaller((await service.dispatchTask(taskId)).conversationId)
    const changed = await call('board_subgoal_update', { ...args, verifyCmd: verifyCmd + ' ' + '&& node -e "process.exit(0)"' })
    expect(changed.ok).toBe(true)
    expect(get(taskId).subPhase).toBe('draft')
    expect(get(taskId).subgoals[0].commandApproved).toBe(false)
    expect((await submit()).error).toContain('approval-required')
    expect(existsSync(join(workspace, 'proof.txt'))).toBe(false)
    fx.stop(get(taskId).executions[0].conversationId!)
    expect(get(taskId).subPhase).toBe('draft')
    service.transitionPhase(taskId, 'todo', { subPhase: 'ready' })
    expect(() => service.updateSubgoal(taskId, 'proof', { status: 'done' })).toThrow(/gate-required/)
    expect((await submit()).error).toContain('execution-owner')
    fx.asCaller((await service.dispatchTask(taskId)).conversationId)
    expect((await submit()).ok).toBe(true)
    expect(get(taskId).subgoals[0]).toMatchObject({ status: 'done', lastGateReceipt: { passed: true, exitCode: 0, attempt: 1 } })
    expect(existsSync(join(workspace, 'proof.txt'))).toBe(true)
  })

  it('rejects missing, empty, directory, traversal and out-of-root junction targets; blocks on attempt three', async () => {
    const { workspace, root, service, get } = fx
    const outside = join(root, 'other')
    mkdirSync(outside)
    writeFileSync(join(outside, 'external.txt'), 'external')
    symlinkSync(outside, join(workspace, 'link'), 'junction')
    writeFileSync(join(workspace, 'empty.txt'), '')
    expect(() => service.createTask({ title: 'Unsafe', subgoals: [{ title: 'Check', expectedRefs: ['../outside.txt'] }] })).toThrow(/invalid-gate-path/)
    const expectedRefs = ['missing.txt', 'empty.txt', 'link', 'link/external.txt']
    const task = service.createTask({ title: 'Files', workspaceId: 'fixture', subgoals: [{ id: 'test', title: 'Check', expectedRefs }] })
    const submit = () => service.updateSubgoalAndHandoff(task.id, 'test', { status: 'done' }, 'mcp')
    await expect(submit()).rejects.toThrow(/gate-failed/)
    expect(get(task.id).subgoals[0].lastGateReceipt?.missingRefs).toEqual(expectedRefs)
    await expect(submit()).rejects.toThrow(/gate-failed/)
    await expect(submit()).rejects.toThrow(/gate-blocked/)
    expect(get(task.id)).toMatchObject({ phase: 'needs_you', subPhase: 'blocked', subgoals: [{ attemptCount: 3, status: 'open' }] })
    await expect(submit()).rejects.toThrow(/gate-blocked/)
    service.updateSubgoal(task.id, 'test', { status: 'open' }, 'ui')
    expect(get(task.id).subgoals[0].attemptCount).toBe(0)
  })

  it('keeps only the last 40 redacted lines, rejects concurrent claims and refuses nonzero exits', async () => {
    const { service, get } = fx
    const verifyCmd = "node -e \"for(let i=1;i<=60;i++)console.error('line'+i);console.error('password=fixture');process.exitCode=7\""
    const task = service.createTask({ title: 'Log tail', workspaceId: 'fixture', subgoals: [{ id: 'log', title: 'Verify', verifyCmd }] })
    const submit = () => service.updateSubgoalAndHandoff(task.id, 'log', { status: 'done' }, 'mcp')
    const pending = submit()
    await expect(submit()).rejects.toThrow(/gate-running/)
    await expect(pending).rejects.toThrow(/line60/)
    const receipt = get(task.id).subgoals[0].lastGateReceipt!
    expect(receipt.outputTail?.split('\n')).toHaveLength(40)
    expect(receipt.outputTail).not.toContain('line21')
    expect(receipt.outputTail).toContain('password=[REDACTED]')
    expect(receipt.exitCode).toBe(7)
    expect(get(task.id).subgoals[0].status).toBe('open')
  })

  it('times out hung checks and discards a receipt if the gate was replaced during verification', async () => {
    const { db, paths, bridge, get } = fx
    const service = new BoardService(db, paths, { agentBridge: bridge, gateTimeoutMs: 400 })
    const task = service.createTask({ title: 'Timeout', workspaceId: 'fixture', subgoals: [
      { id: 'slow', title: 'Verify', verifyCmd: 'node -e "setTimeout(()=>{},15000)"' },
    ] })
    const submit = () => service.updateSubgoalAndHandoff(task.id, 'slow', { status: 'done' }, 'mcp')
    await expect(submit()).rejects.toThrow(/timed out/)
    expect(get(task.id).subgoals[0].lastGateReceipt?.timedOut).toBe(true)
    const pending = submit()
    service.updateSubgoal(task.id, 'slow', { verifyCmd: 'node --version' }, 'mcp')
    await expect(pending).rejects.toThrow(/gate-changed/)
    expect(get(task.id).subgoals[0]).toMatchObject({ commandApproved: false, attemptCount: 0, status: 'open' })
  })
})
