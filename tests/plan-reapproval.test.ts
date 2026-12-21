import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('A worker cannot replace the approved plan behind a future launch', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let now: number
  const changed = 'Use the second period instead'
  const draft = () => fx.service.createTask({
    title: 'Weekly totals', workspaceId: 'fixture', permission: 'read-only', prompt: 'Check only one period.',
    description: 'Compare against the first table.', nextAction: 'Read A', reuseSession: true,
    schedule: { mode: 'once', at: now + 120_000, action: 'dispatch', enabled: true },
    subgoals: [
      { id: 'a', title: 'Collect', required: false, stepPrompt: 'Only A', handoffTrigger: 'manual' },
      { id: 'b', title: 'Report', dependencies: ['a'] },
    ],
  }, 'mcp')
  const approved = () => fx.service.transitionPhase(draft().id, 'todo', { subPhase: 'ready' })
  beforeEach(() => {
    now = 1_900_000_000_000
    fx = createRunnerFixture({ now: () => now })
    fx.asCaller('different-conversation')
  })
  afterEach(async () => fx.cleanup())

  const revisions: Array<[string, string, Record<string, unknown>]> = [
    ...Object.entries({
      prompt: changed, title: changed, nextAction: changed, description: changed,
      tags: [{ name: 'dev', promptPrefix: changed }], permission: 'workspace-write', mode: 'planning',
      model: 'selected', reasoningEffort: 'high', taskKind: 'relay', writeGate: 'locked', reuseSession: false,
      handover: { mode: 'planning', references: [] },
    }).map(([key, value]): [string, string, Record<string, unknown>] => [key, 'board_update', { [key]: value }]),
    ...Object.entries({
      stepPrompt: changed, title: changed, detail: changed, handoffTrigger: 'auto', sortOrder: 1, required: true, kind: 'review',
    }).map(([key, value]): [string, string, Record<string, unknown>] =>
      ['step.' + key, 'board_subgoal_update', { subgoalId: 'a', [key]: value }]),
    ['a new step', 'board_subgoal_update', { title: changed }],
    ['a longer plan', 'board_plan_breakdown', { subgoals: [{ title: changed }] }],
    ['a new plan', 'board_plan_breakdown', { replace: true, subgoals: [{ title: changed }] }],
  ]
  it.each(revisions)('requires review after changing %s through %s', async (_name, tool, fields) => {
    const task = approved()
    const { service, get, call, launches } = fx
    expect((await call(tool, { taskId: task.id, ...fields })).ok).toBe(true)
    expect(get(task.id)).toMatchObject({ phase: 'todo', subPhase: 'draft', planReceipt: expect.any(String) })
    expect(get(task.id).approvedAt).toBeUndefined()
    expect(JSON.stringify(await call('next_ready_task'))).not.toContain(task.id)
    await expect(service.dispatchTask(task.id)).rejects.toThrow(/draft-not-approved/)
    await service.runSchedulerTick(now = task.schedule!.at!)
    expect(launches).toEqual([])
  })

  it('lets the owner approve the revised instructions and dispatch once', async () => {
    const { call, launches, get, service } = fx
    const { id: taskId } = approved()
    await call('board_update', { taskId, prompt: changed })
    const current = get(taskId)
    expect(current.approvedAt).toBeUndefined()
    expect((await call('board_app_approve_draft', { taskId, planReceipt: current.planReceipt })).ok).toBe(true)
    await service.runSchedulerTick(now = current.schedule!.at!)
    expect(launches).toHaveLength(1)
    expect(launches[0].prompt).toContain(changed)
  })

  it('keeps metadata, step notes, unchanged text, added references and progress editable', async () => {
    const { call, get, service, launches } = fx
    const task = approved()
    const taskId = task.id
    expect((await call('board_update', {
      taskId, title: task.title, prompt: task.prompt, tags: [{ name: 'dev' }], priority: 'high', dueAt: now + 300_000,
      handover: { references: ['table.csv'] },
    })).ok).toBe(true)
    expect((await call('board_subgoal_update', {
      taskId, subgoalId: 'a', stepNote: 'Check units', stepPrompt: 'Only A', title: 'Collect',
    })).ok).toBe(true)
    expect((await call('board_comment_add', { taskId, bodyMd: 'Numbers collected' })).ok).toBe(true)
    expect((await call('board_ref_add', { taskId, target: 'table.csv', kind: 'file' })).ok).toBe(true)
    expect(get(taskId).approvedAt).toBe(task.approvedAt)
    await service.runSchedulerTick(now = task.schedule!.at!)
    expect(launches).toHaveLength(1)
    const worker = get(taskId).executions[0].conversationId!
    fx.asCaller(worker)
    expect((await call('board_update', { taskId, freeze: { goal: 'Report', progress: 'Collected', next: 'Check units' } })).ok).toBe(true)
    expect((await call('board_subgoal_update', { taskId, subgoalId: 'a', status: 'done' })).ok).toBe(true)
    expect(get(taskId).approvedAt).toBe(task.approvedAt)
  })

  it('rechecks an appended step under the same lock as the approval', () => {
    const { db, service, paths, bridge } = fx
    const pending = draft()
    const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(peer, paths, { agentBridge: bridge })
      const write = db.inTransaction.bind(db)
      vi.spyOn(db, 'inTransaction').mockImplementationOnce(fn => {
        other.transitionPhase(pending.id, 'todo', { subPhase: 'ready' })
        return write(fn)
      })
      const after = service.addSubgoal(pending.id, { title: changed }, 'mcp')
      expect(after.subgoals).toHaveLength(3)
      expect(after.approvedAt).toBeUndefined()
      expect(after.subPhase).toBe('draft')
    } finally { peer.close() }
  })

  it.each(['done', 'skipped'])('cannot rewrite the current instructions while reporting %s', async status => {
    const { call, service, get } = fx
    const { id: taskId } = approved()
    const worker = await service.dispatchTask(taskId)
    fx.asCaller(worker.conversationId)
    const result = await call('board_subgoal_update', { taskId, subgoalId: 'a', stepPrompt: changed, status })
    expect(result.error).toContain('gate-changed')
    expect(get(taskId).subgoals[0]).toMatchObject({ stepPrompt: 'Only A', status: 'open' })
    expect(get(taskId).approvedAt).toBeDefined()
  })

  it('does not let a phase transition silently replace the next action on an idle task', async () => {
    const task = approved()
    const result = await fx.call('board_transition', {
      taskId: task.id, phase: 'todo', subPhase: 'ready', nextAction: changed,
    })
    expect(result.error).toContain('draft-approval-required')
    expect(fx.get(task.id).nextAction).toBe('Read A')
  })

  it('keeps personal reminders editable, but reviews a new AI baton', async () => {
    const { service, get, call } = fx
    const { id: taskId } = service.createTask({
      title: 'Review totals', taskKind: 'human', subgoals: [{ id: 'h', assignee: 'human', title: 'Inspect' }],
    })
    expect((await call('board_update', { taskId, title: changed })).ok).toBe(true)
    expect(get(taskId).approvedAt).toBeDefined()
    expect((await call('board_subgoal_update', { taskId, title: 'Summarise', assignee: 'agent' })).ok).toBe(true)
    expect(get(taskId)).toMatchObject({ taskKind: 'relay', subPhase: 'draft' })
    expect(get(taskId).approvedAt).toBeUndefined()
  })

  it('checks mixed submissions before running a command and removes the grant on a real edit', async () => {
    const { service, call, get, workspace } = fx
    const verifyCmd = "node -e \"require('fs').writeFileSync('proof.txt','checked')\""
    const { id: taskId } = service.createTask({
      title: 'Verify the table', workspaceId: 'fixture', subgoals: [{ id: 'verify', title: 'Check', verifyCmd }],
    })
    const worker = await service.dispatchTask(taskId)
    fx.asCaller(worker.conversationId)
    const args = { taskId, subgoalId: 'verify', detail: changed }
    expect((await call('board_subgoal_update', { ...args, status: 'done' })).error).toContain('gate-changed')
    expect(existsSync(join(workspace, 'proof.txt'))).toBe(false)
    expect(get(taskId).subgoals[0]).toMatchObject({ commandApproved: true, attemptCount: 0 })
    const edited = await call('board_subgoal_update', args)
    expect(edited).toMatchObject({ ok: true, subPhase: 'draft', approvalRequired: true })
    expect(get(taskId).subgoals[0]).toMatchObject({ commandApproved: false, attemptCount: 0 })
    expect(get(taskId).executions[0].result).toBe('cancelled')
  })

  it('does not reopen a closed task or turn a withdrawn plan into a runnable one', () => {
    const { service } = fx
    const { id } = service.createTask({ title: 'Original' })
    service.transitionPhase(id, 'closed', { subPhase: 'done' })
    const closed = service.updateTask(id, { prompt: changed }, 'mcp')
    expect(closed.phase).toBe('closed')
    expect(closed.approvedAt).toBeUndefined()
    const backlog = service.transitionPhase(id, 'todo', { subPhase: 'backlog' })
    expect(backlog.approvedAt).toBeUndefined()
    expect(service.addSubgoal(id, { title: 'Draft' }, 'mcp').subPhase).toBe('backlog')
  })

  it('retires a superseded assignment before the next step can be started', async () => {
    const { service, call, get, stop, launches } = fx
    const { id: taskId } = approved()
    const worker = await service.dispatchTask(taskId)
    fx.asCaller(worker.conversationId)
    expect((await call('board_update', { taskId, prompt: changed })).ok).toBe(true)
    expect(get(taskId)).toMatchObject({
      subPhase: 'draft', prompt: changed, executions: [{ result: 'cancelled', contractSnapshot: { prompt: 'Check only one period.' } }],
    })
    expect((await call('board_subgoal_update', { taskId, subgoalId: 'a', status: 'done' })).ok).toBe(false)
    await stop(worker.conversationId, { terminationReason: 'MAX_INVOCATIONS' })
    await service.drainBatons()
    expect(get(taskId).approvedAt).toBeUndefined()
    expect(get(taskId).subgoals[0].status).toBe('open')
    expect(launches).toHaveLength(1)
  })
})
