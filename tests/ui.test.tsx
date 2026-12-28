// @vitest-environment jsdom
import { sampleFileUri, samplePath } from './fixture-paths.ts'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/client/App.tsx'
import { ListView } from '../src/client/components/ListView.tsx'
import { KanbanView } from '../src/client/components/KanbanView.tsx'
import { NewTaskModal, type NewTaskPayload } from '../src/client/components/NewTaskModal.tsx'
import { RefPreviewModal } from '../src/client/components/RefPreviewModal.tsx'
import {
  ScheduleAlertBanner,
  ScheduleComposer,
  ScheduleMicroBadge,
  TaskScheduleBar,
} from '../src/client/components/ScheduleComposer.tsx'
import { StatusGlyph } from '../src/client/components/StatusGlyph.tsx'
import { TaskCard } from '../src/client/components/TaskCard.tsx'
import type { BoardSnapshot, TaskRecord } from '../src/core/types.ts'

const originalFetch = globalThis.fetch
const originalParentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent')
const originalMatchMedia = window.matchMedia

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  delete window.sidecar
  if (originalParentDescriptor) {
    Object.defineProperty(window, 'parent', originalParentDescriptor)
  }
  if (originalMatchMedia) {
    window.matchMedia = originalMatchMedia
  } else {
    delete (window as { matchMedia?: unknown }).matchMedia
  }
  document.documentElement.style.removeProperty('--background')
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.themeSource
  try {
    globalThis.localStorage?.clear()
  } catch {
    // ignore
  }
})

function buildSampleSnapshot(): BoardSnapshot {
  const now = Date.now()
  return {
    revision: 1,
    serverTime: now,
    timeZone: 'Asia/Shanghai',
    sessionDefaultPermission: 'read-only',
    maxConcurrentLaunches: 3,
    workspaces: [
      {
        id: 'ws-alpha',
        name: 'Alpha Repo',
        rootPath: samplePath('workspace/Projects/alpha'),
        folderPaths: [samplePath('workspace/Projects/alpha')],
        antigravityProjectId: 'ws-alpha',
        source: 'antigravity',
        createdAt: now - 1000,
      },
      {
        id: 'ws-beta',
        name: 'Beta Research',
        rootPath: samplePath('workspace/research/beta'),
        folderPaths: [samplePath('workspace/research/beta')],
        antigravityProjectId: 'ws-beta',
        source: 'antigravity',
        createdAt: now - 2000,
      },
    ],
    activeWorkspacePaths: [samplePath('workspace/Projects/alpha')],
    activeProjectId: 'ws-alpha',
    recentConversations: [],
    counts: { needs_you: 1, active: 0, on_hold: 0, todo: 1, closed: 0, archived: 0, dueReminders: 0 },
    tasks: [
      {
        id: 't-alpha',
        title: 'Alpha Permission Card',
        description: 'Needs approval before launch',
        prompt: 'Run alpha migration',
        phase: 'needs_you',
        subPhase: 'permission_pending',
        status: 'in_progress',
        priority: 'high',
        workspaceId: 'ws-alpha',
        workspacePath: samplePath('workspace/Projects/alpha'),
        workspaceLabel: 'Alpha Repo',
        blockedReason: 'Waiting for permission confirmation',
        dueAt: now + 3_600_000,
        sortOrder: 0,
        writeGate: 'locked',
        permission: 'workspace-write',
        reuseSession: true,
        tags: [{ name: 'infra' }],
        planRevision: 1,
        createdAt: now - 1000,
        updatedAt: now - 500,
        subgoals: [
          {
            id: 'sg-1',
            taskId: 't-alpha',
            title: 'Verify SQL schema',
            detail: '',
            kind: 'acceptance',
            required: true,
            status: 'done',
            sortOrder: 0,
            dependencies: [],
            addedBy: 'user',
            createdAt: now - 900,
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
        refs: [{ id: 'ref-1', taskId: 't-alpha', kind: 'file', target: 'README.md', addedBy: 'user', createdAt: now }],
        conversations: [],
        executions: [],
      },
      {
        id: 't-beta',
        title: 'Beta Literature Review',
        description: '',
        prompt: 'Summarize papers',
        phase: 'todo',
        subPhase: 'ready',
        status: 'pending',
        priority: 'normal',
        workspaceId: 'ws-beta',
        workspacePath: samplePath('workspace/research/beta'),
        workspaceLabel: 'Beta Research',
        sortOrder: 0,
        writeGate: 'unlocked',
        reuseSession: true,
        tags: [{ name: 'research' }],
        planRevision: 0,
        createdAt: now - 1000,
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
          readyForReview: false,
        },
        refs: [],
        conversations: [],
        executions: [],
      },
    ],
  }
}

describe('Organizing cards without opening details', () => {
  function renderOrganizer(archiveGroups = false) {
    const snap = buildSampleSnapshot()
    const now = snap.serverTime
    const base = snap.tasks[1]
    const make = (id: string, props: Partial<TaskRecord> = {}): TaskRecord =>
      ({ ...base, id, title: id, planReceipt: id + '-seen', ...props })
    snap.tasks = [
      make('Idea', { subPhase: 'draft', priority: 'low' }),
      make('Read'),
      make('Consider'),
      make('Seminar', { dueAt: now + 6 * 86_400_000, subPhase: 'draft' }),
      make('Someday', { userMarks: { taskId: 'Someday', laterAt: now, updatedAt: now } }),
      make('Finished', { phase: 'closed', subPhase: 'done', completedAt: now - 86_400_000 }),
      make('Old', { archivedAt: now - 1000, tags: [{ name: 'one' }] }),
      ...(archiveGroups ? [
        make('Old B', { archivedAt: now - 2000, tags: [{ name: 'two' }] }),
        make('Shared', { archivedAt: now - 3000, tags: [{ name: 'one' }, { name: 'two' }] }),
      ] : []),
    ]
    const requests: { action: string; taskIds: string[]; planReceipts: Record<string, string> }[] = []
    globalThis.localStorage?.setItem('agy-board:locale', 'en')
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/tasks/batch')) {
        const command = JSON.parse(String(init?.body))
        requests.push(command)
        snap.revision++
        const action = command.action
        const ids: string[] = command.taskIds
        snap.tasks = snap.tasks.flatMap(t => {
          if (!ids.includes(t.id)) return [t]
          if (action === 'delete') return []
          const changed = { ...t, planReceipt: t.id + '-' + action }
          if (action === 'move_later' || action === 'return_to_queue') {
            changed.userMarks = { taskId: t.id, updatedAt: now, laterAt: action === 'move_later' ? now : undefined }
          } else changed.archivedAt = action === 'archive' ? now : undefined
          return [changed]
        })
        return Response.json({ ok: true, action, affectedIds: ids, skippedIds: [],
          tasks: snap.tasks.filter(t => ids.includes(t.id)) })
      }
      if (String(input).includes('/api/snapshot')) return Response.json(snap)
      const task = snap.tasks.find(t => String(input).includes('/tasks/' + t.id))
      if (task) return Response.json({ task, events: [], comments: [], revision: snap.revision })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    render(<App initialSnapshot={structuredClone(snap)} />)
    return requests
  }

  it.each(['Focus', 'Kanban', 'List'])('keeps one editable detail beside %s and preserves drafts across the split boundary', async view => {
    let width = 810
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, 0, this.matches('.board-shell') ? width : 0, 780)
    })
    try {
      const requests = renderOrganizer()
      if (view !== 'Focus') fireEvent.click(screen.getByRole('button', { name: view }))
      const row = (id: string) => screen.getByTestId((view === 'Focus' ? 'quiet-pool-row-' : 'task-card-') + id)
      const read = row('Read')
      fireEvent.click(read)
      const detail = screen.getByTestId('task-detail-drawer')
      const workspace = detail.closest('.task-workspace')!
      const master = workspace.querySelector('.task-master')!
      const edit = detail.querySelector<HTMLTextAreaElement>('.frameless-title-input')!
      expect(workspace).toHaveAttribute('data-layout-mode', 'split')
      expect(read).toHaveAttribute('aria-current', 'true')
      expect(read).toHaveAttribute('data-on')
      expect(document.querySelector('.drawer-backdrop')).toBeNull()
      fireEvent.change(edit, { target: { value: 'Unsaved revision' } })
      fireEvent.click(row('Consider'))
      expect(detail).toHaveAttribute('data-detail-id', 'Read')
      for (width of [868, 720, 719, 380, 810]) {
        fireEvent.resize(window)
        expect(workspace).toHaveAttribute('data-layout-mode', width < 720 ? 'drill' : 'split')
        expect(master.hasAttribute('inert')).toBe(width < 720)
        expect(screen.getByTestId('task-detail-drawer')).toBe(detail)
        expect(edit).toHaveValue('Unsaved revision')
      }
      const expand = within(detail).getByRole('button', { name: /side by side/ })
      fireEvent.click(expand)
      expect(master).not.toBeVisible()
      fireEvent.click(expand)
      expect(master).toBeVisible()
      fireEvent.click(within(detail).getByText('Back to ' + view))
      fireEvent.click(within(detail).getByText('Keep editing'))
      expect(edit).toHaveValue('Unsaved revision')
      detail.focus()
      fireEvent.keyDown(detail, { key: 'Escape' })
      fireEvent.click(within(detail).getByText('Discard and return'))
      expect(workspace).toHaveAttribute('data-layout-mode', 'single')
      expect(screen.queryByTestId('task-detail-drawer')).toBeNull()
      expect(row('Read')).toBe(read)
      expect(requests).toEqual([])
    } finally {
      rect.mockRestore()
    }
  })

  it('protects the open draft when switching collections or entering the demo', () => {
    const requests = renderOrganizer()
    fireEvent.click(screen.getByTestId('quiet-pool-row-Read'))
    const title = screen.getByTestId('task-detail-drawer').querySelector<HTMLTextAreaElement>('.frameless-title-input')!
    fireEvent.change(title, { target: { value: 'Not ready to leave' } })
    fireEvent.click(screen.getByRole('button', { name: 'Kanban' }))
    fireEvent.click(screen.getByRole('button', { name: 'Archive box' }))
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings/i }))
    fireEvent.click(screen.getByTestId('demo-sandbox-toggle'))
    expect(screen.queryByTestId('demo-sandbox-banner')).toBeNull()
    expect(screen.getByTestId('focus-view')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Not ready to leave')).toBe(title)
    expect(requests).toEqual([])
  })

  it.each(['Focus', 'Kanban', 'List'])('uses one control slot for complete or select in %s and counts folded matches', view => {
    renderOrganizer()
    if (view !== 'Focus') fireEvent.click(screen.getByRole('button', { name: view }))
    const row = screen.getByTestId(view === 'Focus' ? 'quiet-pool-row-Read' : 'task-card-Read')
    const mark = row.querySelector<HTMLElement>('.task-mark')!
    const title = row.querySelector('.task-heading')
    expect(within(mark).getByRole('button', { name: 'Mark complete' })).toBeEnabled()
    expect(within(mark).queryByRole('checkbox')).toBeNull()
    fireEvent.click(row, { ctrlKey: true })
    expect(within(mark).getByRole('checkbox', { name: 'Select Read' })).toBeChecked()
    expect(within(mark).queryByRole('button')).toBeNull()
    expect(row.querySelector('.task-heading')).toBe(title)
    const count = view === 'Focus' ? 5 : 6
    const bar = inside(view === 'List' ? 'list-batch-bar' : 'organize-bar')
    fireEvent.click(bar.getByRole('button', { name: 'Select all ' + count }))
    expect(bar.getByText(count + ' selected')).toBeVisible()
    fireEvent.keyDown(row, { key: 'Escape' })
    expect(within(mark).queryByRole('checkbox')).toBeNull()
    expect(within(mark).getByRole('button')).toBeEnabled()
    expect(screen.queryByTestId('task-detail-drawer')).toBeNull()
  })

  it.each(['Focus', 'Kanban', 'List'])('reveals search results in collapsed %s groups, then restores the previous folds', view => {
    renderOrganizer()
    if (view !== 'Focus') fireEvent.click(screen.getByRole('button', { name: view }))
    const id = view === 'Focus' ? 'quiet-pool-row-Read' : 'task-card-Read'
    const card = screen.getByTestId(id)
    const group = card.closest('.list-group, .task-group')!
    fireEvent.click(group.querySelector('.group-toggle, .list-group-title-wrap')!)
    expect(screen.queryByTestId(id)).toBeNull()
    const input = document.querySelector<HTMLInputElement>('.header-search-input')!
    fireEvent.change(input, { target: { value: 'Read' } })
    expect(screen.getByTestId(id)).toBeVisible()
    expect(screen.queryByTestId('task-card-Consider')).toBeNull()
    fireEvent.change(input, { target: { value: '' } })
    expect(screen.queryByTestId(id)).toBeNull()
  })

  it('selects filtered archives across folded groups, without dropping or double-counting a tagged task', async () => {
    const requests = renderOrganizer(true)
    fireEvent.click(screen.getByRole('button', { name: 'Archive box' }))
    expect(screen.queryByTestId('schedule-alert-banner')).toBeNull()
    const list = inside('list-view')
    fireEvent.click(list.getByRole('button', { name: 'By Tag' }))
    const group = (tag: string) => list.getByText('#' + tag).closest<HTMLElement>('.list-group')!
    const left = () => within(group('one'))
    const right = () => within(group('two'))
    fireEvent.click(left().getByRole('button', { name: 'Select group' }))
    fireEvent.click(right().getByRole('checkbox', { name: 'Select Old B' }))
    const bar = inside('list-batch-bar')
    expect(bar.getByText('3 selected')).toBeVisible()
    expect(right().getByRole('checkbox', { name: 'Select Shared' })).toBeChecked()
    fireEvent.click(left().getByRole('button', { name: 'Clear group' }))
    expect(bar.getByText('1 selected')).toBeVisible()
    expect(right().getByRole('checkbox', { name: 'Select Old B' })).toBeChecked()
    fireEvent.click(list.getByText('#two'))
    expect(right().queryByText('Old B')).toBeNull()
    expect(bar.getByText('1 selected')).toBeVisible()
    fireEvent.click(bar.getByRole('button', { name: 'Select all 3' }))
    expect(bar.getByText('3 selected')).toBeVisible()
    fireEvent.click(list.getByRole('button', { name: 'By Workspace' }))
    expect(bar.getByText('3 selected')).toBeVisible()
    fireEvent.click(bar.getByText('Delete'))
    expect(bar.getByRole('list')).toHaveTextContent('Old B')
    fireEvent.click(bar.getByText('Cancel'))
    expect(requests).toEqual([])
    fireEvent.click(bar.getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(screen.queryByTestId('list-batch-bar')).toBeNull())
    expect(requests[0].action).toBe('unarchive')
    expect(requests[0].taskIds.sort()).toEqual(['Old', 'Old B', 'Shared'])
    expect(requests[0].planReceipts).toEqual({ Old: 'Old-seen', 'Old B': 'Old B-seen', Shared: 'Shared-seen' })
  })

  it('limits archive Select all to current search results including folded groups', async () => {
    const requests = renderOrganizer(true)
    fireEvent.click(screen.getByRole('button', { name: 'Archive box' }))
    const search = document.querySelector<HTMLInputElement>('.header-search-input')!
    fireEvent.change(search, { target: { value: 'Old' } })
    const list = inside('list-view')
    fireEvent.click(list.getByRole('button', { name: 'By Tag' }))
    fireEvent.click(list.getByText('#two'))
    fireEvent.click(await list.findByRole('button', { name: 'Select all 2' }))
    const bar = inside('list-batch-bar')
    expect(bar.getByText('2 selected')).toBeVisible()
    fireEvent.click(bar.getByText('Clear'))
    expect(bar.getByText('0 selected')).toBeVisible()
    const all = bar.getByRole('button', { name: 'Select all 2' })
    all.focus()
    fireEvent.keyDown(all, { key: 'a', ctrlKey: true })
    expect(bar.getByText('2 selected')).toBeVisible()
    fireEvent.click(bar.getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0].taskIds.sort()).toEqual(['Old', 'Old B'])
  })

  it.each(['Focus', 'List', 'Kanban'])('reviews eligible names before moving a mixed %s selection to Later', async view => {
    const requests = renderOrganizer()
    if (view !== 'Focus') fireEvent.click(screen.getByRole('button', { name: view }))
    const row = (id: string) => screen.getByTestId((view === 'Focus' ? 'quiet-pool-row-' : 'task-card-') + id)
    for (const id of ['Read', 'Seminar']) {
      row(id).focus()
      fireEvent.keyDown(row(id), { key: 'x' })
    }
    const bar = inside(view === 'List' ? 'list-batch-bar' : 'organize-bar')
    expect(bar.getByText('2 selected')).toBeVisible()
    const move = () => bar.getByRole('button', { name: /Move to Later.*1\/2/ })
    fireEvent.keyDown(row('Seminar'), { key: 'l' })
    expect(requests).toEqual([])
    fireEvent.click(move())
    expect(bar.getByRole('list')).toHaveTextContent('Read')
    expect(bar.getByRole('list')).not.toHaveTextContent('Seminar')
    fireEvent.click(row('Consider'))
    expect(bar.queryByRole('list')).toBeNull()
    expect(requests).toEqual([])
    fireEvent.click(row('Consider'))
    fireEvent.click(move())
    fireEvent.click(bar.getByRole('button', { name: 'Move to Later' }))
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]).toEqual({ action: 'move_later', taskIds: ['Read'], planReceipts: { Read: 'Read-seen' } })
  })

  it('keeps the ellipsis complementary to the visible controls and supports right click', () => {
    renderOrganizer()
    fireEvent.click(inside('pool-later').getByRole('button', { name: /Later/ }))
    const later = screen.getByTestId('quiet-pool-row-Someday')
    fireEvent.click(later.querySelector('.card-more')!)
    const menu = within(screen.getByRole('menu'))
    expect(menu.queryByText('Move back')).toBeNull()
    expect(menu.queryByText('Archive')).toBeNull()
    expect(menu.getByText('Priority')).toBeVisible()
    fireEvent.pointerDown(document.body)
    fireEvent.contextMenu(later)
    const context = within(screen.getByRole('menu'))
    expect(context.getByText('Move back')).toBeVisible()
    expect(context.getByText('Archive')).toBeVisible()
  })

  it('gives each pool a named heading and keeps its count visible when independently collapsed', () => {
    const requests = renderOrganizer()
    const pools = within(screen.getByTestId('quiet-pool-box'))
    const header = (name: string) => {
      const section = within(pools.getByRole('region', { name }))
      const heading = section.getByRole('heading', { level: 2 })
      return within(heading).getByRole('button')
    }
    const queue = header('Unscheduled')
    const dated = header('Scheduled & snoozed')
    const later = header('Later')
    fireEvent.click(queue)
    expect(queue).toHaveAttribute('aria-expanded', 'false')
    expect(queue).toHaveTextContent('3')
    expect(pools.queryByText('Idea')).toBeNull()
    expect(dated).toHaveAttribute('aria-expanded', 'true')
    expect(pools.getByText('Seminar')).toBeVisible()
    expect(later).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(later)
    fireEvent.click(dated)
    expect(pools.getByText('Someday')).toBeVisible()
    expect(pools.queryByText('Seminar')).toBeNull()
    expect(dated).toHaveTextContent('1')
    expect(queue).toHaveAttribute('aria-expanded', 'false')
    expect(requests).toEqual([])
  })

  it('distinguishes a real date from an undecided draft and from an explicit Later choice', async () => {
    const requests = renderOrganizer()
    const queue = within(screen.getByTestId('pool-queue'))
    const later = within(screen.getByTestId('pool-later'))
    expect(inside('pool-dated').getByText('Seminar')).toBeVisible()
    expect(queue.queryByText('Seminar')).toBeNull()
    expect(later.queryByText('Someday')).toBeNull()
    fireEvent.click(later.getByRole('button', { name: /Later/ }))
    expect(later.getByText('Someday')).toBeVisible()
    fireEvent.contextMenu(queue.getByText('Idea'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Later' }))
    expect(await later.findByText('Idea')).toBeVisible()
    expect(screen.queryByTestId('quiet-approve-draft-Idea')).toBeNull()
    fireEvent.click(inside('quiet-pool-row-Idea').getByText('Return'))
    expect(await queue.findByText('Idea')).toBeVisible()
    expect(screen.getByTestId('quiet-approve-draft-Idea')).toBeEnabled()
    expect(requests.map(r => r.action)).toEqual(['move_later', 'return_to_queue'])
    expect(screen.queryByTestId('task-detail-drawer')).toBeNull()
  })

  function inside(id: string) { return within(screen.getByTestId(id)) }

  it('archives a focused card, undoes from the board and restores from the archive box with keys', async () => {
    const requests = renderOrganizer()
    const row = screen.getByTestId('quiet-pool-row-Read')
    row.focus()
    fireEvent.keyDown(row, { key: 'e' })
    await screen.findByTestId('toast-undo-btn')
    expect(screen.queryByTestId('quiet-pool-row-Read')).toBeNull()
    expect(document.activeElement).toHaveClass('board-shell')
    fireEvent.keyDown(document.activeElement!, { key: 'z' })
    const restored = await screen.findByTestId('quiet-pool-row-Read')
    restored.focus()
    fireEvent.keyDown(restored, { key: 'b' })
    expect(document.activeElement).toHaveClass('archive-box-trigger')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(screen.getByTestId('task-card-Old')).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'e' })
    await waitFor(() => expect(screen.queryByTestId('task-card-Old')).toBeNull())
    fireEvent.keyDown(document.activeElement!, { key: 'b' })
    expect(inside('focus-view').getByText('Old')).toBeVisible()
    expect(requests).toEqual([
      { action: 'archive', taskIds: ['Read'], planReceipts: { Read: 'Read-seen' } },
      { action: 'unarchive', taskIds: ['Read'], planReceipts: { Read: 'Read-archive' } },
      { action: 'unarchive', taskIds: ['Old'], planReceipts: { Old: 'Old-seen' } },
    ])
  })

  it.each(['Focus', 'Kanban', 'List'])('uses the %s selection and never the adjacent focused card for batch keys', async view => {
    const requests = renderOrganizer()
    if (view !== 'Focus') fireEvent.click(screen.getByRole('button', { name: view }))
    const row = (id: string) => screen.getByTestId((view === 'Focus' ? 'quiet-pool-row-' : 'task-card-') + id)
    for (const id of ['Read', 'Consider']) {
      row(id).focus()
      fireEvent.keyDown(row(id), { key: 'x' })
    }
    const bar = inside(view === 'List' ? 'list-batch-bar' : 'organize-bar')
    expect(bar.getByText('2 selected')).toBeVisible()
    row('Idea').focus()
    fireEvent.keyDown(row('Idea'), { key: 'b' })
    expect(screen.getByRole('button', { name: 'Archive box' })).toHaveAttribute('aria-pressed', 'false')
    fireEvent.keyDown(row('Idea'), { key: 'e' })
    await screen.findByTestId('toast-undo-btn')
    expect(requests).toEqual([{
      action: 'archive', taskIds: ['Read', 'Consider'], planReceipts: { Read: 'Read-seen', Consider: 'Consider-seen' },
    }])
    expect(row('Idea')).toBeVisible()
    fireEvent.keyDown(document.activeElement!, { key: 'z' })
    await waitFor(() => expect(row('Read')).toBeVisible())
    expect(row('Consider')).toBeVisible()
  })

  it('moves between Later and the queue, never approves the draft and never deletes by key', async () => {
    const requests = renderOrganizer()
    fireEvent.click(inside('pool-later').getByRole('button', { name: /Later/ }))
    for (const pool of ['pool-later', 'pool-queue']) {
      const row = screen.getByTestId('quiet-pool-row-Idea')
      row.focus()
      for (const key of ['Delete', 'Backspace']) fireEvent.keyDown(row, { key })
      fireEvent.keyDown(row, { key: 'l' })
      expect(await inside(pool).findByText('Idea')).toBeVisible()
    }
    expect(screen.getByTestId('quiet-approve-draft-Idea')).toBeEnabled()
    expect(requests.map(r => r.action)).toEqual(['move_later', 'return_to_queue'])
  })

  it('leaves background boards, text, IME, drag handles, shortcuts with modifiers and menus alone', () => {
    const requests = renderOrganizer()
    const row = screen.getByTestId('quiet-pool-row-Read')
    const unrelated = document.createElement('button')
    document.body.appendChild(unrelated)
    const keys = (el: EventTarget, extra = {}) => {
      for (const key of ['e', 'l', 'x', 'b', 'a', 'f', 's', 'd', 'z']) {
        expect(fireEvent.keyDown(el as HTMLElement, { key, ...extra })).toBe(true)
      }
    }
    try {
      unrelated.focus()
      keys(unrelated)
      keys(window)
      keys(row)
      const search = document.querySelector<HTMLInputElement>('.header-search-input')!
      search.focus()
      keys(search)
      keys(row)
      row.focus()
      const blurred = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
      try { keys(row) } finally { blurred.mockRestore() }
      row.classList.add('is-dragging')
      keys(row)
      row.classList.remove('is-dragging')
      for (const extra of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true },
        { isComposing: true }, { repeat: true }, { keyCode: 229 }]) keys(row, extra)
      fireEvent.contextMenu(row)
      keys(document.activeElement!)
      expect(screen.getByRole('menu')).toBeVisible()
      expect(screen.queryByTestId('organize-bar')).toBeNull()
      expect(requests).toEqual([])
    } finally { unrelated.remove() }
  })

  it('blocks shortcuts behind portaled dialogs and keeps a listbox from taking keys outside it', () => {
    const requests = renderOrganizer()
    fireEvent.click(screen.getByTestId('board-theme-btn'))
    const theme = screen.getByTestId('theme-studio-popover')
    expect(theme.closest('.board-shell')).toBeNull()
    const row = screen.getByTestId('quiet-pool-row-Read')
    row.focus()
    for (const key of ['e', 'l', 'x', 'b']) fireEvent.keyDown(row, { key })
    expect(row).toHaveFocus()
    expect(screen.queryByTestId('organize-bar')).toBeNull()
    expect(requests).toEqual([])
    fireEvent.keyDown(row, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const sort = screen.getByLabelText('Sort by')
    sort.focus()
    fireEvent.click(sort)
    const original = sort.getAttribute('data-value')
    fireEvent.keyDown(sort, { key: 'ArrowDown' })
    const search = document.querySelector<HTMLInputElement>('.header-search-input')!
    search.focus()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(search).toHaveFocus()
    expect(sort).toHaveAttribute('data-value', original)
    const listRow = screen.getByTestId('task-card-Read')
    listRow.focus()
    fireEvent.keyDown(listRow, { key: 'e' })
    expect(requests).toEqual([])
    sort.focus()
    fireEvent.keyDown(sort, { key: 'Enter' })
    expect(sort.getAttribute('data-value')).not.toBe(original)
  })

  it('does not let organize shortcuts bypass or replace a pending delete confirmation', () => {
    const requests = renderOrganizer()
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const row = screen.getByTestId('task-card-Read')
    row.focus()
    fireEvent.keyDown(row, { key: 'x' })
    const bar = inside('list-batch-bar')
    fireEvent.click(bar.getByText('Delete'))
    for (const key of ['e', 'l', 'x', 'b', 'Delete']) fireEvent.keyDown(row, { key })
    expect(bar.getByText('Confirm Delete')).toBeVisible()
    expect(requests).toEqual([])
  })

  it('undoes only newly archived cards and restores archived items in a temporary list', async () => {
    const requests = renderOrganizer()
    fireEvent.click(inside('quiet-pool-row-Read').getByRole('button', { name: 'Archive' }))
    fireEvent.click(await screen.findByTestId('toast-undo-btn'))
    expect(await screen.findByText('Read')).toBeVisible()
    expect(requests).toEqual([
      { action: 'archive', taskIds: ['Read'], planReceipts: { Read: 'Read-seen' } },
      { action: 'unarchive', taskIds: ['Read'], planReceipts: { Read: 'Read-archive' } },
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Archive box' }))
    expect(inside('list-view').getByText('1 archived')).toBeVisible()
    expect(inside('list-view').queryByText('Read')).toBeNull()
    fireEvent.click(inside('task-card-Old').getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(screen.queryByTestId('task-card-Old')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Archive box' }))
    expect(inside('focus-view').getByText('Old')).toBeVisible()
    expect(requests.at(-1)).toEqual({ action: 'unarchive', taskIds: ['Old'], planReceipts: { Old: 'Old-seen' } })
  })

  it('uses only visible rows for Shift selection and cancels delete confirmation when the selection changes', async () => {
    const requests = renderOrganizer()
    const queue = screen.getByTestId('pool-queue')
    const rows = [...queue.querySelectorAll<HTMLElement>('[data-organize-id]')]
    expect(rows).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: 'Select tasks' }))
    fireEvent.click(rows[0])
    fireEvent.click(rows[2], { shiftKey: true })
    const bar = inside('organize-bar')
    expect(bar.getByText('3 selected')).toBeVisible()
    fireEvent.click(bar.getByText('Delete'))
    expect(bar.getByText('Confirm Delete')).toBeVisible()
    fireEvent.click(rows[1])
    expect(bar.queryByText('Confirm Delete')).toBeNull()
    expect(requests).toEqual([])
    fireEvent.click(screen.getByText('Seminar'))
    fireEvent.click(within(queue).getByRole('button', { name: /Unscheduled/ }))
    expect(bar.getByText('3 selected')).toBeVisible()
    const group = within(queue).getByRole('button', { name: 'Select group' })
    expect(group).toHaveAttribute('aria-pressed', 'mixed')
    fireEvent.click(group)
    expect(bar.getByText('4 selected')).toBeVisible()
    fireEvent.click(within(queue).getByRole('button', { name: 'Clear group' }))
    expect(bar.getByText('1 selected')).toBeVisible()
    fireEvent.click(bar.getByText('Archive'))
    await screen.findByTestId('toast-undo-btn')
    expect(requests[0].taskIds).toEqual(['Seminar'])
    expect(screen.queryByTestId('task-detail-drawer')).toBeNull()
  })

  it('requires an explicit second click to delete from Kanban, and Escape backs out safely', async () => {
    const requests = renderOrganizer()
    fireEvent.click(screen.getByRole('button', { name: 'Kanban' }))
    const row = screen.getByTestId('task-card-Read')
    fireEvent.click(within(row).getByRole('button', { name: 'More actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete/ }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(requests).toEqual([])
    fireEvent.contextMenu(row)
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Confirm Delete' }))
    await waitFor(() => expect(screen.queryByTestId('task-card-Read')).toBeNull())
    expect(requests).toEqual([{ action: 'delete', taskIds: ['Read'], planReceipts: { Read: 'Read-seen' } }])
  })
})

describe('React UI views, DDL timeline, Filter Popover, and progressive disclosure detail', () => {
  it.each(['human_turn', 'needs_input', 'blocked', 'reminder_due'] as const)(
    'keeps a %s handoff separate from approval and completion', subPhase => {
      const snapshot = buildSampleSnapshot()
      const task: TaskRecord = { ...snapshot.tasks[1], phase: 'needs_you', subPhase }
      render(<TaskCard task={task} locale="en" now={snapshot.serverTime} sessionDefaultPermission="read-only"
        onOpen={vi.fn()} onToggleManualComplete={vi.fn()} onApproveAndClose={vi.fn()} />)
      expect(screen.queryByRole('button', { name: /Approve|Mark complete/i })).toBeNull()
      expect(screen.getByTestId('task-card-' + task.id).querySelector('.task-state')).toHaveTextContent(/\S+/)
    },
  )

  it('defaults to Focus view with left DDL timeline sorted earliest-first, persists view choice, and filters via Popover & search', () => {
    const snap = buildSampleSnapshot()
    const baseTodo = snap.tasks[1]
    const now = snap.serverTime
    snap.tasks.push(
      {
        ...baseTodo,
        id: 't-overdue',
        title: 'Urgent Overdue Todo',
        dueAt: now - 3_600_000,
        priority: 'normal',
      },
      {
        ...baseTodo,
        id: 't-later',
        title: 'Later Next Week Todo',
        dueAt: now + 5 * 86_400_000,
        priority: 'urgent',
      },
      {
        ...baseTodo,
        id: 't-pinned-undated',
        title: 'Pinned Undated Todo',
        userMarks: { taskId: 't-pinned-undated', pinnedAt: now - 100, updatedAt: now - 100 },
      },
    )

    const { unmount } = render(<App initialSnapshot={snap} />)

    // Default first-visit view MUST be Focus view with left DDL timeline ticks
    const focus = screen.getByTestId('focus-view')
    expect(focus).toBeInTheDocument()
    const tickOverdue = within(focus).getByTestId('ddl-tick-t-overdue')
    const tickLater = within(focus).getByTestId('ddl-tick-t-later')
    const tickUndated = within(focus).getByTestId('ddl-tick-t-pinned-undated')
    expect(tickOverdue).toHaveTextContent(/Overdue|已逾期/)

    // Explicit choices come first. Deadlines remain ordered within the separate automatic group.
    expect(tickOverdue.compareDocumentPosition(tickLater) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(tickUndated.closest('[data-testid="focus-today-list"]')).not.toBeNull()
    expect(tickOverdue.closest('[data-testid="focus-attention-list"]')).not.toBeNull()
    expect(tickUndated.compareDocumentPosition(tickOverdue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // Unpinned undated normal todo (t-beta) lives in Bottom Quiet Pool Drawer, NOT Today's Focus
    const poolBox = within(focus).getByTestId('quiet-pool-box')
    expect(within(focus).queryByTestId('ddl-tick-t-beta')).not.toBeInTheDocument()
    fireEvent.click(poolBox.querySelector('button')!)
    expect(within(poolBox).getByText('Beta Literature Review')).toBeInTheDocument()

    // Open Filter & Settings Popover -> Workspace PopoverMenu filter
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i }))
    const popover = screen.getByTestId('filter-popover')
    const wsSelect = within(popover).getByLabelText(/Workspace|工作区/i)
    fireEvent.click(wsSelect)
    fireEvent.click(within(screen.getByRole('listbox', { name: /Workspace|工作区/i })).getByRole('option', { name: /Alpha/i }))
    expect(screen.getByText('Alpha Permission Card')).toBeInTheDocument()
    expect(screen.queryByText('Beta Literature Review')).not.toBeInTheDocument()

    // Clear filter and switch to Kanban -> List -> persists view across remount
    fireEvent.click(wsSelect)
    fireEvent.click(within(screen.getByRole('listbox', { name: /Workspace|工作区/i })).getByRole('option', { name: /All Workspaces|全部工作区/i }))
    fireEvent.click(within(popover).getByRole('button', { name: /Close|关闭/i }))
    fireEvent.click(screen.getByRole('button', { name: /Kanban|看板/i }))
    expect(screen.getByTestId('kanban-view')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /List|列表/i }))
    expect(screen.getByTestId('list-view')).toBeInTheDocument()

    // Search filters out non-matching task
    const searchInput = screen.getByPlaceholderText(/Search todos|搜索待办/i)
    fireEvent.change(searchInput, { target: { value: 'Literature' } })
    expect(screen.queryByText('Alpha Permission Card')).not.toBeInTheDocument()
    expect(screen.getByText('Beta Literature Review')).toBeInTheDocument()

    unmount()
    render(<App initialSnapshot={snap} />)
    expect(screen.getByTestId('list-view')).toBeInTheDocument()
  })

  it('supports ignore & restore in FocusView, restrained zero-button normal cards, InboxCard actions, and never renders raw phase/subPhase strings', async () => {
    const snap = buildSampleSnapshot()
    snap.tasks.push({
      ...snap.tasks[1],
      id: 't-active',
      title: 'Running Task',
      phase: 'active',
      subPhase: 'running',
      status: 'in_progress',
      userMarks: { taskId: 't-active', ignoredAt: Date.now() - 1000, updatedAt: Date.now() - 1000 },
    })
    snap.tasks[1] = {
      ...snap.tasks[1],
      phase: 'needs_you',
      subPhase: 'review',
      status: 'in_progress',
      conversations: [{ taskId: 't-beta', conversationId: 'conv-r1', role: 'primary', linkedAt: Date.now() }],
    }

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/tasks/marks')) {
        snap.tasks[2].userMarks = undefined
        return new Response(JSON.stringify({ ok: true, task: snap.tasks[2] }), { status: 200 })
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    render(<App initialSnapshot={snap} />)

    // Never expose raw English enums in rendered UI
    expect(document.body.textContent).not.toMatch(/needs_you\/permission_pending|needs_you\/review|active\/running/)

    // Ignored box in FocusView shows ignored count & restore button
    const ignoredBox = screen.getByTestId('ignored-box')
    expect(ignoredBox).toHaveTextContent(/1/)
    fireEvent.click(within(ignoredBox).getByRole('button', { name: /Ignored|已忽略/i }))
    expect(within(ignoredBox).getByText('Running Task')).toBeInTheDocument()
    fireEvent.click(within(ignoredBox).getByRole('button', { name: /Restore|寻回/i }))
    await waitFor(() => expect(screen.queryByTestId('ignored-box')).not.toBeInTheDocument())
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/tasks/marks'))).toBe(true)

    // Switch to Kanban and check Restrained Card Contract + full-card semantic tint grammar
    fireEvent.click(screen.getByRole('button', { name: /Kanban|看板/i }))
    const activeCard = screen.getByTestId('task-card-t-active')
    expect(activeCard).toHaveClass('tint-active')
    expect(within(activeCard).queryByRole('button', { name: /Open Session|Split|Rework|Resume|Start Session|打开会话|分屏|返工|继续/i })).not.toBeInTheDocument()

    // InboxCard on t-beta exposes ONLY Open Session + Split + Approve and uses green tint-ok
    const betaCard = screen.getByTestId('task-card-t-beta')
    expect(betaCard).toHaveClass('tint-ok')
    expect(within(betaCard).getByRole('button', { name: /Open Session|打开会话/i })).toBeInTheDocument()
    expect(within(betaCard).getByRole('button', { name: /Approve|验收通过/i })).toBeInTheDocument()
    expect(within(betaCard).queryByRole('button', { name: /Rework|返工/i })).not.toBeInTheDocument()

    // Permission-blocked InboxCard on t-alpha shows Confirm Elevated Permission and uses amber tint-warn
    const alphaCard = screen.getByTestId('task-card-t-alpha')
    expect(alphaCard).toHaveClass('tint-warn')
    expect(within(alphaCard).getByRole('button', { name: /Confirm Elevated Permission|确认提权/i })).toBeInTheDocument()
    expect(within(alphaCard).queryByRole('button', { name: /Approve|验收通过/i })).not.toBeInTheDocument()
  })

  it('KanbanView rejects manual drops onto On Hold (disabled col:on_hold and card-target fallback) and buckets Closed tasks by Today / Yesterday / Last 7 Days / Older', async () => {
    const now = new Date(2026, 6, 15, 14, 0, 0).getTime()
    const yesterday = new Date(2026, 6, 14, 15, 0, 0).getTime()
    const threeDaysAgo = new Date(2026, 6, 12, 12, 0, 0).getTime()
    const older = new Date(2026, 5, 10, 12, 0, 0).getTime()

    const mkTask = (overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord => ({
      description: '',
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
    })

    const tasks: TaskRecord[] = [
      mkTask({ id: 't-needs', title: 'Needs Task', phase: 'needs_you', subPhase: 'review', status: 'in_progress' }),
      mkTask({ id: 't-hold', title: 'Paused System Task', phase: 'on_hold', subPhase: 'paused', status: 'in_progress' }),
      mkTask({ id: 't-todo', title: 'Todo Drag Source', phase: 'todo', subPhase: 'ready', status: 'pending' }),
      mkTask({ id: 't-c-today', title: 'Closed Today', phase: 'closed', subPhase: 'done', status: 'done', completedAt: now - 1000 }),
      mkTask({ id: 't-c-yest', title: 'Closed Yesterday', phase: 'closed', subPhase: 'done', status: 'done', completedAt: yesterday }),
      mkTask({ id: 't-c-7d', title: 'Closed 3 Days Ago', phase: 'closed', subPhase: 'done', status: 'done', completedAt: threeDaysAgo }),
      mkTask({ id: 't-c-old', title: 'Closed Older', phase: 'closed', subPhase: 'done', status: 'done', completedAt: older }),
    ]

    const onMovePhase = vi.fn()
    const onSwitchToList = vi.fn()
    const { rerender } = render(
      <KanbanView
        tasks={tasks}
        locale="en"
        layoutTier="wide"
        sessionDefaultPermission="read-only"
        now={now}
        onOpenTask={() => {}}
        onFilterWorkspace={() => {}}
        onJump={() => {}}
        onConfirmPermission={() => {}}
        onApproveAndClose={() => {}}
        onMovePhase={onMovePhase}
        onReorderPhase={() => {}}
        onSwitchToList={onSwitchToList}
      />,
    )

    const kanban = screen.getByTestId('kanban-view')
    const onHoldZone = kanban.querySelector('[data-dropzone="col:on_hold"]') as HTMLElement
    expect(onHoldZone).toHaveClass('is-drop-disabled')
    expect(screen.getByTestId('task-card-t-hold')).toHaveClass('tint-danger')
    expect(kanban.querySelectorAll('[role="button"] [role="button"]')).toHaveLength(0)

    const makeDomRect = (top: number, left = 300): DOMRect => ({
      top,
      bottom: top + 60,
      left,
      right: left + 240,
      width: 240,
      height: 60,
      x: left,
      y: top,
      toJSON: () => ({}),
    })
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const dropzone = this.getAttribute('data-dropzone')
      if (dropzone === 'col:needs_you') return makeDomRect(0, 300)
      if (dropzone === 'col:active') return makeDomRect(200, 0)
      if (dropzone === 'col:on_hold') return makeDomRect(200, 300)
      if (dropzone === 'col:todo') return makeDomRect(400, 300)
      if (dropzone === 'col:closed') return makeDomRect(600, 300)

      const childTestId = this.firstElementChild?.getAttribute('data-testid')
      const testId = this.getAttribute('data-testid') || childTestId
      if (testId === 'task-card-t-needs') return makeDomRect(0, 300)
      if (testId === 'task-card-t-hold') return makeDomRect(200, 300)
      if (testId === 'task-card-t-todo') return makeDomRect(400, 300)
      return makeDomRect(600, 300)
    })

    const pauseTick = () => new Promise((r) => setTimeout(r, 25))
    try {
      const todoSortable = screen.getByTestId('task-card-t-todo').querySelector<HTMLElement>('.task-grip')!

      // Attempt drop onto on_hold card target (t-hold): card-target fallback blocked
      await act(async () => {
        fireEvent.keyDown(todoSortable, { code: 'Space', key: ' ' })
        await pauseTick()
      })
      await act(async () => {
        fireEvent.keyDown(document, { code: 'ArrowUp', key: 'ArrowUp' })
        await pauseTick()
      })
      expect(onHoldZone).not.toHaveClass('is-over')
      await act(async () => {
        fireEvent.keyDown(document, { code: 'Space', key: ' ' })
        await pauseTick()
      })
      expect(onMovePhase).not.toHaveBeenCalled()

      // Move up twice onto needs_you (t-needs) and drop: succeeds
      await act(async () => {
        fireEvent.keyDown(todoSortable, { code: 'Space', key: ' ' })
        await pauseTick()
      })
      await act(async () => {
        fireEvent.keyDown(document, { code: 'ArrowUp', key: 'ArrowUp' })
        await pauseTick()
      })
      await act(async () => {
        fireEvent.keyDown(document, { code: 'ArrowUp', key: 'ArrowUp' })
        await pauseTick()
      })
      await act(async () => {
        fireEvent.keyDown(document, { code: 'Space', key: ' ' })
        await pauseTick()
      })
      expect(onMovePhase).toHaveBeenCalledWith('t-todo', 'needs_you', expect.anything())

      // Expand Closed tier -> verifies 7-day cap (Today/Yesterday/Last 7 Days only) + older footer link
      const completed = screen.getByRole('button', { name: /^Completed/ })
      expect(completed).toHaveAttribute('aria-expanded', 'true')
      fireEvent.click(completed)
      expect(screen.queryByText('Today (1)')).toBeNull()
      fireEvent.click(completed)
      expect(screen.getByText('Today (1)')).toBeInTheDocument()
      expect(screen.getByText('Yesterday (1)')).toBeInTheDocument()
      expect(screen.getByText('Last 7 Days (1)')).toBeInTheDocument()
      expect(screen.queryByText(/Older \(1\)/)).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: /View 1 older items/i }))
      expect(onSwitchToList).toHaveBeenCalledWith('status')

      // Empty On Hold lane skips disabled dropzone to active, and opens inline launch confirmation strip
      onMovePhase.mockClear()
      rerender(
        <KanbanView
          tasks={[tasks[2]]}
          locale="en"
          layoutTier="wide"
          sessionDefaultPermission="read-only"
          now={now}
          onOpenTask={() => {}}
          onFilterWorkspace={() => {}}
          onJump={() => {}}
          onConfirmPermission={() => {}}
          onApproveAndClose={() => {}}
          onMovePhase={onMovePhase}
          onReorderPhase={() => {}}
        />,
      )
      const todoOnlySortable = screen.getByTestId('task-card-t-todo').querySelector<HTMLElement>('.task-grip')!
      await act(async () => {
        fireEvent.keyDown(todoOnlySortable, { code: 'Space', key: ' ' })
        await pauseTick()
      })
      await act(async () => {
        fireEvent.keyDown(document, { code: 'ArrowUp', key: 'ArrowUp' })
        await pauseTick()
      })
      expect(screen.getByTestId('kanban-view').querySelector('[data-dropzone="col:on_hold"]')).not.toHaveClass('is-over')
      await act(async () => {
        fireEvent.keyDown(document, { code: 'Space', key: ' ' })
        await pauseTick()
      })
      expect(onMovePhase).not.toHaveBeenCalledWith('t-todo', 'on_hold', expect.anything())
      expect(onMovePhase).not.toHaveBeenCalled()
      const launchStrip = screen.getByTestId('kanban-launch-strip')
      fireEvent.click(within(launchStrip).getByRole('button', { name: /Move Only \(Manual\)/i }))
      expect(onMovePhase).toHaveBeenCalledWith('t-todo', 'active', undefined)
    } finally {
      rectSpy.mockRestore()
    }
  })

  it('supports List Master-Detail inline pane, By Status vs By Workspace toggle, multi-folder dropdown, subfolder preservation, and NewTaskModal quick DDL', async () => {
    const now = Date.now()
    const snap = buildSampleSnapshot()
    snap.workspaces = [
      {
        id: 'ws-multi',
        name: 'Mono Repo',
        rootPath: samplePath('mono/core'),
        folderPaths: [samplePath('mono/core'), samplePath('mono/web')],
        antigravityProjectId: 'ws-multi',
        source: 'antigravity',
        createdAt: now - 1000,
      },
      {
        id: 'ws-gamma',
        name: 'Gamma Empty',
        rootPath: samplePath('workspace/research/gamma'),
        folderPaths: [samplePath('workspace/research/gamma')],
        antigravityProjectId: 'ws-gamma',
        source: 'antigravity',
        createdAt: now - 500,
      },
    ]
    snap.activeWorkspacePaths = []
    snap.recentConversations = [
      {
        conversationId: 'conv-recent-web-1',
        title: 'Web Checkout Investigation',
        preview: 'Checked cart reducer',
        projectId: 'ws-multi',
        workspacePaths: [samplePath('mono/web')],
        status: 'CASCADE_RUN_STATUS_IDLE',
        isIdle: true,
        stepCount: 4,
        lastModifiedAt: now - 500,
      },
    ]
    const baseTask = snap.tasks[0]
    snap.tasks = [
      {
        ...baseTask,
        id: 't-core',
        title: 'Core API Task',
        phase: 'todo',
        subPhase: 'ready',
        status: 'pending',
        permission: undefined,
        workspaceId: 'ws-multi',
        workspacePath: samplePath('mono/core'),
        workspaceLabel: 'Mono Repo',
      },
      {
        ...baseTask,
        id: 't-web',
        title: 'Web Root Task',
        phase: 'todo',
        subPhase: 'ready',
        status: 'pending',
        permission: undefined,
        workspaceId: 'ws-multi',
        workspacePath: samplePath('mono/web'),
        workspaceLabel: 'web',
      },
      {
        ...baseTask,
        id: 't-web-sub',
        title: 'Web Portal Subfolder Task',
        phase: 'todo',
        subPhase: 'ready',
        status: 'pending',
        permission: undefined,
        workspaceId: 'ws-multi',
        workspacePath: samplePath('mono/web/apps/portal'),
        workspaceLabel: 'portal',
      },
    ]

    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/tasks/get')) {
        return new Response(JSON.stringify({ task: snap.tasks[0], events: [] }), { status: 200 })
      }
      if (url.includes('/api/tasks/create')) {
        return new Response(JSON.stringify({ ok: true, task: { ...snap.tasks[1], id: 't-created-conv' } }), { status: 200 })
      }
      if (url.includes('/api/tasks/conversation/link')) {
        return new Response(JSON.stringify({ ok: true, task: snap.tasks[1] }), { status: 200 })
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    render(<App initialSnapshot={snap} />)

    // Multi-folder PopoverMenu inside Filter Popover lists ws-multi + both folderPaths
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i }))
    const popover = screen.getByTestId('filter-popover')
    const wsSelect = within(popover).getByLabelText(/Workspace/i)
    fireEvent.click(wsSelect)
    const wsListbox = screen.getByRole('listbox', { name: /Workspace/i })
    const optionValues = [...wsListbox.querySelectorAll('[role="option"]')].map((o) => o.getAttribute('data-value'))
    expect(optionValues).toContain('ws-multi')
    expect(optionValues).toContain('path:' + samplePath('mono/core'))
    expect(optionValues).toContain('path:' + samplePath('mono/web'))

    fireEvent.click(wsListbox.querySelectorAll('[role="option"]')[optionValues.indexOf('path:' + samplePath('mono/web'))]!)
    fireEvent.click(within(popover).getByRole('button', { name: /Close|关闭/i }))
    expect(screen.queryByText('Core API Task')).not.toBeInTheDocument()
    expect(screen.getByText('Web Root Task')).toBeInTheDocument()
    expect(screen.getByText('Web Portal Subfolder Task')).toBeInTheDocument()

    // Subfolder filtering must not include tasks bound to the web root.
    const portalCard = screen.getByTestId('task-card-t-web-sub')
    const portalWsBadge = within(portalCard).getByTitle(samplePath('mono/web/apps/portal'))
    fireEvent.click(portalWsBadge)
    expect(screen.queryByText('Web Root Task')).not.toBeInTheDocument()
    expect(screen.getByText('Web Portal Subfolder Task')).toBeInTheDocument()

    // NewTaskModal opened while filtered to subfolder preserves exact subfolder path even with More Options collapsed
    fireEvent.click(screen.getByRole('button', { name: /New Todo|新建待办/i }))
    const modal = screen.getByTestId('new-task-modal')
    expect(within(modal).getByDisplayValue(samplePath('mono/web/apps/portal'))).toBeInTheDocument()
    fireEvent.click(within(modal).getByRole('button', { name: /Close|关闭/i }))

    // Clear filter and switch to List Master-Detail view
    fireEvent.click(screen.getByRole('button', { name: /Clear filter|清除筛选/i }))
    fireEvent.click(screen.getByRole('button', { name: /List|列表/i }))
    const listView = screen.getByTestId('list-view')
    expect(within(listView).getByText(/Select a todo to view details/i)).toBeInTheDocument()
    expect(within(listView).queryByText(/Web Checkout Investigation/)).not.toBeInTheDocument()

    // Select a task -> renders inline TaskDetailView inside ListView (single instance, no overlay duplicate)
    fireEvent.click(within(listView).getByTestId('task-card-t-core'))
    expect(screen.getAllByTestId('task-detail-drawer')).toHaveLength(1)

    // Switching from List back to Focus clears inline selection so no overlay drawer pops up unexpectedly
    fireEvent.click(screen.getByRole('button', { name: /^(Focus|焦点)$/i }))
    expect(screen.queryByTestId('task-detail-drawer')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /List|列表/i }))
    const listViewReopened = screen.getByTestId('list-view')

    // Switch to By Workspace grouping -> discovers empty Gamma Empty workspace without flat-listed conversations
    fireEvent.click(within(listViewReopened).getByRole('button', { name: /By Workspace|按工作区分组/i }))
    fireEvent.click(within(listViewReopened).getByRole('button', { name: /Other Discovered Workspaces|其他已发现工作区/i }))
    expect(within(listViewReopened).getByText('Gamma Empty')).toBeInTheDocument()

    // Open NewTaskModal, fill quick DDL + Title + Subgoals + More Options -> Link recent session
    fireEvent.click(screen.getAllByRole('button', { name: /New Todo|新建待办/i })[0])
    const convModal = screen.getByTestId('new-task-modal')
    fireEvent.click(within(convModal).getByLabelText(/Due At|截止时间/i))
    const dueDialog = screen.getByRole('dialog', { name: /Due At|截止时间/i })
    fireEvent.click(within(dueDialog).getByRole('button', { name: /Tomorrow 09:00|Tmrw 09:00|明早 09:00/i }))
    fireEvent.click(within(dueDialog).getByRole('button', { name: /Done|确定/ }))
    fireEvent.change(within(convModal).getByPlaceholderText(/One subgoal/i), {
      target: { value: 'Step A\nStep B' },
    })
    const moreDetails = within(convModal).getByTestId('new-task-more-options')
    fireEvent.click(moreDetails.querySelector('summary')!)
    const convSelect = within(convModal).getByLabelText(/Link existing session|关联已有会话/i)
    fireEvent.click(convSelect)
    const convListbox = screen.getByRole('listbox', { name: /Link existing session|关联已有会话/i })
    fireEvent.click(convListbox.querySelector('[role="option"][data-value="conv-recent-web-1"]')!)
    expect(within(convModal).getByDisplayValue('Web Checkout Investigation')).toBeInTheDocument()
    expect(within(convModal).getByDisplayValue(samplePath('mono/web'))).toBeInTheDocument()

    fireEvent.click(within(convModal).getByRole('button', { name: /^Save$|^保存$/i }))
    await waitFor(() => {
      const createCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/tasks/create'))
      const linkCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/tasks/conversation/link'))
      expect(createCall).toBeTruthy()
      expect(linkCall).toBeTruthy()
      const createBody = JSON.parse(String(createCall![1]?.body))
      expect(createBody.workspacePath).toBe(samplePath('mono/web'))
      expect(typeof createBody.dueAt).toBe('number')
      expect(createBody.subgoals).toEqual([
        { title: 'Step A', required: true },
        { title: 'Step B', required: true },
      ])
      const linkBody = JSON.parse(String(linkCall![1]?.body))
      expect(linkBody.conversationId).toBe('conv-recent-web-1')
    })
  })

  it('enforces !needsPerm guards, Split ↗ ({ split: right }), Auto-open Popover toggle, and inline Rework in TaskDetailView', async () => {
    const snap = buildSampleSnapshot()
    snap.tasks[0].conversations = [
      { taskId: 't-alpha', conversationId: 'conv-perm-blocked', role: 'primary', linkedAt: Date.now(), isIdle: true },
    ]
    snap.tasks[1] = {
      ...snap.tasks[1],
      phase: 'needs_you',
      subPhase: 'review',
      status: 'in_progress',
      conversations: [
        { taskId: 't-beta', conversationId: 'conv-ready-1', role: 'primary', linkedAt: Date.now(), isIdle: true },
      ],
    }

    const toggleConversation = vi.fn()
    Object.defineProperty(window, 'parent', { value: { fakeParent: true }, configurable: true })
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/tasks/dispatch')) {
        return new Response(
          JSON.stringify({ ok: true, action: 'new', executionId: 'ex-1', conversationId: 'conv-auto-jump-9', task: snap.tasks[1] }),
          { status: 200 },
        )
      }
      if (url.includes('/api/tasks/get')) {
        const isBeta = url.includes('t-beta')
        return new Response(JSON.stringify({ task: isBeta ? snap.tasks[1] : snap.tasks[0], events: [] }), { status: 200 })
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    window.sidecar = {
      fetch: fetchMock as unknown as typeof fetch,
      getWorkspaceUris: async () => [],
      onWorkspaceChange: () => () => {},
      ui: { toggleConversation },
    }

    render(<App initialSnapshot={snap} />)

    // Enforces single primary Confirm Permission CTA on permission_pending task, then returns via Back button
    fireEvent.click(screen.getByTestId('task-card-t-alpha'))
    const drawer = screen.getByTestId('task-detail-drawer')
    expect(within(drawer).getByTestId('detail-primary-cta')).toHaveTextContent(/Confirm Permission|确认提权/i)
    fireEvent.click(within(drawer).getByRole('tab', { name: /Agent/i }))
    expect(within(drawer).getByTestId('detail-primary-cta')).toHaveTextContent(/Confirm Permission|确认提权/i)
    fireEvent.click(within(drawer).getByRole('button', { name: /Back|返回/i }))

    // Switch to Kanban to test InboxCard Split ↗ button directly
    fireEvent.click(screen.getByRole('button', { name: /Kanban|看板/i }))
    const betaCard = screen.getByTestId('task-card-t-beta')
    fireEvent.click(within(betaCard).getByTitle(/Split ↗/i))
    expect(toggleConversation).toHaveBeenCalledWith('conv-ready-1', { split: 'right' })

    // Turn Auto-open session OFF via Filter Popover, open t-beta detail, send inline Rework (should NOT auto-jump)
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i }))
    const popover = screen.getByTestId('filter-popover')
    const autoOpenBtn = within(popover).getByRole('button', { name: /Auto-open session/i })
    if (autoOpenBtn.className.includes('is-active')) {
      fireEvent.click(autoOpenBtn)
    }
    fireEvent.click(within(popover).getByRole('button', { name: /Close|关闭/i }))
    toggleConversation.mockClear()

    fireEvent.click(betaCard)
    const betaDrawer = screen.getByTestId('task-detail-drawer')
    fireEvent.click(within(betaDrawer).getByRole('tab', { name: /Agent/i }))
    const reworkBtns = within(betaDrawer).getAllByRole('button', { name: /^Rework$/i })
    fireEvent.click(reworkBtns[0])
    fireEvent.change(within(betaDrawer).getByPlaceholderText(/Send rework instructions/i), {
      target: { value: 'Fix edge case please' },
    })
    fireEvent.click(within(betaDrawer).getByRole('button', { name: /Send Rework/i }))
    await waitFor(() => {
      const dispatchCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/tasks/dispatch'))
      expect(dispatchCall).toBeTruthy()
      const body = JSON.parse(String(dispatchCall![1]?.body))
      expect(body).toMatchObject({
        taskId: 't-beta',
        mode: 'rework',
        conversationId: 'conv-ready-1',
        reworkInstructions: 'Fix edge case please',
      })
    })
    expect(toggleConversation).not.toHaveBeenCalled()

    // Toggle Auto-open session ON -> click Relay / New inside detail -> auto-jumps to new conversation
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i }))
    const popover2 = screen.getByTestId('filter-popover')
    fireEvent.click(within(popover2).getByRole('button', { name: /Auto-open session/i }))
    fireEvent.click(within(popover2).getByRole('button', { name: /Close|关闭/i }))
    toggleConversation.mockClear()

    fireEvent.click(within(screen.getByTestId('task-detail-drawer')).getByRole('button', { name: /Relay \/ New/i }))
    await waitFor(() => expect(toggleConversation).toHaveBeenCalledWith('conv-auto-jump-9'))

    // Standalone TaskCard Split ↗ & ListView smoke check
    delete window.sidecar
    if (originalParentDescriptor) Object.defineProperty(window, 'parent', originalParentDescriptor)
    const standaloneOnJump = vi.fn()
    const { container: standaloneCardWrap } = render(
      <TaskCard
        task={snap.tasks[1]}
        locale="en"
        sessionDefaultPermission="read-only"
        now={Date.now()}
        onOpen={() => {}}
        onFilterWorkspace={() => {}}
        onJump={standaloneOnJump}
        onConfirmPermission={() => {}}
      />,
    )
    fireEvent.click(within(standaloneCardWrap).getByTitle(/Split ↗/i))
    expect(standaloneOnJump).toHaveBeenCalledWith('conv-ready-1', { split: 'right' })
  })

  it('collapses Advanced Settings by default in TaskDetailView and supports Markdown, comments, Handover, dueAt, freeze: null, Apply Path unbind, key={task.id} reset, and RefPreviewModal guards', async () => {
    const snap = buildSampleSnapshot()
    const dueMs = new Date(2026, 7, 10, 16, 30, 0).getTime()
    snap.tasks[0] = {
      ...snap.tasks[0],
      description: '# Markdown Title\n\nCheck **bold** and `inline` plus [safe](https://example.com) and [xss](javascript:alert(1)).',
      blockedReason: '- Blocked on `review`\n- Check [docs](https://example.org)',
      dueAt: dueMs,
      freeze: { goal: 'Ship feature', progress: 'Halfway', next: 'Add tests', frozenAt: Date.now() - 2000 },
      handover: {
        workspaceId: 'ws-alpha',
        mode: 'plan',
        permission: 'workspace-write',
        references: ['src/core/types.ts', 'README.md'],
        bundledAt: Date.now() - 1000,
      },
      conversations: [
        { taskId: 't-alpha', conversationId: 'conv-a1', role: 'primary', linkedAt: Date.now() },
      ],
      executions: [
        { id: 'ex-open-1', taskId: 't-alpha', conversationId: 'conv-a1', startedAt: Date.now() - 5000 },
      ],
      comments: [],
    }
    snap.tasks[1] = {
      ...snap.tasks[1],
      title: 'Second Task For Reset',
      description: 'Clean second description',
      reminderAt: snap.serverTime - 1000,
      conversations: [
        { taskId: 't-beta', conversationId: 'conv-b1', role: 'primary', linkedAt: Date.now() },
      ],
    }

    const updateCalls: Array<{ taskId: string; patch: Record<string, unknown> }> = []
    const commentCalls: Array<{ taskId: string; bodyMd: string; author: string }> = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/tasks/get')) {
        const isBeta = url.includes('t-beta')
        return new Response(
          JSON.stringify({ task: isBeta ? snap.tasks[1] : snap.tasks[0], events: [] }),
          { status: 200 },
        )
      }
      if (url.includes('/api/tasks/update')) {
        const body = JSON.parse(String(init?.body)) as { taskId: string; patch: Record<string, unknown> }
        updateCalls.push(body)
        if ('dueAt' in body.patch) snap.tasks[0].dueAt = body.patch.dueAt as number | undefined
        if (body.patch.freeze === null) snap.tasks[0].freeze = undefined
        if (body.patch.handover === null) snap.tasks[0].handover = undefined
        else if (body.patch.handover) snap.tasks[0].handover = body.patch.handover as TaskRecord['handover']
        if (body.patch.workspaceId === null) snap.tasks[0].workspaceId = undefined
        if (body.patch.workspacePath === null) snap.tasks[0].workspacePath = undefined
        return new Response(JSON.stringify({ ok: true, task: snap.tasks[0] }), { status: 200 })
      }
      if (url.includes('/api/tasks/comment/add')) {
        const body = JSON.parse(String(init?.body)) as { taskId: string; bodyMd: string; author: string }
        commentCalls.push(body)
        const newComment = { id: 'c-1', taskId: body.taskId, author: body.author, bodyMd: body.bodyMd, createdAt: Date.now() }
        snap.tasks[0].comments = [...(snap.tasks[0].comments ?? []), newComment]
        return new Response(
          JSON.stringify({ ok: true, comment: newComment, comments: snap.tasks[0].comments, task: snap.tasks[0] }),
          { status: 200 },
        )
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    render(<App initialSnapshot={snap} />)
    fireEvent.click(screen.getByTestId('task-card-t-alpha'))
    const drawer = screen.getByTestId('task-detail-drawer')

    // 0. Open execution Settle button visible in unified 4-state slot above tabs
    expect(within(drawer).getByTestId('detail-status-slot')).toHaveTextContent(/Settle Open Turn/i)

    // 1. Markdown rendering (description in Quick Memo + blockedReason in unified status slot) + XSS link neutralization
    expect(within(drawer).getByRole('heading', { name: 'Markdown Title', level: 1 })).toBeInTheDocument()
    expect(within(drawer).getByText('bold').tagName).toBe('STRONG')
    expect(within(drawer).getByText('inline').tagName).toBe('CODE')
    expect(within(drawer).getByRole('link', { name: 'safe' })).toHaveAttribute('href', 'https://example.com')
    expect(within(drawer).queryByRole('link', { name: 'xss' })).not.toBeInTheDocument()
    const blockedCallout = drawer.querySelector('.callout-blocked') as HTMLElement
    expect(within(blockedCallout).getByText('review').tagName).toBe('CODE')
    expect(within(blockedCallout).getByRole('link', { name: 'docs' })).toHaveAttribute('href', 'https://example.org')

    // 2. dueAt DateTimePopover edit -> sends numeric dueAt, Clear -> dueAt: null
    fireEvent.click(within(drawer).getByLabelText(/Due At/i))
    const dueDlg = screen.getByRole('dialog', { name: /Due At/i })
    fireEvent.click(within(dueDlg).getByRole('button', { name: /Tmrw 09:00/i }))
    expect(updateCalls.some(u => 'dueAt' in u.patch)).toBe(false)
    fireEvent.click(within(dueDlg).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(updateCalls.some((u) => typeof u.patch.dueAt === 'number')).toBe(true))

    fireEvent.click(within(drawer).getByTitle(/^Clear$/i))
    await waitFor(() => expect(updateCalls.some((u) => u.patch.dueAt === null)).toBe(true))

    // 3. Switch to Tab 2 (Agent Control) -> Advanced Settings collapsed by default -> Handover, Comments, Freeze: null, Apply Path unbind
    fireEvent.click(within(drawer).getByRole('tab', { name: /Agent/i }))
    const advFold = within(drawer).getByTestId('advanced-settings-fold') as HTMLDetailsElement
    expect(advFold.open).toBe(false)
    advFold.open = true
    advFold.querySelectorAll('details').forEach((d) => {
      d.open = true
    })

    const saveHandoverBtn = within(drawer).getByRole('button', { name: /Save Handover/i })
    fireEvent.click(saveHandoverBtn)
    await waitFor(() =>
      expect(
        updateCalls.some(
          (u) =>
            (u.patch.handover as { mode?: string; references?: string[] } | undefined)?.mode === 'plan' &&
            (u.patch.handover as { references?: string[] } | undefined)?.references?.length === 2,
        ),
      ).toBe(true),
    )
    await waitFor(() => expect(saveHandoverBtn).not.toBeDisabled())

    fireEvent.click(within(drawer).getByRole('button', { name: /Clear Handover/i }))
    await waitFor(() => expect(updateCalls.some((u) => u.patch.handover === null)).toBe(true))
    await waitFor(() => expect(saveHandoverBtn).not.toBeDisabled())

    fireEvent.change(within(drawer).getByPlaceholderText(/Add a Markdown note/i), {
      target: { value: 'Verified **edge** case' },
    })
    fireEvent.click(within(drawer).getByRole('button', { name: /Add Comment/i }))
    await waitFor(() => expect(commentCalls).toHaveLength(1))
    expect(commentCalls[0]).toMatchObject({ taskId: 't-alpha', bodyMd: 'Verified **edge** case', author: 'user' })
    await waitFor(() => expect(within(drawer).getByText('edge').tagName).toBe('STRONG'))

    fireEvent.change(within(drawer).getByPlaceholderText('Goal'), { target: { value: '' } })
    fireEvent.change(within(drawer).getByPlaceholderText('Progress'), { target: { value: '' } })
    fireEvent.change(within(drawer).getByPlaceholderText('Next'), { target: { value: '' } })
    fireEvent.click(within(drawer).getByTestId('save-freeze-btn'))
    await waitFor(() => expect(updateCalls.some((u) => u.patch.freeze === null)).toBe(true))
    await waitFor(() => expect(saveHandoverBtn).not.toBeDisabled())

    const pathInput = within(drawer).getByPlaceholderText(/Workspace subfolder path/i)
    fireEvent.change(pathInput, { target: { value: '' } })
    fireEvent.click(within(drawer).getByRole('button', { name: /Apply Path/i }))
    await waitFor(() =>
      expect(updateCalls.some((u) => u.patch.workspaceId === null && u.patch.workspacePath === null)).toBe(true),
    )

    // 4. key={task.id} resets unsaved transient drafts and resets active tab when switching directly from t-alpha to t-beta WITHOUT closing drawer
    fireEvent.change(within(drawer).getByPlaceholderText(/Add a Markdown note/i), {
      target: { value: 'Unsaved alpha comment' },
    })
    const dueBannerBtn = screen.getByRole('button', { name: /Second Task For Reset/i })
    fireEvent.click(dueBannerBtn)
    const drawerBeta = screen.getByTestId('task-detail-drawer')
    expect(drawerBeta).not.toBe(drawer)
    expect(within(drawerBeta).getByDisplayValue('Second Task For Reset')).toBeInTheDocument()
    fireEvent.click(within(drawerBeta).getByRole('tab', { name: /Agent/i }))
    const betaAdvFold = within(drawerBeta).getByTestId('advanced-settings-fold') as HTMLDetailsElement
    betaAdvFold.open = true
    betaAdvFold.querySelectorAll('details').forEach((d) => {
      d.open = true
    })
    expect((within(drawerBeta).getByPlaceholderText(/Add a Markdown note/i) as HTMLTextAreaElement).value).toBe('')

    // 5. RefPreviewModal encoded file:/// URI & URL/command preview comment guard
    const toggleAuxPane = vi.fn()
    const addArtifactComment = vi.fn()
    window.sidecar = {
      fetch: globalThis.fetch,
      getWorkspaceUris: async () => [],
      onWorkspaceChange: () => () => {},
      ui: { toggleAuxPane, addArtifactComment },
    }

    const { unmount } = render(
      <RefPreviewModal
        locale="en"
        preview={{
          ok: true,
          kind: 'file',
          target: 'docs/notes #1?.md',
          resolvedPath: samplePath('my repo/docs/notes #1?.md'),
          language: 'markdown',
          sizeBytes: 24,
          content: '# Note',
        }}
        onClose={() => {}}
        onToast={() => {}}
      />,
    )
    const fileModal = screen.getByTestId('ref-preview-modal')
    fireEvent.click(within(fileModal).getByRole('button', { name: /Open in File View/i }))
    expect(toggleAuxPane).toHaveBeenCalledWith({
      tabType: 'fileView',
      uri: sampleFileUri('my%20repo/docs/notes%20%231%3F.md'),
    })
    fireEvent.change(within(fileModal).getByPlaceholderText(/Add read-only artifact comment/i), {
      target: { value: 'Review line 1' },
    })
    fireEvent.click(within(fileModal).getByRole('button', { name: /Comment to Agent/i }))
    expect(addArtifactComment).toHaveBeenCalledWith({
      uri: sampleFileUri('my%20repo/docs/notes%20%231%3F.md'),
      comment: 'Review line 1',
      pageTitle: 'docs/notes #1?.md',
    })
    unmount()

    const { unmount: unmountUrl } = render(
      <RefPreviewModal
        locale="en"
        preview={{
          ok: true,
          kind: 'url',
          isUrl: true,
          target: 'https://example.com/spec',
          language: 'text',
          sizeBytes: 24,
          content: 'https://example.com/spec',
        }}
        onClose={() => {}}
        onToast={() => {}}
      />,
    )
    const urlModal = screen.getByTestId('ref-preview-modal')
    expect(within(urlModal).getByRole('link', { name: /Open URL/i })).toHaveAttribute('href', 'https://example.com/spec')
    expect(within(urlModal).queryByRole('button', { name: /Open in File View/i })).not.toBeInTheDocument()
    expect(within(urlModal).queryByRole('button', { name: /Comment to Agent/i })).not.toBeInTheDocument()
    unmountUrl()

    render(
      <RefPreviewModal
        locale="en"
        preview={{
          ok: true,
          kind: 'command',
          target: 'npx vitest run',
          language: 'bash',
          sizeBytes: 14,
          content: 'npx vitest run',
        }}
        onClose={() => {}}
        onToast={() => {}}
      />,
    )
    const cmdModal = screen.getByTestId('ref-preview-modal')
    expect(within(cmdModal).queryByRole('button', { name: /Open in File View/i })).not.toBeInTheDocument()
    expect(within(cmdModal).queryByRole('button', { name: /Comment to Agent/i })).not.toBeInTheDocument()
  })

  it('follows Antigravity host theme (pinned Light/Dark or OS inherit), reacts to sidecar theme-change messages, and exposes 3-way Follow Agy / Light / Dark selector', async () => {
    let prefersLight = true
    const listeners = new Set<() => void>()
    window.matchMedia = vi.fn().mockImplementation(() => ({
      get matches() {
        return prefersLight
      },
      media: '(prefers-color-scheme: light)',
      addEventListener: (_ev: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_ev: string, fn: () => void) => listeners.delete(fn),
    })) as unknown as typeof window.matchMedia

    // 1. Pinned host dark overrides OS light
    const snapDark = { ...buildSampleSnapshot(), hostTheme: 'dark' as const }
    const { unmount } = render(<App initialSnapshot={snapDark} />)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.themeSource).toBe('host')
    unmount()

    // 2. Host system (inherit) follows OS matchMedia dynamically, even when flipped dark -> light
    prefersLight = false
    const snapInherit = { ...buildSampleSnapshot(), hostTheme: 'system' as const }
    render(<App initialSnapshot={snapInherit} />)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.themeSource).toBe('host')

    act(() => {
      prefersLight = true
      for (const fn of listeners) fn()
    })
    expect(document.documentElement.dataset.theme).toBe('light')

    // 3. Sidecar preload theme-change message overrides live --background theme immediately
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'theme-change', payload: { cssVariables: { '--background': '#262624' } } },
        }),
      )
    })
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.themeSource).toBe('host')

    // 4. Filter Popover 3-way selector switches Follow Agy / Light / Dark
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i }))
    const popover = screen.getByTestId('filter-popover')
    const themeGroup = within(popover).getByRole('group', { name: /Theme|外观主题/i })

    fireEvent.click(within(themeGroup).getByRole('button', { name: /Light|浅色/i }))
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.themeSource).toBe('user')
    expect(globalThis.localStorage.getItem('agy-board:theme')).toBe('light')

    fireEvent.click(within(themeGroup).getByRole('button', { name: /Dark|深色/i }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.themeSource).toBe('user')
    expect(globalThis.localStorage.getItem('agy-board:theme')).toBe('dark')

    fireEvent.click(within(themeGroup).getByRole('button', { name: /Follow Agy|跟随 agy/i }))
    expect(document.documentElement.dataset.themeSource).toBe('host')
    expect(globalThis.localStorage.getItem('agy-board:theme')).toBeNull()
  })

  it('supports FocusView active quick-jump, explicit Today action, Snooze menu, Quiet Pool auto-expand, and NewTaskModal defaultPinToFocus', async () => {
    const snap = buildSampleSnapshot()
    const now = snap.serverTime
    snap.tasks = [
      {
        ...snap.tasks[0],
        id: 't-active-focus',
        title: 'Active Focus Run',
        phase: 'active',
        subPhase: 'running',
        status: 'in_progress',
        conversations: [{ taskId: 't-active-focus', conversationId: 'conv-focus-1', role: 'primary', linkedAt: now }],
        executions: [{ id: 'ex-f1', taskId: 't-active-focus', conversationId: 'conv-focus-1', startedAt: now - 30_000 }],
      },
      {
        ...snap.tasks[1],
        id: 't-today-focus',
        title: 'Urgent Focus Item',
        priority: 'urgent',
      },
      {
        ...snap.tasks[1],
        id: 't-someday-pool',
        title: 'Someday Pool Item',
        priority: 'normal',
      },
    ]

    const marksCalls: Array<{ taskId: string; pin?: boolean; snoozeUntil?: number | null }> = []
    const createBodies: Array<Record<string, unknown>> = []
    const toggleConversation = vi.fn()
    Object.defineProperty(window, 'parent', { value: { fakeParent: true }, configurable: true })

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/tasks/marks')) {
        const body = JSON.parse(String(init?.body)) as { taskId: string; pin?: boolean; snoozeUntil?: number | null }
        marksCalls.push(body)
        return new Response(JSON.stringify({ ok: true, task: snap.tasks[1] }), { status: 200 })
      }
      if (url.includes('/api/tasks/create')) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        createBodies.push(body)
        return new Response(JSON.stringify({ ok: true, task: { ...snap.tasks[1], id: 't-new-pinned' } }), { status: 200 })
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    window.sidecar = {
      fetch: globalThis.fetch,
      getWorkspaceUris: async () => [],
      onWorkspaceChange: () => () => {},
      ui: { toggleConversation },
    }

    const { unmount } = render(<App initialSnapshot={snap} />)
    const focus = screen.getByTestId('focus-view')

    // Zone 2 active card exposes Open Session + Split ↗
    const activeRow = within(focus).getByTestId('task-card-t-active-focus')
    fireEvent.click(within(activeRow).getByRole('button', { name: /Open Session|打开会话/i }))
    expect(toggleConversation).toHaveBeenCalledWith('conv-focus-1')

    // Add an urgent item to the manual Today group
    const urgentRow = within(focus).getByTestId('task-card-t-today-focus')
    fireEvent.click(urgentRow.querySelector('.card-more')!)
    fireEvent.click(screen.getByRole('menuitem', { name: /Add to Today's Focus|加入今日聚焦/i }))
    await waitFor(() => expect(marksCalls.some((m) => m.taskId === 't-today-focus' && m.pin === true)).toBe(true))

    // Snooze menu (+2 hours) sets snoozeUntil without touching dueAt
    const pinned = await within(focus).findByTestId('task-card-t-today-focus')
    fireEvent.click(pinned.querySelector('.card-more')!)
    fireEvent.click(screen.getByRole('menuitem', { name: /Snooze|延后/i }))
    const snoozeMenu = screen.getByRole('menu')
    fireEvent.click(within(snoozeMenu).getByRole('menuitem', { name: /\+2 hours|\+2 小时/i }))
    await waitFor(() =>
      expect(marksCalls.some((m) => m.taskId === 't-today-focus' && typeof m.snoozeUntil === 'number')).toBe(true),
    )

    // NewTaskModal opened inside FocusView defaults "Add to Today's Focus" ON and sends pin: true
    fireEvent.click(screen.getByRole('button', { name: /New Todo|新建待办/i }))
    const modal = screen.getByTestId('new-task-modal')
    const pinCheckbox = within(modal).getByRole('checkbox', { name: /Add to Today's Focus|加入今日聚焦/i }) as HTMLInputElement
    expect(pinCheckbox.checked).toBe(true)
    fireEvent.change(within(modal).getByPlaceholderText(/Short title|简短标题|What needs to be done|记一条/i), {
      target: { value: 'New Focus Task' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: /^Save$|^保存$/i }))
    await waitFor(() => expect(createBodies.some((b) => b.pin === true && b.title === 'New Focus Task')).toBe(true))
    unmount()

    // When Zones 1-3 are completely empty while Quiet Pool has items, Quiet Pool auto-expands with calm hint
    const emptyPrimarySnap = buildSampleSnapshot()
    emptyPrimarySnap.tasks = [
      {
        ...snap.tasks[2],
        id: 't-pool-only',
        title: 'Pool Only Item',
        priority: 'normal',
      },
      {
        ...snap.tasks[2],
        id: 't-snoozed-pool',
        title: 'Snoozed Pool Item',
        userMarks: { taskId: 't-snoozed-pool', snoozedUntil: now + 7_200_000, updatedAt: now },
      },
    ]
    render(<App initialSnapshot={emptyPrimarySnap} />)
    const pool = screen.getByTestId('quiet-pool-box')
    expect(within(pool).getByText(/Nothing urgent today|今日无紧急事项/i)).toBeInTheDocument()
    expect(within(pool).getByText('Pool Only Item')).toBeInTheDocument()
    fireEvent.click(within(pool).getByTestId('quiet-pool-row-t-snoozed-pool').querySelector('.card-more')!)
    expect(screen.getByRole('menuitem', { name: /Unsnooze|解除延后/i })).toBeEnabled()
  })

  it('renders KanbanView concurrency pill, elapsed timer, next subgoal, worktree branch, and actionable todo -> active confirmation strip', async () => {
    vi.useFakeTimers()
    const now = new Date(2026, 6, 15, 14, 0, 0).getTime()
    vi.setSystemTime(now)

    try {
      const snap = buildSampleSnapshot()
      const base = snap.tasks[1]
      const tasks: TaskRecord[] = [
        {
          ...base,
          id: 't-run',
          title: 'Live Active Run',
          phase: 'active',
          subPhase: 'running',
          status: 'in_progress',
          worktreeBranch: 'agy-board/t-run',
          conversations: [{ taskId: 't-run', conversationId: 'conv-run-1', role: 'primary', linkedAt: now - 65_000 }],
          executions: [{ id: 'ex-1', taskId: 't-run', conversationId: 'conv-run-1', startedAt: now - 65_000 }],
          subgoals: [
            { id: 'sg-done', taskId: 't-run', title: 'Setup DB', detail: '', kind: 'implementation', required: true, status: 'done', sortOrder: 0, dependencies: [], addedBy: 'user', createdAt: now },
            { id: 'sg-next', taskId: 't-run', title: 'Write tests', detail: '', kind: 'acceptance', required: true, status: 'open', sortOrder: 1, dependencies: [], addedBy: 'user', createdAt: now },
          ],
          subgoalRollup: { total: 2, done: 1, inProgress: 0, open: 1, skipped: 0, requiredTotal: 2, requiredDone: 1, requiredRemaining: 1, allRequiredDone: false, readyForReview: false },
        },
        {
          ...base,
          id: 't-ready-bound',
          title: 'Bound Ready Task',
          phase: 'todo',
          subPhase: 'ready',
          workspaceId: 'ws-alpha',
          workspacePath: samplePath('workspace/Projects/alpha'),
        },
        {
          ...base,
          id: 't-backlog-hidden',
          title: 'Hidden Backlog Task',
          phase: 'todo',
          subPhase: 'backlog',
        },
      ]

      const onDispatchTask = vi.fn()
      const onJump = vi.fn()
      render(
        <KanbanView
          tasks={tasks}
          locale="en"
          layoutTier="wide"
          sessionDefaultPermission="read-only"
          maxConcurrentLaunches={4}
          now={now}
          onOpenTask={() => {}}
          onFilterWorkspace={() => {}}
          onJump={onJump}
          onConfirmPermission={() => {}}
          onApproveAndClose={() => {}}
          onMovePhase={() => {}}
          onReorderPhase={() => {}}
          onDispatchTask={onDispatchTask}
        />,
      )

      // Concurrency pill + live elapsed timer ticking + next subgoal + worktree branch + jump button
      expect(screen.getByTestId('kanban-concurrency-pill')).toHaveTextContent('Running 1/4')
      expect(screen.getByTestId('elapsed-t-run')).toHaveTextContent('01:05')
      act(() => {
        vi.advanceTimersByTime(1000)
      })
      expect(screen.getByTestId('elapsed-t-run')).toHaveTextContent('01:06')

      const runCard = screen.getByTestId('task-card-t-run')
      expect(within(runCard).getByText(/↳ 1\/2: Write tests/)).toBeInTheDocument()
      expect(within(runCard).getByText('agy-board/t-run')).toBeInTheDocument()
      fireEvent.click(within(runCard).getByRole('button', { name: /Open Session/i }))
      expect(onJump).toHaveBeenCalledWith('conv-run-1')

      // Backlog hidden from Tier 3 with 1-line summary
      expect(screen.queryByText('Hidden Backlog Task')).not.toBeInTheDocument()
      expect(screen.getByTestId('kanban-hidden-summary')).toHaveTextContent(/Backlog \(1\)/)

      // Drag bound Ready task -> col:active opens launch confirmation strip & invokes onDispatchTask
      const makeDomRect = (top: number): DOMRect => ({
        top,
        bottom: top + 60,
        left: 0,
        right: 240,
        width: 240,
        height: 60,
        x: 0,
        y: top,
        toJSON: () => ({}),
      })
      const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
      ) {
        const dropzone = this.getAttribute('data-dropzone')
        if (dropzone === 'col:needs_you') return makeDomRect(0)
        if (dropzone === 'col:active') return makeDomRect(200)
        if (dropzone === 'col:on_hold') return makeDomRect(200)
        if (dropzone === 'col:todo') return makeDomRect(400)
        if (dropzone === 'col:closed') return makeDomRect(600)
        const tid = this.getAttribute('data-testid') || this.firstElementChild?.getAttribute('data-testid')
        if (tid === 'task-card-t-run') return makeDomRect(200)
        return makeDomRect(400)
      })

      try {
        const readySortable = screen.getByTestId('task-card-t-ready-bound').querySelector<HTMLElement>('.task-grip')!
        await act(async () => {
          fireEvent.keyDown(readySortable, { code: 'Space', key: ' ' })
          vi.advanceTimersByTime(30)
        })
        await act(async () => {
          fireEvent.keyDown(document, { code: 'ArrowUp', key: 'ArrowUp' })
          vi.advanceTimersByTime(30)
        })
        await act(async () => {
          fireEvent.keyDown(document, { code: 'Space', key: ' ' })
          vi.advanceTimersByTime(30)
        })
        const strip = screen.getByTestId('kanban-launch-strip')
        fireEvent.click(within(strip).getByRole('button', { name: /Start AI Session/i }))
        expect(onDispatchTask).toHaveBeenCalledWith('t-ready-bound')
      } finally {
        rectSpy.mockRestore()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('resets deletion when the selected IDs change and rejects an old group after refresh', async () => {
    const snap = buildSampleSnapshot()
    const tasks: TaskRecord[] = ['First', 'Second'].map(title => ({
      ...snap.tasks[1], title, id: title, phase: 'todo', subPhase: 'ready', planReceipt: title + '-old',
    }))
    const onToast = vi.fn()
    const requests: Array<Record<string, unknown>> = []
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)))
      return Response.json({ error: 'approval-changed: Refresh this task.' }, { status: 409 })
    }) as unknown as typeof fetch
    const list = (rows: TaskRecord[]) => <ListView
      tasks={rows} workspaces={snap.workspaces} recentConversations={[]} activeWorkspacePaths={[]}
      hasActiveFilter={false} locale="en" now={snap.serverTime} groupBy="status" isNarrow={false}
      selectedTask={null} sessionDefaultPermission="read-only" onChangeGroupBy={vi.fn()} onSelectTask={vi.fn()}
      onCreateInWorkspace={vi.fn()} onToggleManualComplete={vi.fn()} onTaskUpdated={async () => {}} onToast={onToast}
    />
    const { rerender } = render(list(tasks))
    const select = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name: 'Select ' + name }))
    const press = (name: string) => fireEvent.click(within(screen.getByTestId('list-batch-bar')).getByRole('button', { name }))
    fireEvent.click(screen.getByTestId('task-card-First'), { ctrlKey: true })
    press('Delete')
    select('Second')
    press('Delete')
    select('First')
    select('First')
    press('Delete')
    expect(requests).toEqual([])
    rerender(list(tasks.map(t => ({ ...t, planReceipt: t.id + '-new' }))))
    press('Confirm Delete')
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringContaining('Select the tasks again')))
    expect(requests).toEqual([expect.objectContaining({
      action: 'delete', planReceipts: { First: 'First-old', Second: 'Second-old' },
    })])
    expect(screen.queryByTestId('list-batch-bar')).not.toBeInTheDocument()
  })

  it.each(['range', 'group'] as const)('keeps the original selection on refresh and %s extension', async extend => {
    const snap = buildSampleSnapshot()
    const tasks: TaskRecord[] = ['First', 'Second', 'Third'].map((title, i) => ({
      ...snap.tasks[1], title, id: title, dueAt: snap.serverTime + 10_000 + i,
      phase: 'todo', subPhase: 'draft', planReceipt: title + '-old',
    }))
    const onToast = vi.fn()
    const requests: Array<Record<string, unknown>> = []
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)))
      return Response.json({
        ok: true, action: 'set_sub_phase', affectedIds: ['Second', 'Third'], skippedIds: ['First'], tasks: [],
      })
    }) as unknown as typeof fetch
    const list = (rows: TaskRecord[]) => <ListView
      tasks={rows} workspaces={snap.workspaces} recentConversations={[]} activeWorkspacePaths={[]}
      hasActiveFilter={false} locale="en" now={snap.serverTime} groupBy="status" isNarrow={false}
      selectedTask={null} sessionDefaultPermission="read-only" onChangeGroupBy={vi.fn()} onSelectTask={vi.fn()}
      onCreateInWorkspace={vi.fn()} onToggleManualComplete={vi.fn()} onTaskUpdated={async () => {}} onToast={onToast}
    />
    const { rerender, container } = render(list(tasks))
    const select = (name: string) => screen.getByRole('checkbox', { name: 'Select ' + name })
    fireEvent.click(screen.getByTestId('task-card-First'), { ctrlKey: true })
    rerender(list(tasks.map(t => ({ ...t, planReceipt: t.id + '-new' }))))
    if (extend === 'range') fireEvent.click(select('Third'), { shiftKey: true })
    else fireEvent.click(container.querySelector('.list-group-select-btn')!)
    const approve = () => fireEvent.click(screen.getByRole('button', { name: 'Set Ready' }))
    approve()
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Approved 2. Review 1 individually.'))
    expect(requests[0]).toMatchObject({
      taskIds: ['First', 'Second', 'Third'], action: 'set_sub_phase', subPhase: 'ready',
      planReceipts: { First: 'First-old', Second: 'Second-new', Third: 'Third-new' },
    })
    expect(screen.queryByTestId('list-batch-bar')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('task-card-First'), { ctrlKey: true })
    approve()
    await waitFor(() => expect(requests[1]).toMatchObject({ taskIds: ['First'], planReceipts: { First: 'First-new' } }))
  })

  it('supports ListView 4-axis grouping (workspace/status/schedule/tag), sort, Ready<->Backlog toggle, Shift+Click multi-select, Batch Bar, and Arrow stepping', async () => {
    const snap = buildSampleSnapshot()
    const now = snap.serverTime
    snap.tasks = [
      {
        ...snap.tasks[1],
        id: 't-1',
        title: 'First Ready Task',
        phase: 'todo',
        subPhase: 'ready',
        priority: 'high',
        dueAt: now + 10_000,
        updatedAt: now - 100,
        tags: [{ name: 'backend' }],
        schedule: { enabled: true, mode: 'cron', cron: '0 9 * * *', nextRunAt: now + 3_600_000, runCount: 1 },
      },
      {
        ...snap.tasks[1],
        id: 't-2',
        title: 'Second Backlog Task',
        phase: 'todo',
        subPhase: 'backlog',
        priority: 'urgent',
        dueAt: now + 20_000,
        updatedAt: now - 200,
        tags: [{ name: 'frontend' }],
        schedule: { enabled: false, mode: 'once', at: now - 5000, runCount: 0, endedReason: 'missed' },
      },
      {
        ...snap.tasks[1],
        id: 't-3',
        title: 'Third Ready Task',
        phase: 'todo',
        subPhase: 'ready',
        priority: 'low',
        dueAt: now + 30_000,
        updatedAt: now - 300,
        tags: [],
      },
    ]

    const batchCalls: Array<Record<string, unknown>> = []
    const transitionCalls: Array<Record<string, unknown>> = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/tasks/batch')) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        batchCalls.push(body)
        return new Response(
          JSON.stringify({ ok: true, action: body.action, affectedIds: body.taskIds, skippedIds: [], tasks: [] }),
          { status: 200 },
        )
      }
      if (url.includes('/api/tasks/transition')) {
        transitionCalls.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
        return new Response(JSON.stringify({ ok: true, task: snap.tasks[0] }), { status: 200 })
      }
      if (url.includes('/api/tasks/get')) {
        return new Response(JSON.stringify({ task: snap.tasks[0], events: [] }), { status: 200 })
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    render(<App initialSnapshot={snap} />)
    fireEvent.click(screen.getByRole('button', { name: /List|列表/i }))
    const listView = screen.getByTestId('list-view')

    // 1. Default grouping is By Workspace; switch across By Schedule, By Tag, By Status
    fireEvent.click(within(listView).getByRole('button', { name: /By Schedule|按定时/i }))
    expect(within(listView).getByText(/Schedule Alerts|调度异常/i)).toBeInTheDocument()
    expect(within(listView).getByText(/Recurring Active|周期运行中/i)).toBeInTheDocument()

    fireEvent.click(within(listView).getByRole('button', { name: /By Tag|按标签/i }))
    expect(within(listView).getByText('#backend')).toBeInTheDocument()
    expect(within(listView).getByText('#frontend')).toBeInTheDocument()

    fireEvent.click(within(listView).getByRole('button', { name: /By Status|按状态|按阶段/i }))
    expect(within(listView).getAllByText(/想法池 Backlog|^Backlog$/i).length).toBeGreaterThanOrEqual(2)

    // 2. Sort by due date -> t-1 before t-3 in Ready group
    fireEvent.change(within(listView).getByTestId('list-sort-select'), { target: { value: 'due' } })

    // 3. Inline Ready <-> Backlog 1-click pill toggle
    fireEvent.click(within(listView).getByTestId('toggle-subphase-t-1'))
    await waitFor(() =>
      expect(transitionCalls.some((c) => c.taskId === 't-1' && c.subPhase === 'backlog')).toBe(true),
    )

    // 4. Shift+Click range selection across visible rows -> sticky Batch Action Bar
    fireEvent.click(within(listView).getByTestId('task-card-t-1'), { ctrlKey: true })
    fireEvent.click(within(listView).getByRole('checkbox', { name: /Select Second Backlog Task/i }), {
      shiftKey: true,
    })
    const batchBar = screen.getByTestId('list-batch-bar')
    expect(batchBar).toHaveTextContent(/3 selected|已选 3 项/)

    // Execute batch pin + 2-step delete
    fireEvent.click(within(batchBar).getByRole('button', { name: /Add to Today|加入今日/i }))
    await waitFor(() =>
      expect(batchCalls.some((c) => c.action === 'pin' && (c.taskIds as string[]).length === 3)).toBe(true),
    )

    fireEvent.click(within(batchBar).getByRole('button', { name: /^Delete$|^删除$/i }))
    fireEvent.click(within(batchBar).getByRole('button', { name: /Confirm Delete|确认删除/i }))
    await waitFor(() =>
      expect(batchCalls.some((c) => c.action === 'delete' && (c.taskIds as string[]).length === 3)).toBe(true),
    )

    // 5. ArrowDown keyboard stepping in Master pane selects first task
    const masterPane = within(listView).getByTestId('list-master-pane')
    fireEvent.keyDown(masterPane, { key: 'ArrowDown' })
    expect(within(listView).getByTestId('task-card-t-1')).toHaveClass('is-selected')
  })

  it('renders zero-Cron ScheduleComposer guardrails, weekly auto-sync, high-freq Cron warning, and next-3 previews', () => {
    const onSave = vi.fn()
    const { rerender } = render(
      <ScheduleComposer
        locale="zh"
        workspacePath=""
        onSave={onSave}
        onCancel={() => {}}
      />,
    )

    // Unbound workspace + action='dispatch' shows guardrail and disables Save
    expect(screen.getByTestId('schedule-workspace-guardrail')).toBeInTheDocument()
    const saveBtn = screen.getByRole('button', { name: '保存' })
    expect(saveBtn).toBeDisabled()

    // Switching to "仅到点提醒我" unblocks Save and clears guardrail
    fireEvent.click(screen.getByRole('button', { name: /仅到点提醒我/i }))
    expect(screen.queryByTestId('schedule-workspace-guardrail')).not.toBeInTheDocument()
    expect(saveBtn).not.toBeDisabled()

    // Next 3 previews are rendered
    const previews = screen.getByTestId('schedule-previews')
    expect(previews.querySelectorAll('.sched-preview-chip')).toHaveLength(3)

    // Weekly pill -> toggling Sat & Sun on top of Mon-Fri auto-syncs to '每天'
    fireEvent.click(screen.getByRole('button', { name: '每周' }))
    fireEvent.click(screen.getByRole('button', { name: '六' }))
    fireEvent.click(screen.getByRole('button', { name: '日' }))
    fireEvent.click(saveBtn)
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'cron',
        cron: '0 9 * * *',
        action: 'remind',
      }),
    )

    // Custom Cron < 60m shows high-frequency warning
    rerender(
      <ScheduleComposer
        locale="zh"
        workspacePath={samplePath('repo/demo')}
        onSave={onSave}
        onCancel={() => {}}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Cron' }))
    fireEvent.change(screen.getByLabelText('Cron 表达式'), { target: { value: '*/15 * * * *' } })
    expect(screen.getByTestId('high-freq-warning')).toBeInTheDocument()
  })

  it('renders TaskScheduleBar actions, NewTaskModal quick schedule, ScheduleAlertBanner catch-up, recurring Accept Round, and Only-Scheduled filter', async () => {
    const snap = buildSampleSnapshot()
    const now = snap.serverTime
    snap.tasks[0] = {
      ...snap.tasks[0],
      phase: 'needs_you',
      subPhase: 'review',
      permission: 'read-only',
      schedule: {
        enabled: true,
        mode: 'cron',
        cron: '0 9 * * 1-5',
        nextRunAt: now + 3_600_000,
        missedSlotAt: now - 1_800_000,
        skippedReason: 'missed',
        runCount: 2,
      },
    }
    snap.tasks[1] = {
      ...snap.tasks[1],
      dueAt: undefined,
      reminderAt: now - 1_000,
    }

    const calledUrls: string[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      calledUrls.push(url)
      if (url.includes('/api/tasks/get')) {
        return new Response(JSON.stringify({ task: snap.tasks[0], events: [] }), { status: 200 })
      }
      if (url.includes('/api/tasks/schedule/complete-cycle')) {
        snap.tasks[0] = { ...snap.tasks[0], phase: 'todo', subPhase: 'ready', status: 'pending' }
        return new Response(JSON.stringify({ ok: true, task: snap.tasks[0] }), { status: 200 })
      }
      if (url.includes('/api/tasks/schedule/catch-up')) {
        snap.tasks[0].schedule = { ...snap.tasks[0].schedule!, missedSlotAt: undefined, skippedReason: undefined }
        return new Response(JSON.stringify({ ok: true, task: snap.tasks[0] }), { status: 200 })
      }
      if (url.includes('/api/tasks/schedule/run-now')) {
        return new Response(JSON.stringify({ ok: true, task: snap.tasks[0] }), { status: 200 })
      }
      if (url.includes('/api/tasks/schedule')) {
        return new Response(JSON.stringify({ ok: true, task: snap.tasks[0] }), { status: 200 })
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    render(<App initialSnapshot={snap} />)

    // 1. Top ScheduleAlertBanner renders missed schedule & due reminder actions
    const alertBanner = screen.getByTestId('schedule-alert-banner')
    expect(alertBanner).toBeInTheDocument()
    expect(within(alertBanner).getByRole('button', { name: /Catch Up Now|立即补跑/i })).toBeInTheDocument()
    expect(within(alertBanner).getByRole('button', { name: /Snooze 4h|延后 4h/i })).toBeInTheDocument()

    // 2. FocusView shows ScheduleMicroBadge & recurring Accept Round button
    const alphaCard = screen.getByTestId('task-card-t-alpha')
    expect(within(alphaCard).getByTestId('schedule-micro-badge')).toBeInTheDocument()
    fireEvent.click(within(alphaCard).getByRole('button', { name: /Accept Round|验收本轮/i }))
    await waitFor(() => expect(calledUrls.some((u) => u.includes('/api/tasks/schedule/complete-cycle'))).toBe(true))

    // 3. Filter Popover "Scheduled only" isolates scheduled tasks
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i }))
    fireEvent.click(screen.getByTestId('filter-only-scheduled'))
    expect(screen.getByTestId('task-card-t-alpha')).toBeInTheDocument()

    // 4. Open TaskDetailDrawer -> TaskScheduleBar is promoted outside Advanced Settings
    fireEvent.click(screen.getByTestId('task-card-t-alpha'))
    const drawer = screen.getByTestId('task-detail-drawer')
    const bar = within(drawer).getByTestId('task-schedule-bar')
    expect(bar).toBeInTheDocument()
    fireEvent.click(within(bar).getByRole('button', { name: /Run Now|试跑/i }))
    await waitFor(() => expect(calledUrls.some((u) => u.includes('/api/tasks/schedule/run-now'))).toBe(true))

    // 5. Standalone NewTaskModal persists quick schedule in payload
    const onCreate = vi.fn(async (_input: NewTaskPayload) => {})
    render(
      <NewTaskModal
        locale="zh"
        workspaces={snap.workspaces}
        onClose={() => {}}
        onCreate={onCreate}
      />,
    )
    const modal = screen.getByTestId('new-task-modal')
    fireEvent.change(within(modal).getByPlaceholderText(/简短标题|记一条需要处理的待办/i), {
      target: { value: 'Daily Standup Sync' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: '明早 09:00' }))
    fireEvent.click(within(modal).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(onCreate).toHaveBeenCalled())
    const createdArg = onCreate.mock.calls[0][0]
    expect(createdArg.schedule).toMatchObject({ enabled: true, mode: 'once' })

    // 6. Standalone ScheduleMicroBadge & ScheduleAlertBanner catch-up skip check
    const onCatchUpSkip = vi.fn()
    const { container: alertWrap } = render(
      <ScheduleAlertBanner
        locale="en"
        now={now}
        dueReminders={[]}
        missedSchedules={[snap.tasks[0]]}
        onOpenTask={() => {}}
        onStartSession={() => {}}
        onSnoozeReminder={() => {}}
        onAckReminder={() => {}}
        onCatchUpRun={() => {}}
        onCatchUpSkip={onCatchUpSkip}
      />,
    )
    fireEvent.click(within(alertWrap).getByRole('button', { name: 'Skip' }))
    expect(onCatchUpSkip).toHaveBeenCalledWith('t-alpha')

    render(<ScheduleMicroBadge task={snap.tasks[0]} locale="en" now={now} />)
    const { container: remBar } = render(
      <TaskScheduleBar
        task={snap.tasks[1]}
        locale="en"
        sessionDefaultPermission="read-only"
        onRunAction={async (fn) => {
          await fn()
        }}
      />,
    )
    fireEvent.click(within(remBar).getByRole('button', { name: 'Add schedule…' }))
    expect(within(remBar).getByTestId('schedule-composer')).toBeTruthy()

    const { container: idleGlyph } = render(<StatusGlyph phase="active" animate={false} />)
    expect(idleGlyph.querySelector('.agy-spin')).toBeNull()
    const { container: spinningGlyph } = render(<StatusGlyph phase="active" animate={true} />)
    expect(spinningGlyph.querySelector('.agy-spin')).toBeTruthy()
    const { container: blockedGlyph } = render(<StatusGlyph phase="needs_you" subPhase="blocked" />)
    expect(blockedGlyph.querySelector('svg')).toHaveStyle({ color: 'var(--danger-ink, var(--agy-danger-fg))' })
  })

  it('supports Demo Sandbox mode with full-state samples, zero backend/sidecar calls, sample reset, and clean live restore', async () => {
    const snap = buildSampleSnapshot()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const toggleConversationMock = vi.fn()
    window.sidecar = {
      fetch: fetchMock as unknown as typeof fetch,
      getWorkspaceUris: async () => [],
      onWorkspaceChange: () => () => {},
      ui: {
        toggleConversation: toggleConversationMock,
      },
    }

    render(<App initialSnapshot={snap} />)

    // Before entering sandbox, formal tasks are visible and banner is absent
    expect(screen.getByText('Alpha Permission Card')).toBeInTheDocument()
    expect(screen.queryByTestId('demo-sandbox-banner')).not.toBeInTheDocument()

    // Apply a workspace filter first to verify sandbox isolates & restores live filters cleanly
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i }))
    const popover = screen.getByTestId('filter-popover')
    fireEvent.change(within(popover).getByLabelText(/Workspace|工作区/i), { target: { value: 'ws-alpha' } })
    expect(screen.queryByText('Beta Literature Review')).not.toBeInTheDocument()

    // Toggle Demo Sandbox ON from bottom of Filter & Settings popover
    fireEvent.click(within(popover).getByTestId('demo-sandbox-toggle'))

    // Banner appears, popover closes, formal tasks are hidden, and full-state samples appear
    const banner = screen.getByTestId('demo-sandbox-banner')
    expect(banner).toBeInTheDocument()
    expect(screen.queryByTestId('filter-popover')).not.toBeInTheDocument()
    expect(screen.queryByText('Alpha Permission Card')).not.toBeInTheDocument()

    // Waiting and running are initially folded when Today has tasks.
    for (const name of [/Waiting for you|等你处理/, /Execution|执行进度/]) {
      const group = within(screen.getByTestId('focus-view')).getByRole('button', { name })
      expect(group).toHaveAttribute('aria-expanded', 'false')
      fireEvent.click(group)
    }
    // Full-state samples in Focus view
    expect(screen.getByTestId('task-card-demo-reminder-due')).toBeInTheDocument()
    expect(screen.getByTestId('task-card-demo-permission-pending')).toBeInTheDocument()
    expect(screen.getByTestId('task-card-demo-review')).toBeInTheDocument()
    expect(screen.getByTestId('task-card-demo-needs-input')).toBeInTheDocument()
    expect(screen.getByTestId('task-card-demo-active')).toBeInTheDocument()
    expect(screen.getByTestId('task-card-demo-on-hold')).toBeInTheDocument()
    expect(screen.getByTestId('task-card-demo-todo-overdue')).toBeInTheDocument()
    expect(screen.getByTestId('task-card-demo-todo-today')).toBeInTheDocument()
    expect(screen.getByTestId('task-card-demo-cron')).toBeInTheDocument()
    expect(screen.getByTestId('task-card-demo-after-completion')).toBeInTheDocument()
    expect(screen.getByTestId('schedule-alert-banner')).toBeInTheDocument()

    // Quiet Pool has backlog sample & Completed Today has closed sample
    const poolBox = screen.getByTestId('quiet-pool-box')
    fireEvent.click(poolBox.querySelector('button')!)
    expect(within(poolBox).getByTestId('quiet-pool-row-demo-backlog')).toBeInTheDocument()

    // Completed Today section has closed/done sample
    const completedHeading = screen.getByText(/Completed Today|今日已完成/i)
    fireEvent.click(completedHeading.closest('button')!)
    expect(screen.getByTestId('task-card-demo-closed-today')).toBeInTheDocument()

    // Perform in-memory mutations: approve review card -> moves out of Needs Attention into Completed Today
    const reviewCard = screen.getByTestId('task-card-demo-review')
    fireEvent.click(within(reviewCard).getByRole('button', { name: /Open Session|打开会话/i }))
    fireEvent.click(within(reviewCard).getByRole('button', { name: /Approve|验收通过/i }))
    await waitFor(() => expect(screen.getByTestId('task-card-demo-review').closest('[data-group]')).toHaveAttribute('data-group', 'closed'))

    // Switch to Kanban & List views inside sandbox to verify all-view rendering
    const viewTabs = screen.getByRole('tablist', { name: /View mode/i })
    fireEvent.click(within(viewTabs).getByRole('button', { name: /Kanban|看板/i }))
    expect(screen.getByTestId('kanban-view')).toBeInTheDocument()
    expect(screen.getByTestId('task-card-demo-on-hold')).toBeInTheDocument()

    fireEvent.click(within(viewTabs).getByRole('button', { name: /List|列表/i }))
    expect(screen.getByTestId('list-view')).toBeInTheDocument()
    fireEvent.click(within(viewTabs).getByRole('button', { name: /Focus|焦点/i }))
    expect(screen.getByTestId('focus-view')).toBeInTheDocument()

    // Dispatch a todo task via TaskDetailDrawer -> simulates turning into active without hitting /api/tasks/dispatch
    fireEvent.click(screen.getByTestId('task-card-demo-todo-today'))
    const drawer = screen.getByTestId('task-detail-drawer')
    fireEvent.click(within(drawer).getByRole('tab', { name: /Agent Control|Agent 控制面/i }))
    fireEvent.click(within(drawer).getByTestId('detail-primary-cta'))
    await waitFor(() => expect(within(drawer).getByTestId('detail-status-slot')).toHaveTextContent(/Agent running|Agent 执行中/i))
    fireEvent.click(within(drawer).getByRole('button', { name: /Back|返回/i }))

    // Create a brand new task inside sandbox
    fireEvent.click(screen.getByRole('button', { name: /New Todo|新建待办/i }))
    const modal = screen.getByTestId('new-task-modal')
    fireEvent.change(within(modal).getByPlaceholderText(/Short title|简短标题|What needs to be done|记一条需要处理的待办/i), {
      target: { value: 'Sandbox Ephemeral Todo' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: /Save|保存/i }))
    await waitFor(() => expect(screen.getByText('Sandbox Ephemeral Todo')).toBeInTheDocument())

    // Verify ZERO real HTTP requests or real sidecar conversation jumps happened
    expect(fetchMock).not.toHaveBeenCalled()
    expect(toggleConversationMock).not.toHaveBeenCalled()

    // Reset Samples restores initial state (approved review card returns to Needs Attention, ephemeral task removed)
    fireEvent.click(screen.getByTestId('demo-sandbox-reset'))
    const waiting = within(screen.getByTestId('focus-view')).getByRole('button', { name: /Waiting for you|等你处理/ })
    if (waiting.getAttribute('aria-expanded') === 'false') fireEvent.click(waiting)
    await waitFor(() => expect(screen.getByTestId('task-card-demo-review').closest('[data-group]')).toHaveAttribute('data-group', 'waiting'))
    expect(screen.queryByText('Sandbox Ephemeral Todo')).not.toBeInTheDocument()

    // Exit Sandbox restores formal snapshot & previous workspace filter
    fireEvent.click(screen.getByTestId('demo-sandbox-exit'))
    expect(screen.queryByTestId('demo-sandbox-banner')).not.toBeInTheDocument()
    expect(screen.getByText('Alpha Permission Card')).toBeInTheDocument()
    expect(screen.queryByText('Beta Literature Review')).not.toBeInTheDocument()
    expect(screen.queryByTestId('task-card-demo-review')).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
