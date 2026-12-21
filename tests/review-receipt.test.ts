import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildDispatchPrompt,
  computeSubgoalRollup,
  formatObjectiveReceipt,
  isSystemReviewBoilerplate,
  resolveReviewReceipt,
  sanitizeExecutionSummary,
  type TaskRecord,
} from '../src/core/index.ts'
import { createBoardMcpServer } from '../src/entry/mcp.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardDatabase, BoardService, resolveHostPaths, type AgentBridge, type HostPaths } from '../src/host/index.ts'

function mkTask(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  const now = 1_780_000_000_000
  const subgoals = overrides.subgoals ?? []
  return {
    description: '',
    prompt: '',
    phase: 'needs_you',
    subPhase: 'review',
    status: 'in_progress',
    priority: 'normal',
    sortOrder: 0,
    writeGate: 'unlocked',
    reuseSession: true,
    tags: [],
    planRevision: 1,
    createdAt: now - 10_000,
    updatedAt: now - 1_000,
    subgoals,
    subgoalRollup: overrides.subgoalRollup ?? computeSubgoalRollup(subgoals),
    refs: [],
    conversations: [],
    executions: [],
    ...overrides,
  }
}

function createMockBridge() {
  let seq = 0
  const started: Array<{ prompt: string; title?: string }> = []
  const bridge: AgentBridge = {
    async startConversation(req) {
      seq += 1
      started.push({ prompt: req.prompt, title: req.title })
      return { conversationId: `conv-mock-${seq}`, raw: {} }
    },
    async sendMessage(req) {
      return { conversationId: req.conversationId, raw: {} }
    },
    async getConversationMetadata(id) {
      return { conversationId: id, title: `Session ${id}` }
    },
    async jumpToConversation(id) {
      return { ok: true, method: 'cdp', conversationId: id }
    },
  }
  return { bridge, started }
}

describe('Review receipt sanitization, freshness, write-chain fixes, and adversarial review', () => {
  let tmpRoot: string
  let paths: HostPaths
  let db: BoardDatabase

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'agy-board-receipt-'))
    const wsDir = join(tmpRoot, 'ws')
    mkdirSync(join(tmpRoot, 'gemini-config', 'projects'), { recursive: true })
    mkdirSync(join(tmpRoot, 'agy-data'), { recursive: true })
    mkdirSync(wsDir, { recursive: true })
    writeFileSync(
      join(tmpRoot, 'gemini-config', 'projects', 'ws-1.json'),
      JSON.stringify({
        id: 'ws-1',
        name: 'Receipt Repo',
        projectResources: { resources: [{ folderUri: `file:///${wsDir.replace(/\\/g, '/')}` }] },
      }),
    )
    paths = resolveHostPaths({
      dbPath: join(tmpRoot, 'board.db'),
      geminiConfigDir: join(tmpRoot, 'gemini-config'),
      antigravityDataDir: join(tmpRoot, 'agy-data'),
    })
    db = new BoardDatabase(paths.dbPath)
  })

  afterEach(() => {
    try {
      db.close()
    } catch {
      // ignore
    }
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('sanitizes markdown noise, sidecar links, tables, and polite openings into single-line plain text', () => {
    const raw = [
      '## 好的，已完成：',
      '',
      '修复 `board_subgoal_update` 写入链，单测 12/12 通过（未测 Windows 路径边界）。',
      '',
      '| File | Status |',
      '| :--- | :--- |',
      '| a.ts | OK |',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      '[Agy Board](sidecar://agy-board/board/) sidecar://agy-board/other',
    ].join('\n')

    const cleaned = sanitizeExecutionSummary(raw, 240)
    expect(cleaned).toBe('修复 board_subgoal_update 写入链，单测 12/12 通过（未测 Windows 路径边界）。')
    expect(cleaned).not.toContain('```')
    expect(cleaned).not.toContain('sidecar://')
    expect(cleaned).not.toContain('|')

    expect(sanitizeExecutionSummary('Sure! Done: Added retry guard; vitest passes.', 240)).toBe(
      'Added retry guard; vitest passes.',
    )

    const longText = '核心模块已重构完成并补齐单测，'.repeat(25)
    const clipped = sanitizeExecutionSummary(longText, 240)
    expect(clipped.length).toBeLessThanOrEqual(240)
    expect(clipped.endsWith('…')).toBe(true)

    expect(isSystemReviewBoilerplate('All required subgoals completed')).toBe(true)
    expect(isSystemReviewBoilerplate('All required subgoals complete — ready for review')).toBe(true)
    expect(isSystemReviewBoilerplate('Execution settled — ready for review')).toBe(true)
    expect(isSystemReviewBoilerplate('Turn completed — awaiting review or next instruction')).toBe(true)
    expect(isSystemReviewBoilerplate('Turn stopped at limit (MAX_INVOCATIONS) — awaiting instruction')).toBe(true)
    expect(isSystemReviewBoilerplate('补齐 40 字回执与对账卡片，npm run check 通过')).toBe(false)
  })

  it('resolves review receipts with planRevision freshness, zero comment fallback, and objective counters', () => {
    const freshTask = mkTask({
      id: 't-fresh',
      title: 'Fresh review task',
      planRevision: 2,
      refs: [
        { id: 'r1', taskId: 't-fresh', kind: 'file', target: 'src/a.ts', addedBy: 'hook', createdAt: 1 },
        { id: 'r2', taskId: 't-fresh', kind: 'file', target: 'src/b.ts', addedBy: 'hook', createdAt: 2 },
        { id: 'r3', taskId: 't-fresh', kind: 'url', target: 'https://example.com', addedBy: 'user', createdAt: 3 },
      ],
      executions: [
        {
          id: 'ex-1',
          taskId: 't-fresh',
          startedAt: 100,
          endedAt: 200,
          result: 'succeeded',
          planRevision: 2,
          summary: '## 已完成\n完成收口并验证单测通过',
        },
      ],
      comments: [{ id: 'c-1', taskId: 't-fresh', author: 'agent', bodyMd: 'Mid-turn debug note', createdAt: 150 }],
    })
    const receipt = resolveReviewReceipt(freshTask)
    expect(receipt).not.toBeNull()
    expect(receipt?.source).toBe('ai')
    expect(receipt?.summary).toBe('完成收口并验证单测通过')
    expect(receipt?.fileRefCount).toBe(2)
    expect(receipt?.hasCodeChanges).toBe(true)

    // Stale planRevision (human edited plan / moved back without new session) must NOT show old summary
    const staleTask = mkTask({
      ...freshTask,
      id: 't-stale',
      planRevision: 3,
    })
    const staleReceipt = resolveReviewReceipt(staleTask)
    expect(staleReceipt?.source).toBe('objective')
    expect(staleReceipt?.summary).toBe('')
    expect(staleReceipt?.isFresh).toBe(false)
    expect(formatObjectiveReceipt(staleReceipt!, 'zh')).toBe('2 个文件')

    // Boilerplate summary + comment must fall back to objective counts ONLY (no task_comments fallback)
    const boilerplateTask = mkTask({
      id: 't-bp',
      title: 'Boilerplate task',
      planRevision: 1,
      executions: [
        {
          id: 'ex-bp',
          taskId: 't-bp',
          startedAt: 100,
          endedAt: 200,
          result: 'succeeded',
          planRevision: 1,
          summary: 'All required subgoals completed',
        },
      ],
      comments: [{ id: 'c-bp', taskId: 't-bp', author: 'agent', bodyMd: 'Should never be used as receipt', createdAt: 150 }],
    })
    const bpReceipt = resolveReviewReceipt(boilerplateTask)
    expect(bpReceipt?.source).toBe('objective')
    expect(bpReceipt?.summary).toBe('')

    // Failed execution shows cleaned error even on on_hold
    const failedHold = mkTask({
      id: 't-fail',
      title: 'Failed hold',
      phase: 'on_hold',
      subPhase: 'paused',
      planRevision: 1,
      executions: [
        {
          id: 'ex-fail',
          taskId: 't-fail',
          startedAt: 100,
          endedAt: 200,
          result: 'failed',
          planRevision: 1,
          error: '```err\nignore\n```\nHTTP 429 rate limit exceeded',
        },
      ],
    })
    const failReceipt = resolveReviewReceipt(failedHold)
    expect(failReceipt?.source).toBe('error')
    expect(failReceipt?.summary).toBe('HTTP 429 rate limit exceeded')

    // Non-review states (todo, active, closed, permission_pending) return null
    expect(resolveReviewReceipt(mkTask({ id: 't-todo', title: 'Todo', phase: 'todo', subPhase: 'ready' }))).toBeNull()
    expect(
      resolveReviewReceipt(mkTask({ id: 't-perm', title: 'Perm', phase: 'needs_you', subPhase: 'permission_pending' })),
    ).toBeNull()
    expect(resolveReviewReceipt(mkTask({ id: 't-closed', title: 'Done', phase: 'closed', subPhase: 'done' }))).toBeNull()
  })

  it('writes explicit summary on board_subgoal_update & board_transition, clears blocked_reason, and prevents Stop race overwrite', async () => {
    const { bridge } = createMockBridge()
    const service = new BoardService(db, paths, { agentBridge: bridge })
    let caller: string | undefined
    const server = createBoardMcpServer(service, () => caller)
    const client = new Client({ name: 'test-receipt-mcp', version: '1.0.0' })
    const [ct, st] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(st), client.connect(ct)])

    try {
      // 1. Task with subgoal -> explicit summary via board_subgoal_update
      const tSub = service.createTask({
        title: 'Subgoal explicit receipt',
        workspaceId: 'ws-1',
        subgoals: [{ id: 'sg-only', title: 'Finish impl', required: true }],
      })
      const d1 = await service.dispatchTask(tSub.id, { mode: 'new' }) // conv-mock-1

      caller = d1.conversationId
      const upd = await client.callTool({
        name: 'board_subgoal_update',
        arguments: {
          taskId: tSub.id,
          subgoalId: 'sg-only',
          status: 'done',
          summary: '好的，已完成：重构收口逻辑并跑通 12 个单测（未测真机）。',
        },
      })
      const updJson = JSON.parse((upd.content as Array<{ text: string }>)[0].text)
      expect(updJson.phase).toBe('needs_you')
      expect(updJson.subPhase).toBe('review')

      const afterSub = service.getTask(tSub.id)!
      expect(afterSub.blockedReason).toBeUndefined()
      expect(afterSub.executions.at(-1)?.summary).toBe('重构收口逻辑并跑通 12 个单测（未测真机）。')
      expect(afterSub.conversations.find((c) => c.conversationId === d1.conversationId)?.summary).toBe(
        '重构收口逻辑并跑通 12 个单测（未测真机）。',
      )

      // Delayed Stop hook MUST NOT overwrite explicit summary
      const transcript1 = join(tmpRoot, 't1.jsonl')
      writeFileSync(
        transcript1,
        JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Verbose generic transcript text' }) + '\n',
      )
      service.handleHookEvent({
        hookEventName: 'Stop',
        conversationId: d1.conversationId,
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
        transcriptPath: transcript1,
      })
      expect(service.getTask(tSub.id)?.executions.at(-1)?.summary).toBe(
        '重构收口逻辑并跑通 12 个单测（未测真机）。',
      )

      // 2. Task with subgoal completed WITHOUT summary -> Stop hook race backfill within 120s fills it
      const tRace = service.createTask({
        title: 'Race backfill task',
        workspaceId: 'ws-1',
        subgoals: [{ id: 'sg-r', title: 'Do work', required: true }],
      })
      const d2 = await service.dispatchTask(tRace.id, { mode: 'new' }) // conv-mock-2
      service.updateSubgoal(tRace.id, 'sg-r', { status: 'done' }, 'mcp')
      const midRace = service.getTask(tRace.id)!
      expect(midRace.phase).toBe('needs_you')
      expect(midRace.subPhase).toBe('review')
      expect(midRace.blockedReason).toBeUndefined()
      expect(midRace.executions.at(-1)?.summary).toBeUndefined()

      const transcript2 = join(tmpRoot, 't2.jsonl')
      writeFileSync(
        transcript2,
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          content: '## 好的\n已修复竞态写入，Vitest 全绿。\n[Agy Board](sidecar://agy-board/board/)',
        }) + '\n',
      )
      service.handleHookEvent({
        hookEventName: 'Stop',
        conversationId: d2.conversationId,
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
        transcriptPath: transcript2,
      })
      const afterRace = service.getTask(tRace.id)!
      expect(afterRace.phase).toBe('needs_you')
      expect(afterRace.subPhase).toBe('review')
      expect(afterRace.executions.at(-1)?.summary).toBe('已修复竞态写入，Vitest 全绿。')
      expect(afterRace.conversations.find((c) => c.conversationId === d2.conversationId)?.summary).toBe(
        '已修复竞态写入，Vitest 全绿。',
      )

      // 3. No-subgoal task transitions cleanly to needs_you/review via board_transition with summary (no execution-open deadlock)
      const tNoSg = service.createTask({ title: 'No subgoal task', workspaceId: 'ws-1' })
      const d3 = await service.dispatchTask(tNoSg.id, { mode: 'new' }) // conv-mock-3
      caller = d3.conversationId
      const transRes = await client.callTool({
        name: 'board_transition',
        arguments: {
          taskId: tNoSg.id,
          phase: 'needs_you',
          subPhase: 'review',
          summary: '补齐路由参数校验并通过集成测试',
        },
      })
      const transJson = JSON.parse((transRes.content as Array<{ text: string }>)[0].text)
      expect(transJson.ok).toBe(true)
      const afterNoSg = service.getTask(tNoSg.id)!
      expect(afterNoSg.phase).toBe('needs_you')
      expect(afterNoSg.subPhase).toBe('review')
      expect(afterNoSg.blockedReason).toBeUndefined()
      expect(afterNoSg.executions.at(-1)?.endedAt).toBeTypeOf('number')
      expect(afterNoSg.executions.at(-1)?.summary).toBe('补齐路由参数校验并通过集成测试')
      expect(afterNoSg.conversations.find((c) => c.conversationId === d3.conversationId)?.summary).toBe(
        '补齐路由参数校验并通过集成测试',
      )
    } finally {
      await client.close()
      await server.close()
    }
  })

  it('sanitizes huge historical markdown summaries in buildDispatchPrompt', () => {
    const hugeMarkdown = `# Plan Report\n${'Detailed log line '.repeat(400)}\n\`\`\`ts\nconsole.log(1)\n\`\`\`\n[Agy Board](sidecar://agy-board/board/)`
    const task = mkTask({
      id: 't-prompt',
      title: 'Prompt Hygiene',
      blockedReason: 'All required subgoals complete — ready for review',
      executions: [
        {
          id: 'ex-huge',
          taskId: 't-prompt',
          startedAt: 100,
          endedAt: 200,
          result: 'succeeded',
          summary: hugeMarkdown,
        },
      ],
    })
    const prompt = buildDispatchPrompt(task)
    expect(prompt).not.toContain('All required subgoals complete — ready for review')
    expect(prompt).not.toContain('sidecar://agy-board/board/')
    expect(prompt).toContain('## Completion Receipt Guideline')
    expect(prompt.length).toBeLessThan(2500)
  })

  it('dispatches on-demand read-only adversarial review (role=reviewer) without touching primary execution or phase', async () => {
    const { bridge, started } = createMockBridge()
    const service = new BoardService(db, paths, { agentBridge: bridge })
    const routes = buildBoardApiRoutes(service)
    const reviewRoute = routes.find((r) => r.path === '/api/tasks/review/dispatch')!
    expect(reviewRoute).toBeDefined()

    const task = service.createTask({
      title: 'Verify Auth Refactor',
      workspaceId: 'ws-1',
      userNotes: 'Must keep backward compat',
      prompt: 'Audit JWT validation paths',
      subgoals: [{ id: 'sg-a', title: 'Validate JWT', required: true }],
      refs: [{ kind: 'file', target: 'src/auth.ts' }],
    })
    const primaryRun = await service.dispatchTask(task.id, { mode: 'new' }) // conv-mock-1
    service.updateSubgoal(task.id, 'sg-a', { status: 'done', summary: '完成 JWT 校验，vitest 4/4 通过' }, 'mcp')

    const beforeReview = service.getTask(task.id)!
    const revBefore = beforeReview.planRevision
    const execCountBefore = beforeReview.executions.length

    const routeRes = (await reviewRoute.handler({ taskId: task.id, planReceipt: beforeReview.planReceipt })) as {
      ok: boolean
      conversationId: string
      task: TaskRecord
    }
    expect(routeRes.ok).toBe(true)
    expect(routeRes.conversationId).toBe('conv-mock-2')

    const afterReview = service.getTask(task.id)!
    // Must NOT mutate phase, planRevision, or primary execution
    expect(afterReview.phase).toBe('needs_you')
    expect(afterReview.subPhase).toBe('review')
    expect(afterReview.planRevision).toBe(revBefore)
    expect(afterReview.executions).toHaveLength(execCountBefore)
    expect(afterReview.executions.at(-1)?.summary).toBe('完成 JWT 校验，vitest 4/4 通过')
    expect(afterReview.executions.at(-1)?.conversationId).toBe(primaryRun.conversationId)

    const reviewerLink = afterReview.conversations.find((c) => c.conversationId === routeRes.conversationId)
    expect(reviewerLink?.role).toBe('reviewer')

    const reviewPrompt = started[1].prompt
    expect(reviewPrompt).toContain('Independent Adversarial Review (Read-Only)')
    expect(reviewPrompt).toContain('STRICTLY READ-ONLY')
    expect(reviewPrompt).toContain('Must keep backward compat')
    expect(reviewPrompt).toContain('src/auth.ts')

    // PreToolUse denies file-writing tools for the read-only reviewer session
    const preDeny = service.handleHookEvent({
      hookEventName: 'PreToolUse',
      conversationId: routeRes.conversationId,
      toolCall: { name: 'edit_file', args: { TargetFile: 'src/auth.ts' } },
    })
    expect(preDeny.decision).toBe('deny')

    // Stop hook on reviewer session stores conclusion on reviewer conversation without altering phase or primary exec
    const revTranscript = join(tmpRoot, 'rev.jsonl')
    writeFileSync(
      revTranscript,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        content: 'CONCERNS: Missing expired-token unit test in src/auth.ts.',
      }) + '\n',
    )
    service.handleHookEvent({
      hookEventName: 'Stop',
      conversationId: routeRes.conversationId,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
      transcriptPath: revTranscript,
    })

    const finalTask = service.getTask(task.id)!
    expect(finalTask.phase).toBe('needs_you')
    expect(finalTask.subPhase).toBe('review')
    expect(finalTask.executions.at(-1)?.summary).toBe('完成 JWT 校验，vitest 4/4 通过')
    expect(finalTask.conversations.find((c) => c.conversationId === routeRes.conversationId)?.summary).toBe(
      'CONCERNS: Missing expired-token unit test in src/auth.ts.',
    )
  })
})
