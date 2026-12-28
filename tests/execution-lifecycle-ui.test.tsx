// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskDetailView } from '../src/client/components/TaskDetailDrawer.tsx'
import { createDemoSandboxController, createDemoSandboxSnapshot } from '../src/client/demoSandbox.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('Settling the displayed execution', () => {
  it.each([1, 2])('sends the selected execution ID with %i active turn(s)', async (count) => {
    const task = createDemoSandboxSnapshot().tasks.find((t) => t.phase === 'active' && t.executions.length)!
    task.executions = Array.from({ length: count }, (_, i) => ({
      id: 'turn-' + i, conversationId: 'conversation-' + i, taskId: task.id,
      subgoalId: 'step-' + i, startedAt: Date.now() + i,
    }))
    task.runnerMode = count > 1 ? 'parallel' : 'goal_continuous'
    const calls: Array<Record<string, unknown>> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/tasks/settle')) calls.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ task, events: [] }))
    }))
    const updated = vi.fn(async () => {})
    render(<TaskDetailView task={task} locale="en" workspaces={[]} recentConversations={[]}
      sessionDefaultPermission="read-only" onClose={vi.fn()} onTaskUpdated={updated} onToast={vi.fn()} />)
    if (count > 1) {
      fireEvent.click(screen.getByTestId('settle-branch'))
      expect(calls).toHaveLength(0)
      const choice = screen.getAllByRole('option').find((item) => item.dataset.value === 'turn-0')
      expect(choice).toBeDefined()
      fireEvent.click(choice!)
    } else fireEvent.click(screen.getByTestId('settle-turn'))
    await waitFor(() => expect(updated).toHaveBeenCalled())
    expect(calls).toEqual([{ taskId: task.id, outcome: 'succeeded', executionId: 'turn-0' }])
  })

  it('opens the questioning branch instead of the newest link or a new dispatch', async () => {
    const task = createDemoSandboxSnapshot().tasks.find((t) => t.phase === 'active' && t.executions.length)!
    task.phase = 'needs_you'
    task.subPhase = 'needs_input'
    task.runnerMode = 'parallel'
    task.conversations = ['asked', 'latest'].map((conversationId, i) => ({
      conversationId, taskId: task.id, role: 'worker', linkedAt: Date.now() + i,
    }))
    task.executions = task.conversations.map(({ conversationId }, i) => ({
      id: 'turn-' + i, conversationId, taskId: task.id, startedAt: Date.now() + i,
      pendingQuestions: i === 0 ? ['asked'] : undefined,
    }))
    const jumps: string[] = []
    const launches: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/conversations/jump')) jumps.push(JSON.parse(String(init?.body)).conversationId)
      if (String(url).includes('dispatch')) launches.push(String(url))
      return new Response(JSON.stringify({ ok: true, task, events: [] }))
    }))
    render(<TaskDetailView task={task} locale="en" workspaces={[]} recentConversations={[]}
      sessionDefaultPermission="read-only" onClose={vi.fn()} onTaskUpdated={vi.fn()} onToast={vi.fn()} />)
    const button = screen.getByTestId('detail-primary-cta')
    expect(button.textContent).toContain('Answer in chat')
    fireEvent.click(button)
    await waitFor(() => expect(jumps).toEqual(['asked']))
    expect(launches).toEqual([])
  })

  it('keeps the demo scoped to the displayed turn as well', async () => {
    const ctrl = createDemoSandboxController()
    const active = createDemoSandboxSnapshot().tasks.find((t) => t.phase === 'active' && t.executions.length)!
    await expect(ctrl.api.settle(active.id, 'succeeded', { executionId: 'retired' })).rejects.toThrow(/running/)
    const { task } = await ctrl.api.settle(active.id, 'succeeded', { executionId: active.executions[0].id })
    expect(task.executions[0].result).toBe('succeeded')
    expect(task.conversations[0].isIdle).toBe(true)
  })
})
