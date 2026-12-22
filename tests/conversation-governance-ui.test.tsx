// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/client/App.tsx'
import { boardApi } from '../src/client/api.ts'
import type { ConversationCleanupResult } from '../src/core/conversation-cleanup.ts'
import type { BoardSnapshot } from '../src/core/types.ts'

const originalFetch = globalThis.fetch

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  globalThis.fetch = originalFetch
  try {
    globalThis.localStorage?.clear()
  } catch {
    // ignore
  }
})

function buildSnapshotWithFinishedConversation(): BoardSnapshot {
  const now = Date.now()
  return {
    revision: 1,
    serverTime: now,
    timeZone: 'UTC',
    sessionDefaultPermission: 'read-only',
    maxConcurrentLaunches: 3,
    workspaces: [],
    activeWorkspacePaths: [],
    recentConversations: [],
    counts: { needs_you: 0, active: 0, on_hold: 0, todo: 0, closed: 1, archived: 0, dueReminders: 0 },
    tasks: [
      {
        id: 't-closed-1',
        title: 'Finished Sidebar Task',
        description: '',
        prompt: '',
        phase: 'closed',
        subPhase: 'done',
        status: 'done',
        priority: 'normal',
        sortOrder: 0,
        writeGate: 'unlocked',
        reuseSession: false,
        tags: [],
        planRevision: 0,
        createdAt: now - 3600_000,
        updatedAt: now - 1000,
        completedAt: now - 1000,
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
        conversations: [
          {
            taskId: 't-closed-1',
            conversationId: 'conv-done-1',
            role: 'primary',
            linkedAt: now - 2000,
          },
          {
            taskId: 't-closed-1',
            conversationId: 'conv-origin-1',
            role: 'origin',
            linkedAt: now - 3000,
          },
        ],
        executions: [],
      },
    ],
  }
}

function response(overrides: Partial<ConversationCleanupResult>): ConversationCleanupResult {
  return {
    ok: true, available: true, dryRun: true, scannedTasks: 1, candidateCount: 0,
    candidateIds: [], archivedIds: [], alreadyArchivedIds: [], missingIds: [], skippedIds: [],
    failedIds: [], errors: [], ...overrides,
  }
}

function openSettings() {
  globalThis.localStorage.setItem('agy-board:locale', 'zh')
  render(<App initialSnapshot={buildSnapshotWithFinishedConversation()} />)
  fireEvent.click(screen.getByRole('button', { name: '筛选与设置' }))
  return screen.getByTestId('gov-cleanup-finished')
}

describe('Sidebar governance controls in Filter & Settings popover', () => {
  it('toggles governance preferences and triggers one-click cleanup for finished conversations', async () => {
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
      calls.push({ url, body })
      if (url === '/api/conversations/governance/update') {
        return new Response(
          JSON.stringify({
            ok: true,
            config: {
              autoRename: true,
              titlePrefix: '[Board]',
              autoTag: true,
              autoGroup: false,
              conversationGroupId: 'agy-board',
              autoArchiveOnFinish: true,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url === '/api/conversations/cleanup-finished') {
        return new Response(
          JSON.stringify({
            ok: true,
            available: true,
            dryRun: body?.dryRun === true,
            scannedTasks: 1,
            candidateCount: 1,
            candidateIds: ['conv-done-1'],
            alreadyArchivedIds: [],
            missingIds: [],
            archivedIds: body?.dryRun ? [] : ['conv-done-1'],
            skippedIds: [],
            failedIds: [],
            errors: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    render(<App initialSnapshot={buildSnapshotWithFinishedConversation()} />)

    // Open Filters & Settings popover
    const filterBtn = screen.getByRole('button', { name: /Filters & Settings|筛选与设置/i })
    fireEvent.click(filterBtn)

    const groupToggle = screen.getByTestId('gov-toggle-group')
    expect(groupToggle).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(groupToggle)

    await waitFor(() => {
      expect(calls.some((c) => c.url === '/api/conversations/governance/update' && c.body?.autoGroup === false)).toBe(
        true,
      )
      expect(groupToggle).toHaveAttribute('aria-pressed', 'false')
    })

    const cleanupBtn = screen.getByTestId('gov-cleanup-finished')
    await waitFor(() => expect(cleanupBtn.textContent).toContain('(1)'))
    expect(calls.filter(c => c.url.endsWith('/cleanup-finished')).map(c => c.body)).toEqual([
      { dryRun: true, taskIds: ['t-closed-1'] },
    ])
    fireEvent.click(cleanupBtn)

    await waitFor(() => {
      expect(calls.filter(c => c.url.endsWith('/cleanup-finished')).at(-1)?.body).toEqual({
        dryRun: false, taskIds: ['t-closed-1'], conversationIds: ['conv-done-1'],
      })
      expect(cleanupBtn).toBeDisabled()
      expect(cleanupBtn).toHaveTextContent(/本次归档 1|Archived 1/)
    })
  })

  it('never shows the raw link count while checking and never writes on refresh', async () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => 'id-' + i)
    const api = vi.spyOn(boardApi, 'cleanupFinishedConversations').mockResolvedValue(response({
      alreadyArchivedIds: ids(26), missingIds: ids(16), skippedIds: ids(2),
    }))
    const button = openSettings()
    expect(button).toBeDisabled()
    expect(button).toHaveTextContent('正在核对')
    await screen.findByText('已归档 26 · 已失效 16 · 已保护 2')
    expect(button).toHaveTextContent('暂无待清理会话')
    expect(button).toBeDisabled()
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('button', { name: '重新检查会话' }))
    await screen.findByText('暂无待清理会话')
    expect(api).toHaveBeenCalledTimes(2)
    expect(api.mock.calls.every(([opts]) => opts?.dryRun === true)).toBe(true)
  })

  it('keeps per-chat explanations visible and retries only the failed archive', async () => {
    const ids = ['conv-done-1', 'conv-done-2']
    const api = vi.spyOn(boardApi, 'cleanupFinishedConversations')
      .mockResolvedValueOnce(response({
        candidateCount: 2, candidateIds: ids, missingIds: ['past'], failedIds: ['conv-unknown'],
        errors: [{ conversationId: 'conv-unknown', stage: 'check', error: 'Timeout', reason: 'timeout' }],
      }))
      .mockResolvedValueOnce(response({
        dryRun: false, candidateCount: 2, candidateIds: ids, archivedIds: [ids[1]], failedIds: [ids[0]],
        errors: [{ conversationId: ids[0], stage: 'archive', error: 'Denied', reason: 'permission', status: 403 }],
      }))
      .mockResolvedValueOnce(response({
        dryRun: false, candidateCount: 1, candidateIds: [ids[0]], archivedIds: [ids[0]],
      }))
    const button = openSettings()
    await screen.findByText(/核对失败.*超时/)
    expect(button).toHaveTextContent('(2)')
    fireEvent.click(button)
    await screen.findByText(/归档失败.*权限.*403/)
    expect(screen.getByRole('alert')).toHaveTextContent('Finished Sidebar Task')
    expect(screen.getByRole('alert')).toHaveTextContent('请求超时')
    expect(screen.getByText('已归档 1 · 已失效 1')).toBeInTheDocument()
    expect(button).toHaveTextContent('重试归档 (1)')
    fireEvent.click(button)
    await screen.findByText('已归档 2 · 已失效 1')
    expect(api.mock.calls.at(-1)?.[0]?.conversationIds).toEqual([ids[0]])
    expect(button).toBeDisabled()
    expect(screen.queryByText(/归档失败.*权限/)).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('请求超时')
  })

  it('leaves empty workspaces offline when opening settings or requesting another check', () => {
    const api = vi.spyOn(boardApi, 'cleanupFinishedConversations')
    const snapshot = buildSnapshotWithFinishedConversation()
    snapshot.tasks = []
    globalThis.localStorage.setItem('agy-board:locale', 'en')
    render(<App initialSnapshot={snapshot} />)
    fireEvent.click(screen.getByRole('button', { name: 'Filters & Settings' }))
    expect(screen.getByTestId('gov-cleanup-finished')).toHaveTextContent('No chats to archive')
    expect(screen.getByRole('button', { name: 'Check chats again' })).toBeDisabled()
    expect(api).not.toHaveBeenCalled()
  })

  it('distinguishes an unreachable service from an empty board and supports a fresh check', async () => {
    vi.spyOn(boardApi, 'cleanupFinishedConversations')
      .mockRejectedValueOnce(new Error('Connection refused'))
      .mockResolvedValueOnce(response({ candidateCount: 1, candidateIds: ['conv-done-1'] }))
    const button = openSettings()
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection refused')
    expect(button).toBeDisabled()
    expect(button).not.toHaveTextContent('暂无待清理会话')
    fireEvent.click(screen.getByRole('button', { name: '重新检查会话' }))
    await waitFor(() => expect(button).toBeEnabled())
    expect(button).toHaveTextContent('(1)')
  })

  it('ignores a delayed preview from the previous workspace and only submits the visible selection', async () => {
    let finishPreview!: (report: ConversationCleanupResult) => void
    const all = new Promise<ConversationCleanupResult>(resolve => { finishPreview = resolve })
    const api = vi.spyOn(boardApi, 'cleanupFinishedConversations')
      .mockReturnValueOnce(all)
      .mockResolvedValueOnce(response({ candidateCount: 1, candidateIds: ['one-chat'] }))
      .mockResolvedValueOnce(response({ dryRun: false, candidateCount: 1, candidateIds: ['one-chat'], archivedIds: ['one-chat'] }))
    const snapshot = buildSnapshotWithFinishedConversation()
    snapshot.workspaces = ['one', 'two'].map(id => ({
      id, name: 'Project ' + id, rootPath: id, folderPaths: [id], source: 'custom', createdAt: 1,
    }))
    snapshot.tasks = snapshot.workspaces.map(({ id }) => ({
      ...snapshot.tasks[0], id, workspaceId: id,
      conversations: [{ role: 'primary', taskId: id, conversationId: id + '-chat', linkedAt: 1 }],
    }))
    globalThis.localStorage.setItem('agy-board:locale', 'zh')
    render(<App initialSnapshot={snapshot} />)
    fireEvent.click(screen.getByRole('button', { name: '筛选与设置' }))
    fireEvent.click(within(screen.getByTestId('filter-popover')).getByRole('button', { name: '工作区' }))
    fireEvent.click(await screen.findByRole('option', { name: /Project one/ }))
    const button = await screen.findByTestId('gov-cleanup-finished')
    await waitFor(() => expect(button).toHaveTextContent('(1)'))
    await act(async () => finishPreview(response({ candidateCount: 2, candidateIds: ['one-chat', 'two-chat'] })))
    expect(button).toHaveTextContent('(1)')
    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveTextContent('本次归档 1'))
    expect(api.mock.calls.at(-1)?.[0]).toEqual({ taskIds: ['one'], dryRun: false, conversationIds: ['one-chat'] })
  })
})
