// @vitest-environment jsdom
import { samplePath } from './fixture-paths.ts'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/client/App.tsx'
import {
  isEditableElement,
  resolveReviewShortcut,
  shouldIgnoreBoardShortcut,
} from '../src/client/shortcuts.ts'
import type { BoardSnapshot, TaskRecord } from '../src/core/types.ts'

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

function focusCardDetail() {
  const detail = screen.getByTestId('task-detail-drawer')
  detail.focus()
  return detail
}

function buildShortcutSnapshot(): BoardSnapshot {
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
    recentConversations: [
      {
        conversationId: 'conv-recent-1',
        title: 'Recent Snapshot Chat',
        preview: 'recent',
        projectId: 'ws-1',
        workspacePaths: [samplePath('workspace/agy-board')],
        status: 'CASCADE_RUN_STATUS_IDLE',
        isIdle: true,
        stepCount: 3,
        lastModifiedAt: now - 5_000,
      },
    ],
    counts: { needs_you: 1, active: 0, on_hold: 0, todo: 2, closed: 0, archived: 0, dueReminders: 0 },
    tasks: [
      {
        id: 't-draft',
        planReceipt: 'initial-draft',
        title: 'AI Draft Shortcut Task',
        description: 'Review me with shortcuts',
        prompt: 'Implement review shortcuts',
        phase: 'todo',
        subPhase: 'draft',
        status: 'pending',
        priority: 'normal',
        createdBy: 'ai',
        workspaceId: 'ws-1',
        workspacePath: samplePath('workspace/agy-board'),
        workspaceLabel: 'Board Repo',
        dueAt: now + 3_600_000,
        sortOrder: 0,
        writeGate: 'unlocked',
        reuseSession: false,
        tags: [],
        planRevision: 0,
        createdAt: now - 2_000,
        updatedAt: now - 1_000,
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
      },
      {
        id: 't-review-wt',
        title: 'Worktree Review Task',
        description: 'Ready for review with diff',
        prompt: 'Check diff',
        phase: 'needs_you',
        subPhase: 'review',
        status: 'in_progress',
        priority: 'high',
        workspaceId: 'ws-1',
        workspacePath: samplePath('workspace/agy-board'),
        workspaceLabel: 'Board Repo',
        dueAt: now + 7_200_000,
        sortOrder: 1,
        writeGate: 'unlocked',
        reuseSession: false,
        useWorktree: true,
        worktreePath: samplePath('workspace/agy-board/.worktrees/agy-board-t-review-wt'),
        worktreeBranch: 'agy-board/t-review-wt',
        tags: [],
        planRevision: 1,
        createdAt: now - 5_000,
        updatedAt: now - 500,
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
          readyForReview: true,
        },
        refs: [],
        conversations: [],
        executions: [],
      },
      {
        id: 't-ready',
        title: 'Ready Dispatch Task',
        description: 'Ready for quick dispatch',
        prompt: 'Run task',
        phase: 'todo',
        subPhase: 'ready',
        status: 'pending',
        priority: 'normal',
        workspaceId: 'ws-1',
        workspacePath: samplePath('workspace/agy-board'),
        workspaceLabel: 'Board Repo',
        dueAt: now + 10_800_000,
        sortOrder: 2,
        writeGate: 'unlocked',
        reuseSession: false,
        tags: [],
        planRevision: 0,
        createdAt: now - 3_000,
        updatedAt: now - 800,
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
      },
    ],
  }
}

describe('Review shortcuts (A/F/S/D), input guards, quick Worktree Diff, and paginated conversation lookup', () => {
  it('guards editable elements, contenteditable, IME composition, and modifier keys accurately', () => {
    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const select = document.createElement('select')
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    const editableChild = document.createElement('span')
    editable.appendChild(editableChild)
    const plainBtn = document.createElement('button')
    const host = document.createElement('div')
    host.append(input, textarea, select, editable, plainBtn)
    document.body.appendChild(host)
    try {
      expect(isEditableElement(input)).toBe(true)
      expect(isEditableElement(textarea)).toBe(true)
      expect(isEditableElement(select)).toBe(true)
      expect(isEditableElement(editable)).toBe(true)
      expect(isEditableElement(editableChild)).toBe(true)
      expect(isEditableElement(plainBtn)).toBe(false)

      expect(shouldIgnoreBoardShortcut({ key: 'a', target: input })).toBe(true)
      expect(shouldIgnoreBoardShortcut({ key: 'f', target: textarea })).toBe(true)
      expect(shouldIgnoreBoardShortcut({ key: 's', target: select })).toBe(true)
      expect(shouldIgnoreBoardShortcut({ key: 'd', target: editableChild })).toBe(true)

      // Active element guard even when event target is window/body
      input.focus()
      expect(shouldIgnoreBoardShortcut({ key: 'a', target: document.body }, document)).toBe(true)
      plainBtn.focus()
      expect(shouldIgnoreBoardShortcut({ key: 'a', target: document.body }, document)).toBe(false)

      // Modifier chords and IME composition must be ignored
      expect(shouldIgnoreBoardShortcut({ key: 'a', ctrlKey: true, target: plainBtn })).toBe(true)
      expect(shouldIgnoreBoardShortcut({ key: 'f', metaKey: true, target: plainBtn })).toBe(true)
      expect(shouldIgnoreBoardShortcut({ key: 's', altKey: true, target: plainBtn })).toBe(true)
      expect(shouldIgnoreBoardShortcut({ key: 'd', isComposing: true, target: plainBtn })).toBe(true)
      expect(shouldIgnoreBoardShortcut({ key: 'a', keyCode: 229, target: plainBtn })).toBe(true)

      expect(resolveReviewShortcut('a')).toBe('approve_draft')
      expect(resolveReviewShortcut('A')).toBe('approve_draft')
      expect(resolveReviewShortcut('f')).toBe('toggle_focus')
      expect(resolveReviewShortcut('s')).toBe('snooze')
      expect(resolveReviewShortcut('d')).toBe('dispatch')
      expect(resolveReviewShortcut('z')).toBe('undo')
      expect(resolveReviewShortcut('x')).toBeNull()
    } finally {
      host.remove()
    }
  })


  async function openForShortcut(patch: Partial<TaskRecord>, jumpOk = true) {
    const snap = buildShortcutSnapshot()
    const task: TaskRecord = { ...snap.tasks[2], ...patch }
    snap.tasks = [task]
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ url, body })
      if (url.includes('/api/revision')) return Response.json({ revision: snap.revision, serverTime: snap.serverTime })
      if (url.includes('/api/snapshot')) return Response.json(snap)
      if (url.includes('/api/tasks/get')) return Response.json({ task, events: [] })
      if (url.includes('/api/conversations/jump')) return Response.json({ ok: jumpOk, reason: 'Jump failed' })
      return Response.json({ ok: true, task })
    }) as typeof fetch
    const previous = window.location.href
    try {
      window.history.replaceState(null, '', '?taskId=' + task.id)
      render(<App initialSnapshot={snap} />)
      const drawer = await screen.findByTestId('task-detail-drawer')
      const primary = await within(drawer).findByTestId(task.subPhase === 'draft' ? 'footer-approve-draft-btn' : 'detail-primary-cta')
      const sent = (name: string) => calls.filter((c) => c.url.includes('/api/' + name))
      return { task, primary, sent }
    } finally { window.history.replaceState(null, '', previous) }
  }

  it('returns focus to the opened card and never routes review keys from the host, search or another card', async () => {
    const snap = buildShortcutSnapshot()
    const writes: string[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') writes.push(String(input))
      if (String(input).includes('/api/tasks/get')) return Response.json({ task: snap.tasks[0], events: [] })
      return Response.json(snap)
    }) as typeof fetch
    render(<App initialSnapshot={snap} />)
    const card = screen.getByText('AI Draft Shortcut Task').closest<HTMLElement>('[data-organize-id]')!
    card.focus()
    fireEvent.keyDown(card, { key: 'Enter' })
    const detail = await screen.findByTestId('task-detail-drawer')
    expect(detail).toHaveFocus()
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    try {
      const search = document.querySelector<HTMLInputElement>('.header-search-input')!
      const another = [...document.querySelectorAll<HTMLElement>('[data-organize-id]')].find(t => t !== card)!
      for (const el of [outside, search, another]) {
        el.focus()
        for (const key of ['a', 's', 'd', 'f', 'z']) {
          fireEvent.keyDown(el, { key })
          fireEvent.keyDown(detail, { key })
        }
      }
      detail.focus()
      for (const key of ['e', 'l', 'a', 'd']) fireEvent.keyDown(detail, { key, repeat: true })
      fireEvent.keyDown(detail, { key: 'Escape' })
      expect(screen.queryByTestId('task-detail-drawer')).toBeNull()
      expect(card).toHaveFocus()
      expect(writes.filter(url => url.includes('/api/tasks/'))).toEqual([])
    } finally { outside.remove() }
  })

  it.each(['primary', 'checkbox', 'end'])('keeps personal round and end-series actions distinct on %s', async action => {
    const { primary, sent } = await openForShortcut({
      taskKind: 'human', scheduleReceipt: 'visible-round',
      schedule: { enabled: true, mode: 'cron', cron: '15 8 * * *', action: 'remind', runCount: 2 },
    })
    const drawer = screen.getByTestId('task-detail-drawer')
    expect(primary).toHaveTextContent(/完成本轮|Complete round/)
    const checkbox = drawer.querySelector('.status-icon-btn')!
    expect(checkbox).toHaveAccessibleName(/完成本轮|Complete round/)
    if (action === 'end') {
      fireEvent.click(within(drawer).getByRole('button', { name: /^(Status|状态)$/ }))
      fireEvent.click(screen.getByRole('option', { name: /关闭并结束重复|Close and stop repeating/ }))
      await waitFor(() => expect(sent('tasks/transition')[0]?.body?.phase).toBe('closed'))
      expect(sent('tasks/schedule/complete-cycle')).toEqual([])
    } else {
      fireEvent.click(action === 'primary' ? primary : checkbox)
      await waitFor(() => expect(sent('tasks/schedule/complete-cycle')[0]?.body).toMatchObject({
        taskId: 't-ready', scheduleReceipt: 'visible-round',
      }))
      expect(sent('tasks/transition')).toEqual([])
    }
    expect(sent('tasks/dispatch')).toEqual([])
  })

  it.each(['title', 'settings', 'folder', 'notes', 'list'] as const)('holds approval during a pending %s edit', async field => {
    if (field === 'list') localStorage.setItem('agy-board:viewMode', 'list')
    const { primary, sent, task } = await openForShortcut({
      phase: 'todo', subPhase: 'draft', createdBy: 'ai', planReceipt: 'shown', userNotes: 'Review this',
    })
    const drawer = screen.getByTestId('task-detail-drawer')
    let fieldInput: HTMLElement
    if (field === 'settings' || field === 'folder') {
      fireEvent.click(within(drawer).getAllByRole('tab')[1])
      const inputs = within(drawer).getByTestId('advanced-settings-fold').querySelectorAll('input')
      fieldInput = inputs[field === 'settings' ? 0 : 1]
    } else if (field === 'notes') {
      fireEvent.click(within(drawer).getByText('Review this'))
      fieldInput = await screen.findByTestId('human-notes-input')
    } else fieldInput = drawer.querySelector('.frameless-title-input')!
    const saved = (fieldInput as HTMLInputElement).value
    fireEvent.change(fieldInput, { target: { value: 'Revised text' } })
    fireEvent.blur(fieldInput)
    await waitFor(() => expect(primary).toBeDisabled())
    expect(within(drawer).getByTestId('draft-banner').querySelector('.btn-ok')).toBeDisabled()
    fireEvent.keyDown(focusCardDetail(), { key: 'a' })
    fireEvent.keyDown(focusCardDetail(), { key: 'd' })
    fireEvent.keyDown(focusCardDetail(), { key: 'e' })
    fireEvent.keyDown(focusCardDetail(), { key: 'l' })
    expect(sent('tasks/batch')).toEqual([])
    expect(screen.queryByTestId('dispatch-confirm-dialog')).not.toBeInTheDocument()
    if (field === 'list') {
      fireEvent.click(screen.getByTestId('toggle-subphase-' + task.id))
      fireEvent.click(screen.getByTestId('task-card-' + task.id), { ctrlKey: true })
      // Selection would hide this editor. Block it before the first mutation.
      expect(screen.queryByTestId('list-batch-bar')).toBeNull()
      expect(fieldInput).toHaveValue('Revised text')
      expect(sent('tasks/batch')).toEqual([])
    }
    expect(sent('tasks/transition')).toEqual([])
    expect(sent('tasks/dispatch')).toEqual([])
    fireEvent.change(fieldInput, { target: { value: saved } })
    await waitFor(() => expect(primary).toBeEnabled())
    fireEvent.click(primary)
    await waitFor(() => expect(sent('tasks/transition')[0]?.body?.planReceipt).toBe('shown'))
  })

  it.each(['step-prompt-input', 'verify-cmd', 'expected-refs'])('keeps unsaved %s out of approvals after a failed write', async role => {
    const { primary, sent } = await openForShortcut({
      phase: 'todo', subPhase: 'draft', createdBy: 'ai', planReceipt: 'shown',
      subgoals: [{ id: 'a', taskId: 't-ready', title: 'Collect', detail: '', required: true, kind: 'custom',
        status: 'open', sortOrder: 0, dependencies: [], createdAt: 1, addedBy: 'ai', assignee: 'agent' }],
    })
    const drawer = screen.getByTestId('task-detail-drawer')
    fireEvent.click(drawer.querySelector('[data-role="subgoal-body"]')!)
    const field = drawer.querySelector(`[data-role="${role}"]`)!
    fireEvent.focus(field)
    fireEvent.blur(field)
    expect(sent('tasks/subgoal/update')).toEqual([])
    const fallback = globalThis.fetch
    const rejectSave = vi.fn(async () => Response.json({ error: 'Write rejected' }, { status: 409 }))
    globalThis.fetch = async (url, options) => String(url).includes('/api/tasks/subgoal/update')
      ? rejectSave() : fallback(url, options)
    fireEvent.change(field, { target: { value: 'Only this month' } })
    expect(primary).toBeDisabled()
    fireEvent.blur(field)
    await waitFor(() => expect(rejectSave).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(drawer.querySelector('.frameless-title-input')).toBeEnabled())
    expect(field).toHaveValue('Only this month')
    expect(primary).toBeDisabled()
    expect(drawer.querySelector('[data-role="subgoal-checkbox"]')).toBeDisabled()
    fireEvent.keyDown(focusCardDetail(), { key: 'a' })
    expect(sent('tasks/transition')).toEqual([])
    fireEvent.change(field, { target: { value: '' } })
    await waitFor(() => expect(primary).toBeEnabled())
  })

  it('retains notes for correction if the server rejects the save', async () => {
    const { primary } = await openForShortcut({
      phase: 'todo', subPhase: 'draft', createdBy: 'ai', planReceipt: 'shown', userNotes: 'Original note',
    })
    const fallback = globalThis.fetch
    globalThis.fetch = async (url, options) => String(url).includes('/api/tasks/update')
      ? Response.json({ error: 'Write rejected' }, { status: 409 }) : fallback(url, options)
    fireEvent.click(screen.getByText('Original note'))
    const field = await screen.findByTestId('human-notes-input')
    fireEvent.change(field, { target: { value: 'Review this later' } })
    fireEvent.click(screen.getByTestId('save-notes-btn'))
    await waitFor(() => expect(screen.getByTestId('save-notes-btn')).toBeEnabled())
    expect(screen.getByTestId('human-notes-input')).toHaveValue('Review this later')
    expect(primary).toBeDisabled()
    fireEvent.click(screen.getByTestId('cancel-notes-btn'))
    await waitFor(() => expect(primary).toBeEnabled())
  })

  it('keeps a saved task from launching over an unsaved title', async () => {
    const { primary, sent } = await openForShortcut({ phase: 'todo', subPhase: 'ready' })
    const field = document.querySelector('.frameless-title-input')!
    fireEvent.change(field, { target: { value: 'Unsaved title' } })
    fireEvent.blur(field)
    expect(primary).toBeDisabled()
    fireEvent.keyDown(focusCardDetail(), { key: 'd' })
    expect(screen.queryByTestId('dispatch-confirm-dialog')).not.toBeInTheDocument()
    expect(sent('tasks/dispatch')).toEqual([])
    fireEvent.click(screen.getByTestId('cancel-title-btn'))
    await waitFor(() => expect(primary).toBeEnabled())
    fireEvent.keyDown(focusCardDetail(), { key: 'd' })
    expect(await screen.findByTestId('dispatch-confirm-dialog')).toBeInTheDocument()
  })

  it('keeps Esc available when a manual checkpoint disables its own action button', async () => {
    const { primary, sent } = await openForShortcut({
      taskKind: 'relay', phase: 'todo', subPhase: 'ready', runnerMode: 'manual',
      subgoals: [{ id: 'confirm', taskId: 't-ready', title: 'Check input', kind: 'acceptance', required: true,
        detail: '', assignee: 'agent', gateMode: 'manual', status: 'open', sortOrder: 0, dependencies: [], addedBy: 'ui', createdAt: 1 }],
      subgoalRollup: { total: 1, done: 0, inProgress: 0, open: 1, skipped: 0, requiredTotal: 1,
        requiredDone: 0, requiredRemaining: 1, allRequiredDone: false, readyForReview: false },
    })
    const panel = screen.getByTestId('task-detail-drawer')
    expect(primary).toHaveTextContent(/确认本步完成|Confirm step/)
    primary.focus()
    fireEvent.click(primary)
    expect(panel).toHaveFocus()
    await waitFor(() => expect(sent('tasks/subgoal/update')[0]?.body?.subgoalId).toBe('confirm'))
    await waitFor(() => expect(primary).toBeEnabled())
    expect(panel).toHaveFocus()
    fireEvent.keyDown(panel, { key: 'Escape' })
    expect(screen.queryByTestId('task-detail-drawer')).toBeNull()
    expect(sent('tasks/dispatch')).toEqual([])
  })

  it('advances just one personal checklist item without closing the recurring task', async () => {
    const { primary, sent } = await openForShortcut({
      taskKind: 'human', scheduleReceipt: 'visible-round',
      schedule: { enabled: true, mode: 'after_completion', intervalDays: 3, action: 'remind', runCount: 1 },
      subgoals: [{ taskId: 't-ready', id: 'a', title: 'Collect', detail: '', kind: 'implementation', required: true,
        assignee: 'human', status: 'open', sortOrder: 0, dependencies: [], addedBy: 'ui', createdAt: 1 }],
      subgoalRollup: { total: 1, done: 0, inProgress: 0, open: 1, skipped: 0, requiredTotal: 1,
        requiredDone: 0, requiredRemaining: 1, allRequiredDone: false, readyForReview: false },
    })
    expect(primary).toHaveTextContent(/完成当前步骤|Complete step/)
    expect(screen.getByTestId('task-detail-drawer').querySelector('.status-icon-btn')).toBeDisabled()
    fireEvent.click(primary)
    await waitFor(() => expect(sent('tasks/subgoal/update')[0]?.body?.subgoalId).toBe('a'))
    expect(sent('tasks/schedule/complete-cycle')).toEqual([])
    expect(sent('tasks/transition')).toEqual([])
    expect(sent('tasks/dispatch')).toEqual([])
  })

  it('asks to release a parked range before accepting a recurring round', async () => {
    const { primary, sent } = await openForShortcut({
      phase: 'needs_you', subPhase: 'review', taskKind: 'relay',
      schedule: { mode: 'cron', enabled: true, action: 'dispatch', cron: '15 8 * * *', runCount: 1 },
      subgoals: [{ taskId: 't-ready', id: 'a', title: 'Collect', detail: '', kind: 'implementation', required: true,
        status: 'done', sortOrder: 0, dependencies: [], addedBy: 'ui', createdAt: 1 }],
      subgoalRollup: { total: 1, done: 1, inProgress: 0, open: 0, skipped: 0, requiredTotal: 1,
        requiredDone: 1, requiredRemaining: 0, allRequiredDone: true, readyForReview: true },
      runScope: { id: 'selected', startSubgoalId: 'a', endSubgoalId: 'a', subgoalIds: ['a'], startedAt: 1, finishedAt: 2 },
    })
    expect(primary).toHaveTextContent(/检查本次选步|Inspect selection/)
    expect(screen.queryByRole('button', { name: /验收本轮|Accept Round/ })).toBeNull()
    fireEvent.click(primary)
    expect(await screen.findByTestId('scope-release')).toBeInTheDocument()
    expect(sent('tasks/schedule/complete-cycle')).toEqual([])
    expect(sent('tasks/transition')).toEqual([])
    expect(sent('tasks/dispatch')).toEqual([])
  })

  it('accepts an unrestricted recurring round with the exact receipt and the plan time zone', async () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone === 'America/New_York' ? 'Asia/Tokyo' : 'America/New_York'
    const { primary, sent } = await openForShortcut({
      phase: 'needs_you', subPhase: 'review', taskKind: 'agent', scheduleReceipt: 'seen',
      schedule: { mode: 'cron', enabled: true, action: 'dispatch', cron: '15 8 * * *', runCount: 1,
        timeZone: zone, nextRunAt: Date.parse('2031-01-03T13:15:00Z') },
    })
    expect(primary).toHaveTextContent(/验收本轮|Accept Round/)
    fireEvent.click(primary)
    await waitFor(() => expect(sent('tasks/schedule/complete-cycle')[0]?.body?.scheduleReceipt).toBe('seen'))
    expect(sent('tasks/transition')).toEqual([])
    expect(await screen.findByText(/已验收本轮|Accepted round/)).toHaveTextContent(zone)
  })

  it.each(['CONCERNS', 'BLOCKING', 'running'])('opens the correct session with D for %s instead of launching another worker', async (state) => {
    const running = state === 'running'
    const now = Date.now()
    const { primary, sent } = await openForShortcut({
      phase: running ? 'active' : 'needs_you', subPhase: running ? 'running' : 'review',
      conversations: [
        { taskId: 't-ready', conversationId: 'worker', role: 'primary', linkedAt: now - 20 },
        { taskId: 't-ready', conversationId: 'reviewer', role: 'reviewer', linkedAt: now - 10, summary: state },
      ],
      executions: [{ taskId: 't-ready', id: 'exec', conversationId: 'worker', startedAt: now - 20,
        endedAt: running ? undefined : now - 15 }],
    })
    expect(primary).toHaveAttribute('title', '(D)')
    fireEvent.keyDown(focusCardDetail(), { key: 'd' })
    expect(screen.queryByTestId('dispatch-confirm-dialog')).toBeNull()
    await waitFor(() => expect(sent('conversations/jump')[0]?.body?.conversationId).toBe(running ? 'worker' : 'reviewer'))
    expect(sent('tasks/dispatch')).toHaveLength(0)
    expect(sent('tasks/transition')).toHaveLength(0)
  })

  it('does not advertise A for acceptance or use D to rerun an accepted verdict', async () => {
    const { primary, sent } = await openForShortcut({
      phase: 'needs_you', subPhase: 'review',
      conversations: [{ taskId: 't-ready', conversationId: 'reviewer', role: 'reviewer', linkedAt: 2, summary: 'PASS' }],
    })
    expect(primary).not.toHaveAttribute('title', '(A)')
    fireEvent.keyDown(focusCardDetail(), { key: 'a' })
    fireEvent.keyDown(focusCardDetail(), { key: 'd' })
    expect(screen.queryByTestId('dispatch-confirm-dialog')).toBeNull()
    expect(sent('tasks/transition')).toHaveLength(0)
    expect(sent('tasks/dispatch')).toHaveLength(0)
  })

  it.each(['manual', 'idea', 'backlog'])('keeps D out of a %s action and offers a separate Ready action for backlog', async (state) => {
    const { primary, sent } = await openForShortcut({
      phase: 'todo', taskKind: state === 'manual' ? 'human' : 'agent',
      subPhase: state === 'manual' ? 'ready' : state === 'idea' ? 'idea' : 'backlog',
    })
    fireEvent.keyDown(focusCardDetail(), { key: 'd' })
    expect(screen.queryByTestId('dispatch-confirm-dialog')).toBeNull()
    expect(sent('tasks/dispatch')).toHaveLength(0)
    if (state === 'backlog') {
      expect(primary).toHaveTextContent(/Ready/)
      fireEvent.click(primary)
      await waitFor(() => expect(sent('tasks/transition')[0]?.body?.subPhase).toBe('ready'))
      expect(sent('tasks/dispatch')).toHaveLength(0)
    }
  })

  it('never starts a worker when a review session is missing', async () => {
    const { primary, sent } = await openForShortcut({
      phase: 'needs_you', subPhase: 'review', worktreePath: samplePath('worktree/check'),
    })
    fireEvent.click(primary)
    fireEvent.keyDown(focusCardDetail(), { key: 'd' })
    expect(sent('tasks/dispatch')).toHaveLength(0)
    expect(screen.queryByTestId('dispatch-confirm-dialog')).toBeNull()
    expect(sent('tasks/transition')).toHaveLength(0)
  })

  it.each([true, false])('only counts successful jumps to the current worker as viewed (jump=%s)', async (ok) => {
    const { primary, sent } = await openForShortcut({
      phase: 'needs_you', subPhase: 'review', worktreePath: samplePath('worktree/check'),
      conversations: [
        { taskId: 't-ready', conversationId: 'worker', role: 'primary', linkedAt: 3 },
        { taskId: 't-ready', conversationId: 'prior', role: 'reviewer', linkedAt: 1, summary: 'PASS' },
      ],
      executions: [{ taskId: 't-ready', id: 'new', conversationId: 'worker', startedAt: 3, endedAt: 4 }],
    }, ok)
    fireEvent.keyDown(focusCardDetail(), { key: 'd' })
    await waitFor(() => expect(sent('conversations/jump')[0]?.body?.conversationId).toBe('worker'))
    if (ok) await waitFor(() => expect(primary).toHaveTextContent(/验收通过|Approve/))
    else {
      await screen.findByText('Jump failed')
      expect(primary).toHaveAttribute('title', '(D)')
    }
    expect(sent('tasks/dispatch')).toHaveLength(0)
  })

  it('does not open a previous worker while the new conversation is still being created', async () => {
    const { sent } = await openForShortcut({
      phase: 'active', subPhase: 'running',
      conversations: [{ taskId: 't-ready', conversationId: 'old', role: 'primary', linkedAt: 1 }],
      executions: [{ taskId: 't-ready', id: 'waiting', startedAt: 5 }],
    })
    fireEvent.keyDown(focusCardDetail(), { key: 'd' })
    expect(sent('conversations/jump')).toHaveLength(0)
    expect(sent('tasks/dispatch')).toHaveLength(0)
  })

  it('lets Enter operate the focused Cancel button in dispatch confirmation', async () => {
    const { sent } = await openForShortcut({})
    fireEvent.keyDown(focusCardDetail(), { key: 'd' })
    const dialog = await screen.findByTestId('dispatch-confirm-dialog')
    const cancel = within(dialog).getByRole('button', { name: /取消|Cancel/ })
    cancel.focus()
    fireEvent.keyDown(cancel, { key: 'Enter' })
    expect(sent('tasks/dispatch')).toHaveLength(0)
  })

  it('supports A/F/S/D shortcuts in TaskDetailDrawer with strict input/modifier guards', async () => {
    const snap = buildShortcutSnapshot()
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = []

    const updateTask = (taskId: string, updater: (t: TaskRecord) => TaskRecord) => {
      snap.tasks = snap.tasks.map((t) => (t.id === taskId ? updater(t) : t))
      snap.revision += 1
      return snap.tasks.find((t) => t.id === taskId)!
    }

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
      calls.push({ url, body })

      if (url.includes('/api/revision')) {
        return new Response(JSON.stringify({ revision: snap.revision, serverTime: snap.serverTime }), { status: 200 })
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      if (url.includes('/api/tasks/get')) {
        const id = new URL(url, 'http://localhost').searchParams.get('taskId') ?? ''
        const task = snap.tasks.find((t) => t.id === id)
        return new Response(JSON.stringify({ task, events: [] }), { status: 200 })
      }
      if (url.includes('/api/tasks/transition')) {
        const updated = updateTask(String(body?.taskId), (t) => ({
          ...t,
          phase: (body?.phase as TaskRecord['phase']) ?? t.phase,
          subPhase: (body?.subPhase as TaskRecord['subPhase']) ?? t.subPhase,
          planReceipt: body?.subPhase === 'draft' ? 'withdrawn-draft' : 'ready-plan',
        }))
        return new Response(JSON.stringify({ ok: true, task: updated }), { status: 200 })
      }
      if (url.includes('/api/tasks/marks')) {
        const updated = updateTask(String(body?.taskId), (t) => ({
          ...t,
          userMarks: {
            taskId: t.id,
            updatedAt: Date.now(),
            pinnedAt:
              body?.pin === undefined ? t.userMarks?.pinnedAt : body.pin ? Date.now() : undefined,
            snoozedUntil:
              body?.snoozeUntil === undefined
                ? t.userMarks?.snoozedUntil
                : body.snoozeUntil === null
                  ? undefined
                  : Number(body.snoozeUntil),
          },
        }))
        return new Response(JSON.stringify({ ok: true, task: updated }), { status: 200 })
      }
      if (url.includes('/api/tasks/dispatch')) {
        const updated = updateTask(String(body?.taskId), (t) => ({
          ...t,
          phase: 'active',
          subPhase: 'running',
        }))
        return new Response(
          JSON.stringify({ ok: true, task: updated, executionId: 'exec-1', conversationId: 'conv-launched-1', action: 'new' }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    render(<App initialSnapshot={snap} />)

    // Shortcut hints live only in topbar ? popover, never as persistent <kbd> bars
    expect(screen.queryByTestId('detail-shortcut-hints')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('shortcut-help-btn'))
    expect(screen.getByTestId('shortcut-help-popover')).toHaveTextContent(/Z \/ ⌘Z/)
    fireEvent.click(screen.getByTestId('shortcut-help-btn'))

    // Open Draft task from FocusView
    fireEvent.click(screen.getByText('AI Draft Shortcut Task'))

    const drawer = await screen.findByTestId('task-detail-drawer')
    expect(within(drawer).queryByTestId('detail-shortcut-hints')).not.toBeInTheDocument()
    expect(drawer.querySelector('kbd.shortcut-kbd')).toBeNull()

    // 1. Input & modifier guards inside drawer: typing in title input / notes textarea / select / contenteditable / Ctrl+A must NOT trigger shortcuts
    const titleInput = within(drawer).getByLabelText(/Title|标题/i)
    titleInput.focus()
    fireEvent.keyDown(titleInput, { key: 'a' })
    fireEvent.keyDown(window, { key: 'f' }) // document.activeElement is titleInput!

    const notesTrigger = within(drawer).getByTestId('human-notes-card').querySelector('button')
    if (notesTrigger) fireEvent.click(notesTrigger)
    const notesInput = within(drawer).getByTestId('human-notes-input')
    notesInput.focus()
    fireEvent.keyDown(notesInput, { key: 's' })

    const statusSelect = within(drawer).getByLabelText(/Status|状态/i)
    statusSelect.focus()
    fireEvent.keyDown(statusSelect, { key: 'd' })

    const ceDiv = document.createElement('div')
    ceDiv.setAttribute('contenteditable', 'true')
    drawer.appendChild(ceDiv)
    ceDiv.focus()
    fireEvent.keyDown(ceDiv, { key: 'a' })
    ceDiv.remove()

    ;(document.activeElement as HTMLElement | null)?.blur?.()
    fireEvent.keyDown(focusCardDetail(), { key: 'a', ctrlKey: true })
    fireEvent.keyDown(focusCardDetail(), { key: 'f', metaKey: true })
    fireEvent.keyDown(focusCardDetail(), { key: 's', altKey: true })

    expect(
      calls.some(
        (c) =>
          c.url.includes('/api/tasks/transition') ||
          c.url.includes('/api/tasks/marks') ||
          c.url.includes('/api/tasks/dispatch'),
      ),
    ).toBe(false)

    // 2. Press A -> approves Draft to Ready, then press Z -> reverts back to AI Draft via undo stack
    fireEvent.keyDown(focusCardDetail(), { key: 'a' })
    await waitFor(() => {
      expect(
        calls.some((c) => c.url.includes('/api/tasks/transition') && c.body?.taskId === 't-draft' && c.body?.subPhase === 'ready'),
      ).toBe(true)
      expect(within(drawer).queryByTestId('draft-banner')).not.toBeInTheDocument()
      expect(within(drawer).getByTestId('return-to-draft-btn')).toBeInTheDocument()
    })

    expect(screen.getByTestId('toast-undo-btn')).toBeInTheDocument()
    fireEvent.keyDown(focusCardDetail(), { key: 'z' })
    await waitFor(() => {
      expect(
        calls.filter((c) => c.url.includes('/api/tasks/transition') && c.body?.taskId === 't-draft' && c.body?.subPhase === 'draft'),
      ).toHaveLength(1)
      expect(within(drawer).getByTestId('draft-banner')).toBeInTheDocument()
    })

    expect(calls.find(c => c.url.includes('/api/tasks/transition') && c.body?.subPhase === 'ready')?.body?.planReceipt)
      .toBe('initial-draft')
    expect(calls.find(c => c.url.includes('/api/tasks/transition') && c.body?.subPhase === 'draft')?.body?.planReceipt)
      .toBe('ready-plan')
    // Re-approve with A so subsequent F/S/D checks run on Ready state
    fireEvent.keyDown(focusCardDetail(), { key: 'a' })
    await waitFor(() => {
      expect(within(drawer).queryByTestId('draft-banner')).not.toBeInTheDocument()
    })

    expect(calls.filter(c => c.url.includes('/api/tasks/transition') && c.body?.subPhase === 'ready').at(-1)?.body?.planReceipt)
      .toBe('withdrawn-draft')
    // 3. Press F -> toggles Today's Focus pin on/off
    fireEvent.keyDown(focusCardDetail(), { key: 'f' })
    await waitFor(() => {
      expect(
        calls.some((c) => c.url.includes('/api/tasks/marks') && c.body?.taskId === 't-draft' && c.body?.pin === true),
      ).toBe(true)
      expect(within(drawer).getByRole('button', { name: /Remove from Today's Focus|移出今日聚焦/i })).toBeInTheDocument()
    })
    fireEvent.keyDown(focusCardDetail(), { key: 'f' })
    await waitFor(() => {
      expect(
        calls.some((c) => c.url.includes('/api/tasks/marks') && c.body?.taskId === 't-draft' && c.body?.pin === false),
      ).toBe(true)
      expect(within(drawer).getByRole('button', { name: /Add to Today's Focus|加入今日聚焦/i })).toBeInTheDocument()
    })

    // 4. Press S -> quick snooze (+2h), then press S again -> unsnooze (null)
    fireEvent.keyDown(focusCardDetail(), { key: 's' })
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url.includes('/api/tasks/marks') &&
            c.body?.taskId === 't-draft' &&
            typeof c.body?.snoozeUntil === 'number',
        ),
      ).toBe(true)
      expect(within(drawer).getByTestId('detail-snooze-btn')).toHaveClass('is-snoozed')
    })
    fireEvent.keyDown(focusCardDetail(), { key: 's' })
    await waitFor(() => {
      expect(
        calls.some(
          (c) => c.url.includes('/api/tasks/marks') && c.body?.taskId === 't-draft' && c.body?.snoozeUntil === null,
        ),
      ).toBe(true)
      expect(within(drawer).getByTestId('detail-snooze-btn')).not.toHaveClass('is-snoozed')
    })

    // 5. Press D -> opens dispatch confirmation dialog, Escape cancels, D + Enter dispatches
    fireEvent.keyDown(focusCardDetail(), { key: 'd' })
    const confirmDlg = await screen.findByTestId('dispatch-confirm-dialog')
    expect(confirmDlg).toHaveTextContent('AI Draft Shortcut Task')
    expect(confirmDlg).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('dispatch-confirm-dialog')).not.toBeInTheDocument())
    expect(calls.some((c) => c.url.includes('/api/tasks/dispatch'))).toBe(false)

    fireEvent.keyDown(focusCardDetail(), { key: 'd' })
    await screen.findByTestId('dispatch-confirm-dialog')
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    await waitFor(() => {
      expect(
        calls.some((c) => c.url.includes('/api/tasks/dispatch') && c.body?.taskId === 't-draft' && c.body?.planReceipt === 'ready-plan'),
      ).toBe(true)
    })
  })

  it('supports A/F/S/D shortcuts when selecting a task in ListView and surfaces quick Worktree Diff + conversation search', async () => {
    const snap = buildShortcutSnapshot()
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = []

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
      calls.push({ url, body })

      if (url.includes('/api/revision')) {
        return new Response(JSON.stringify({ revision: snap.revision, serverTime: snap.serverTime }), { status: 200 })
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      if (url.includes('/api/tasks/get')) {
        const id = new URL(url, 'http://localhost').searchParams.get('taskId') ?? ''
        const task = snap.tasks.find((t) => t.id === id)
        return new Response(JSON.stringify({ task, events: [] }), { status: 200 })
      }
      if (url.includes('/api/tasks/worktree/diff')) {
        return new Response(
          JSON.stringify({
            ok: true,
            branch: 'agy-board/t-review-wt',
            status: 'M src/client/App.tsx',
            diff: '+export const reviewed = true',
            hasChanges: true,
            truncated: false,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/api/conversations')) {
        const parsed = new URL(url, 'http://localhost')
        const q = parsed.searchParams.get('query') ?? ''
        const limit = Number(parsed.searchParams.get('limit') ?? '100')
        if (q === 'legacy') {
          return new Response(
            JSON.stringify({
              available: true,
              hasMore: false,
              conversations: [
                {
                  conversationId: 'conv-legacy-999',
                  title: 'Legacy Auth Migration',
                  preview: 'old decision',
                  projectId: 'ws-1',
                  workspacePaths: [samplePath('workspace/agy-board')],
                  status: 'CASCADE_RUN_STATUS_IDLE',
                  isIdle: true,
                  stepCount: 12,
                  lastModifiedAt: Date.now() - 86_400_000 * 30,
                },
              ],
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({
            available: true,
            hasMore: limit < 200,
            conversations: [
              ...snap.recentConversations,
              ...(limit >= 200
                ? [
                    {
                      conversationId: 'conv-page-2',
                      title: 'Older Page 2 Chat',
                      preview: 'loaded more',
                      projectId: 'ws-1',
                      workspacePaths: [samplePath('workspace/agy-board')],
                      status: 'CASCADE_RUN_STATUS_IDLE',
                      isIdle: true,
                      stepCount: 5,
                      lastModifiedAt: Date.now() - 86_400_000 * 10,
                    },
                  ]
                : []),
            ],
          }),
          { status: 200 },
        )
      }
      if (url.includes('/api/tasks/marks')) {
        const t = snap.tasks.find((item) => item.id === body?.taskId)!
        if (body?.pin !== undefined) {
          t.userMarks = { taskId: t.id, updatedAt: Date.now(), pinnedAt: body.pin ? Date.now() : undefined }
        }
        return new Response(JSON.stringify({ ok: true, task: t }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    render(<App initialSnapshot={snap} />)

    // Switch to ListView and verify zero persistent shortcut <kbd> bars
    fireEvent.click(screen.getByRole('button', { name: /List|列表/i }))
    const listView = screen.getByTestId('list-view')
    expect(within(listView).queryByTestId('list-shortcut-hints')).not.toBeInTheDocument()
    expect(listView.querySelector('kbd.shortcut-kbd')).toBeNull()

    // Select first task via ArrowDown in Master Pane -> press F to pin
    const masterPane = within(listView).getByTestId('list-master-pane')
    masterPane.focus()
    fireEvent.keyDown(masterPane, { key: 'ArrowDown' })
    expect(within(listView).getByTestId('task-card-t-draft')).toHaveClass('is-selected')

    fireEvent.keyDown(masterPane, { key: 'f' })
    await waitFor(() => {
      expect(calls.some((c) => c.url.includes('/api/tasks/marks') && c.body?.taskId === 't-draft' && c.body?.pin === true)).toBe(true)
    })

    // Select worktree review task -> click quick Worktree Diff button directly in status banner
    fireEvent.click(within(listView).getByTestId('task-card-t-review-wt'))
    const diffBtn = await within(listView).findByTestId('review-worktree-diff-btn')
    fireEvent.click(diffBtn)
    const diffBox = await within(listView).findByTestId('quick-worktree-diff-box')
    expect(diffBox).toHaveTextContent('M src/client/App.tsx')
    fireEvent.click(within(diffBox).getByRole('button', { name: /Show Patch|展开 Patch/i }))
    expect(diffBox).toHaveTextContent('+export const reviewed = true')

    // Switch to Agent Control tab -> verify workspace conversation load-more & search
    fireEvent.click(within(listView).getByRole('tab', { name: /Agent Control|Agent 控制面/i }))
    const loadMoreBtn = await within(listView).findByTestId('conv-load-more-btn')
    fireEvent.click(loadMoreBtn)
    await waitFor(() => {
      expect(calls.some((c) => c.url.includes('/api/conversations') && c.url.includes('limit=200'))).toBe(true)
    })
    fireEvent.click(within(listView).getAllByLabelText(/Bind existing conversation|关联已有 Antigravity 会话/i)[0])
    expect(screen.getByText(/Older Page 2 Chat/)).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })

    const convSearchInput = within(listView).getByTestId('conv-search-input')
    fireEvent.change(convSearchInput, { target: { value: 'legacy' } })
    await waitFor(() => {
      expect(calls.some((c) => c.url.includes('/api/conversations') && c.url.includes('query=legacy'))).toBe(true)
    })
    await waitFor(() => {
      expect(within(listView).getAllByLabelText(/Bind existing conversation|关联已有 Antigravity 会话/i).length).toBeGreaterThan(0)
    })
    fireEvent.click(within(listView).getAllByLabelText(/Bind existing conversation|关联已有 Antigravity 会话/i)[0])
    expect(screen.getByText(/Legacy Auth Migration/)).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
  })
})
