// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/client/App.tsx'
import { matchTasksForConversation, shouldAutoOpenConversationMatch } from '../src/core/conversation-match.ts'
import type { BoardFocusRequest, BoardSnapshot, TaskRecord } from '../src/core/types.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardDatabase, BoardService, resolveHostPaths } from '../src/host/index.ts'

const originalFetch = globalThis.fetch
const originalParentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent')
const tempDirs: string[] = []

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  delete window.sidecar
  if (originalParentDescriptor) {
    Object.defineProperty(window, 'parent', originalParentDescriptor)
  }
  try {
    globalThis.localStorage?.clear()
    globalThis.sessionStorage?.clear()
  } catch {
    // ignore
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeTask(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  const now = Date.now()
  return {
    description: '',
    prompt: '',
    phase: 'todo',
    subPhase: 'ready',
    status: 'pending',
    priority: 'normal',
    sortOrder: 0,
    writeGate: 'unlocked',
    reuseSession: false,
    tags: [],
    planRevision: 0,
    createdAt: now - 10_000,
    updatedAt: now - 5_000,
    subgoals: [],
    subgoalRollup: {
      total: 0,
      done: 0,
      inProgress: 0,
      open: 0,
      skipped: 0,
      requiredTotal: 0,
      requiredDone: 0,
      requiredRemaining: 0,
      allRequiredDone: true,
      readyForReview: false,
    },
    refs: [],
    conversations: [],
    executions: [],
    ...overrides,
  }
}

function makeSnapshot(tasks: TaskRecord[], extra: Partial<BoardSnapshot> = {}): BoardSnapshot {
  const now = Date.now()
  return {
    revision: 1,
    serverTime: now,
    timeZone: 'Asia/Shanghai',
    sessionDefaultPermission: 'read-only',
    maxConcurrentLaunches: 3,
    workspaces: [],
    activeWorkspacePaths: [],
    recentConversations: [],
    counts: {
      needs_you: tasks.filter((t) => t.archivedAt === undefined && t.phase === 'needs_you').length,
      active: tasks.filter((t) => t.archivedAt === undefined && t.phase === 'active').length,
      on_hold: tasks.filter((t) => t.archivedAt === undefined && t.phase === 'on_hold').length,
      todo: tasks.filter((t) => t.archivedAt === undefined && t.phase === 'todo').length,
      closed: tasks.filter((t) => t.archivedAt === undefined && t.phase === 'closed').length,
      archived: tasks.filter((t) => t.archivedAt !== undefined).length,
      dueReminders: 0,
    },
    tasks,
    ...extra,
  }
}

describe('Conversation-synced Aux Pane & jump focus handoff', () => {
  it('ranks direct working > lineage working > origin links, and auto-opens only working/lineage matches', () => {
    const now = Date.now()
    const originTask = makeTask({
      id: 't-origin',
      title: 'Drafted From Chat',
      phase: 'todo',
      subPhase: 'draft',
      originConversationId: 'conv-child',
      conversations: [
        { taskId: 't-origin', conversationId: 'conv-child', role: 'origin', linkedAt: now - 100 },
      ],
    })
    const lineageTask = makeTask({
      id: 't-lineage',
      title: 'Parent Active Task',
      phase: 'active',
      subPhase: 'running',
      conversations: [
        { taskId: 't-lineage', conversationId: 'conv-parent', role: 'primary', linkedAt: now - 500 },
      ],
    })
    const closedWorking = makeTask({
      id: 't-closed',
      title: 'Closed Working Task',
      phase: 'closed',
      subPhase: 'done',
      conversations: [
        { taskId: 't-closed', conversationId: 'conv-child', role: 'primary', linkedAt: now - 50 },
      ],
    })
    const reviewWorking = makeTask({
      id: 't-review',
      title: 'Needs Review Working Task',
      phase: 'needs_you',
      subPhase: 'review',
      conversations: [
        { taskId: 't-review', conversationId: 'conv-child', role: 'primary', linkedAt: now - 200 },
      ],
    })

    const matches = matchTasksForConversation(
      [originTask, lineageTask, closedWorking, reviewWorking],
      'conv-child',
      ['conv-parent'],
    )
    expect(matches.map((m) => [m.taskId, m.kind])).toEqual([
      ['t-review', 'working'],
      ['t-closed', 'working'],
      ['t-lineage', 'lineage'],
      ['t-origin', 'origin'],
    ])
    expect(shouldAutoOpenConversationMatch(matches[0])).toBe(true)
    expect(shouldAutoOpenConversationMatch(matches[2])).toBe(true)
    expect(shouldAutoOpenConversationMatch(matches[3])).toBe(false)
    expect(shouldAutoOpenConversationMatch(undefined)).toBe(false)
  })

  it('populates conversationContext in BoardService.getSnapshot and scopes focus requests via router', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-board-conv-sync-'))
    tempDirs.push(dir)
    const paths = resolveHostPaths({ dbPath: join(dir, 'board.db'), geminiConfigDir: dir })
    const db = new BoardDatabase(paths.dbPath)
    const service = new BoardService(db, paths)

    const t1 = service.createTask({ title: 'Dispatched Research Task', phase: 'needs_you', subPhase: 'review' }, 'ui')
    service.linkConversation(t1.id, { conversationId: 'conv-research-1', role: 'primary' }, 'ui')

    const snap = service.getSnapshot({ conversationId: 'conv-research-1' })
    expect(snap.conversationContext).toBeDefined()
    expect(snap.conversationContext?.conversationId).toBe('conv-research-1')
    expect(snap.conversationContext?.matches).toEqual([
      { taskId: t1.id, kind: 'working', matchedConversationId: 'conv-research-1' },
    ])

    const routes = buildBoardApiRoutes(service)
    const focusRoute = routes.find((r) => r.path === '/api/tasks/focus')!
    const revisionRoute = routes.find((r) => r.path === '/api/revision')!
    const focusRes = focusRoute.handler({ taskId: t1.id, conversationId: 'conv-research-1' }) as {
      ok: boolean
      focus: BoardFocusRequest
    }
    expect(focusRes.ok).toBe(true)
    expect(focusRes.focus.taskId).toBe(t1.id)
    expect(focusRes.focus.conversationId).toBe('conv-research-1')

    const revRes = revisionRoute.handler({}) as { focus: BoardFocusRequest | null }
    expect(revRes.focus?.taskId).toBe(t1.id)
    expect(revRes.focus?.conversationId).toBe('conv-research-1')

    db.close()
  })

  it('auto-opens the matching working task in Aux Pane, preserves user close, and shows the Current Session bar', async () => {
    const t1 = makeTask({
      id: 't-other',
      title: 'Unrelated Review Card',
      phase: 'needs_you',
      subPhase: 'review',
      conversations: [
        { taskId: 't-other', conversationId: 'conv-other', role: 'primary', linkedAt: Date.now() - 1000 },
      ],
    })
    const t2 = makeTask({
      id: 't-scouting',
      title: 'Diffusion + RL Scouting Report',
      phase: 'needs_you',
      subPhase: 'review',
      conversations: [
        { taskId: 't-scouting', conversationId: 'conv-scouting-42', role: 'primary', linkedAt: Date.now() - 500 },
      ],
    })
    const snap = makeSnapshot([t1, t2])

    window.sidecar = {
      conversationId: 'conv-scouting-42',
      fetch: vi.fn(async () => new Response(JSON.stringify({ task: t2, events: [] }), { status: 200 })),
      getWorkspaceUris: async () => [],
      onWorkspaceChange: () => () => {},
    }

    render(<App initialSnapshot={snap} />)

    // Automatically opens the matching task detail drawer with the "This chat / 当前会话" pill
    const drawer = await screen.findByTestId('task-detail-drawer')
    expect(within(drawer).getByDisplayValue('Diffusion + RL Scouting Report')).toBeInTheDocument()
    expect(within(drawer).getByTestId('detail-current-session-pill')).toBeInTheDocument()

    // Going back from the drawer returns to the board WITHOUT re-opening, and reveals the Current Session bar + card badge
    fireEvent.click(within(drawer).getByRole('button', { name: /Back|返回|Close|关闭/i }))
    await waitFor(() => expect(screen.queryByTestId('task-detail-drawer')).not.toBeInTheDocument())

    const bar = screen.getByTestId('current-session-bar')
    expect(bar).toHaveTextContent('Diffusion + RL Scouting Report')
    expect(screen.getByTestId('current-session-pill-t-scouting')).toBeInTheDocument()

    // One-click "Open card / 查看任务" on the bar re-opens the matching task detail drawer
    fireEvent.click(screen.getByTestId('open-current-session-task-btn'))
    expect(await screen.findByTestId('task-detail-drawer')).toBeInTheDocument()
  })

  it('does NOT hijack the Aux Pane on origin-only matches, surfacing the Current Session bar instead', () => {
    const tOrigin = makeTask({
      id: 't-origin-only',
      title: 'Draft Captured From Daily Chat',
      phase: 'todo',
      subPhase: 'draft',
      originConversationId: 'conv-daily',
      conversations: [
        { taskId: 't-origin-only', conversationId: 'conv-daily', role: 'origin', linkedAt: Date.now() - 100 },
      ],
    })
    const snap = makeSnapshot([tOrigin])

    window.sidecar = {
      conversationId: 'conv-daily',
      fetch: vi.fn(async () => new Response(JSON.stringify({ task: tOrigin, events: [] }), { status: 200 })),
      getWorkspaceUris: async () => [],
      onWorkspaceChange: () => () => {},
    }

    render(<App initialSnapshot={snap} />)

    expect(screen.queryByTestId('task-detail-drawer')).not.toBeInTheDocument()
    const bar = screen.getByTestId('current-session-bar')
    expect(bar).toHaveTextContent('Draft Captured From Daily Chat')
  })

  it('respects the Follow active chat setting toggle in Filter & Settings popover', () => {
    globalThis.localStorage.setItem('agy-board:followConversation', 'false')
    const tWorking = makeTask({
      id: 't-work-pref',
      title: 'Working Task With Follow Off',
      phase: 'needs_you',
      subPhase: 'review',
      conversations: [
        { taskId: 't-work-pref', conversationId: 'conv-pref-off', role: 'primary', linkedAt: Date.now() - 100 },
      ],
    })
    window.sidecar = {
      conversationId: 'conv-pref-off',
      fetch: vi.fn(async () => new Response(JSON.stringify({ task: tWorking, events: [] }), { status: 200 })),
      getWorkspaceUris: async () => [],
      onWorkspaceChange: () => () => {},
    }

    render(<App initialSnapshot={makeSnapshot([tWorking])} />)
    expect(screen.queryByTestId('task-detail-drawer')).not.toBeInTheDocument()
    expect(screen.getByTestId('current-session-bar')).toHaveTextContent('Working Task With Follow Off')

    // Re-enabling Follow active chat persists to localStorage and auto-opens the current task
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i }))
    fireEvent.click(screen.getByTestId('toggle-follow-conversation'))
    expect(globalThis.localStorage.getItem('agy-board:followConversation')).toBe('true')
    expect(screen.getByTestId('task-detail-drawer')).toBeInTheDocument()
  })

  it('keeps an unsaved detail when another chat focus signal arrives, and ignores its replay', async () => {
    const first = makeTask({ id: 'edit', title: 'Keep editing' })
    const other = makeTask({ id: 'other', title: 'Another task' })
    const snap = makeSnapshot([first, other])
    let focus = { taskId: first.id, nonce: 'open', ts: Date.now() }
    window.sidecar = {
      getWorkspaceUris: async () => [],
      onWorkspaceChange: () => () => {},
      fetch: vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/revision')) return Response.json({ revision: 1, serverTime: Date.now(), focus })
        if (url.includes('/api/snapshot')) return Response.json(snap)
        return Response.json({ task: url.includes('/other') ? other : first, events: [] })
      }),
    }
    render(<App />)
    const title = await screen.findByDisplayValue(first.title)
    fireEvent.change(title, { target: { value: 'Do not lose this' } })
    focus = { taskId: other.id, nonce: 'while-editing', ts: Date.now() }
    fireEvent.focus(window)
    await waitFor(() => expect(sessionStorage.getItem('agy-board:lastHandledFocusNonce')).toBe(focus.nonce))
    expect(screen.getByTestId('task-detail-drawer')).toHaveAttribute('data-detail-id', first.id)
    expect(title).toHaveValue('Do not lose this')
    fireEvent.click(screen.getByTestId('cancel-title-btn'))
    fireEvent.focus(window)
    expect(screen.getByDisplayValue(first.title)).toBe(title)
    focus = { ...focus, nonce: 'after-cancel' }
    fireEvent.focus(window)
    expect(await screen.findByDisplayValue(other.title)).toBeVisible()
  })

  it('sends a conversation-scoped focus handoff on Open Session click and applies it only in the matching Aux Pane', async () => {
    const tShared1 = makeTask({
      id: 't-shared-1',
      title: 'Primary Task On Shared Chat',
      phase: 'needs_you',
      subPhase: 'review',
      conversations: [
        { taskId: 't-shared-1', conversationId: 'conv-shared', role: 'primary', linkedAt: Date.now() - 100 },
      ],
    })
    const tShared2 = makeTask({
      id: 't-shared-2',
      title: 'Secondary Origin Task On Shared Chat',
      phase: 'needs_you',
      subPhase: 'review',
      originConversationId: 'conv-shared',
      conversations: [
        { taskId: 't-shared-2', conversationId: 'conv-shared', role: 'primary', linkedAt: Date.now() - 200 },
      ],
    })
    const snap = makeSnapshot([tShared1, tShared2])

    // Step 1: Click "Open Session" on tShared2 from Sidebar full-page view (no conversationId)
    const focusBodies: Array<Record<string, unknown>> = []
    const toggleConversation = vi.fn()
    Object.defineProperty(window, 'parent', { value: { fakeParent: true }, configurable: true })

    window.sidecar = {
      fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/api/tasks/focus')) {
          focusBodies.push(JSON.parse(String(init?.body ?? '{}')))
          return new Response(
            JSON.stringify({
              ok: true,
              focus: { taskId: 't-shared-2', conversationId: 'conv-shared', nonce: 'n-jump-1', ts: Date.now() },
              revision: 1,
            }),
            { status: 200 },
          )
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }),
      getWorkspaceUris: async () => [],
      onWorkspaceChange: () => () => {},
      ui: { toggleConversation },
    }

    const firstRender = render(<App initialSnapshot={snap} />)
    const card2 = screen.getByTestId('task-card-t-shared-2')
    fireEvent.click(within(card2).getByRole('button', { name: /Open Session|打开会话/i }))

    // toggleConversation must be called synchronously with ONLY conversationId (no taskId leaked)
    expect(toggleConversation).toHaveBeenCalledWith('conv-shared')
    await waitFor(() => expect(focusBodies).toHaveLength(1))
    expect(focusBodies[0]).toEqual({ taskId: 't-shared-2', conversationId: 'conv-shared' })
    firstRender.unmount()

    // Step 2: Unrelated Aux Pane ('conv-other') MUST ignore focus scoped to 'conv-shared'
    const scopedFocus: BoardFocusRequest = {
      taskId: 't-shared-2',
      conversationId: 'conv-shared',
      nonce: 'n-jump-1',
      ts: Date.now(),
    }
    const buildSidecarFetch = (convId: string) =>
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/revision')) {
          return new Response(JSON.stringify({ revision: 1, serverTime: Date.now(), focus: scopedFocus }), {
            status: 200,
          })
        }
        if (url.includes('/api/snapshot')) {
          return new Response(
            JSON.stringify({
              ...snap,
              conversationContext: {
                conversationId: convId,
                lineageIds: [convId],
                matches: matchTasksForConversation(snap.tasks, convId),
              },
            }),
            { status: 200 },
          )
        }
        return new Response(JSON.stringify({ task: tShared2, events: [] }), { status: 200 })
      })

    window.sidecar = {
      conversationId: 'conv-other',
      fetch: buildSidecarFetch('conv-other'),
      getWorkspaceUris: async () => [],
      onWorkspaceChange: () => () => {},
    }
    const otherPane = render(<App />)
    await screen.findByTestId('focus-view')
    expect(screen.queryByTestId('task-detail-drawer')).not.toBeInTheDocument()
    otherPane.unmount()

    // Step 3: Matching Aux Pane ('conv-shared') applies the scoped focus and opens exact t-shared-2 (even though t-shared-1 ranked higher by recency!)
    window.sidecar = {
      conversationId: 'conv-shared',
      fetch: buildSidecarFetch('conv-shared'),
      getWorkspaceUris: async () => [],
      onWorkspaceChange: () => () => {},
    }
    render(<App />)
    const drawer = await screen.findByTestId('task-detail-drawer')
    await waitFor(() =>
      expect(within(drawer).getByDisplayValue('Secondary Origin Task On Shared Chat')).toBeInTheDocument(),
    )
  })
})
