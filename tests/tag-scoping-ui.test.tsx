// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/client/App.tsx'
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

function makeTask(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  const now = Date.now()
  return {
    description: '',
    prompt: '',
    phase: 'todo',
    subPhase: 'ready',
    status: 'pending',
    priority: 'normal',
    workspaceId: 'ws-alpha',
    workspacePath: '/workspace/alpha',
    workspaceLabel: 'alpha',
    sortOrder: 0,
    writeGate: 'unlocked',
    reuseSession: false,
    tags: [],
    planRevision: 0,
    createdAt: now - 5_000,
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
    ...overrides,
  }
}

function buildTagScopeSnapshot(): BoardSnapshot {
  const now = Date.now()
  return {
    revision: 1,
    serverTime: now,
    timeZone: 'UTC',
    sessionDefaultPermission: 'read-only',
    maxConcurrentLaunches: 3,
    workspaces: [
      {
        id: 'ws-alpha',
        name: 'Alpha Repo',
        rootPath: '/workspace/alpha',
        folderPaths: ['/workspace/alpha'],
        source: 'custom',
        createdAt: now - 10_000,
      },
      {
        id: 'ws-beta',
        name: 'Beta Repo',
        rootPath: '/workspace/beta',
        folderPaths: ['/workspace/beta'],
        source: 'custom',
        createdAt: now - 10_000,
      },
    ],
    activeWorkspacePaths: ['/workspace/alpha'],
    recentConversations: [],
    counts: { needs_you: 0, active: 0, on_hold: 0, todo: 2, closed: 1, archived: 1, dueReminders: 0 },
    tasks: [
      makeTask({
        id: 't-open-alpha',
        title: 'Active Alpha Feature',
        phase: 'todo',
        subPhase: 'ready',
        tags: [{ name: 'active-alpha' }, { name: 'shared' }],
      }),
      makeTask({
        id: 't-open-beta',
        title: 'Active Beta Task',
        phase: 'todo',
        subPhase: 'draft',
        workspaceId: 'ws-beta',
        workspacePath: '/workspace/beta',
        workspaceLabel: 'beta',
        tags: [{ name: 'active-beta' }],
      }),
      makeTask({
        id: 't-closed-alpha',
        title: 'Finished Alpha Sprint',
        phase: 'closed',
        subPhase: 'done',
        status: 'done',
        completedAt: now - 2_000,
        tags: [{ name: 'closed-only-tag' }, { name: 'shared' }],
      }),
      makeTask({
        id: 't-archived-alpha',
        title: 'Old Archived Milestone',
        phase: 'closed',
        subPhase: 'done',
        status: 'done',
        completedAt: now - 86_400_000,
        archivedAt: now - 86_000_000,
        tags: [{ name: 'archived-only-tag' }],
      }),
    ],
  }
}

describe('Active-scoped tag filter and ListView tag grouping', () => {
  it('excludes closed and archived tags from filter popover in normal mode, scopes by workspace, and switches cleanly in archived mode', async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch

    render(<App initialSnapshot={buildTagScopeSnapshot()} />)
    fireEvent.click(screen.getByRole('button', { name: /List|列表/i }))

    // Open Filter & Settings popover
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i }))
    const tagSec = screen.getByTestId('filter-tags-section')

    // Normal mode shows ONLY tags from open, non-archived tasks
    expect(within(tagSec).getByRole('button', { name: '#active-alpha' })).toBeInTheDocument()
    expect(within(tagSec).getByRole('button', { name: '#active-beta' })).toBeInTheDocument()
    expect(within(tagSec).getByRole('button', { name: '#shared' })).toBeInTheDocument()
    expect(within(tagSec).queryByRole('button', { name: '#closed-only-tag' })).not.toBeInTheDocument()
    expect(within(tagSec).queryByRole('button', { name: '#archived-only-tag' })).not.toBeInTheDocument()

    // Filtering by workspace hides other workspaces' tags
    const wsSelect = screen.getByLabelText(/Workspace|工作区/i)
    fireEvent.click(wsSelect)
    const wsListbox = screen.getByRole('listbox', { name: /Workspace|工作区/i })
    fireEvent.click(within(wsListbox).getByRole('option', { name: /Alpha/i }))
    expect(within(tagSec).getByRole('button', { name: '#active-alpha' })).toBeInTheDocument()
    expect(within(tagSec).queryByRole('button', { name: '#active-beta' })).not.toBeInTheDocument()

    // Switching to Archived view exposes archived tasks' tags only
    fireEvent.click(screen.getByRole('button', { name: /Archived|已归档/i }))
    const archivedTagSec = screen.getByTestId('filter-tags-section')
    expect(within(archivedTagSec).getByRole('button', { name: '#archived-only-tag' })).toBeInTheDocument()
    expect(within(archivedTagSec).queryByRole('button', { name: '#active-alpha' })).not.toBeInTheDocument()

    // Select archived-only tag, then exit Archived view -> stale selectedTag auto-clears instead of stranding on 0 results
    fireEvent.click(within(archivedTagSec).getByRole('button', { name: '#archived-only-tag' }))
    expect(screen.getByText('Old Archived Milestone')).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: /^Archived$|^已归档$/i })[0])
    await waitFor(() => {
      expect(screen.getByText('Active Alpha Feature')).toBeInTheDocument()
    })
  })

  it('folds closed tasks into a collapsed Completed bucket in ListView By Tag while keeping historical tag grouping in Archived mode', () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch

    render(<App initialSnapshot={buildTagScopeSnapshot()} />)
    fireEvent.click(screen.getByRole('button', { name: /List|列表/i }))
    const listView = screen.getByTestId('list-view')

    fireEvent.click(within(listView).getByRole('button', { name: /By Tag|按标签/i }))

    // Open tasks create tag groups; closed-only tags do NOT leak as top-level tag categories
    expect(within(listView).getByText('#active-alpha')).toBeInTheDocument()
    expect(within(listView).getByText('#active-beta')).toBeInTheDocument()
    expect(within(listView).getByText('#shared')).toBeInTheDocument()
    expect(within(listView).queryByText('#closed-only-tag')).not.toBeInTheDocument()
    expect(within(listView).queryByText('#archived-only-tag')).not.toBeInTheDocument()

    // Closed task is folded in the bottom Completed group (collapsed by default)
    const completedHeader = within(listView).getByText(/已收尾|Completed/)
    expect(completedHeader).toBeInTheDocument()
    expect(within(listView).queryByText('Finished Alpha Sprint')).not.toBeInTheDocument()

    // Expanding Completed reveals the closed task cleanly
    fireEvent.click(completedHeader)
    expect(within(listView).getByText('Finished Alpha Sprint')).toBeInTheDocument()

    // Switching to Archived view still groups archived tasks by their historical tags
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i }))
    fireEvent.click(screen.getByRole('button', { name: /Archived|已归档/i }))
    expect(within(listView).getByText('#archived-only-tag')).toBeInTheDocument()
    expect(within(listView).getByText('Old Archived Milestone')).toBeInTheDocument()
  })

  it('excludes ignored tasks from tag filter, sorts by frequency, and collapses overflow beyond 10 tags', () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch
    const base = buildTagScopeSnapshot()
    const now = base.serverTime
    const manyTags = Array.from({ length: 12 }, (_, idx) => ({ name: `topic-${String(idx + 1).padStart(2, '0')}` }))
    base.tasks = [
      makeTask({
        id: 't-pop-1',
        title: 'Popular 1',
        tags: [{ name: 'popular' }, manyTags[0], manyTags[1]],
      }),
      makeTask({
        id: 't-pop-2',
        title: 'Popular 2',
        tags: [{ name: 'popular' }, ...manyTags.slice(2)],
      }),
      makeTask({
        id: 't-ignored',
        title: 'Ignored Task',
        tags: [{ name: 'ignored-only-tag' }],
        userMarks: { taskId: 't-ignored', ignoredAt: now - 1000, updatedAt: now - 1000 },
      }),
    ]

    render(<App initialSnapshot={base} />)
    fireEvent.click(screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i }))
    const tagSec = screen.getByTestId('filter-tags-section')

    // Ignored task tag is hidden
    expect(within(tagSec).queryByRole('button', { name: '#ignored-only-tag' })).not.toBeInTheDocument()

    // Most frequent tag ('#popular') appears first, overflow is collapsed behind toggle
    const tagButtons = within(tagSec).getAllByRole('button').filter((b) => b.textContent?.startsWith('#'))
    expect(tagButtons[0]).toHaveTextContent('#popular')
    expect(tagButtons).toHaveLength(10)

    const expandToggle = within(tagSec).getByTestId('filter-tags-expand-toggle')
    expect(expandToggle).toHaveTextContent(/\+3/)
    fireEvent.click(expandToggle)

    const expandedButtons = within(tagSec).getAllByRole('button').filter((b) => b.textContent?.startsWith('#'))
    expect(expandedButtons).toHaveLength(13)
  })
})
