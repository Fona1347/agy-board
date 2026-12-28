// @vitest-environment jsdom
import { samplePath } from './fixture-paths.ts'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskDetailView } from '../src/client/components/TaskDetailDrawer.tsx'
import { App } from '../src/client/App.tsx'
import { FocusView } from '../src/client/components/FocusView.tsx'
import { ListView } from '../src/client/components/ListView.tsx'
import { TaskCard } from '../src/client/components/TaskCard.tsx'
import type { BoardSnapshot } from '../src/core/types.ts'

const originalFetch = globalThis.fetch

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  try {
    globalThis.localStorage?.clear()
  } catch {
    // ignore
  }
})

function buildReceiptSnapshot(): BoardSnapshot {
  const now = Date.now()
  return {
    revision: 1,
    serverTime: now,
    timeZone: 'Asia/Shanghai',
    sessionDefaultPermission: 'read-only',
    maxConcurrentLaunches: 3,
    workspaces: [
      {
        id: 'ws-1',
        name: 'Board Repo',
        rootPath: samplePath('workspace/agy-board'),
        folderPaths: [samplePath('workspace/agy-board')],
        antigravityProjectId: 'ws-1',
        source: 'antigravity',
        createdAt: now - 10_000,
      },
    ],
    activeWorkspacePaths: [samplePath('workspace/agy-board')],
    activeProjectId: 'ws-1',
    recentConversations: [],
    counts: { needs_you: 2, active: 0, on_hold: 0, todo: 0, closed: 0, archived: 0, dueReminders: 0 },
    tasks: [
      {
        id: 't-code-review',
        title: 'Code Change Review Task',
        description: 'Task brief',
        prompt: 'Verify receipt and objective telemetry',
        phase: 'needs_you',
        subPhase: 'review',
        status: 'in_progress',
        priority: 'high',
        workspaceId: 'ws-1',
        workspacePath: samplePath('workspace/agy-board'),
        workspaceLabel: 'Board Repo',
        blockedReason: 'All required subgoals complete — ready for review',
        useWorktree: true,
        worktreePath: samplePath('workspace/agy-board/.worktrees/agy-board-t-code-review'),
        worktreeBranch: 'agy-board/t-code-review',
        dueAt: now + 3_600_000,
        sortOrder: 0,
        writeGate: 'unlocked',
        reuseSession: true,
        tags: [],
        planRevision: 2,
        createdAt: now - 10_000,
        updatedAt: now - 500,
        subgoals: [
          {
            id: 'sg-1',
            taskId: 't-code-review',
            title: 'Implement receipt',
            detail: '',
            kind: 'implementation',
            required: true,
            status: 'done',
            sortOrder: 0,
            dependencies: [],
            addedBy: 'user',
            createdAt: now - 5_000,
          },
          {
            id: 'sg-2',
            taskId: 't-code-review',
            title: 'Add unit tests',
            detail: '',
            kind: 'acceptance',
            required: true,
            status: 'done',
            sortOrder: 1,
            dependencies: [],
            addedBy: 'user',
            createdAt: now - 4_000,
          },
        ],
        subgoalRollup: {
          total: 2,
          done: 2,
          inProgress: 0,
          open: 0,
          skipped: 0,
          requiredTotal: 2,
          requiredDone: 2,
          requiredRemaining: 0,
          allRequiredDone: true,
          readyForReview: true,
        },
        refs: [
          { id: 'r1', taskId: 't-code-review', kind: 'file', target: 'src/a.ts', addedBy: 'hook', createdAt: now },
          { id: 'r2', taskId: 't-code-review', kind: 'file', target: 'src/b.ts', addedBy: 'hook', createdAt: now },
          { id: 'r3', taskId: 't-code-review', kind: 'url', target: 'https://example.com', addedBy: 'user', createdAt: now },
        ],
        conversations: [
          {
            taskId: 't-code-review',
            conversationId: 'conv-primary-1',
            role: 'primary',
            linkedAt: now - 5_000,
            title: 'Primary Impl Session',
            isIdle: true,
          },
        ],
        executions: [
          {
            id: 'ex-1',
            taskId: 't-code-review',
            conversationId: 'conv-primary-1',
            startedAt: now - 5_000,
            endedAt: now - 500,
            result: 'succeeded',
            planRevision: 2,
            summary: '已完成：补齐回执清洗与对账卡片，vitest 通过（未测真机 UI）。',
          },
        ],
      },
      {
        id: 't-no-summary',
        title: 'Boilerplate Only Task',
        description: 'Task without AI summary',
        prompt: 'Check fallback',
        phase: 'needs_you',
        subPhase: 'review',
        status: 'in_progress',
        priority: 'normal',
        workspaceId: 'ws-1',
        workspacePath: samplePath('workspace/agy-board'),
        workspaceLabel: 'Board Repo',
        blockedReason: 'All required subgoals complete — ready for review',
        dueAt: now + 7_200_000,
        sortOrder: 1,
        writeGate: 'unlocked',
        reuseSession: true,
        tags: [],
        planRevision: 1,
        createdAt: now - 8_000,
        updatedAt: now - 300,
        subgoals: [
          {
            id: 'sg-n1',
            taskId: 't-no-summary',
            title: 'Step 1',
            detail: '',
            kind: 'custom',
            required: true,
            status: 'done',
            sortOrder: 0,
            dependencies: [],
            addedBy: 'user',
            createdAt: now - 4_000,
          },
        ],
        subgoalRollup: {
          total: 1,
          done: 1,
          inProgress: 0,
          open: 0,
          skipped: 0,
          requiredTotal: 1,
          requiredDone: 1,
          requiredRemaining: 0,
          allRequiredDone: true,
          readyForReview: true,
        },
        refs: [{ id: 'rn1', taskId: 't-no-summary', kind: 'file', target: 'README.md', addedBy: 'hook', createdAt: now }],
        conversations: [],
        executions: [
          {
            id: 'ex-n1',
            taskId: 't-no-summary',
            startedAt: now - 4_000,
            endedAt: now - 300,
            result: 'succeeded',
            planRevision: 1,
            summary: 'All required subgoals completed',
          },
        ],
      },
    ],
  }
}

describe('Review Receipt UI: FocusView, TaskCard, ListView, and TaskDetailDrawer Adversarial Review', () => {
  it('renders muted AI receipt + objective file counts + promotes Open Session over Approve when code changed', () => {
    const snap = buildReceiptSnapshot()
    const now = snap.serverTime

    // 1. FocusView
    const { container: focusContainer } = render(
      <FocusView
        tasks={snap.tasks}
        locale="zh"
        sessionDefaultPermission="read-only"
        now={now}
        showWorkspaceTag={false}
        onOpenTask={() => {}}
        onFilterWorkspace={() => {}}
        onToggleManualComplete={() => {}}
        onToggleIgnore={() => {}}
        onTogglePin={() => {}}
        onSnoozeTask={() => {}}
        onJump={() => {}}
        onConfirmPermission={() => {}}
        onApproveAndClose={() => {}}
      />,
    )

    const focusReceipt = within(focusContainer).getByTestId('focus-receipt-t-code-review')
    expect(focusReceipt).toHaveTextContent('AI 回执')
    expect(focusReceipt).toHaveTextContent('补齐回执清洗与对账卡片，vitest 通过（未测真机 UI）。')
    expect(focusReceipt).toHaveTextContent('2/2 · 2 个文件 · WT')
    expect(focusReceipt).not.toHaveTextContent('All required subgoals')

    // Card with code changes promotes [打开会话] to btn-primary and demotes [验收通过]
    const focusCard = within(focusContainer).getByTestId('task-card-t-code-review')
    const openBtn = within(focusCard).getByRole('button', { name: /打开会话/i })
    const approveBtn = within(focusCard).getByRole('button', { name: /验收通过/i })
    expect(openBtn).toHaveClass('btn-primary')
    expect(approveBtn).not.toHaveClass('btn-primary')

    // Boilerplate-only card falls back to objective telemetry without English template
    const focusFallback = within(focusContainer).getByTestId('focus-receipt-t-no-summary')
    expect(focusFallback).toHaveTextContent('1/1 子目标 · 1 个文件')
    expect(focusFallback).not.toHaveTextContent('All required subgoals')

    // 2. Kanban TaskCard (is-inbox)
    const { container: kanbanContainer } = render(
      <TaskCard
        task={snap.tasks[0]}
        locale="zh"
        sessionDefaultPermission="read-only"
        now={now}
        onOpen={() => {}}
        onFilterWorkspace={() => {}}
        onJump={() => {}}
        onApproveAndClose={() => {}}
      />,
    )
    const cardEl = within(kanbanContainer).getByTestId('task-card-t-code-review')
    expect(within(cardEl).getByTestId('card-file-count-t-code-review')).toHaveTextContent('2 产出')
    const cardReceipt = within(cardEl).getByTestId('card-receipt-t-code-review')
    expect(cardReceipt).toHaveTextContent('AI 回执')
    expect(cardReceipt).toHaveTextContent('补齐回执清洗与对账卡片，vitest 通过（未测真机 UI）。')
    expect(within(cardEl).getByRole('button', { name: /打开会话/i })).toHaveClass('btn-primary')
    expect(within(cardEl).getByRole('button', { name: /验收通过/i })).not.toHaveClass('btn-primary')
  })

  it('keeps ListView as pure objective ledger without AI receipt text or English boilerplate', () => {
    const snap = buildReceiptSnapshot()
    const { container } = render(
      <ListView
        tasks={snap.tasks}
        workspaces={snap.workspaces}
        recentConversations={[]}
        activeWorkspacePaths={snap.activeWorkspacePaths}
        hasActiveFilter={false}
        locale="zh"
        now={snap.serverTime}
        groupBy="status"
        isNarrow={false}
        selectedTask={null}
        sessionDefaultPermission="read-only"
        onChangeGroupBy={() => {}}
        onSelectTask={() => {}}
        onCreateInWorkspace={() => {}}
        onToggleManualComplete={() => {}}
        onTaskUpdated={async () => {}}
        onToast={() => {}}
      />,
    )
    expect(container).not.toHaveTextContent('补齐回执清洗与对账卡片')
    expect(container).not.toHaveTextContent('All required subgoals complete')
    expect(container).not.toHaveTextContent('AI 回执')
  })

  it('offers the accepted branch on a closed card with no other alerts and sends its receipt only on confirmation', async () => {
    const task = buildReceiptSnapshot().tasks[0]
    task.phase = 'closed'
    task.subPhase = 'done'
    task.status = 'done'
    task.approvedAt = task.createdAt
    task.blockedReason = undefined
    task.planReceipt = 'accepted'
    task.executions[0].isolation = {
      worktreeBranch: task.worktreeBranch, worktreePath: task.worktreePath, workspacePath: task.workspacePath,
    }
    const calls: unknown[] = []
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL, options?: RequestInit) => {
      if (String(url).includes('/worktree/merge')) {
        calls.push(JSON.parse(String(options?.body)))
        task.executions[0].isolation!.mergedAt = Date.now()
      }
      return new Response(JSON.stringify({ task, events: [] }))
    })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    try {
      render(<TaskDetailView task={task} locale="en" workspaces={[]} recentConversations={[]}
        sessionDefaultPermission="read-only" onClose={vi.fn()} onTaskUpdated={vi.fn()} onToast={vi.fn()} />)
      const merge = await screen.findByRole('button', { name: 'Merge accepted branches' })
      fireEvent.click(merge)
      expect(calls).toHaveLength(0)
      fireEvent.click(merge)
      await waitFor(() => expect(calls).toEqual([{ taskId: task.id, includeChanges: true, planReceipt: 'accepted' }]))
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Merge accepted branches' })).toBeNull())
    } finally { confirm.mockRestore() }
  })

  it('suppresses boilerplate AlertTriangle callout, elevates receipt to Tab 1, and dispatches on-demand Adversarial Review', async () => {
    const snap = buildReceiptSnapshot()
    snap.tasks[0].planReceipt = 'result-on-screen'
    let dispatchedReview = false

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/revision')) {
        return new Response(JSON.stringify({ revision: snap.revision, serverTime: snap.serverTime }), { status: 200 })
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      if (url.includes('/api/tasks/get')) {
        return new Response(JSON.stringify({ task: snap.tasks[0], events: [] }), { status: 200 })
      }
      if (url.includes('/api/tasks/review/dispatch')) {
        const body = JSON.parse(String(init?.body)) as { taskId: string; planReceipt?: string }
        expect(body.taskId).toBe('t-code-review')
        expect(body.planReceipt).toBe('result-on-screen')
        dispatchedReview = true
        snap.tasks[0] = {
          ...snap.tasks[0],
          conversations: [
            ...snap.tasks[0].conversations,
            {
              taskId: 't-code-review',
              conversationId: 'conv-reviewer-99',
              role: 'reviewer',
              linkedAt: Date.now(),
              title: '[Review] Code Change Review Task',
              summary: 'CONCERNS: Edge case found on empty ref list.',
              review: { planRevision: 2, requestedModel: 'review-pro', actualModel: 'light', modelDowngraded: true },
              isIdle: true,
            },
          ],
        }
        snap.revision += 1
        return new Response(
          JSON.stringify({ ok: true, task: snap.tasks[0], conversationId: 'conv-reviewer-99' }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    globalThis.localStorage?.setItem('agy-board:locale', 'zh')
    render(<App initialSnapshot={snap} />)

    fireEvent.click(screen.getByTestId('task-card-t-code-review'))
    const drawer = screen.getByTestId('task-detail-drawer')

    // Legacy boilerplate in blockedReason MUST NOT light up AlertTriangle callout
    expect(drawer.querySelector('.callout-blocked')).toBeNull()

    // Tab 1 shows full cleaned receipt + objective counters + Worktree Diff button
    const detailReceipt = within(drawer).getByTestId('detail-review-receipt')
    expect(detailReceipt).toHaveTextContent('补齐回执清洗与对账卡片，vitest 通过（未测真机 UI）。')
    expect(within(detailReceipt).getByTestId('detail-receipt-files-badge')).toHaveTextContent('2 个文件')

    // Review banner has on-demand "独立对抗复核" button
    const advBtn = within(drawer).getByTestId('adversarial-review-btn')
    expect(advBtn).toHaveTextContent('独立对抗复核')
    fireEvent.click(advBtn)

    await waitFor(() => expect(dispatchedReview).toBe(true))
    await waitFor(() =>
      expect(within(drawer).getByTestId('open-reviewer-session-btn')).toHaveTextContent('复核会话'),
    )
    expect(within(drawer).getByTestId('detail-reviewer-summary')).toHaveTextContent(
      'CONCERNS: Edge case found on empty ref list.',
    )
    expect(within(drawer).getByTestId('detail-primary-cta')).toHaveTextContent('查看复核意见')
    expect(within(drawer).queryByText('直接验收')).toBeNull()
    expect(advBtn.closest('.detail-status-banner')).toHaveClass('is-warn')
    expect(drawer).toHaveTextContent('复核 · 请求 review-pro → 实跑 light')
  })
})
