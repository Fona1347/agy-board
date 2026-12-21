import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { processHookInput } from '../src/entry/hook.ts'
import { createRunnerFixture } from './runner-fixture.ts'

// The host only invokes the policy for tool names covered by the shipped manifest.
const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'hooks.json'), 'utf8'))['agy-board-lifecycle']
const matchers = manifest.PreToolUse.map((item: { matcher: string }) => new RegExp(item.matcher)) as RegExp[]
const registered = (name: string) => matchers.some(m => m.test(name))

describe('Planning stays in its own conversation', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let id: string, planner: string

  beforeEach(async () => {
    fx = createRunnerFixture()
    id = fx.service.createTask({ title: 'Compare reports', workspaceId: 'fixture', subPhase: 'idea' }).id
    planner = (await fx.service.dispatchPlanner(id)).conversationId
  })
  afterEach(async () => fx.cleanup())

  function preTool(conversationId: string, name: string, parentConversationId?: string) {
    expect(registered(name)).toBe(true)
    return processHookInput(JSON.stringify({
      hookEventName: 'PreToolUse', conversationId, parentConversationId, toolCall: { name, args: {} },
    }), fx.paths)
  }

  it.each(['define_subagent', 'invoke_subagent', 'schedule'])('intercepts %s for the planner and its children only', name => {
    expect(preTool(planner, name)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('Do not delegate') })
    expect(preTool('child', name, planner).decision).toBe('deny')
    expect(preTool('other', name).decision).toBe('allow')
    fx.service.linkConversation(id, { role: 'origin', conversationId: 'source' })
    expect(preTool('source', name).decision).toBe('allow')
    expect(fx.get(id).plannerConversationId).toBe(planner)
    expect(fx.get(id).schedule).toBeUndefined()
    expect(fx.launches).toHaveLength(1)
  })

  it('leaves an ordinary running worker alone and keeps a stopped planner restricted', async () => {
    const task = fx.service.createTask({ title: 'Check totals', workspaceId: 'fixture' })
    const { conversationId: worker } = await fx.service.dispatchTask(task.id)
    fx.stop(planner)
    for (const tool of ['define_subagent', 'invoke_subagent', 'schedule']) {
      expect(preTool(worker, tool).decision).toBe('allow')
      expect(preTool(planner, tool).decision).toBe('deny')
    }
  })

  it('uses host ancestry when a descendant tries to repeat or submit work', async () => {
    const host = new DatabaseSync(fx.paths.conversationSummariesDb)
    try {
      host.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, parent_conversation_id TEXT)')
      const link = host.prepare('INSERT INTO conversation_summaries VALUES (?, ?)')
      link.run('child', planner)
      link.run('descendant', 'child')
    } finally { host.close() }
    expect(preTool('descendant', 'schedule').decision).toBe('deny')
    expect(preTool('descendant', 'invoke_subagent').decision).toBe('deny')
    expect(preTool('descendant', 'plan_to_board').decision).toBe('deny')
    expect(preTool(planner, 'plan_to_board').decision).toBe('allow')
    for (const conv of [planner, 'descendant']) {
      const meta = { 'antigravity.google/conversation_id': conv }
      const result = await fx.call('board_schedule', { taskId: id, reminderAt: Date.now() + 60000 }, meta)
      expect(result.error).toContain('read-only-session')
    }
    expect(fx.get(id).reminderAt).toBeUndefined()
    expect(fx.get(id).plannerConversationId).toBe(planner)
    expect(fx.get(id).executions).toHaveLength(0)
  })

  it('does not intercept unrelated names or use a per-turn hook', () => {
    expect(manifest.enabled).toBe(true)
    expect(manifest.PreInvocation).toBeUndefined()
    expect(registered('view_schedule')).toBe(false)
    expect(registered('list_scheduled_jobs')).toBe(false)
    expect(fx.launches[0].prompt).toContain('Never create or invoke subagents')
  })
})
