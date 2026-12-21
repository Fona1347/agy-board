// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskDetailView } from '../src/client/components/TaskDetailDrawer.tsx'
import { computeSubgoalRollup, type TaskRecord } from '../src/core/index.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function buildRelayTask(): TaskRecord {
  const now = Date.now()
  const subgoals: TaskRecord['subgoals'] = [
    {
      id: 'sg-1',
      taskId: 't-relay-inspector',
      title: 'AI 生成 BTO 备料表与配比',
      detail: '',
      kind: 'implementation',
      required: true,
      status: 'done',
      assignee: 'agent',
      sortOrder: 0,
      dependencies: [],
      addedBy: 'user',
      createdAt: now - 50_000,
    },
    {
      id: 'sg-2',
      taskId: 't-relay-inspector',
      title: 'B302 PFM 压电扫频实测',
      detail: '',
      kind: 'custom',
      required: true,
      status: 'open',
      assignee: 'human',
      reminderTime: '15:30',
      remindCycle: 'once',
      timeSlot: '14:30 - 16:30',
      stepNote: '带静电手环',
      sortOrder: 1,
      dependencies: [],
      addedBy: 'user',
      createdAt: now - 40_000,
    },
  ]
  return {
    id: 't-relay-inspector', planReceipt: 'shown-version',
    title: 'BTO 水热制备与表征接力',
    description: '三棒协同：AI 输出 Protocol → 本人实验 → AI 归档分析。',
    userNotes: '安全上限 ±8.0V',
    prompt: 'Analyze PFM curves',
    taskKind: 'relay',
    phase: 'needs_you',
    subPhase: 'human_turn',
    status: 'in_progress',
    priority: 'high',
    workspaceId: 'ws-ferro',
    workspacePath: '/workspace/ferro-lab',
    workspaceLabel: 'ferro-lab',
    sortOrder: 0,
    writeGate: 'unlocked',
    reuseSession: true,
    tags: [],
    planRevision: 1,
    createdAt: now - 60_000,
    updatedAt: now - 5_000,
    subgoals,
    subgoalRollup: computeSubgoalRollup(subgoals),
    refs: [],
    conversations: [],
    executions: [],
    comments: [],
  }
}

describe('Wave 3: Anti-misfire subgoal rows, StepInspector, inline add, bulk split & PopoverMenu', () => {
  it('labels a manual gate as human confirmation in both the row and the editor, with no AI run button', async () => {
    const task = buildRelayTask()
    const step = task.subgoals[1]
    Object.assign(step, {
      assignee: 'agent', gateMode: 'manual', reminderTime: undefined,
      title: '确认数据来源', stepPrompt: 'Keep this instruction for later',
    })
    const writes: string[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') writes.push(String(input))
      return Response.json({ task, events: [] })
    }) as typeof fetch
    render(<TaskDetailView task={task} locale="zh" workspaces={[]} recentConversations={[]}
      sessionDefaultPermission="read-only" onClose={() => {}} onTaskUpdated={async () => {}} onToast={() => {}} />)
    const drawer = await screen.findByTestId('task-detail-drawer')
    expect(drawer.querySelector('[data-role="baton-badge"][data-sub-id="sg-2"]')).toHaveTextContent('人工确认')
    expect(drawer.querySelector('.sg-turn-hint')).toHaveTextContent('当前 · 人工确认')
    fireEvent.click(drawer.querySelector('[data-role="subgoal-body"][data-sub-id="sg-2"]')!)
    const inspector = drawer.querySelector<HTMLElement>('[data-role="step-inspector"][data-sub-id="sg-2"]')!
    expect(inspector).toHaveAttribute('data-inspector-kind', 'confirm')
    expect(inspector.querySelector('[data-assignee-opt][aria-pressed=true]')).toHaveTextContent('人工确认')
    expect(inspector.querySelector('[data-role="subgoal-dispatch-btn"]')).toBeNull()
    const settings = inspector.querySelector<HTMLDetailsElement>('details.step-inspector-body')!
    expect(settings.open).toBe(false)
    expect(settings.querySelector('[data-role="step-prompt-input"]')).toHaveValue(step.stepPrompt)
    expect(writes).toEqual([])
  })

  it('separates left checkbox toggle from row-body StepInspector expansion and persists inline edits & reminders', async () => {
    const task = buildRelayTask()
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      calls.push({ url, body })
      if (url.includes('/api/tasks/get')) {
        return new Response(JSON.stringify({ task, events: [] }), { status: 200 })
      }
      if (url.includes('/api/tasks/subgoal/update')) {
        const sg = task.subgoals.find((s) => s.id === body.subgoalId)
        const patch = (body.patch ?? {}) as Record<string, unknown>
        if (sg) {
          if (typeof patch.status === 'string') sg.status = patch.status as 'open' | 'done'
          if (typeof patch.title === 'string') sg.title = patch.title
          if (typeof patch.reminderTime === 'string' || patch.reminderTime === null) {
            sg.reminderTime = (patch.reminderTime as string | null) ?? undefined
          }
          if (typeof patch.required === 'boolean') sg.required = patch.required
        }
        task.subgoalRollup = computeSubgoalRollup(task.subgoals)
        return new Response(JSON.stringify({ ok: true, task }), { status: 200 })
      }
      if (url.includes('/api/tasks/subgoal/add')) {
        task.subgoals.push({
          id: `sg-${task.subgoals.length + 1}`,
          taskId: task.id,
          title: String(body.title),
          detail: '',
          kind: 'custom',
          required: Boolean(body.required ?? true),
          status: 'open',
          assignee: (body.assignee as 'agent' | 'human') ?? 'agent',
          sortOrder: task.subgoals.length,
          dependencies: [],
          addedBy: 'user',
          createdAt: Date.now(),
        })
        task.subgoalRollup = computeSubgoalRollup(task.subgoals)
        return new Response(JSON.stringify({ ok: true, task }), { status: 200 })
      }
      if (url.includes('/api/tasks/plan-breakdown')) {
        return new Response(JSON.stringify({ ok: true, task }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, task }), { status: 200 })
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
        onToast={() => {}}
      />,
    )

    const drawer = screen.getByTestId('task-detail-drawer')
    // Zero '✕' close button in detail topbar; has `← 返回`
    expect(within(drawer).getByText('返回')).toBeInTheDocument()

    expect(drawer.querySelector('[data-role="baton-badge"][data-sub-id="sg-1"]')).toHaveTextContent('AI 执行')
    expect(drawer.querySelector('[data-role="baton-badge"][data-sub-id="sg-2"]')).toHaveTextContent('人工执行')
    expect(drawer.querySelector('.sg-turn-hint')).toHaveTextContent('当前 · 人工执行')
    expect(drawer.querySelector('[data-role="new-subgoal-assignee"]')).toHaveTextContent('AI 执行')
    expect(drawer.textContent).not.toContain('我执行')
    // 1. Clicking row body expands StepInspector WITHOUT toggling done status!
    const sg2Body = drawer.querySelector('[data-role="subgoal-body"][data-sub-id="sg-2"]') as HTMLElement
    fireEvent.click(sg2Body)
    expect(calls.some((c) => c.url.includes('/api/tasks/subgoal/update'))).toBe(false)

    const inspector = drawer.querySelector('[data-role="step-inspector"][data-sub-id="sg-2"]') as HTMLElement
    expect(inspector).toBeInTheDocument()
    expect(inspector).toHaveAttribute('data-inspector-kind', 'human')
    expect(inspector.querySelector('[data-assignee-opt="human"]')).toHaveTextContent('人工执行')
    expect(inspector.querySelector('[data-assignee-opt="agent"]')).toHaveTextContent('AI 执行')

    // 2. Clicking reminder preset 19:00 updates reminderTime
    fireEvent.click(inspector.querySelector('[data-reminder-preset="19:00"]')!)
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url.includes('/api/tasks/subgoal/update') &&
            (c.body.patch as Record<string, unknown> | undefined)?.reminderTime === '19:00',
        ),
      ).toBe(true)
    })

    // 3. Clicking ONLY the left checkbox toggles done status
    const sg2Check = drawer.querySelector('[data-role="subgoal-checkbox"][data-sub-id="sg-2"]') as HTMLElement
    fireEvent.click(sg2Check)
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url.includes('/api/tasks/subgoal/update') &&
            c.body.subgoalId === 'sg-2' && c.body.planReceipt === 'shown-version' &&
            (c.body.patch as Record<string, unknown> | undefined)?.status === 'done',
        ),
      ).toBe(true)
    })

    // 4. Inline always-visible add step composer submits with assignee toggle
    const addInput = drawer.querySelector('[data-role="new-subgoal-input"]') as HTMLInputElement
    fireEvent.click(drawer.querySelector('[data-role="new-subgoal-assignee"]')!)
    fireEvent.change(addInput, { target: { value: '本人校准电压零点' } })
    fireEvent.click(drawer.querySelector('[data-role="new-subgoal-submit"]')!)
    await waitFor(() => {
      expect(
        calls.some((c) => c.url.includes('/api/tasks/subgoal/add') && c.body.title === '本人校准电压零点' && c.body.assignee === 'human'),
      ).toBe(true)
    })

    // 5. Bulk split panel passes linesText with [我]/[可选]
    fireEvent.click(drawer.querySelector('[data-role="subgoal-bulk-btn"]')!)
    const bulkInput = drawer.querySelector('[data-role="subgoal-bulk-input"]') as HTMLTextAreaElement
    fireEvent.change(bulkInput, { target: { value: '[我] 核对 XRD 峰位\n[可选] 导出 PNG' } })
    fireEvent.click(drawer.querySelector('[data-role="subgoal-bulk-submit"]')!)
    await waitFor(() => {
      expect(
        calls.some((c) => c.url.includes('/api/tasks/plan-breakdown') && String(c.body.linesText).includes('[我] 核对 XRD 峰位')),
      ).toBe(true)
    })
  })
})
