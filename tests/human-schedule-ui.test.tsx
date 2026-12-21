// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setBoardApiSandbox, type ScheduleMutationPatch } from '../src/client/api.ts'
import { createDemoSandboxController } from '../src/client/demoSandbox.ts'
import { NewTaskModal, type NewTaskPayload } from '../src/client/components/NewTaskModal.tsx'
import {
  ScheduleComposer, TaskScheduleBar, computeQuickOnceTimestamp, quickEveningLabel,
} from '../src/client/components/ScheduleComposer.tsx'
import type { ScheduleRule, TaskRecord } from '../src/core/types.ts'

describe('Schedule actions reflect who owns the work', () => {
  const controller = createDemoSandboxController({ locale: 'en' })
  const { tasks, workspaces } = controller.getSnapshot()
  const original = tasks.find(t => t.id === 'demo-todo-today')!
  const schedule: ScheduleRule = { action: 'dispatch', mode: 'cron', enabled: true, runCount: 0, cron: '30 16 * * *' }

  afterEach(() => {
    cleanup()
    setBoardApiSandbox(null)
  })

  it.each(['+1h', 'Tmrw 09:00', 'Weekdays'])('makes %s a reminder on a personal task with a workspace', async label => {
    const task: TaskRecord = { ...original, taskKind: 'human' }
    const save = vi.fn(async (_id: string, _patch: ScheduleMutationPatch | null) => ({ task }))
    setBoardApiSandbox({ ...controller.api, setSchedule: save })
    render(<TaskScheduleBar task={task} locale="en" sessionDefaultPermission="read-only"
      onRunAction={async fn => { await fn() }} />)
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(save).toHaveBeenCalledWith(task.id, expect.objectContaining({
      enabled: true, action: 'remind', mode: label === 'Weekdays' ? 'cron' : 'once',
    }))
  })

  it.each(['agent', 'human_turn', 'unbound'])('chooses a valid quick action for %s', kind => {
    const task: TaskRecord = {
      ...original, taskKind: kind === 'human_turn' ? 'relay' : 'agent',
      ...(kind === 'human_turn' ? { phase: 'needs_you', subPhase: 'human_turn' } as const : {}),
      ...(kind === 'unbound' ? { workspacePath: undefined, workspaceId: undefined } : {}),
    }
    const save = vi.fn(async (_id: string, _patch: ScheduleMutationPatch | null) => ({ task }))
    setBoardApiSandbox({ ...controller.api, setSchedule: save })
    render(<TaskScheduleBar task={task} locale="en" sessionDefaultPermission="read-only"
      onRunAction={async fn => { await fn() }} />)
    fireEvent.click(screen.getByRole('button', { name: '+1h' }))
    expect(save).toHaveBeenCalledWith(task.id, expect.objectContaining({ action: kind === 'agent' ? 'dispatch' : 'remind' }))
  })

  it.each(['zh', 'en'] as const)('corrects a legacy personal dispatch rule when saved (%s)', locale => {
    const save = vi.fn()
    render(<ScheduleComposer task={{ ...original, taskKind: 'human' }} locale={locale} initialRule={schedule} onSave={save} />)
    const group = within(screen.getByRole('group', { name: /Schedule action|触发动作/ }))
    const dispatch = group.getByRole('button', { name: /Auto-dispatch AI|自动拉起 AI 会话/ })
    expect(dispatch).toBeDisabled()
    fireEvent.click(dispatch)
    expect(group.getByRole('button', { name: /Remind only|仅到点提醒我/ })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: /Save|保存/ }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ action: 'remind', cron: schedule.cron }))
  })

  it.each(['human', 'unbound', 'relay-human', 'relay-ai', 'switch-back'])(
    'uses the current mode even when the custom schedule was opened first (%s)', async kind => {
      const onCreate = vi.fn(async (_input: NewTaskPayload) => {})
      render(<NewTaskModal locale="en" defaultTitle="File totals" workspaces={workspaces} onCreate={onCreate}
        defaultWorkspaceId={kind === 'unbound' ? undefined : workspaces[0].id} onClose={() => {}} />)
      const modal = within(screen.getByTestId('new-task-modal'))
      const tap = (name: string) => fireEvent.click(modal.getByRole('button', { name }))
      tap('Recurring…')
      tap('14:00')
      tap('Human Reminder')
      if (kind.startsWith('relay')) {
        tap('Human-AI Relay')
        const value = kind === 'relay-human' ? '[human] Inspect\n[AI] Report' : '[AI] Report\n[human] Inspect'
        fireEvent.change(modal.getByPlaceholderText(/One subgoal per line/), { target: { value } })
      }
      if (kind === 'switch-back') tap('AI Task')
      const dispatch = kind === 'relay-ai' || kind === 'switch-back'
      expect(modal.queryByTestId('schedule-workspace-guardrail')).toBeNull()
      expect(modal.getByRole('button', { name: 'Auto-dispatch AI' })).toHaveAttribute('aria-pressed', String(dispatch))
      tap('Save')
      await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1))
      expect(onCreate.mock.calls[0][0].schedule).toMatchObject({ action: dispatch ? 'dispatch' : 'remind', cron: '0 14 * * 1-5' })
    })

  it('keeps a user-selected reminder when switching from AI to personal and back', () => {
    const save = vi.fn()
    const view = (remindOnly: boolean) => <ScheduleComposer locale="en" remindOnly={remindOnly}
      task={original} onSave={save} />
    const { rerender } = render(view(false))
    fireEvent.click(screen.getByRole('button', { name: 'Remind only' }))
    rerender(view(true))
    rerender(view(false))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ action: 'remind' }))
  })

  it.each([true, false])('shows the held dispatch and can remove just that series (enabled %s)', enabled => {
    const task: TaskRecord = {
      ...original, taskKind: 'relay', phase: 'needs_you', subPhase: 'human_turn', scheduleReceipt: 'paired',
      schedule: {
        action: 'remind', mode: 'once', enabled: true, runCount: 0, at: Date.now() + 3600_000,
        reminderStepId: 'check', deferredDispatch: { ...schedule, enabled, runCount: 2, maxRuns: 3 },
      },
    }
    const save = vi.fn(async (_id: string, _patch: ScheduleMutationPatch | null) => ({ task }))
    setBoardApiSandbox({ ...controller.api, setSchedule: save })
    render(<TaskScheduleBar task={task} locale="en" sessionDefaultPermission="read-only"
      onRunAction={async fn => { await fn() }} />)
    const held = screen.getByTestId('held-dispatch')
    expect(held).toHaveTextContent(enabled ? /resumes after handoff/ : /dispatch is off/)
    expect(held).toHaveTextContent('16:30')
    expect(held).toHaveTextContent('2/3')
    expect(screen.getByRole('button', { name: 'Clear appointment and dispatch' })).toBeInTheDocument()
    fireEvent.click(within(held).getByRole('button', { name: 'Remove dispatch only' }))
    expect(save).toHaveBeenCalledWith(task.id, { discardDeferredDispatch: true }, 'paired')
  })

  it.each(['en', 'zh'] as const)('distinguishes ending repeats from clearing the current alarm in %s', locale => {
    const task: TaskRecord = {
      ...original, taskKind: 'human', scheduleReceipt: 'paired', schedule: {
        action: 'remind', mode: 'once', enabled: true, runCount: 0, at: Date.now() + 3600_000, reminderStepId: 'later',
        deferredReminder: { ...schedule, action: 'remind', runCount: 1, maxRuns: 4, reminderStepId: 'start' },
      },
    }
    const save = vi.fn(async (_id: string, _patch: ScheduleMutationPatch | null) => ({ task }))
    setBoardApiSandbox({ ...controller.api, setSchedule: save })
    render(<TaskScheduleBar task={task} locale={locale} sessionDefaultPermission="read-only"
      onRunAction={async fn => { await fn() }} />)
    const zh = locale === 'zh'
    const held = screen.getByTestId('held-reminder')
    expect(screen.queryByTestId('held-dispatch')).toBeNull()
    expect(held).toHaveTextContent(zh ? '恢复重复提醒' : 'Repeats after this checklist')
    expect(held).toHaveTextContent('16:30')
    expect(held).toHaveTextContent('1/4')
    expect(screen.getByRole('button', { name: zh ? '清除预约和重复提醒' : 'Clear appointment and repeat' })).toBeInTheDocument()
    fireEvent.click(within(held).getByRole('button', { name: zh ? '仅停止重复' : 'Stop repeating only' }))
    expect(save).toHaveBeenCalledWith(task.id, { discardDeferredReminder: true }, 'paired')
  })

  it('asks to reopen editing before accepting a different plan from a live refresh', () => {
    const view = (key: string, rule: ScheduleRule) =>
      <TaskScheduleBar task={{ ...original, schedule: rule, scheduleReceipt: key }} locale="en"
        sessionDefaultPermission="read-only" onRunAction={async fn => { await fn() }} />
    const { rerender } = render(view('first', { ...schedule, action: 'remind' }))
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
    click('Edit')
    click('14:00')
    rerender(view('first', { ...schedule, action: 'remind' }))
    expect(screen.getByLabelText('Trigger time')).toHaveValue('14:00')
    rerender(view('changed', { ...schedule }))
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent(/schedule changed/i)
    click('Edit')
    expect(screen.getByLabelText('Trigger time')).toHaveValue('16:30')
    expect(screen.getByRole('button', { name: 'Auto-dispatch AI' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('starts the next demo round without spending an extra run or carrying along the accepted step', async () => {
    const demo = createDemoSandboxController({ locale: 'en' })
    const task = demo.getSnapshot().tasks.find(t => t.id === 'demo-after-completion')!
    const { task: next } = await demo.api.completeScheduleCycle(task.id)
    expect(next.schedule?.runCount).toBe(task.schedule?.runCount)
    expect(next.schedule?.nextRunAt).toBeGreaterThan(Date.now())
    expect(next.schedule?.lastTriggeredAt).toBe(task.schedule?.lastTriggeredAt)
    expect(next.planRevision).toBe(task.planRevision + 1)
    expect(next.subgoals[0]).toMatchObject({ status: 'open', attemptCount: 0 })
    expect(next.subgoalRollup).toMatchObject({ requiredRemaining: 1, done: 0 })
  })

  it.each(['19:29', '19:30', '23:55'])('labels the actual evening action at %s', clock => {
    const at = Date.parse('2031-01-03T' + clock + ':00Z')
    const expected = clock === '19:29' ? Date.parse('2031-01-03T20:00:00Z') : at + 2 * 3600_000
    expect(computeQuickOnceTimestamp('tonight', at, 'UTC')).toBe(expected)
    expect(quickEveningLabel('en', at, 'UTC')).toBe(clock === '19:29' ? 'Tonight 20:00' : '+2h')
    expect(quickEveningLabel('zh', at, 'UTC')).toBe(clock === '19:29' ? '今晚 20:00' : '+2小时')
  })
})
