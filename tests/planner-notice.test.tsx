// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TaskDetailView } from '../src/client/components/TaskDetailDrawer.tsx'
import { createDemoSandboxSnapshot } from '../src/client/demoSandbox.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('shows why planning stopped on the original idea, then clears the notice on relaunch', async () => {
  const base = createDemoSandboxSnapshot().tasks.find(t => t.phase === 'todo')!
  const task = { ...base, subPhase: 'idea' as const, approvedAt: undefined, plannerConversationId: undefined }
  const events = [{ taskId: task.id, kind: 'planner_rejected', payload: { code: 'step-title', steps: [2], attempt: 3, stopReason: 'limit' } }]
  const next = { ...task, plannerConversationId: 'second-planner' }
  let active = false
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ task: active ? next : task, events }))))
  const props = { locale: 'zh' as const, workspaces: [], recentConversations: [], sessionDefaultPermission: 'read-only' as const,
    onClose: vi.fn(), onTaskUpdated: vi.fn(), onToast: vi.fn() }
  const { rerender } = render(<TaskDetailView task={task} {...props} />)
  expect((await screen.findByTestId('planner-stop')).textContent).toContain('第 2 步缺少标题')
  expect(screen.getByTestId('detail-primary-cta').textContent).toContain('只读拆计划')
  active = true
  rerender(<TaskDetailView task={next} {...props} />)
  await waitFor(() => expect(screen.queryByTestId('planner-stop')).toBeNull())
  expect(screen.getByTestId('detail-primary-cta').textContent).toContain('查看规划会话')
})
