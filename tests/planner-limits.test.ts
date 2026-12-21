import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createBoardMcpServer } from '../src/entry/mcp.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'
import { resolveTaskCta } from '../src/client/cta.ts'
import { plannerStopNotice } from '../src/client/planner-notice.ts'

const work = { title: 'Compare totals', expectedRefs: ['changes.csv'] }
const plan = {
  title: 'Compare two periods', description: 'Totals can hide changes → compare entries → verify every difference',
  nextAction: 'Review the inputs', subgoals: [work],
}
const from = (id: string) => ({ 'antigravity.google/conversation_id': id })

describe('Submission budget of an assigned planner', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let conv: string, taskId: string
  beforeEach(async () => {
    fx = createRunnerFixture({ now: () => 1000 })
    taskId = fx.service.createTask({ title: 'Compare periods', workspaceId: 'fixture', subPhase: 'idea' }).id
    conv = (await fx.service.dispatchPlanner(taskId)).conversationId
  })
  afterEach(async () => fx.cleanup())
  const send = (args: Record<string, unknown>, caller = conv) => fx.call('plan_to_board', args, from(caller))
  const failures = () => fx.service.listTaskEvents(taskId).filter(e => e.kind === 'planner_rejected')

  it('stops repeated empty submissions even with a different brief and permits only a new manual launch', async () => {
    const input = { ...plan, taskId, subgoals: [] }
    expect(await send(input)).toMatchObject({ ok: false, remaining: 2, stop: false })
    expect(await send({ ...input, prompt: 'Private instructions' })).toMatchObject({
      ok: false, stop: true, stopReason: 'duplicate', remaining: 0,
    })
    expect(fx.get(taskId)).toMatchObject({ subPhase: 'idea', subgoals: [], executions: [] })
    expect(resolveTaskCta(fx.get(taskId)).labelEn).toBe('Plan read-only')
    expect(JSON.stringify(failures())).not.toContain('Private instructions')
    expect(plannerStopNotice(fx.service.listTaskEvents(taskId)[0], true)).toContain('重复')
    expect(await send(plan)).toMatchObject({ ok: false, stop: true })
    expect(failures()).toHaveLength(2)
    const next = (await fx.service.dispatchPlanner(taskId)).conversationId
    expect(next).not.toBe(conv)
    expect(await send(input, next)).toMatchObject({ stop: false, remaining: 2 })
    fx.stop(conv)
    expect((await send(input)).stop).toBe(true)
    expect(fx.get(taskId).plannerConversationId).toBe(next)
    expect(await send(plan, next)).toMatchObject({ ok: true, taskId })
    expect(fx.get(taskId)).toMatchObject({ phase: 'todo', subPhase: 'draft', executions: [] })
    expect(fx.get(taskId).approvedAt).toBeUndefined()
  })

  it('counts both schema and business errors, then stops at three different failures', async () => {
    expect(await send({ ...plan, subgoals: [false] })).toMatchObject({ stop: false, remaining: 2 })
    expect(await send({ ...plan, subgoals: [{ title: 'Missing evidence' }] })).toMatchObject({ stop: false, remaining: 1 })
    const last = await send({ ...plan, subgoals: [work, { id: 'report' }, { id: 'audit' }] })
    expect(last).toMatchObject({ stop: true, remaining: 0, stopReason: 'limit' })
    expect(last.error).toContain('2, 3')
    expect(plannerStopNotice(failures()[0], true)).toContain('第 2、3 步缺少标题')
    expect(plannerStopNotice(failures()[0], false)).toContain('missing titles')
    expect(fx.get(taskId).plannerConversationId).toBeUndefined()
    expect((await send(plan)).ok).toBe(false)
    expect(fx.get(taskId).subgoals).toEqual([])
    expect(failures()).toHaveLength(3)
  })

  it('accepts a corrected third submission and leaves unrelated or stale calls outside the budget', async () => {
    const bad = { ...plan, subgoals: [null] }
    expect((await send({ ...bad, taskId: 'wrong-card' })).ok).toBe(false)
    expect((await send({ ...bad, taskId }, 'another-chat')).ok).toBe(false)
    expect(failures()).toEqual([])
    await send(bad)
    await send({ ...plan, nextAction: ' ' })
    expect(await send(plan)).toMatchObject({ ok: true, taskId })
    expect((await send(bad)).ok).toBe(false)
    expect(failures()).toHaveLength(2)
    expect(fx.get(taskId).planRevision).toBe(1)
    expect(fx.get(taskId).executions).toEqual([])
  })

  it('detects a nonconsecutive duplicate with reordered keys without charging another idea', async () => {
    const other = fx.service.createTask({ title: 'Second idea', subPhase: 'idea' })
    const peer = (await fx.service.dispatchPlanner(other.id)).conversationId
    const bad = { subgoals: [{ id: 'one', required: true }] }
    await send(bad)
    await send({ subgoals: [] })
    expect(await send({ subgoals: [{ required: true, id: 'one' }] })).toMatchObject({ stopReason: 'duplicate' })
    expect(await send(bad, peer)).toMatchObject({ remaining: 2, stop: false })
    expect((await send(plan, peer)).ok).toBe(true)
    expect(fx.get(taskId).subPhase).toBe('idea')
  })

  it('shares the limit across MCP connections and gives the host a final stop result', async () => {
    const db = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    const server = createBoardMcpServer(new BoardService(db, fx.paths, { agentBridge: fx.bridge }))
    const client = new Client({ name: 'second-connection', version: '1' })
    const [c, s] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(s)
      await client.connect(c)
      const args = { taskId, subgoals: [true, true] }
      expect((await send(args)).remaining).toBe(2)
      const result = await client.callTool({ name: 'plan_to_board', arguments: args, _meta: from(conv) })
      expect(result.isError).not.toBe(true)
      expect(result.structuredContent).toMatchObject({ ok: false, stop: true, stopReason: 'duplicate' })
      expect((await send(plan)).ok).toBe(false)
      expect(failures()).toHaveLength(2)
    } finally {
      await client.close()
      await server.close()
      db.close()
    }
  })
})
