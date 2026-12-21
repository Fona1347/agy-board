// @vitest-environment jsdom
import { samplePath } from './fixture-paths.ts'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/client/App.tsx'
import type { BoardSnapshot, TaskRecord } from '../src/core/types.ts'
import { createCardAppController, type CardTask, type ToolResultLike } from '../src/mcp-app/card-ui.ts'

const originalFetch = globalThis.fetch

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  delete window.sidecar
  window.history.replaceState(null, '', '/')
  try {
    globalThis.localStorage?.clear()
    globalThis.sessionStorage?.clear()
  } catch {
    // ignore
  }
})

function makeCardTask(overrides: Partial<CardTask> = {}): CardTask {
  return {
    id: 'task-card-1',
    title: 'Upgrade MCP App Card',
    description: 'Concise brief for inline card.',
    userNotes: 'Human override: keep draft approval gated.',
    prompt: '## Plan\n1. Register board_create UI\n2. Add focus signal',
    phase: 'todo',
    subPhase: 'draft',
    priority: 'high',
    workspaceId: 'ws-board',
    workspacePath: samplePath('Projects/agy-board'),
    workspaceLabel: 'agy-board',
    nextAction: 'Review draft in sidebar',
    writeGate: 'unlocked',
    planRevision: 2,
    tags: [{ name: 'mcp-app' }],
    subgoals: [
      { id: 'sg-1', title: 'Attach resourceUri', required: true, status: 'open' },
      { id: 'sg-2', title: 'Add tests', required: true, status: 'done' },
    ],
    subgoalRollup: { total: 2, done: 1, requiredTotal: 2, requiredDone: 1 },
    refs: [{ kind: 'file', target: 'src/entry/mcp.ts', label: 'MCP Entry' }],
    ...overrides,
  }
}

function makeBoardSnapshot(tasks: TaskRecord[]): BoardSnapshot {
  const now = Date.now()
  return {
    revision: 1,
    serverTime: now,
    timeZone: 'Asia/Shanghai',
    sessionDefaultPermission: 'read-only',
    maxConcurrentLaunches: 3,
    workspaces: [
      {
        id: 'ws-board',
        name: 'agy-board',
        rootPath: samplePath('Projects/agy-board'),
        folderPaths: [samplePath('Projects/agy-board')],
        antigravityProjectId: 'ws-board',
        source: 'antigravity',
        createdAt: now - 10_000,
      },
    ],
    activeWorkspacePaths: [samplePath('Projects/agy-board')],
    activeProjectId: 'ws-board',
    recentConversations: [],
    counts: {
      needs_you: 0,
      active: 0,
      on_hold: 0,
      todo: tasks.length,
      closed: 0,
      archived: 0,
      dueReminders: 0,
    },
    tasks,
  }
}

function makeDomainTask(id: string, title: string): TaskRecord {
  const now = Date.now()
  return {
    id,
    title,
    description: `Brief for ${title}`,
    userNotes: '',
    prompt: `Contract for ${title}`,
    phase: 'todo',
    subPhase: 'ready',
    status: 'pending',
    priority: 'normal',
    workspaceId: 'ws-board',
    workspacePath: samplePath('Projects/agy-board'),
    workspaceLabel: 'agy-board',
    sortOrder: 0,
    writeGate: 'unlocked',
    reuseSession: true,
    tags: [],
    planRevision: 1,
    createdAt: now - 5000,
    updatedAt: now - 1000,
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
    comments: [],
  }
}

describe('MCP App interactive card UI (card-ui.ts)', () => {
  it.each(['approve-draft', 'approve-and-dispatch'])('ties %s to both the plan and the access shown', async action => {
    const root = document.body.appendChild(document.createElement('div'))
    const callTool = vi.fn(async () => ({ structuredContent: { ok: true, task: makeCardTask({ subPhase: 'ready' }) } }))
    const controller = createCardAppController({ root, callTool, locale: 'en' })
    const task = makeCardTask({ permission: 'workspace-write', planReceipt: 'plan-A', approvalDigest: 'grant-A' })
    const show = (updated: CardTask) => controller.handleToolResult({ structuredContent: { ok: true, task: updated } })
    const approve = () => root.querySelector('[data-action="' + action + '"]') as HTMLButtonElement
    const check = () => root.querySelector('[data-role="review-access"]') as HTMLInputElement
    show(task)
    expect(approve().disabled).toBe(true)
    fireEvent.click(check())
    expect(approve().disabled).toBe(false)
    show({ ...task, prompt: 'An entirely different report', planReceipt: 'plan-B' })
    expect(check().checked).toBe(false)
    expect(approve().disabled).toBe(true)
    fireEvent.click(check())
    fireEvent.click(approve())
    await waitFor(() => expect(callTool).toHaveBeenCalledWith(
      action === 'approve-draft' ? 'board_app_approve_draft' : 'board_app_approve_and_dispatch',
      expect.objectContaining({ taskId: task.id, planReceipt: 'plan-B', approvalDigest: 'grant-A' }),
    ))
    root.remove()
  })

  it.each(['title', 'userNotes'] as const)('retains a rejected %s edit until explicit reconciliation', async field => {
    const root = document.createElement('div')
    const notes = field === 'userNotes'
    const before = makeCardTask({ textReceipts: { [field]: 'old' } })
    const after = { ...before, [field]: 'Peer', textReceipts: { [field]: 'new' } }
    const callTool = vi.fn(async (name: string, args: Record<string, unknown>): Promise<ToolResultLike> => {
      if (name === 'board_get') return { structuredContent: { task: after } }
      const key = notes ? args.noteReceipt : (args.textReceipts as Record<string, string>).title
      if (key === 'old') return { isError: true, content: [{ type: 'text', text: 'text-changed' }] }
      return { structuredContent: { task: { ...after, [field]: args[field] } } }
    })
    const controller = createCardAppController({ root, callTool, locale: 'en' })
    const action = (name: string) => root.querySelector('[data-action="' + name + '"]')!
    const save = () => action(notes ? 'save-user-notes' : 'save-edit')
    const editor = () => root.querySelector('[name="' + field + '"]')!
    controller.handlePayload({ task: before })
    fireEvent.click(action(notes ? 'edit-user-notes' : 'toggle-edit'))
    fireEvent.input(editor(), { target: { value: 'Local' } })
    fireEvent.click(save())
    await waitFor(() => expect(action('keep-local')).toBeEnabled())
    expect(root.querySelector('[role="alert"]')).toHaveTextContent('Peer')
    expect(editor()).toHaveValue('Local')
    expect(save()).toBeDisabled()
    fireEvent.click(action('keep-local'))
    expect(callTool).toHaveBeenCalledTimes(2)
    fireEvent.click(save())
    await waitFor(() => expect(controller.getState().task?.[field]).toBe('Local'))
    expect(callTool).toHaveBeenLastCalledWith(notes ? 'board_app_save_user_notes' : 'board_update',
      notes ? { taskId: before.id, userNotes: 'Local', noteReceipt: 'new' }
        : { taskId: before.id, title: 'Local', textReceipts: { title: 'new' } })
  })

  it('merges untouched fields without sending them back, and rechecks a newer conflicting edit', async () => {
    const root = document.createElement('div')
    const task = makeCardTask({ textReceipts: { title: 'a', description: 'd1' } })
    const callTool = vi.fn(async () => ({ structuredContent: { task } }))
    const controller = createCardAppController({ root, callTool, locale: 'en' })
    const show = (title: string) => controller.handlePayload({ task: {
      ...task, title, prompt: 'Peer plan', textReceipts: { title, description: 'd1' },
    } })
    const action = (name: string) => root.querySelector('[data-action="' + name + '"]')!
    controller.handlePayload({ task })
    fireEvent.click(action('toggle-edit'))
    fireEvent.input(root.querySelector('[name="title"]')!, { target: { value: 'Local' } })
    fireEvent.input(root.querySelector('[name="description"]')!, { target: { value: 'My brief' } })
    show('Other')
    expect(root.querySelector('[name="prompt"]')).toHaveValue('Peer plan')
    expect(action('save-edit')).toBeDisabled()
    fireEvent.click(action('keep-local'))
    show('Newer')
    expect(action('save-edit')).toBeDisabled()
    expect(callTool).not.toHaveBeenCalled()
    fireEvent.click(action('use-latest'))
    expect(root.querySelector('[name="title"]')).toHaveValue('Newer')
    fireEvent.click(action('save-edit'))
    await waitFor(() => expect(callTool).toHaveBeenCalledWith('board_update', {
      taskId: task.id, description: 'My brief', textReceipts: { description: 'd1' },
    }))
  })

  it('supports direct visibility:app draft approval/run, inline userNotes save, custom priority popover (no native select), and anti-misfire subgoal inspector', async () => {
    const root = document.createElement('div')
    document.body.appendChild(root)

    let current = makeCardTask()
    const calls: Array<{ name: string; args: Record<string, unknown> }> = []
    const callTool = vi.fn(async (name: string, args: Record<string, unknown>): Promise<ToolResultLike> => {
      calls.push({ name, args })
      if (name === 'board_update') {
        current = {
          ...current,
          title: (args.title as string) ?? current.title,
          description: (args.description as string) ?? current.description,
          nextAction: args.nextAction === null ? undefined : ((args.nextAction as string) ?? current.nextAction),
          prompt: (args.prompt as string) ?? current.prompt,
          priority: (args.priority as CardTask['priority']) ?? current.priority,
        }
        return { structuredContent: { ok: true, task: current } }
      }
      if (name === 'board_app_save_user_notes') {
        current = { ...current, userNotes: String(args.userNotes ?? '') }
        return { structuredContent: { ok: true, task: current } }
      }
      if (name === 'board_app_approve_draft') {
        current = { ...current, phase: 'todo', subPhase: 'ready' }
        return { structuredContent: { ok: true, task: current } }
      }
      if (name === 'board_app_approve_and_dispatch') {
        current = { ...current, phase: 'active', subPhase: 'running' }
        return { structuredContent: { ok: true, conversationId: 'conv-run-999', task: current } }
      }
      if (name === 'board_subgoal_update') {
        if (!args.subgoalId) {
          const added = {
            id: 'sg-3',
            title: String(args.title),
            required: args.required !== false,
            status: 'open' as const,
          }
          current = {
            ...current,
            subgoals: [...(current.subgoals ?? []), added],
            subgoalRollup: { total: 3, done: 1, requiredTotal: 3, requiredDone: 1 },
          }
        } else {
          current = {
            ...current,
            subgoals: (current.subgoals ?? []).map((s) =>
              s.id === args.subgoalId
                ? {
                    ...s,
                    status: (args.status as typeof s.status) ?? s.status,
                    required: args.required !== undefined ? Boolean(args.required) : s.required,
                  }
                : s,
            ),
            subgoalRollup: { total: 2, done: 2, requiredTotal: 2, requiredDone: 2 },
          }
        }
        return { structuredContent: { ok: true, task: current } }
      }
      if (name === 'board_card') {
        return {
          structuredContent: {
            ok: true,
            task: current,
            focusRequest: { taskId: current.id, nonce: 'n-1', ts: Date.now() },
          },
        }
      }
      return { structuredContent: { ok: true, task: current } }
    })

    const controller = createCardAppController({ root, callTool, locale: 'zh' })
    controller.handleToolResult({ structuredContent: { ok: true, task: current } })

    // Zero native <select> elements
    expect(root.querySelectorAll('select')).toHaveLength(0)

    // 3-layer separation visible: Brief + Human Notes + expandable Contract
    expect(root.textContent).toContain('Upgrade MCP App Card')
    expect(root.textContent).toContain('Concise brief for inline card.')
    expect(root.querySelector('[data-testid="human-notes-box"]')?.textContent).toContain(
      'Human override: keep draft approval gated.',
    )
    expect(root.querySelector('[data-testid="details-panel"]')).toBeNull()

    // Expand details reveals Execution Contract + Refs
    fireEvent.click(root.querySelector('[data-action="toggle-details"]')!)
    expect(root.querySelector('[data-testid="details-panel"]')?.textContent).toContain('Register board_create UI')
    expect(root.querySelector('[data-testid="details-panel"]')?.textContent).toContain('src/entry/mcp.ts')

    // Inline userNotes edit calls board_app_save_user_notes (NEVER model-visible board_update)
    fireEvent.click(root.querySelector('[data-action="edit-user-notes"]')!)
    fireEvent.input(root.querySelector('textarea[name="userNotes"]')!, {
      target: { value: 'Edited directly from card.' },
    })
    fireEvent.click(root.querySelector('[data-action="save-user-notes"]')!)
    await waitFor(() => {
      expect(
        calls.some(
          (c) => c.name === 'board_app_save_user_notes' && c.args.userNotes === 'Edited directly from card.',
        ),
      ).toBe(true)
    })

    // Custom priority popover (replaces native select) saves via board_update
    fireEvent.click(root.querySelector('[data-testid="card-prio-btn"]')!)
    const menu = root.querySelector('[data-testid="card-prio-menu"]')!
    fireEvent.click(menu.querySelector('[data-prio-value="urgent"]')!)
    await waitFor(() => {
      expect(calls.some((c) => c.name === 'board_update' && c.args.priority === 'urgent')).toBe(true)
    })

    // Direct draft approve & dispatch directly from inline card (NEVER model-visible board_transition)
    fireEvent.click(root.querySelector('[data-action="approve-draft"]')!)
    await waitFor(() => {
      expect(calls.some((c) => c.name === 'board_app_approve_draft' && c.args.taskId === 'task-card-1')).toBe(true)
    })
    expect(calls.some((c) => c.name === 'board_transition')).toBe(false)

    // Re-seed as draft to test approve-and-dispatch single click
    current = makeCardTask({ planReceipt: 'shown-version' })
    controller.handleToolResult({ structuredContent: { ok: true, task: current } })
    fireEvent.click(root.querySelector('[data-action="approve-and-dispatch"]')!)
    await waitFor(() => {
      expect(calls.some((c) => c.name === 'board_app_approve_and_dispatch' && c.args.taskId === 'task-card-1')).toBe(true)
    })

    // Inline edit form updates title/brief/prompt via board_update
    fireEvent.click(root.querySelector('[data-action="toggle-edit"]')!)
    const form = root.querySelector('[data-testid="inline-edit-form"]')!
    fireEvent.input(form.querySelector('input[name="title"]')!, { target: { value: 'Renamed Card Title' } })
    fireEvent.input(form.querySelector('textarea[name="description"]')!, {
      target: { value: 'Updated concise brief.' },
    })
    fireEvent.click(form.querySelector('[data-action="save-edit"]')!)
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.name === 'board_update' &&
            c.args.title === 'Renamed Card Title' &&
            c.args.description === 'Updated concise brief.',
        ),
      ).toBe(true)
    })
    expect(root.textContent).toContain('Renamed Card Title')

    // Anti-misfire: clicking row body opens card-step-inspector WITHOUT calling board_subgoal_update
    const sgCallsBefore = calls.filter((c) => c.name === 'board_subgoal_update').length
    fireEvent.click(root.querySelector('[data-role="subgoal-body"][data-sub-id="sg-1"]')!)
    expect(root.querySelector('[data-role="card-step-inspector"]')).not.toBeNull()
    expect(calls.filter((c) => c.name === 'board_subgoal_update').length).toBe(sgCallsBefore)

    // Subgoal checkbox ONLY toggles done via board_subgoal_update
    const sgCheckbox = root.querySelector('input.sg-check[aria-label="Attach resourceUri"]') as HTMLInputElement
    fireEvent.click(sgCheckbox)
    await waitFor(() => {
      expect(
        calls.some((c) => c.name === 'board_subgoal_update' && c.args.subgoalId === 'sg-1' && c.args.status === 'done' && c.args.planReceipt === 'shown-version'),
      ).toBe(true)
    })

    // Quick add subgoal via input + button
    const addInput = root.querySelector('.sg-add-row input') as HTMLInputElement
    fireEvent.input(addInput, { target: { value: 'Verify build bundle' } })
    fireEvent.click(root.querySelector('[data-action="add-subgoal"]')!)
    await waitFor(() => {
      expect(
        calls.some((c) => c.name === 'board_subgoal_update' && c.args.title === 'Verify build bundle'),
      ).toBe(true)
    })

    root.remove()
  })

  it.each(['draft', 'ready', 'permission_pending'] as const)('does not approve or launch %s from either editor', async subPhase => {
    const task = makeCardTask({ subPhase, phase: subPhase === 'permission_pending' ? 'needs_you' : 'todo',
      permission: 'workspace-write', approvalDigest: 'grant', planReceipt: 'current' })
    const root = document.createElement('div')
    document.body.appendChild(root)
    try {
      const callTool = vi.fn(async () => ({ structuredContent: { task } }))
      const controller = createCardAppController({ root, callTool, locale: 'en' })
      controller.handleToolResult({ structuredContent: { ok: true, task } })
      const find = (name: string) => root.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!
      const buttons = () => subPhase === 'draft' ? [find('approve-draft'), find('approve-and-dispatch')]
        : subPhase === 'ready' ? [find('dispatch')] : Array.from(root.querySelectorAll('[data-action=confirm-permission]'))
      if (subPhase === 'draft') fireEvent.click(root.querySelector('[data-role=review-access]')!)
      expect(buttons()).toHaveLength(subPhase === 'ready' ? 1 : 2)
      buttons().forEach(b => expect(b).toBeEnabled())
      fireEvent.click(find('toggle-edit'))
      buttons().forEach(b => expect(b).toBeDisabled())
      expect(find('edit-user-notes')).toBeDisabled()
      fireEvent.click(find('toggle-edit'))
      fireEvent.click(find('edit-user-notes'))
      expect(find('toggle-edit')).toBeDisabled()
      buttons().forEach(b => expect(b).toBeDisabled())
      expect(callTool).not.toHaveBeenCalled()
    } finally { root.remove() }
  })

  it('keeps pending gate and step text out of approvals, even after a failed write or refresh', async () => {
    const root = document.body.appendChild(document.createElement('div'))
    try {
      const callTool = vi.fn(async () => ({ isError: true, content: [{ type: 'text' as const, text: 'Save rejected' }] }))
      const controller = createCardAppController({ root, callTool, locale: 'en' })
      const task = makeCardTask({ planReceipt: 'current' })
      const show = (updated: CardTask) => controller.handleToolResult({ structuredContent: { ok: true, task: updated } })
      show(task)
      const approve = () => root.querySelector('[data-action=approve-draft]')!
      fireEvent.click(root.querySelector('[data-role=subgoal-body]')!)
      const check = () => root.querySelector('[data-role=card-step-inspector] textarea')!
      expect(approve()).toBeEnabled()
      fireEvent.input(check(), { target: { value: 'node --version' } })
      expect(approve()).toBeDisabled()
      fireEvent.click(within(root).getByText('Save check'))
      await waitFor(() => expect(root).toHaveTextContent('Save rejected'))
      expect(check()).toHaveValue('node --version')
      expect(approve()).toBeDisabled()
      fireEvent.click(root.querySelector('[data-action=cancel-check]')!)
      expect(check()).toHaveValue('')
      expect(approve()).toBeEnabled()
      fireEvent.click(root.querySelector('[data-role=card-step-inspector] [aria-pressed=false]')!)
      expect(approve()).toBeDisabled()
      fireEvent.click(root.querySelector('[data-action=cancel-check]')!)
      const add = () => root.querySelector('.sg-add-row input')!
      fireEvent.input(add(), { target: { value: 'Check units' } })
      expect(approve()).toBeDisabled()
      show({ ...task, priority: 'low' })
      expect(add()).toHaveValue('Check units')
      expect(approve()).toBeDisabled()
      show({ ...task, id: 'different-task' })
      expect(add()).toHaveValue('')
      expect(approve()).toBeEnabled()
    } finally { root.remove() }
  })

  it('offers a link back to an unanswered question without redispatching a running branch', async () => {
    const task = makeCardTask({ phase: 'needs_you', subPhase: 'needs_input',
      executions: [{ pendingQuestions: ['first'] }, { startedAt: 10 }] })
    const root = document.createElement('div')
    const callTool = vi.fn(async () => ({ structuredContent: { task } }))
    const controller = createCardAppController({ root, callTool, locale: 'en' })
    controller.handleToolResult({ structuredContent: { ok: true, task } })
    expect(root.querySelector('[data-action="dispatch"]')).toBeNull()
    fireEvent.click(root.querySelector('[data-action="answer-question"]')!)
    await waitFor(() => expect(callTool).toHaveBeenCalledWith('board_card', { taskId: task.id, focusInBoard: true }))
  })

  it('shows a pending handoff, not a failed or passed step, while the reviewer finishes', () => {
    const task = makeCardTask({
      phase: 'active', subPhase: 'verifying', subgoals: [{
        id: 'check', title: 'Verify output', status: 'verifying', gateMode: 'review',
        lastGateReceipt: { reviewState: 'awaiting_stop', passed: false, checkedAt: 1, attempt: 1, summary: 'Checked' },
      }],
    })
    for (const locale of ['en', 'zh'] as const) {
      const root = document.createElement('div')
      const controller = createCardAppController({ root, callTool: vi.fn(), locale })
      controller.handleToolResult({ structuredContent: { ok: true, task } })
      expect(root.textContent).toContain(locale === 'en' ? 'Finishing review' : '等待复核结束')
      expect(root.querySelector('[data-action="approve-close"], [data-action="dispatch"]')).toBeNull()
    }
  })

  it('sends changed inputs to the board for inspection instead of offering acceptance or dispatch', () => {
    const root = document.createElement('div')
    const controller = createCardAppController({ root, callTool: vi.fn(), locale: 'en' })
    const task = makeCardTask({
      taskKind: 'relay', phase: 'needs_you', subPhase: 'review',
      subgoals: [{ id: 'plot', title: 'Check plot', status: 'done', staleInputs: [{ path: 'trial.csv', reason: 'changed' }] }],
      subgoalRollup: { total: 1, requiredDone: 1, done: 1, requiredTotal: 1 },
    })
    for (const card of [task, { ...task, phase: 'todo', subPhase: 'ready' },
      { ...task, taskKind: 'human', subgoals: [], researchBranches: [{ stale: true }] }]) {
      controller.handleToolResult({ structuredContent: { ok: true, task: card } })
      expect(root.querySelector('[data-action="inspect-inputs"]')).toHaveTextContent('Check inputs')
      expect(root.querySelector('[data-action="approve-close"], [data-action="complete-human"], [data-action="dispatch"]')).toBeNull()
    }
  })

  it('takes incomplete groups to the board and withholds main acceptance after a changed branch', async () => {
    const root = document.createElement('div')
    const task = makeCardTask({ taskKind: 'human', phase: 'needs_you', subPhase: 'human_turn',
      researchBranches: [{ phase: 'todo', subPhase: 'ready' }], planRevision: 2 })
    const callTool = vi.fn(async () => ({ structuredContent: { task } }))
    const controller = createCardAppController({ root, callTool, locale: 'en' })
    controller.handleToolResult({ structuredContent: { ok: true, task } })
    expect(root.querySelector('[data-action="complete-human"]')).toBeNull()
    fireEvent.click(root.querySelector('[data-action="inspect-branches"]')!)
    await waitFor(() => expect(callTool).toHaveBeenCalledWith('board_card', { taskId: task.id, focusInBoard: true }))
    const done = { ...task, researchBranches: [{ phase: 'closed', subPhase: 'done' }] }
    controller.handleToolResult({ structuredContent: { ok: true, task: done } })
    expect(root.querySelector('[data-action="complete-human"]')).not.toBeNull()
    controller.handleToolResult({ structuredContent: { ok: true, task: { ...done, conversations: [{
      role: 'reviewer', conversationId: 'peer', review: { requestedModel: 'default', verdict: 'PASS', stale: true, planRevision: 2 },
    }] } } })
    expect(root.querySelector('[data-action="complete-human"]')).toBeNull()
    expect(root.textContent).toContain('Inspect review')
  })

  it.each(['human', 'agent', 'relay'] as const)('accepts only this %s round with both displayed versions', async taskKind => {
    const task = makeCardTask({ taskKind, phase: 'needs_you', subPhase: taskKind === 'human' ? 'reminder_due' : 'review',
      subgoals: [], subgoalRollup: undefined, planReceipt: 'plan', scheduleReceipt: 'rule',
      schedule: { mode: 'cron', cron: '0 8 * * *', enabled: true, action: taskKind === 'human' ? 'remind' : 'dispatch', runCount: 1 } })
    const root = document.createElement('div')
    const callTool = vi.fn(async () => ({ structuredContent: { task: { ...task, phase: 'todo', subPhase: 'ready' } } }))
    const controller = createCardAppController({ root, callTool, locale: 'en' })
    controller.handleToolResult({ structuredContent: { ok: true, task } })
    const button = root.querySelector('[data-action="accept-round"]')!
    expect(button).toHaveTextContent(taskKind === 'human' ? 'Complete round' : 'Accept Round')
    expect(root.querySelector('[data-action="complete-human"],[data-action="approve-close"]')).toBeNull()
    fireEvent.click(button)
    await waitFor(() => expect(callTool).toHaveBeenCalledWith('board_app_accept_round', {
      taskId: task.id, planReceipt: 'plan', scheduleReceipt: 'rule',
    }))
    expect(callTool).toHaveBeenCalledTimes(1)
  })

  it('routes an incomplete, scoped, running or outdated round to the board', async () => {
    const task = makeCardTask({ taskKind: 'human', phase: 'todo', subPhase: 'ready', subgoals: [],
      subgoalRollup: undefined, planReceipt: 'plan', scheduleReceipt: 'rule',
      schedule: { mode: 'cron', cron: '0 8 * * *', enabled: true, action: 'remind', runCount: 1 } })
    const root = document.createElement('div')
    const callTool = vi.fn(async () => ({ structuredContent: { task } }))
    const controller = createCardAppController({ root, callTool, locale: 'en' })
    for (const patch of [
      { planReceipt: undefined }, { scheduleReceipt: undefined }, { executions: [{ startedAt: 1 }] },
      { runScope: { subgoalIds: ['read'], endSubgoalId: 'read', finishedAt: 1 } },
      { subgoals: [{ id: 'read', title: 'Read', status: 'open', required: true, assignee: 'human' }] },
    ]) {
      controller.handleToolResult({ structuredContent: { ok: true, task: { ...task, ...patch } } })
      if (patch.runScope) expect(root.textContent).toContain('Inspect selection')
      else expect(root.querySelector('[data-action="inspect-round"]')).toHaveTextContent('Check round')
      expect(root.querySelector('[data-action="complete-human"],[data-action="accept-round"]')).toBeNull()
    }
    fireEvent.click(root.querySelector('[data-action="inspect-round"]')!)
    await waitFor(() => expect(callTool).toHaveBeenCalledWith('board_card', { taskId: task.id, focusInBoard: true }))
  })

  it('hides Dispatch & Contract for taskKind=human and shows complete-human CTA', async () => {
    const root = document.createElement('div')
    document.body.appendChild(root)

    const humanTask = makeCardTask({
      id: 'task-human-1', planReceipt: 'personal-plan',
      title: 'Book Beamtime Slot',
      phase: 'todo',
      subPhase: 'ready',
      taskKind: 'human',
      timeSlot: '15:30-17:00',
      prompt: '',
      refs: [],
    })

    const callTool = vi.fn(async (name: string): Promise<ToolResultLike> => {
      if (name === 'board_transition') {
        return { structuredContent: { ok: true, task: { ...humanTask, phase: 'closed', subPhase: 'done' } } }
      }
      return { structuredContent: { ok: true, task: humanTask } }
    })

    const controller = createCardAppController({ root, callTool, locale: 'zh' })
    controller.handleToolResult({ structuredContent: { ok: true, task: humanTask } })

    expect(root.querySelector('[data-action="dispatch"]')).toBeNull()
    expect(root.querySelector('[data-action="complete-human"]')).not.toBeNull()
    expect(root.querySelector('[data-action="toggle-details"]')).toBeNull()

    // Human task with originSummary + non-empty prompt surfaces origin note & expandable details
    controller.handleToolResult({
      structuredContent: {
        ok: true,
        task: {
          ...humanTask,
          originSummary: 'Booked after thermal drift check.',
          prompt: '1. Verify zero offset\n2. Record baseline',
        },
      },
    })
    expect(root.querySelector('[data-testid="card-origin-note"]')?.textContent).toContain(
      'Booked after thermal drift check.',
    )
    const detailsToggle = root.querySelector('[data-action="toggle-details"]')!
    expect(detailsToggle).not.toBeNull()
    fireEvent.click(detailsToggle)
    expect(root.querySelector('[data-testid="details-panel"]')?.textContent).toContain('Verify zero offset')
    // originSummary must appear ONLY once on the whole card even when details-panel is expanded
    expect(root.querySelectorAll('[data-testid="card-origin-note"]')).toHaveLength(1)
    expect(root.textContent!.split('Booked after thermal drift check.').length - 1).toBe(1)

    fireEvent.click(root.querySelector('[data-action="complete-human"]')!)
    await waitFor(() => {
      expect(callTool).toHaveBeenCalledWith('board_transition', {
        taskId: 'task-human-1', planReceipt: 'personal-plan',
        phase: 'closed',
        subPhase: 'done',
      })
    })
    root.remove()
  })

  it('shows only selected rows, expands locally, restores the list after drill-down and forgets it on a new result', async () => {
    const root = document.createElement('div')
    const tasks = Array.from({ length: 6 }, (_, i) => makeCardTask({ id: 's-' + i, title: 'Selected ' + i }))
    const callTool = vi.fn(async () => ({ structuredContent: { task: tasks[4] } }))
    const controller = createCardAppController({ root, callTool, locale: 'zh' })
    controller.handlePayload({ scope: 'selection', tasks, counts: { todo: 82 } })
    expect(root.textContent).toContain('相关任务')
    expect(root.textContent).not.toContain('82')
    expect(root.querySelectorAll('.list-row')).toHaveLength(3)
    expect(root.textContent).not.toContain('Selected 4')
    fireEvent.click(root.querySelector('.list-toggle')!)
    expect(callTool).not.toHaveBeenCalled()
    expect(root.querySelectorAll('.list-row')).toHaveLength(6)
    fireEvent.click(root.querySelectorAll('.list-title-btn')[4])
    await waitFor(() => expect(root.querySelector('.card-title')).toHaveTextContent('Selected 4'))
    expect(callTool).toHaveBeenCalledWith('board_get', { taskId: 's-4' })
    expect(root.textContent).not.toContain('Selected 1')
    fireEvent.click(root.querySelector('.nav-strip button')!)
    expect(root.querySelectorAll('.list-row')).toHaveLength(6)
    fireEvent.click(root.querySelector('.list-toggle')!)
    expect(root.querySelectorAll('.list-row')).toHaveLength(3)
    controller.handlePayload({ task: tasks[1] })
    expect(root.querySelector('.nav-strip')).toBeNull()
    expect(controller.getState().list).toBeNull()
    controller.handleToolResult({ isError: true, content: [{ type: 'text', text: 'Missing ID' }] })
    expect(root.textContent).toBe('Missing ID')
    expect(controller.getState().task).toBeNull()
  })

  it('names every step owner, including defaults, manual confirmation, and reminders', () => {
    const root = document.createElement('div')
    const controller = createCardAppController({ root, callTool: vi.fn(), locale: 'zh' })
    const task = makeCardTask({ taskKind: 'human', phase: 'needs_you', subPhase: 'reminder_due' })
    const labels = () => Array.from(root.querySelectorAll('.sg-row .sg-owner'), s => s.textContent)
    controller.handlePayload({ task })
    expect(labels()).toEqual(['人工执行', '人工执行'])
    expect(root.querySelector('.task-owner')).toHaveTextContent('人工执行')
    expect(root.querySelector('.sg-add-row .sg-owner')).toHaveTextContent('人工执行')
    expect(root.querySelector('[data-action=complete-human]')).toHaveTextContent('标记为已完成')
    expect(root.textContent).not.toContain('我执行')
    controller.handlePayload({ task: makeCardTask() })
    expect(labels()).toEqual(['AI 执行', 'AI 执行'])
    expect(root.querySelector('.task-owner')).toHaveTextContent('AI 执行')
    controller.handlePayload({ task: { ...task, taskKind: 'relay', subPhase: 'human_turn',
      subgoals: [
        { id: 'prior', status: 'done', assignee: 'agent', title: 'Extract' },
        { id: 'check', status: 'open', assignee: 'human', reminderTime: 'offset:-30m', title: 'Measure' },
        { id: 'gate', status: 'open', gateMode: 'manual', title: 'Approve', dependencies: ['check'] },
      ],
    } })
    expect(labels()).toEqual(['AI 执行', '人工执行', '人工确认'])
    expect(root.querySelector('.sg-time')).toHaveTextContent('提前 30 分钟')
    expect(root.querySelector('.next-owner')).toHaveTextContent('当前 · 人工执行')
    controller.setLocale('en')
    expect(labels()).toEqual(['AI agent', 'Human', 'Human check'])
  })

  it('limits relay hints and the human action to ready steps within scope', async () => {
    const root = document.createElement('div')
    const callTool = vi.fn(async () => ({ structuredContent: { task: makeCardTask() } }))
    const controller = createCardAppController({ root, callTool, locale: 'zh' })
    const task = makeCardTask({ taskKind: 'relay', phase: 'todo', subPhase: 'ready', planReceipt: 'version',
      subgoals: [
        { id: 'waiting', status: 'open', assignee: 'human', title: 'Waiting', dependencies: ['ai'] },
        { id: 'ai', status: 'open', assignee: 'agent', title: 'Analyze' },
        { id: 'user', status: 'open', assignee: 'human', title: 'Check' },
      ],
    })
    controller.handlePayload({ task })
    expect(root.querySelector('.next-owner')).toHaveTextContent('下一步 · AI 执行')
    controller.handlePayload({ task: { ...task, runnerMode: 'parallel' } })
    expect(root.querySelector('.next-owner')).toBeNull()
    const scope = { subgoalIds: ['ai', 'user'], endSubgoalId: 'user' }
    const waiting = { ...task, phase: 'needs_you', subPhase: 'human_turn' }
    controller.handlePayload({ task: { ...waiting, runScope: scope } })
    expect(root.querySelector('.next-owner')).toBeNull()
    expect(root.querySelector('[data-action=complete-human-baton]')).toBeNull()
    expect(root.querySelector('[data-action=dispatch]')).toBeNull()
    expect(root.querySelector('[data-action=inspect-step]')).not.toBeNull()
    controller.handlePayload({ task: { ...waiting, runScope: { ...scope, subgoalIds: ['user'] } } })
    expect(root.querySelector('.next-owner')).toHaveTextContent('当前 · 人工执行')
    fireEvent.click(root.querySelector('[data-action=complete-human-baton]')!)
    await waitFor(() => expect(callTool).toHaveBeenCalledWith('board_app_human_step', {
      taskId: task.id, subgoalId: 'user', status: 'done', planReceipt: 'version',
    }))
    expect(callTool).toHaveBeenCalledTimes(1)
  })

  it('collapses reminder details while keeping notes, blockers and approval checks in sight', () => {
    const root = document.createElement('div')
    const controller = createCardAppController({ root, callTool: vi.fn(), locale: 'zh' })
    const task = makeCardTask({
      taskKind: 'human', phase: 'needs_you', subPhase: 'reminder_due',
      description: 'Check the sample. '.repeat(8), originSummary: 'Source', blockedReason: 'Reminder due',
    })
    controller.handlePayload({ task })
    expect(root.querySelector('details.steps')).not.toHaveAttribute('open')
    expect(root.querySelector('summary')?.textContent).toContain('1/2')
    expect(root.querySelector('.origin-note')).toHaveAttribute('hidden')
    expect(root.querySelector('.brief-preview')).not.toBeNull()
    expect(root.textContent).not.toContain('Reminder due')
    expect(root.querySelector('.notes-body')).toHaveTextContent('Human override')
    fireEvent.click(root.querySelector('[data-action=toggle-details]')!)
    expect(root.querySelector('.origin-note')).not.toHaveAttribute('hidden')
    expect(root.querySelector('.brief-preview')).toBeNull()
    controller.handlePayload({ task: { ...task, id: 'other', blockedReason: 'Missing input' } })
    expect(root.querySelector('.origin-note')).toHaveAttribute('hidden')
    expect(root.querySelector('.inline-callout')).toHaveTextContent('Missing input')
    controller.handlePayload({ task: makeCardTask() })
    expect(root.querySelector('details.steps')).toHaveAttribute('open')
    expect(root.querySelector('[data-action=approve-and-dispatch]')).not.toBeNull()
  })

  it('enables one-click Dispatch for approved Ready tasks and supports list-to-detail drill-down', async () => {
    const root = document.createElement('div')
    document.body.appendChild(root)

    const readyTask = makeCardTask({
      id: 'task-ready-1', planReceipt: 'ready-plan',
      title: 'Ready To Dispatch',
      phase: 'todo',
      subPhase: 'ready',
      userNotes: '',
    })

    const callTool = vi.fn(async (name: string, args: Record<string, unknown>): Promise<ToolResultLike> => {
      if (name === 'board_get' && args.taskId === 'task-ready-1') {
        return { structuredContent: { ok: true, task: readyTask } }
      }
      if (name === 'board_dispatch' && args.taskId === 'task-ready-1') {
        return {
          structuredContent: {
            ok: true,
            conversationId: 'conv-abc123456789',
            task: { ...readyTask, phase: 'active', subPhase: 'running' },
          },
        }
      }
      return { structuredContent: { ok: true } }
    })

    const controller = createCardAppController({ root, callTool, locale: 'en' })
    controller.handlePayload({
      total: 1,
      counts: { needs_you: 0, active: 0, todo: 1, closed: 0 },
      tasks: [readyTask],
    })

    // Click row title to drill down into single interactive card
    fireEvent.click(root.querySelector('.list-title-btn')!)
    await waitFor(() => {
      expect(root.querySelector('[data-action="dispatch"]')).not.toBeNull()
    })

    const dispatchBtn = root.querySelector('[data-action="dispatch"]') as HTMLButtonElement
    expect(dispatchBtn.disabled).toBe(false)
    fireEvent.click(dispatchBtn)

    await waitFor(() => {
      expect(callTool).toHaveBeenCalledWith('board_dispatch', { taskId: 'task-ready-1', mode: 'auto', planReceipt: 'ready-plan' })
    })
    expect(root.querySelector('[data-testid="card-feedback"]')?.textContent).toContain('conv-abc')

    // Compact empty-notes button + elevated permission pill verification
    const permTask = makeCardTask({
      id: 'task-perm-draft',
      title: 'Elevated Full Access Draft',
      userNotes: '',
      permission: 'danger-full-access',
    })
    controller.handleToolResult({ structuredContent: { ok: true, task: permTask } })
    expect(root.querySelector('[data-testid="human-notes-box"]')).toBeNull()
    expect(root.querySelector('.human-notes-add-btn')).not.toBeNull()
    expect(root.querySelector('[data-testid="card-perm-badge"]')).not.toBeNull()
    expect(root.querySelector('[data-action="approve-and-dispatch"]')?.textContent).toContain('Confirm Full Access')

    root.remove()
  })
})

describe('Right-hand Board App.tsx precision focus (?taskId= & polled board_meta focus)', () => {
  it('opens TaskDetailDrawer automatically from initial URL ?taskId= parameter', async () => {
    const target = makeDomainTask('t-url-focus', 'URL Focused Task')
    const other = makeDomainTask('t-other', 'Other Task')
    const snap = makeBoardSnapshot([other, target])

    window.history.replaceState(null, '', '/?taskId=t-url-focus')

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/tasks/get')) {
        return new Response(JSON.stringify({ task: target, events: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as typeof fetch

    render(<App initialSnapshot={snap} />)

    await waitFor(() => {
      // TaskDetailDrawer renders the task title in an input or heading inside the drawer
      expect(screen.getByDisplayValue('URL Focused Task')).toBeInTheDocument()
    })
  })

  it('opens TaskDetailDrawer in Sidecar polling mode when /api/revision returns a fresh focus signal and ignores stale ones', async () => {
    const t1 = makeDomainTask('t-poll-1', 'Polled Focus Target')
    const t2 = makeDomainTask('t-poll-2', 'Stale Focus Target')
    const snap = makeBoardSnapshot([t1, t2])
    const now = Date.now()

    let revisionResponse: {
      revision: number
      serverTime: number
      hostTheme: 'dark'
      focus: { taskId: string; nonce: string; ts: number } | null
    } = {
      revision: 1,
      serverTime: now,
      hostTheme: 'dark',
      // Fresh focus signal (2s old)
      focus: { taskId: 't-poll-1', nonce: 'nonce-fresh-1', ts: now - 2000 },
    }

    window.sidecar = {
      fetch: vi.fn(async (url: string) => {
        if (url.startsWith('/api/snapshot')) {
          return new Response(JSON.stringify(snap), { status: 200 })
        }
        if (url.startsWith('/api/revision')) {
          return new Response(JSON.stringify(revisionResponse), { status: 200 })
        }
        if (url.startsWith('/api/tasks/get')) {
          return new Response(JSON.stringify({ task: t1, events: [] }), { status: 200 })
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }),
      getWorkspaceUris: vi.fn(async () => []),
      onWorkspaceChange: vi.fn(() => () => {}),
    }

    render(<App />)

    await waitFor(() => {
      expect(screen.getByDisplayValue('Polled Focus Target')).toBeInTheDocument()
    })

    // Unmount and re-mount with a STALE (>30s old) focus signal -> must NOT open drawer
    cleanup()
    globalThis.sessionStorage.clear()
    revisionResponse = {
      revision: 1,
      serverTime: now,
      hostTheme: 'dark',
      focus: { taskId: 't-poll-2', nonce: 'nonce-stale-2', ts: now - 120_000 },
    }

    render(<App />)
    await waitFor(() => {
      expect(screen.getByText('Stale Focus Target')).toBeInTheDocument()
    })
    expect(screen.queryByDisplayValue('Stale Focus Target')).not.toBeInTheDocument()
  })
})
