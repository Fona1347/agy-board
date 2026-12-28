import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Execution ownership across the MCP and hook boundaries', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  function make(taskKind: 'agent' | 'relay' = 'agent') {
    return fx.service.createTask({
      title: 'Check totals', workspaceId: 'fixture', taskKind, subgoals: [
        { id: 'first', title: 'Sum rows' },
        { id: 'last', title: 'Cross-check', dependencies: ['first'], handoffTrigger: 'auto' },
      ],
    })
  }
  function pre(conversationId: string, name: string, args: Record<string, unknown>) {
    return fx.service.handleHookEvent({
      hookEventName: 'PreToolUse', conversationId,
      toolCall: { name: 'mcp_agy-board_agy-board_' + name, args },
    })
  }
  const submit = (taskId: string, subgoalId: string) =>
    fx.call('board_subgoal_update', { taskId, subgoalId, status: 'done' })

  it('rejects missing and unrelated callers even with an origin link, and admits a child of the actual worker', async () => {
    const { service, asCaller, call, get } = fx
    const origin = (await service.dispatchTask(make().id)).conversationId
    const { id: taskId } = make()
    service.linkConversation(taskId, { conversationId: origin, role: 'origin' })
    const { conversationId: owner } = await service.dispatchTask(taskId)
    const ref = { taskId, target: 'counts.csv' }
    for (const other of [undefined, 'unrelated', origin]) {
      asCaller(other)
      for (const [tool, args] of [
        ['board_ref_add', ref],
        ['board_update', { taskId, freeze: 'Unrelated snapshot' }],
        ['board_subgoal_update', { taskId, subgoalId: 'first', status: 'done' }],
        ['board_transition', { taskId, phase: 'needs_you', subPhase: 'needs_input', summary: 'Wrong task' }],
        ['board_plan_breakdown', { taskId, subgoals: [{ title: 'Unexpected step' }] }],
      ] as const) {
        expect(pre(other ?? '', tool, args)).toMatchObject({ decision: 'deny' })
        expect((await call(tool, args)).error).toContain('execution-owner')
      }
    }
    expect(get(taskId)).toMatchObject({ phase: 'active', refs: [], subgoals: [{ status: 'open' }, { status: 'open' }] })
    expect((await call('board_comment_add', { taskId, bodyMd: 'Context from a related task' })).ok).toBe(true)
    mkdirSync(dirname(fx.paths.conversationSummariesDb), { recursive: true })
    const parents = new DatabaseSync(fx.paths.conversationSummariesDb)
    try {
      parents.exec('CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, parent_conversation_id TEXT)')
      parents.prepare('INSERT INTO conversation_summaries VALUES(?, ?), (?, ?)').run('child', 'parent', 'parent', owner)
    } finally { parents.close() }
    asCaller('child')
    expect(pre('child', 'board_ref_add', ref)).toEqual({ decision: 'allow' })
    expect((await call('board_ref_add', ref)).ok).toBe(true)
    expect((await submit(taskId, 'first')).ok).toBe(true)
    asCaller(owner)
    expect((await submit(taskId, 'last')).ok).toBe(true)
    expect(get(taskId).refs.map((item) => item.target)).toEqual(['counts.csv'])
  })

  it('binds unqualified deliverables to the relay step and refuses stale workers before and after the baton moves', async () => {
    const { id: taskId } = make('relay')
    const { service, asCaller, call, get, stop } = fx
    const { conversationId: first } = await service.dispatchTask(taskId)
    asCaller(first)
    const ref = { taskId, target: 'counts.csv' }
    expect((await call('board_ref_add', { ...ref, subgoalId: 'last' })).error).toContain('wrong-step')
    expect((await call('board_ref_add', ref)).ref.subgoalId).toBe('first')
    expect((await submit(taskId, 'first')).ok).toBe(true)
    expect((await submit(taskId, 'last')).error).toContain('wrong-step')
    stop(first)
    expect((await submit(taskId, 'last')).error).toContain('execution-owner')
    asCaller('unrelated')
    expect((await submit(taskId, 'last')).error).toContain('execution-owner')
    asCaller(first)
    const [last] = await service.drainBatons(taskId)
    expect(last).toBeTruthy()
    expect(last).not.toBe(first)
    expect(pre(first, 'board_ref_add', ref)).toMatchObject({ decision: 'deny' })
    expect((await submit(taskId, 'last')).error).toContain('execution-owner')
    expect(get(taskId).subgoals[1].status).not.toBe('done')
    asCaller(last)
    expect((await submit(taskId, 'last')).ok).toBe(true)
  })

  it('keeps the human handoff and later card management available to an origin that is not the worker', async () => {
    const { service, asCaller, call, get, stop } = fx
    const { id: taskId } = service.createTask({
      title: 'Receive a human decision', taskKind: 'relay', workspaceId: 'fixture',
      subgoals: [{ id: 'first', title: 'Prepare' }, { id: 'confirm', title: 'Check', assignee: 'human', dependencies: ['first'] }],
    })
    const { conversationId } = await service.dispatchTask(taskId)
    asCaller(conversationId)
    expect((await submit(taskId, 'first')).ok).toBe(true)
    stop(conversationId)
    asCaller('origin')
    expect((await call('board_app_human_step', { taskId, subgoalId: 'confirm', status: 'done', planReceipt: get(taskId).planReceipt })).ok).toBe(true)
    expect(get(taskId).subPhase).toBe('review')
    asCaller(conversationId)
    expect((await call('board_transition', { taskId, phase: 'closed', subPhase: 'done' })).ok).toBe(true)
    expect(get(taskId).phase).toBe('closed')
  })

  it.each([0, 1])('discards a late verification (exit %i) after cancellation, including its lease and attempts', async (exit) => {
    const { service, db, get, stop } = fx
    const task = service.createTask({ title: 'Check pending result', workspaceId: 'fixture', subgoals: [
      { id: 'check', title: 'Verify', verifyCmd: 'node -e "process.exit(' + exit + ')"' },
    ] })
    const { conversationId } = await service.dispatchTask(task.id)
    // Starting the command takes the lease synchronously. Stop arrives before the promise can settle.
    const pending = service.updateSubgoalAndHandoff(task.id, 'check', { status: 'done' }, 'mcp')
    const lease = () => db.db.prepare('SELECT gate_lease FROM task_subgoals WHERE task_id=?').get(task.id)?.gate_lease
    expect(lease()).toBeTruthy()
    stop(conversationId, { terminationReason: 'USER_CANCELED' })
    await expect(pending).rejects.toThrow(/gate-changed/)
    expect(lease()).toBeNull()
    const after = get(task.id)
    expect(after).toMatchObject({ phase: 'on_hold', subPhase: 'paused', executions: [{ result: 'cancelled' }] })
    expect(after.subgoals[0].status).not.toBe('done')
    expect(after.subgoals[0].attemptCount).toBe(0)
    expect(after.subgoals[0].lastGateReceipt).toBeUndefined()
  })
})
