// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FocusView } from '../src/client/components/FocusView.tsx'
import { ListView } from '../src/client/components/ListView.tsx'
import { TaskCard } from '../src/client/components/TaskCard.tsx'
import { TaskDetailView } from '../src/client/components/TaskDetailDrawer.tsx'
import { computeSubgoalRollup, type TaskRecord } from '../src/core/index.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function buildRunningTaskWithFreeze(): TaskRecord {
  const now = Date.now()
  return {
    id: 't-split-ui',
    title: 'Split Brief, Human Notes & Contract',
    description:
      'Sentence one explains the legacy long overview. Sentence two adds extra background details. Sentence three continues the explanation. Sentence four exceeds the three-sentence memo threshold and triggers backward-compat folding so humans stay focused.',
    userNotes: 'Keep API backward compatible and never lock this box.',
    prompt: '## Execution Contract\n- Implement migration v5\n- Store per-round dispatch snapshot',
    phase: 'active',
    subPhase: 'running',
    status: 'in_progress',
    priority: 'high',
    workspaceId: 'ws-demo',
    workspacePath: '/workspace/demo-repo',
    workspaceLabel: 'demo-repo',
    sortOrder: 0,
    writeGate: 'unlocked',
    reuseSession: true,
    freeze: {
      goal: 'Ship clean separation',
      progress: 'Backend complete',
      next: 'Verify UI',
      frozenAt: now - 10_000,
    },
    tags: [],
    planRevision: 2,
    createdAt: now - 60_000,
    updatedAt: now - 1_000,
    subgoals: [],
    subgoalRollup: computeSubgoalRollup([]),
    refs: [],
    conversations: [
      {
        taskId: 't-split-ui',
        conversationId: 'conv-run-1',
        role: 'primary',
        linkedAt: now - 5_000,
        isIdle: false,
      },
    ],
    executions: [
      {
        id: 'ex-open-ui',
        taskId: 't-split-ui',
        conversationId: 'conv-run-1',
        startedAt: now - 5_000,
        planRevision: 2,
        contractSnapshot: {
          planRevision: 2,
          capturedAt: now - 5_000,
          title: 'Split Brief, Human Notes & Contract',
          description: 'Snapshot brief',
          userNotes: 'Snapshot human note',
          prompt: 'Snapshot contract plan',
          subgoals: [],
          refs: [],
          dispatchedPrompt: '# Task: Split Brief, Human Notes & Contract',
        },
      },
    ],
    comments: [],
  }
}

describe('TaskDetailView dual-tab separation (Brief / Human Notes / Agent Contract)', () => {
  it('keeps title, brief, human notes, and agent contract editable during active execution with freeze and shows non-blocking next-round hints', async () => {
    const task = buildRunningTaskWithFreeze()
    const updatePatches: Array<Record<string, unknown>> = []
    const toasts: string[] = []

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/tasks/get')) {
        return new Response(JSON.stringify({ task, events: [] }), { status: 200 })
      }
      if (url.includes('/api/tasks/update')) {
        const body = JSON.parse(String(init?.body)) as { taskId: string; patch: Record<string, unknown> }
        updatePatches.push(body.patch)
        if (typeof body.patch.title === 'string') task.title = body.patch.title
        if (typeof body.patch.description === 'string') task.description = body.patch.description
        if (typeof body.patch.userNotes === 'string') task.userNotes = body.patch.userNotes
        if (typeof body.patch.prompt === 'string') task.prompt = body.patch.prompt
        return new Response(JSON.stringify({ ok: true, task }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    render(
      <TaskDetailView
        task={task}
        locale="zh"
        workspaces={[]}
        recentConversations={[]}
        sessionDefaultPermission="read-only"
        onClose={() => {}}
        onTaskUpdated={async () => {}}
        onToast={(m) => toasts.push(m)}
      />,
    )

    const drawer = screen.getByTestId('task-detail-drawer')

    // 1. Title is NEVER locked even with openExecution + freeze (no FROZEN / 已锁定 badge)
    const titleInput = within(drawer).getByLabelText('标题') as HTMLInputElement
    expect(titleInput).not.toBeDisabled()
    expect(titleInput.value).toBe('Split Brief, Human Notes & Contract')
    expect(within(drawer).queryByText(/已锁定|FROZEN/)).not.toBeInTheDocument()

    // 2. Tab 1 Zone 1A: Task Brief auto-collapses to 1 line during active execution; click expands & exposes full view
    const briefCard = within(drawer).getByTestId('detail-memo-card')
    expect(briefCard).toHaveTextContent('任务简述')
    const collapsedBrief = within(briefCard).getByTestId('brief-collapsed-summary')
    expect(collapsedBrief).toBeInTheDocument()
    fireEvent.click(collapsedBrief)
    expect(within(briefCard).queryByTestId('brief-collapsed-summary')).not.toBeInTheDocument()

    // 3. Tab 1 Zone 1B: Human-Exclusive Notes card shows frameless callout (zero preachy hint), explicit dirty Save/Cancel
    const humanCard = within(drawer).getByTestId('human-notes-card')
    expect(humanCard).toHaveTextContent('我的备注')
    expect(humanCard).not.toHaveTextContent('仅由你控制，下轮自动生效')
    expect(within(humanCard).getByTestId('human-notes-running-hint')).toHaveTextContent('下轮派发/返工生效')
    expect(humanCard).toHaveTextContent('Keep API backward compatible and never lock this box.')
    expect(within(humanCard).queryByTestId('save-notes-btn')).not.toBeInTheDocument()

    fireEvent.click(within(humanCard).getByTitle('点击编辑我的备注'))
    const notesInput = within(humanCard).getByTestId('human-notes-input') as HTMLTextAreaElement
    expect(notesInput).not.toBeDisabled()
    expect(notesInput.value).toBe('Keep API backward compatible and never lock this box.')

    fireEvent.change(notesInput, { target: { value: 'Updated human override while AI is running.' } })
    fireEvent.blur(notesInput)
    // Blur must NOT accidentally commit dirty text; explicit Save + Cancel Esc are shown
    expect(updatePatches).toHaveLength(0)
    fireEvent.click(within(humanCard).getByTestId('save-notes-btn'))

    await waitFor(() => {
      expect(updatePatches).toHaveLength(1)
      expect(updatePatches[0]).toEqual({ userNotes: 'Updated human override while AI is running.' })
    })
    expect(toasts.some((t) => t.includes('已保存，将在下轮派发/返工生效'))).toBe(true)

    // 4. Tab 2: Agent Execution Contract card supports Markdown preview, expandable non-blocking click-to-edit, and snapshot view
    fireEvent.click(within(drawer).getByRole('tab', { name: /Agent/ }))
    const capsule = within(drawer).getByTestId('handoff-capsule')
    expect(capsule).not.toHaveTextContent('下次派发时会原样带给新会话的上下文')
    const contractCard = within(drawer).getByTestId('agent-contract-card')
    expect(contractCard).toHaveTextContent('执行合同 / 任务计划 (Contract)')
    expect(contractCard).toHaveTextContent('rev #2')
    expect(contractCard).toHaveTextContent('已含人类覆写备注')
    expect(within(contractCard).getByTestId('contract-running-hint')).toHaveTextContent('下轮派发/返工生效')
    // Starts in Markdown preview mode because prompt is non-empty
    expect(within(contractCard).getByRole('heading', { name: 'Execution Contract' })).toBeInTheDocument()

    // Click Markdown surface to switch to edit mode & expand editor -> never disabled while running
    fireEvent.click(within(contractCard).getByRole('heading', { name: 'Execution Contract' }))
    const contractInput = within(contractCard).getByTestId('agent-contract-input') as HTMLTextAreaElement
    expect(contractInput).not.toBeDisabled()
    expect(contractInput.rows).toBe(5)
    fireEvent.click(within(contractCard).getByRole('button', { name: '展开编辑' }))
    expect(contractInput.rows).toBe(12)

    fireEvent.change(contractInput, { target: { value: '## Contract v3\n- Ship cleanly' } })
    fireEvent.blur(contractInput)
    expect(updatePatches).toHaveLength(1)
    fireEvent.click(within(contractCard).getByTestId('save-contract-btn'))

    await waitFor(() => {
      expect(updatePatches).toHaveLength(2)
      expect(updatePatches[1]).toEqual({ prompt: '## Contract v3\n- Ship cleanly' })
    })

    // Execution history exposes the per-round contract snapshot
    const advFold = within(drawer).getByTestId('advanced-settings-fold') as HTMLDetailsElement
    advFold.open = true
    advFold.querySelectorAll('details').forEach((d) => {
      d.open = true
    })
    expect(drawer).toHaveTextContent('当轮派发合同快照 (rev #2)')
    expect(drawer).toHaveTextContent('Snapshot human note')
  })

  it.each(['title', 'userNotes', 'description', 'prompt', 'nextAction'] as const)(
    'keeps both versions of %s and asks again if the text changes after a choice', async field => {
      let current: TaskRecord = {
        ...buildRunningTaskWithFreeze(), description: 'Initial brief', nextAction: 'Initial action',
        textReceipts: { [field]: 'v1' },
      }
      const updates: unknown[] = []
      globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        if (String(url).includes('/api/tasks/update')) updates.push(JSON.parse(String(init?.body)))
        return Response.json({ task: current, events: [] })
      }) as typeof fetch
      const view = () => <TaskDetailView task={current} locale="en" workspaces={[]} recentConversations={[]}
        sessionDefaultPermission="read-only" onClose={vi.fn()} onTaskUpdated={vi.fn()} onToast={vi.fn()} />
      const { rerender, container } = render(view())
      if (field === 'prompt' || field === 'nextAction') fireEvent.click(screen.getByRole('tab', { name: /Agent/ }))
      if (field === 'prompt') fireEvent.click(screen.getByRole('heading', { name: 'Execution Contract' }))
      if (field === 'description') {
        fireEvent.click(screen.getByTestId('brief-collapsed-summary'))
        fireEvent.click(within(screen.getByTestId('detail-memo-card')).getByText('Initial brief'))
      }
      if (field === 'userNotes') fireEvent.click(screen.getByTestId('human-notes-card').querySelector('.note-callout')!)
      const editor = () => field === 'title' ? container.querySelector('.frameless-title-input')!
        : field === 'userNotes' ? screen.getByTestId('human-notes-input')
        : field === 'description' ? screen.getByTestId('detail-memo-card').querySelector('textarea')!
        : field === 'prompt' ? screen.getByTestId('agent-contract-input') : screen.getByLabelText('Next Action')
      const changeElsewhere = (version: string) => {
        current = { ...current, [field]: version, textReceipts: { [field]: version } }
        rerender(view())
      }
      fireEvent.change(editor(), { target: { value: 'Local' } })
      changeElsewhere('v2')
      const conflict = () => screen.getByTestId('text-conflict-' + field)
      expect(conflict()).toHaveTextContent('v2')
      expect(editor()).toHaveValue('Local')
      fireEvent.keyDown(editor(), { key: 'Enter', ctrlKey: true })
      fireEvent.click(conflict().querySelector('[data-action="keep-local"]')!)
      expect(screen.queryByTestId('text-conflict-' + field)).toBeNull()
      expect(editor()).toHaveValue('Local')
      changeElsewhere('v3')
      expect(conflict()).toHaveTextContent('v3')
      fireEvent.click(conflict().querySelector('[data-action="use-latest"]')!)
      expect(editor()).toHaveValue('v3')
      expect(updates).toHaveLength(0)
      await waitFor(() => expect(screen.queryByTestId('text-conflict-' + field)).toBeNull())
    },
  )

  it('refreshes after a rejected save and retries only on demand with the newer version', async () => {
    const task = { ...buildRunningTaskWithFreeze(), textReceipts: { title: 'initial' } }
    let current = task
    const writes: string[] = []
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes('/api/tasks/update')) {
        const body = JSON.parse(String(init?.body))
        writes.push(body.textReceipts.title)
        if (writes.length === 1) {
          current = { ...task, title: 'Peer', textReceipts: { title: 'new' } }
          return Response.json({ error: 'text-changed' }, { status: 409 })
        }
        current = { ...current, ...body.patch }
      }
      return Response.json({ task: current, events: [] })
    }) as typeof fetch
    const { container } = render(<TaskDetailView task={task} locale="en" workspaces={[]} recentConversations={[]}
      sessionDefaultPermission="read-only" onClose={vi.fn()} onTaskUpdated={vi.fn()} onToast={vi.fn()} />)
    const input = container.querySelector('.frameless-title-input')!
    fireEvent.change(input, { target: { value: 'Mine' } })
    fireEvent.click(screen.getByTestId('save-title-btn'))
    const conflict = await screen.findByTestId('text-conflict-title')
    expect(input).toHaveValue('Mine')
    expect(conflict).toHaveTextContent('Peer')
    expect(screen.getByTestId('save-title-btn')).toBeDisabled()
    fireEvent.click(conflict.querySelector('[data-action="keep-local"]')!)
    expect(writes).toEqual(['initial'])
    fireEvent.click(screen.getByTestId('save-title-btn'))
    await waitFor(() => expect(screen.queryByTestId('save-title-btn')).toBeNull())
    expect(writes).toEqual(['initial', 'new'])
    expect(current.title).toBe('Mine')
  })

  it('preserves dirty title, brief, human notes, and contract drafts across polling updates and resets when switching tasks', async () => {
    const taskV1 = buildRunningTaskWithFreeze()
    taskV1.description = 'Short initial brief.'

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/tasks/get')) {
        return new Response(JSON.stringify({ task: taskV1, events: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    const { rerender } = render(
      <TaskDetailView
        task={taskV1}
        locale="zh"
        workspaces={[]}
        recentConversations={[]}
        sessionDefaultPermission="read-only"
        onClose={() => {}}
        onTaskUpdated={async () => {}}
        onToast={() => {}}
      />,
    )

    const drawer = screen.getByTestId('task-detail-drawer')
    const titleInput = within(drawer).getByLabelText('标题') as HTMLInputElement
    expect(titleInput.value).toBe('Split Brief, Human Notes & Contract')
    const briefCard = within(drawer).getByTestId('detail-memo-card')
    fireEvent.click(within(briefCard).getByTestId('brief-collapsed-summary'))
    fireEvent.click(within(briefCard).getByText('Short initial brief.'))
    const briefInput = briefCard.querySelector('textarea') as HTMLTextAreaElement
    fireEvent.change(briefInput, { target: { value: 'Unsaved brief edit while running' } })

    const humanCard = within(drawer).getByTestId('human-notes-card')
    fireEvent.click(within(humanCard).getByTitle('点击编辑我的备注'))
    const notesInput = within(drawer).getByTestId('human-notes-input') as HTMLTextAreaElement
    fireEvent.change(notesInput, { target: { value: 'Unsaved human alignment override' } })

    fireEvent.click(within(drawer).getByRole('tab', { name: /Agent/ }))
    const contractCard = within(drawer).getByTestId('agent-contract-card')
    fireEvent.click(within(contractCard).getByRole('heading', { name: 'Execution Contract' }))
    const contractInput = within(contractCard).getByTestId('agent-contract-input') as HTMLTextAreaElement
    fireEvent.change(contractInput, { target: { value: '## Unsaved Contract Draft' } })

    // Simulate 1.5s polling refresh triggered by board_ref_add / board_subgoal_update
    const polledTaskV2: TaskRecord = {
      ...taskV1,
      title: 'Server Updated Title From Poll',
      updatedAt: taskV1.updatedAt + 1_500,
      refs: [
        {
          id: 'ref-poll-1',
          taskId: taskV1.id,
          kind: 'file',
          target: 'src/host/board-service.ts',
          addedBy: 'mcp',
          createdAt: taskV1.updatedAt + 1_500,
        },
      ],
    }

    rerender(
      <TaskDetailView
        task={polledTaskV2}
        locale="zh"
        workspaces={[]}
        recentConversations={[]}
        sessionDefaultPermission="read-only"
        onClose={() => {}}
        onTaskUpdated={async () => {}}
        onToast={() => {}}
      />,
    )

    // Untouched title syncs from server, while dirty contract & human notes are preserved
    expect((within(drawer).getByLabelText('标题') as HTMLInputElement).value).toBe('Server Updated Title From Poll')
    expect((within(drawer).getByTestId('agent-contract-input') as HTMLTextAreaElement).value).toBe(
      '## Unsaved Contract Draft',
    )

    fireEvent.click(within(drawer).getByRole('tab', { name: /我的视图/ }))
    expect((within(drawer).getByTestId('human-notes-input') as HTMLTextAreaElement).value).toBe(
      'Unsaved human alignment override',
    )
    expect(within(drawer).getByTestId('detail-memo-card')).toHaveTextContent(
      'Unsaved brief edit while running',
    )

    // Switching to another task resets all drafts cleanly
    const otherTask: TaskRecord = {
      ...buildRunningTaskWithFreeze(),
      id: 't-other-task',
      title: 'Another Task Title',
      description: 'Another task brief',
      userNotes: 'Another task notes',
      prompt: 'Another task contract',
    }

    rerender(
      <TaskDetailView
        task={otherTask}
        locale="zh"
        workspaces={[]}
        recentConversations={[]}
        sessionDefaultPermission="read-only"
        onClose={() => {}}
        onTaskUpdated={async () => {}}
        onToast={() => {}}
      />,
    )

    expect((within(drawer).getByLabelText('标题') as HTMLInputElement).value).toBe('Another Task Title')
    expect(within(drawer).getByTestId('human-notes-card')).toHaveTextContent('Another task notes')
  })

  it('renders TaskCard description fallback when nextAction/blockedReason/receipt are absent and surfaces non-empty prompt on human cards', async () => {
    const now = Date.now()
    const baseTask: TaskRecord = {
      id: 't-fallback-1',
      title: 'BTO XRD Calibration',
      description: 'Why: thermal drift seen yesterday.\nWhat: recalibrate probe before noon.',
      prompt: '',
      phase: 'todo',
      subPhase: 'ready',
      status: 'pending',
      priority: 'normal',
      sortOrder: 0,
      writeGate: 'unlocked',
      reuseSession: true,
      tags: [],
      planRevision: 0,
      createdAt: now - 5_000,
      updatedAt: now - 1_000,
      subgoals: [],
      subgoalRollup: computeSubgoalRollup([]),
      refs: [],
      conversations: [],
      executions: [],
      comments: [],
    }

    // 1. Todo TaskCard without nextAction/blockedReason/receipt falls back to 1st line of description even in minimalKanban
    const { rerender: rerenderCard } = render(
      <TaskCard
        task={baseTask}
        locale="zh"
        sessionDefaultPermission="read-only"
        now={now}
        minimalKanban
        onOpen={() => {}}
        onFilterWorkspace={() => {}}
      />,
    )
    expect(screen.getByTestId('card-subtext-t-fallback-1')).toHaveTextContent('Why: thermal drift seen yesterday.')

    // 2. When nextAction is present, nextAction takes precedence over description
    rerenderCard(
      <TaskCard
        task={{ ...baseTask, nextAction: 'Run probe check in B302.' }}
        locale="zh"
        sessionDefaultPermission="read-only"
        now={now}
        minimalKanban
        onOpen={() => {}}
        onFilterWorkspace={() => {}}
      />,
    )
    expect(screen.getByTestId('card-subtext-t-fallback-1')).toHaveTextContent('Run probe check in B302.')

    // 3. TaskCard with objective receipt (non-needs_you failed-empty fallback) keeps title attribute and rendered text consistent
    const objReceiptTask: TaskRecord = {
      ...baseTask,
      id: 't-obj-consistency',
      phase: 'on_hold',
      subPhase: 'paused',
      status: 'in_progress',
      refs: [{ id: 'ref-o1', taskId: 't-obj-consistency', kind: 'file', target: 'src/a.ts', addedBy: 'hook', createdAt: now }],
      executions: [{ id: 'ex-obj', taskId: 't-obj-consistency', startedAt: now - 1000, endedAt: now, result: 'failed', error: '' }],
    }
    rerenderCard(
      <TaskCard
        task={objReceiptTask}
        locale="zh"
        sessionDefaultPermission="read-only"
        now={now}
        onOpen={() => {}}
        onFilterWorkspace={() => {}}
      />,
    )
    const objReceiptEl = screen.getByTestId('card-receipt-t-obj-consistency')
    expect(objReceiptEl.getAttribute('title')).toBe(objReceiptEl.textContent)

    // 4. Human reminder card without nextAction/receipt also falls back to description in needs_you/reminder_due
    rerenderCard(
      <TaskCard
        task={{
          ...baseTask,
          id: 't-human-rem-1',
          taskKind: 'human',
          humanSubKind: 'reminder',
          phase: 'needs_you',
          subPhase: 'reminder_due',
          status: 'in_progress',
        }}
        locale="zh"
        sessionDefaultPermission="read-only"
        now={now}
        onOpen={() => {}}
        onFilterWorkspace={() => {}}
      />,
    )
    expect(screen.getByTestId('card-receipt-t-human-rem-1')).toHaveTextContent('Why: thermal drift seen yesterday.')
    cleanup()

    // 5. TaskDetailView on taskKind='human' with 195-char brief, non-empty prompt, and originSummary
    const brief195 =
      '因为昨天温漂导致曲线偏移，今天需要在开机前先完成样品台零点校准并保存基线文件。进入实验室后按流程完成探针校准与数据核对，确保拟合残差低于百分之三。确认基线已归档且误差达标后即可完成本项提醒事项并记录台账'.padEnd(
        194,
        '补',
      ) + '。'
    expect(brief195).toHaveLength(195)
    const humanTaskWithPrompt: TaskRecord = {
      ...baseTask,
      id: 't-human-prompt-1',
      description: brief195,
      taskKind: 'human',
      humanSubKind: 'reminder',
      originSummary: 'Discovered during thermal drift audit in conv-99.',
      prompt: '## Follow-up Steps\n1. Verify zero offset\n2. Log curve',
    }
    const updatePatches: Array<Record<string, unknown>> = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/tasks/get')) {
        return new Response(JSON.stringify({ task: humanTaskWithPrompt, events: [] }), { status: 200 })
      }
      if (url.includes('/api/tasks/update')) {
        const body = JSON.parse(String(init?.body)) as { patch: Record<string, unknown> }
        updatePatches.push(body.patch)
        if (typeof body.patch.prompt === 'string') humanTaskWithPrompt.prompt = body.patch.prompt
        return new Response(JSON.stringify({ ok: true, task: humanTaskWithPrompt }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    const { rerender: rerenderDetail } = render(
      <TaskDetailView
        task={humanTaskWithPrompt}
        locale="zh"
        workspaces={[]}
        recentConversations={[]}
        sessionDefaultPermission="read-only"
        onClose={() => {}}
        onTaskUpdated={async () => {}}
        onToast={() => {}}
      />,
    )

    const drawer = screen.getByTestId('task-detail-drawer')
    // 195-char brief is NOT truncated by extractShortMemo (threshold raised to 220)
    const memoCard = within(drawer).getByTestId('detail-memo-card')
    expect(memoCard).toHaveTextContent(brief195)
    expect(within(memoCard).queryByRole('button', { name: /展开完整备注/ })).not.toBeInTheDocument()

    expect(within(drawer).getByTestId('detail-origin-note')).toHaveTextContent(
      'Discovered during thermal drift audit in conv-99.',
    )
    expect(within(drawer).queryByRole('tab', { name: /Agent/ })).not.toBeInTheDocument()

    // Collapsible prompt block starts collapsed, expands on click, shows unsaved badge if collapsed while dirty, and saves
    const fold = within(drawer).getByTestId('human-prompt-fold')
    expect(within(fold).queryByTestId('human-prompt-body')).not.toBeInTheDocument()
    fireEvent.click(within(fold).getByTestId('human-prompt-toggle'))
    const body = within(fold).getByTestId('human-prompt-body')
    expect(body).toHaveTextContent('Verify zero offset')

    fireEvent.click(within(body).getByRole('heading', { name: 'Follow-up Steps' }))
    const input = within(body).getByTestId('human-prompt-input') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '## Follow-up Steps\n1. Updated step' } })

    // Collapsing while dirty shows Unsaved badge on fold toggle
    fireEvent.click(within(fold).getByTestId('human-prompt-toggle'))
    expect(within(fold).getByTestId('human-prompt-dirty-badge')).toHaveTextContent('未保存')
    fireEvent.click(within(fold).getByTestId('human-prompt-toggle'))

    fireEvent.click(within(within(fold).getByTestId('human-prompt-body')).getByTestId('save-human-prompt-btn'))

    await waitFor(() => {
      expect(updatePatches).toContainEqual({ prompt: '## Follow-up Steps\n1. Updated step' })
    })

    // Human task with empty prompt does NOT render human-prompt-fold
    rerenderDetail(
      <TaskDetailView
        task={{ ...humanTaskWithPrompt, id: 't-human-empty', prompt: '' }}
        locale="zh"
        workspaces={[]}
        recentConversations={[]}
        sessionDefaultPermission="read-only"
        onClose={() => {}}
        onTaskUpdated={async () => {}}
        onToast={() => {}}
      />,
    )
    expect(within(screen.getByTestId('task-detail-drawer')).queryByTestId('human-prompt-fold')).not.toBeInTheDocument()
  })

  it('renders single-line ellipsis subtitles without row-wrap conflict and description fallback in ListView & FocusView', () => {
    const now = Date.now()
    const longDescTask: TaskRecord = {
      id: 't-single-line',
      title: 'Cold-Start Subtitle Check',
      description: 'First line long context explaining why this task exists and what success looks like in detail.',
      prompt: '',
      phase: 'todo',
      subPhase: 'ready',
      status: 'pending',
      priority: 'normal',
      dueAt: now + 3_600_000,
      workspaceId: 'ws-demo',
      workspacePath: '/workspace/demo-repo',
      workspaceLabel: 'demo-repo',
      sortOrder: 0,
      writeGate: 'unlocked',
      reuseSession: true,
      tags: [],
      planRevision: 0,
      createdAt: now - 5_000,
      updatedAt: now - 1_000,
      subgoals: [],
      subgoalRollup: computeSubgoalRollup([]),
      refs: [],
      conversations: [],
      executions: [],
      schedule: { enabled: true, mode: 'cron', cron: '0 9 * * *', action: 'remind', runCount: 0 },
    }

    const { container: focusContainer } = render(
      <FocusView
        tasks={[longDescTask]}
        locale="zh"
        sessionDefaultPermission="read-only"
        now={now}
        showWorkspaceTag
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
    const focusSub = focusContainer.querySelector('.focus-row-subtitle') as HTMLElement
    expect(focusSub).not.toBeNull()
    expect(focusSub).not.toHaveClass('row-wrap')
    const focusEllipsis = focusSub.querySelector('.subtitle-ellipsis') as HTMLElement
    expect(focusEllipsis).toHaveTextContent('First line long context explaining why')

    const { container: listContainer } = render(
      <ListView
        tasks={[longDescTask]}
        workspaces={[]}
        recentConversations={[]}
        activeWorkspacePaths={[]}
        hasActiveFilter={false}
        locale="zh"
        now={now}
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
    const listMeta = listContainer.querySelector('.list-row-meta') as HTMLElement
    expect(listMeta).not.toBeNull()
    expect(listMeta).not.toHaveClass('row-wrap')
    const listEllipsis = listMeta.querySelector('.subtitle-ellipsis') as HTMLElement
    expect(listEllipsis).toHaveTextContent('First line long context explaining why')
  })
})
