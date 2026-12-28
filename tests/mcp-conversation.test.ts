import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRunnerFixture } from './runner-fixture.ts'

const host = (caller: string, root = caller) => ({
  'antigravity.google/conversation_id': caller,
  'antigravity.google/root_conversation_id': root,
})

describe('Antigravity per-request conversation identity', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  async function launch() {
    const task = fx.service.createTask({
      title: 'Compare reports', workspaceId: 'fixture', subgoals: [{ id: 'scan', title: 'Check totals' }],
    })
    const { conversationId } = await fx.service.dispatchTask(task.id)
    return { owner: conversationId, args: { taskId: task.id, subgoalId: 'scan', status: 'done' } }
  }

  it('lets the assigned worker report progress on a shared MCP server with no startup identity', async () => {
    const { owner, args } = await launch()
    const tool = 'board_subgoal_update'
    expect((await fx.call(tool, { ...args, _meta: host(owner) })).error).toContain('execution-owner')
    expect((await fx.call(tool, args, host('unrelated', owner))).error).toContain('execution-owner')
    expect(fx.get(args.taskId).subgoals[0].status).toBe('open')
    expect((await fx.call(tool, args, host(owner))).ok).toBe(true)
    expect(fx.get(args.taskId).subgoals[0].status).toBe('done')
  })

  it('rejects a different or malformed caller even when the legacy fallback owns the task', async () => {
    const { owner, args } = await launch()
    fx.asCaller(owner)
    const submit = (id: string) => fx.call('board_subgoal_update', args, host(id, owner))
    expect((await submit('another-conversation')).error).toContain('execution-owner')
    expect((await submit('../other')).error).toContain('invalid-conversation')
    expect((await submit('')).error).toContain('invalid-conversation')
    expect(fx.get(args.taskId).subgoals[0].status).toBe('open')
    expect((await fx.call('board_subgoal_update', args, { progressToken: 1 })).ok).toBe(true)
  })

  it('binds drafts to their own originating calls without leaving a caller on the server', async () => {
    await fx.call('board_list')
    const draft = (caller: string) => fx.call('board_create', { title: 'Compare totals' }, host(caller))
    const [a, b] = await Promise.all([draft('source-one'), draft('source-two')])
    expect(a.fullTask).toMatchObject({ originConversationId: 'source-one', subPhase: 'draft', executions: [] })
    expect(b.fullTask).toMatchObject({ originConversationId: 'source-two', subPhase: 'draft', executions: [] })
    const next = await fx.call('board_create', { title: 'No source' })
    expect(next.fullTask.originConversationId).toBeUndefined()
  })

  it('keeps the planner read-only and allows publishing to its own idea', async () => {
    const { id } = fx.service.createTask({ title: 'Check report', workspaceId: 'fixture', subPhase: 'idea' })
    const { conversationId } = await fx.service.dispatchPlanner(id)
    const meta = host(conversationId)
    const edit = await fx.call('board_update', { taskId: id, title: 'Overwritten' }, meta)
    expect(edit.error).toContain('read-only-session')
    const plan = await fx.call('plan_to_board', {
      taskId: id, title: 'Check report', description: 'Totals can hide changes → compare rows → verify the result',
      nextAction: 'Read the tables', subgoals: [{ id: 'diff', title: 'Compare', expectedRefs: ['changes.csv'] }],
    }, meta)
    expect(plan).toMatchObject({ ok: true, taskId: id })
    expect(fx.get(id)).toMatchObject({ subPhase: 'draft', executions: [] })
  })

  it('accepts a review only from the independently assigned session on that same server', async () => {
    const task = fx.service.createTask({ title: 'Review report', workspaceId: 'fixture',
      subgoals: [{ id: 'review', title: 'Independent check', kind: 'acceptance' }] })
    const { conversationId: worker } = await fx.service.dispatchTask(task.id)
    const step = { taskId: task.id, subgoalId: 'review' }
    const done = await fx.call('board_subgoal_update', { ...step, status: 'done' }, host(worker))
    expect(done).toMatchObject({ ok: true, subPhase: 'verifying' })
    fx.stop(worker)
    const [reviewer] = await fx.service.drainBatons()
    const verdict = (id: string) => fx.call('board_subgoal_verdict', { ...step, pass: true }, host(id))
    expect((await verdict(worker)).error).toContain('reviewer-mismatch')
    expect(await verdict(reviewer)).toMatchObject({ ok: true, subPhase: 'review' })
  })
})
