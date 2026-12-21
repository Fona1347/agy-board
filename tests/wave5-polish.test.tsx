// @vitest-environment jsdom
import { samplePath } from './fixture-paths.ts'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/client/App.tsx'
import { StatusGlyph } from '../src/client/components/StatusGlyph.tsx'
import { resolveNeedsYouBadgeClass, resolveTaskTintClass } from '../src/client/components/TaskCard.tsx'
import { isUndoChord } from '../src/client/shortcuts.ts'
import { computeSubgoalRollup, type BoardSnapshot, type TaskRecord } from '../src/core/index.ts'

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

function makeTask(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  const now = Date.now()
  return {
    description: 'Short overview sentence.',
    prompt: 'Execute step carefully.',
    phase: 'todo',
    subPhase: 'ready',
    status: 'pending',
    priority: 'normal',
    workspaceId: 'ws-1',
    workspacePath: samplePath('workspace/agy-board'),
    workspaceLabel: 'agy-board',
    sortOrder: 0,
    writeGate: 'unlocked',
    reuseSession: true,
    tags: [],
    planRevision: 1,
    createdAt: now - 10_000,
    updatedAt: now - 1_000,
    subgoals: [],
    subgoalRollup: computeSubgoalRollup([]),
    refs: [],
    conversations: [],
    executions: [],
    ...overrides,
  }
}

function buildLineageSnapshot(): BoardSnapshot {
  const now = Date.now()
  const parent = makeTask({
    id: 't-parent',
    title: 'Phase 1 XRD Fitting',
    phase: 'needs_you',
    subPhase: 'review',
    status: 'in_progress',
    description: 'Run Rietveld fit on BTO samples and verify residual error under 3%.',
    refs: [
      {
        id: 'ref-1',
        taskId: 't-parent',
        kind: 'file',
        target: 'results/xrd_fit.csv',
        label: 'XRD Table',
        addedBy: 'mcp',
        createdAt: now - 5_000,
      },
    ],
    conversations: [
      {
        taskId: 't-parent',
        conversationId: 'conv-p1',
        role: 'primary',
        linkedAt: now - 6_000,
        summary: 'Residual Rwp converged to 2.4%.',
      },
    ],
    executions: [
      {
        id: 'ex-p1',
        taskId: 't-parent',
        conversationId: 'conv-p1',
        startedAt: now - 7_000,
        endedAt: now - 5_500,
        result: 'succeeded',
        summary: 'Residual Rwp converged to 2.4%.',
      },
    ],
  })
  const child = makeTask({
    id: 't-child',
    title: 'Phase 2 Figure Plot',
    phase: 'todo',
    subPhase: 'ready',
    discoveredFromTaskId: 't-parent',
    originSummary: 'Plot fitted XRD curves from Phase 1.',
    createdBy: 'ai',
  })
  return {
    revision: 1,
    serverTime: now,
    timeZone: 'Asia/Shanghai',
    sessionDefaultPermission: 'read-only',
    maxConcurrentLaunches: 3,
    workspaces: [
      {
        id: 'ws-1',
        name: 'agy-board',
        rootPath: samplePath('workspace/agy-board'),
        folderPaths: [samplePath('workspace/agy-board')],
        antigravityProjectId: 'ws-1',
        source: 'antigravity',
        createdAt: now - 20_000,
      },
    ],
    activeWorkspacePaths: [samplePath('workspace/agy-board')],
    activeProjectId: 'ws-1',
    recentConversations: [],
    counts: { needs_you: 1, active: 0, on_hold: 0, todo: 1, closed: 0, archived: 0, dueReminders: 0 },
    tasks: [parent, child],
  }
}

describe('Wave 5: Brief 1-line collapse, lineage chain, Z undo/return-draft, and decoupled single-field saves', () => {
  it('auto-collapses brief to 1 line in active/review phases, keeps todo expanded, and enforces zero preachy hints/kbd bars', async () => {
    const snap = buildLineageSnapshot()
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/tasks/get')) {
        const id = new URL(url, 'http://localhost').searchParams.get('taskId') ?? ''
        return new Response(JSON.stringify({ task: snap.tasks.find((t) => t.id === id), events: [] }), { status: 200 })
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    render(<App initialSnapshot={snap} />)

    // Detail closed -> single-key Z or A must NOT fire any API transition
    const shell = document.querySelector<HTMLElement>('.board-shell')!
    shell.focus()
    fireEvent.keyDown(shell, { key: 'a' })
    fireEvent.keyDown(shell, { key: 'z' })
    expect(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.some((c) =>
        String(c[0]).includes('/api/tasks/transition'),
      ),
    ).toBe(false)

    // Open needs_you/review task -> brief auto-collapsed to 1 line
    fireEvent.click(screen.getByTestId('task-card-t-parent'))
    const drawer = await screen.findByTestId('task-detail-drawer')
    expect(within(drawer).getByTestId('brief-collapsed-summary')).toBeInTheDocument()
    expect(drawer.querySelector('kbd.shortcut-kbd')).toBeNull()
    expect(drawer).not.toHaveTextContent('下次派发时会原样带给新会话的上下文')
    expect(drawer).not.toHaveTextContent('仅由你控制，下轮自动生效')

    // Click collapsed 1-line summary -> expands full brief
    fireEvent.click(within(drawer).getByTestId('brief-collapsed-summary'))
    expect(within(drawer).queryByTestId('brief-collapsed-summary')).not.toBeInTheDocument()
    expect(within(drawer).getByText(/Run Rietveld fit/)).toBeInTheDocument()

    // Click downstream follow-up jump pill -> navigates directly to child card (todo/ready)
    const childLink = within(drawer).getByTestId('lineage-child-link-t-child')
    fireEvent.click(childLink)
    const childDrawer = await screen.findByTestId('task-detail-drawer')
    expect(within(childDrawer).getByDisplayValue('Phase 2 Figure Plot')).toBeInTheDocument()
    // todo/ready is NOT collapsed to 1 line
    expect(within(childDrawer).queryByTestId('brief-collapsed-summary')).not.toBeInTheDocument()
    // Upstream parent jump pill is visible & clickable back to parent
    expect(within(childDrawer).getByTestId('lineage-parent-link')).toHaveTextContent('Phase 1 XRD Fitting')
    fireEvent.click(within(childDrawer).getByTestId('lineage-parent-link'))
    expect(within(screen.getByTestId('task-detail-drawer')).getByDisplayValue('Phase 1 XRD Fitting')).toBeInTheDocument()
  })

  it('derives follow-up card with prefilled predecessor conclusion & refs, saves single-field properties, and reverts AI ready card to draft via Z or button', async () => {
    const snap = buildLineageSnapshot()
    const createPayloads: Array<Record<string, unknown>> = []
    const updatePatches: Array<Record<string, unknown>> = []
    const transitionCalls: Array<Record<string, unknown>> = []

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
      if (url.includes('/api/tasks/get')) {
        const id = new URL(url, 'http://localhost').searchParams.get('taskId') ?? ''
        return new Response(JSON.stringify({ task: snap.tasks.find((t) => t.id === id), events: [] }), { status: 200 })
      }
      if (url.includes('/api/tasks/create')) {
        createPayloads.push(body!)
        const created = makeTask({
          id: 't-derived-new',
          title: String(body!.title),
          description: String(body!.description ?? ''),
          discoveredFromTaskId: body!.discoveredFromTaskId as string | undefined,
          originSummary: body!.originSummary as string | undefined,
        })
        snap.tasks.push(created)
        snap.revision += 1
        return new Response(JSON.stringify({ ok: true, task: created }), { status: 200 })
      }
      if (url.includes('/api/tasks/update')) {
        updatePatches.push(body!.patch as Record<string, unknown>)
        return new Response(JSON.stringify({ ok: true, task: snap.tasks[1] }), { status: 200 })
      }
      if (url.includes('/api/tasks/transition')) {
        transitionCalls.push(body!)
        const t = snap.tasks.find((x) => x.id === body!.taskId)!
        t.phase = body!.phase as TaskRecord['phase']
        t.subPhase = (body!.subPhase as TaskRecord['subPhase']) ?? t.subPhase
        snap.revision += 1
        return new Response(JSON.stringify({ ok: true, task: t }), { status: 200 })
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    render(<App initialSnapshot={snap} />)

    // 1. Open parent card -> click Derive Next Step -> NewTaskModal prefilled with predecessor + conclusion + refs
    fireEvent.click(screen.getByTestId('task-card-t-parent'))
    const drawer = await screen.findByTestId('task-detail-drawer')
    fireEvent.click(within(drawer).getByTestId('derive-next-step-btn'))

    const modal = await screen.findByTestId('new-task-modal')
    expect(within(modal).getByTestId('new-task-lineage-banner')).toHaveTextContent('Phase 1 XRD Fitting')
    expect(within(modal).getByTestId('new-task-lineage-banner')).toHaveTextContent(/1 ref|1 个产出引用/)
    expect(within(modal).getByTestId('new-task-title-counter')).toHaveTextContent('0/25')

    const modalTitle = within(modal).getByPlaceholderText(/Short title|简短标题/i)
    fireEvent.change(modalTitle, { target: { value: 'Draft Paper Fig 2' } })
    expect(within(modal).getByTestId('new-task-title-counter')).toHaveTextContent('17/25')

    fireEvent.click(within(modal).getByRole('button', { name: /^Save$|^保存$/i }))
    await waitFor(() => {
      expect(createPayloads).toHaveLength(1)
      expect(createPayloads[0]).toMatchObject({
        title: 'Draft Paper Fig 2',
        discoveredFromTaskId: 't-parent',
      })
      expect(String(createPayloads[0].originSummary)).toContain('Residual Rwp converged to 2.4%')
      expect(createPayloads[0].refs).toEqual([{ kind: 'file', target: 'results/xrd_fit.csv', label: 'XRD Table' }])
    })

    // 2. Open AI-created Ready card (t-child) -> permission dropdown saves single field -> Z returns to draft
    fireEvent.click(within(drawer).getByTestId('lineage-child-link-t-child'))
    const childDrawer = await screen.findByTestId('task-detail-drawer')

    // Title counter & decoupled single-field permission save
    const titleBox = within(childDrawer).getByLabelText(/Title|标题/i)
    fireEvent.focus(titleBox)
    expect(within(childDrawer).getByTestId('detail-title-counter')).toHaveTextContent('/25')
    fireEvent.blur(titleBox)

    fireEvent.click(within(childDrawer).getByRole('tab', { name: /Agent/i }))
    const advFold = within(childDrawer).getByTestId('advanced-settings-fold') as HTMLDetailsElement
    advFold.open = true
    advFold.querySelectorAll('details').forEach((d) => {
      d.open = true
    })
    fireEvent.click(within(childDrawer).getAllByLabelText(/Permission|权限级别/i)[0])
    const permListbox = screen.getByRole('listbox', { name: /Permission|权限级别/i })
    fireEvent.click(permListbox.querySelector('[role="option"][data-value="workspace-write"]')!)
    await waitFor(() => {
      expect(updatePatches).toContainEqual({ permission: 'workspace-write' })
    })

    // Return to My View & press Z -> reverts AI Ready card to todo/draft
    fireEvent.click(within(childDrawer).getByRole('tab', { name: /My View|我的视图/i }))
    expect(within(childDrawer).getByTestId('return-to-draft-btn')).toBeInTheDocument()
    childDrawer.focus()
    fireEvent.keyDown(childDrawer, { key: 'z' })
    await waitFor(() => {
      expect(transitionCalls.some((c) => c.taskId === 't-child' && c.phase === 'todo' && c.subPhase === 'draft')).toBe(
        true,
      )
      expect(within(childDrawer).getByTestId('draft-banner')).toBeInTheDocument()
    })
  })

  it('uses human-turn purple glyph and badge-human class for relay baton steps instead of green/amber', () => {
    const relayTask = makeTask({
      id: 't-relay-hue',
      title: 'Relay human turn step',
      phase: 'needs_you',
      subPhase: 'human_turn',
      taskKind: 'relay',
    })
    expect(resolveNeedsYouBadgeClass(relayTask, false)).toBe('badge-human')
    expect(resolveTaskTintClass(relayTask, false)).toBe('tint-human')

    const { container } = render(<StatusGlyph phase="needs_you" subPhase="human_turn" />)
    const svg = container.querySelector('svg')
    expect(svg).not.toBeNull()
    expect(svg!.style.color).toContain('--human-ink')
  })

  it('blocks Shift+Z redo chord, guards rapid Z reentrancy, wires ListView undo, clears undo stack in Demo Sandbox, and trims trailing spaces cleanly', async () => {
    // 1. Shift+Z redo chord must NOT trigger undo
    expect(isUndoChord({ key: 'z', ctrlKey: true, shiftKey: false })).toBe(true)
    expect(isUndoChord({ key: 'z', ctrlKey: true, shiftKey: true })).toBe(false)
    expect(isUndoChord({ key: 'Z', metaKey: true, shiftKey: true })).toBe(false)

    const snap = buildLineageSnapshot()
    let releaseUndo!: () => void
    const transitionPayloads: Array<{ taskId: string; phase: string; subPhase?: string }> = []
    const updatePatches: Array<Record<string, unknown>> = []

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
      if (url.includes('/api/tasks/get')) {
        const id = new URL(url, 'http://localhost').searchParams.get('taskId') ?? ''
        return new Response(JSON.stringify({ task: snap.tasks.find((t) => t.id === id), events: [] }), { status: 200 })
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      if (url.includes('/api/tasks/update')) {
        const taskId = String(body!.taskId)
        const patch = body!.patch as Record<string, unknown>
        updatePatches.push(patch)
        const target = snap.tasks.find((t) => t.id === taskId)!
        Object.assign(target, patch)
        snap.revision += 1
        return new Response(JSON.stringify({ ok: true, task: target }), { status: 200 })
      }
      if (url.includes('/api/tasks/transition')) {
        const taskId = String(body!.taskId)
        const phase = String(body!.phase) as TaskRecord['phase']
        const subPhase = body!.subPhase as TaskRecord['subPhase'] | undefined
        transitionPayloads.push({ taskId, phase, subPhase })
        const target = snap.tasks.find((t) => t.id === taskId)!
        // Simulate a slow undo request only when reverting draft -> ready -> draft
        if (transitionPayloads.length === 2) {
          await new Promise<void>((res) => {
            releaseUndo = res
          })
        }
        target.phase = phase
        if (subPhase) target.subPhase = subPhase
        snap.revision += 1
        return new Response(JSON.stringify({ ok: true, task: target }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    render(<App initialSnapshot={snap} />)

    // 2. Switch to ListView (wide inline detail) and select t-child (todo/ready AI card)
    fireEvent.click(screen.getAllByRole('button', { name: /List|列表/i })[0])
    const listView = await screen.findByTestId('list-view')
    fireEvent.click(within(listView).getByTestId('task-card-t-child'))
    const detail = await screen.findByTestId('task-detail-drawer')

    // Edit userNotes with trailing spaces & save -> draft normalizes so dirty save button disappears
    fireEvent.click(detail.querySelector('[data-role="notes-empty-trigger"]')!)
    const notesArea = within(detail).getByLabelText(/My Notes|我的备注/i)
    fireEvent.change(notesArea, { target: { value: 'Keep figure DPI >= 300   \n' } })
    fireEvent.click(within(detail).getByTestId('save-notes-btn'))
    await waitFor(() => {
      expect(updatePatches).toContainEqual({ userNotes: 'Keep figure DPI >= 300' })
      expect(within(detail).queryByTestId('save-notes-btn')).not.toBeInTheDocument()
    })

    // Click "Return to AI Draft" inside ListView inline detail -> pushes undo to App & shows Undo Z toast
    fireEvent.click(within(detail).getByTestId('return-to-draft-btn'))
    await waitFor(() => {
      expect(transitionPayloads).toHaveLength(1)
      expect(transitionPayloads[0]).toMatchObject({ taskId: 't-child', phase: 'todo', subPhase: 'draft' })
    })
    expect(screen.getByText(/撤销 Z|Undo Z/)).toBeInTheDocument()

    // Ctrl+Shift+Z must NOT trigger undo
    detail.focus()
    fireEvent.keyDown(detail, { key: 'z', ctrlKey: true, shiftKey: true })
    expect(transitionPayloads).toHaveLength(1)

    // Rapid double Ctrl+Z must trigger undo only ONCE (in-flight lock)
    fireEvent.keyDown(detail, { key: 'z', ctrlKey: true })
    fireEvent.keyDown(detail, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(transitionPayloads).toHaveLength(2))
    expect(transitionPayloads).toHaveLength(2)
    releaseUndo()
    await waitFor(() => {
      expect(transitionPayloads[1]).toMatchObject({ taskId: 't-child', phase: 'todo', subPhase: 'ready' })
    })

    // 3. Entering Demo Sandbox clears any existing live undo stack
    const returnDraftBtn2 = await within(detail).findByTestId('return-to-draft-btn')
    fireEvent.click(returnDraftBtn2)
    await waitFor(() => expect(transitionPayloads).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i }))
    fireEvent.click(await screen.findByTestId('demo-sandbox-toggle'))
    expect(await screen.findByTestId('demo-sandbox-banner')).toBeInTheDocument()
    // Pressing Ctrl+Z after entering sandbox must not replay live transition
    const shell = document.querySelector<HTMLElement>('.board-shell')!
    shell.focus()
    fireEvent.keyDown(shell, { key: 'z', ctrlKey: true })
    expect(transitionPayloads).toHaveLength(3)
  })

  it('omits .focus-recessed-bay on wide Focus view (>=580px), keeps it on narrow (<580px), and renders single-line Quiet Pool rows', async () => {
    const now = Date.now()
    const snap = buildLineageSnapshot()
    snap.tasks = [
      makeTask({
        id: 't-today-dated',
        title: 'Today Dated Focus',
        phase: 'todo',
        subPhase: 'ready',
        dueAt: now + 3_600_000,
        userMarks: { taskId: 't-today-dated', pinnedAt: now - 100, updatedAt: now - 100 },
      }),
      makeTask({
        id: 't-today-undated',
        title: 'Today Undated Focus',
        phase: 'todo',
        subPhase: 'ready',
        userMarks: { taskId: 't-today-undated', pinnedAt: now - 200, updatedAt: now - 200 },
      }),
      makeTask({
        id: 't-scheduled-noddl',
        title: 'Scheduled Focus Without DueAt',
        phase: 'todo',
        subPhase: 'ready',
        schedule: {
          enabled: true,
          action: 'dispatch',
          mode: 'once',
          nextRunAt: now + 7_200_000,
          runCount: 0,
        },
        userMarks: { taskId: 't-scheduled-noddl', pinnedAt: now - 150, updatedAt: now - 150 },
      }),
      makeTask({
        id: 't-active-list',
        title: 'Active Task For Pill Check',
        phase: 'active',
        subPhase: 'running',
        status: 'in_progress',
      }),
      makeTask({
        id: 't-review-nosess',
        title: 'Review Task Without Session',
        phase: 'needs_you',
        subPhase: 'review',
        status: 'in_progress',
      }),
      makeTask({
        id: 't-relay-baton',
        title: 'Relay Task Human Baton',
        taskKind: 'relay',
        phase: 'needs_you',
        subPhase: 'human_turn',
        status: 'in_progress',
      }),
      makeTask({
        id: 't-pool-draft',
        title: 'Very Long Draft Pool Item Title Without Line Wrapping',
        phase: 'todo',
        subPhase: 'draft',
        createdAt: now - 5 * 86_400_000,
        userMarks: { taskId: 't-pool-draft', snoozedUntil: now + 86_400_000, updatedAt: now - 50 },
      }),
    ]
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(snap), { status: 200 })) as unknown as typeof fetch

    // Wide viewport (>= 580px) -> paper surface without .focus-recessed-bay
    const wideSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return { width: 960, height: 800, top: 0, left: 0, right: 960, bottom: 800, x: 0, y: 0, toJSON: () => {} }
    })
    try {
      const { unmount } = render(<App initialSnapshot={snap} />)
      const focusWide = screen.getByTestId('focus-view')
      expect(focusWide.getAttribute('data-focus-timeline')).toBe('visible')
      expect(within(focusWide).queryByTestId('focus-today-bay')).toBeNull()
      expect(within(focusWide).getByTestId('focus-today-list')).toBeInTheDocument()
      expect(within(focusWide).getByTestId('ddl-tick-t-today-dated')).toBeInTheDocument()
      expect(within(focusWide).getByTestId('ddl-tick-t-today-undated').querySelector('.ddl-node')).toHaveClass('is-undated')
      // Scheduled task without dueAt uses schedule.nextRunAt and must NOT get .is-undated
      expect(within(focusWide).getByTestId('ddl-tick-t-scheduled-noddl').querySelector('.ddl-node')).not.toHaveClass('is-undated')

      // Quiet Pool row keeps 3-part single-line anatomy with unified action buttons
      const poolBox = within(focusWide).getByTestId('quiet-pool-box')
      fireEvent.click(poolBox.querySelector('button')!)
      const poolRow = within(poolBox).getByTestId('quiet-pool-row-t-pool-draft')
      expect(poolRow.querySelector('.quiet-pool-row-main')).toBeInTheDocument()
      expect(poolRow.querySelector('.quiet-pool-meta')).toBeInTheDocument()
      expect(poolRow.querySelectorAll('.quiet-pool-action-btn').length).toBe(2)

      // Kanban review card without session uses calm .btn-ok (NOT bright solid .btn-primary)
      fireEvent.click(screen.getByRole('button', { name: /Kanban|看板/i }))
      const kanbanCard = within(screen.getByTestId('kanban-view')).getByTestId('task-card-t-review-nosess')
      const approveBtn = within(kanbanCard).getByRole('button', { name: /验收通过|Approve/i })
      expect(approveBtn).toHaveClass('btn-ok')
      expect(approveBtn).not.toHaveClass('btn-primary')

      // ListView renders semantic status pills for active (blue), review (green), and human_turn (purple)
      fireEvent.click(screen.getByRole('button', { name: /List|列表/i }))
      const listView = screen.getByTestId('list-view')
      expect(within(listView).getByTestId('list-status-pill-t-active-list')).toHaveClass('is-active')
      expect(within(listView).getByTestId('list-status-pill-t-review-nosess')).toHaveClass('is-ok')
      expect(within(listView).getByTestId('list-status-pill-t-relay-baton')).toHaveClass('is-human')
      unmount()
    } finally {
      wideSpy.mockRestore()
    }

    // Narrow viewport (< 580px) -> retains .focus-recessed-bay & omits leading '—' dash on undated cards
    const narrowSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return { width: 360, height: 800, top: 0, left: 0, right: 360, bottom: 800, x: 0, y: 0, toJSON: () => {} }
    })
    try {
      globalThis.localStorage?.clear()
      render(<App initialSnapshot={snap} />)
      const focusNarrow = screen.getByTestId('focus-view')
      expect(focusNarrow.getAttribute('data-focus-timeline')).toBe('hidden')
      expect(within(focusNarrow).getByTestId('focus-today-bay')).toBeInTheDocument()
      expect(within(focusNarrow).queryByTestId('focus-today-list')).toBeNull()
      const undatedCard = within(focusNarrow).getByTestId('task-card-t-today-undated')
      expect(undatedCard.querySelector('.focus-inline-tick')).toBeNull()
    } finally {
      narrowSpy.mockRestore()
    }
  })
})
