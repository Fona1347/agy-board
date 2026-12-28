// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StepInspector } from '../src/client/components/StepInspector.tsx'
import { reviewCommands, reviewPermission } from '../src/client/command-review.ts'
import { resolveTaskCta } from '../src/client/cta.ts'
import type { SubgoalRecord, TaskRecord } from '../src/core/types.ts'
import { createCardAppController, type CardTask } from '../src/mcp-app/card-ui.ts'

function step(id: string): SubgoalRecord {
  return { id, title: id, detail: '', taskId: 'example', required: true, kind: 'implementation', status: 'open',
    sortOrder: 1, dependencies: [], addedBy: 'user', createdAt: 1, gateMode: 'auto' }
}

afterEach(() => { cleanup(); document.body.replaceChildren(); vi.restoreAllMocks() })

describe('Human review controls', () => {
  it('requires a fresh checkbox after an updated inline command and forwards exactly the displayed digest', async () => {
    const root = document.body.appendChild(document.createElement('div'))
    const callTool = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({ structuredContent: { task } }))
    const app = createCardAppController({ root, callTool, locale: 'zh' })
    const task: CardTask = { id: 'example', title: 'Test', phase: 'todo', subPhase: 'draft', workspaceId: 'workspace',
      approvalDigest: 'revision-one', subgoals: [{ ...step('check'), verifyCmd: 'node --help' }] }
    const update = () => app.handleToolResult({ structuredContent: { task } })
    const button = (name: string) => root.querySelector<HTMLButtonElement>('[data-action="' + name + '"]')!
    const ack = () => fireEvent.click(root.querySelector('[data-role="review-commands"]')!)
    update()
    expect(root.textContent).toContain('node --help')
    expect(button('approve-draft').disabled).toBe(true)
    expect(button('approve-and-dispatch').disabled).toBe(true)
    ack()
    expect(button('approve-draft').disabled).toBe(false)
    task.approvalDigest = 'revision-two'
    task.handover = { workspaceId: 'handover-target', permission: 'danger-full-access' }
    update()
    expect(root.textContent).toContain('handover-target')
    expect(root.textContent).toContain('完全权限')
    expect(button('approve-draft').disabled).toBe(true)
    ack()
    task.approvalDigest = 'revision-three'
    task.subgoals![0].verifyCmd = 'node --version'
    update()
    expect(button('approve-and-dispatch').disabled).toBe(true)
    ack()
    fireEvent.click(button('approve-draft'))
    await waitFor(() => expect(callTool).toHaveBeenCalledWith('board_app_approve_draft',
      { taskId: 'example', approvalDigest: 'revision-three' }))
  })

  it.each(['zh', 'en'] as const)('requires a fresh access check even without any verification command (%s)', async (locale) => {
    const root = document.body.appendChild(document.createElement('div'))
    const callTool = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({ structuredContent: { task } }))
    const app = createCardAppController({ root, callTool, locale })
    let task: CardTask = { id: 'example', title: 'Check the report', phase: 'todo', subPhase: 'draft', workspaceId: 'workspace',
      approvalDigest: 'write', permission: 'workspace-write', subgoals: [] }
    const renderCard = () => app.handleToolResult({ structuredContent: { task } })
    const button = (name: string) => root.querySelector<HTMLButtonElement>('[data-action="' + name + '"]')!
    const accept = () => fireEvent.click(root.querySelector('[data-role="review-access"]')!)
    renderCard()
    expect(button('approve-draft').disabled).toBe(true)
    accept()
    const previous = button('approve-and-dispatch')
    expect(previous.disabled).toBe(false)
    task = { ...task, approvalDigest: 'full', handover: { permission: 'danger-full-access', workspaceId: 'other' } }
    renderCard()
    fireEvent.click(previous)
    expect(callTool).not.toHaveBeenCalled()
    expect(root.textContent).toContain('danger-full-access')
    expect(root.textContent).toContain('other')
    expect(button('approve-and-dispatch').disabled).toBe(true)
    accept()
    fireEvent.click(button('approve-and-dispatch'))
    await waitFor(() => expect(callTool).toHaveBeenCalledWith('board_app_approve_and_dispatch',
      { taskId: 'example', mode: 'auto', approvalDigest: 'full' }))
    task = { ...task, phase: 'needs_you', subPhase: 'permission_pending', approvalDigest: 'latest' }
    renderCard()
    expect(root.querySelector('[data-testid="perm-gate-banner"]')?.textContent).toContain('other')
    fireEvent.click(button('confirm-permission'))
    await waitFor(() => expect(callTool).toHaveBeenCalledWith('board_app_confirm_permission',
      { taskId: 'example', approvalDigest: 'latest' }))
  })

  it('pins a permission dialog to the settings it displayed, including when the view refreshes', async () => {
    const task = { id: 'draft', title: 'Review', workspaceId: 'fixture', approvalDigest: 'shown',
      handover: { permission: 'workspace-write', workspaceId: 'target' }, subgoals: [] } as unknown as TaskRecord
    const show = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true } })
    try {
      for (const choice of ['cancel', 'approve']) {
        const result = reviewPermission(task)
        const dialog = document.querySelector('dialog')!
        expect(dialog.querySelector('pre')!.textContent).toContain('workspace-write')
        expect(dialog.querySelector('pre')!.textContent).toContain('target')
        if (choice === 'approve') task.approvalDigest = 'different'
        dialog.returnValue = choice
        dialog.dispatchEvent(new Event('close'))
        if (choice === 'cancel') await expect(result).rejects.toThrow()
        else await expect(result).resolves.toBe('shown')
        expect(document.querySelector('dialog')).toBeNull()
      }
    } finally {
      if (show) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', show)
      else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    }
  })

  it('shows complete command text as text and does not approve cancellation', async () => {
    const task = { id: 'example', title: 'Test', workspaceId: 'fixture', approvalDigest: 'shown-version',
      subgoals: [{ ...step('check'), verifyCmd: 'echo "<tag>" ' + 'end'.repeat(800) }] } as TaskRecord
    const show = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true } })
    try {
      for (const choice of ['cancel', 'approve']) {
        const result = reviewCommands(task)
        const dialog = document.querySelector('dialog')!
        expect(dialog.querySelector('pre')!.textContent).toContain(task.subgoals[0].verifyCmd)
        expect(dialog.querySelector('tag')).toBe(null)
        dialog.returnValue = choice
        dialog.dispatchEvent(new Event('close'))
        if (choice === 'cancel') await expect(result).rejects.toThrow()
        else await expect(result).resolves.toBe('shown-version')
        expect(document.querySelector('dialog')).toBeNull()
      }
    } finally {
      if (show) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', show)
      else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    }
  })

  it.each(['zh', 'en'] as const)('explains optional step instructions without writing a duplicate value (%s)', locale => {
    const save = vi.fn(async () => {})
    const sg = { ...step('Compare'), detail: 'Compare the two monthly reports.' }
    const props = { taskId: 'example', subgoal: sg, steps: [sg], index: 0, total: 1, refs: [],
      locale, onUpdateSubgoal: save, onMove: save, onDelete: save, onDispatchSubgoal: save,
      onPrepStep: save, onPreviewRef: vi.fn(), onJumpSession: vi.fn() }
    const page = render(<StepInspector {...props} />)
    const input = () => page.getByLabelText(locale === 'zh' ? '本步补充指令' : 'Additional instructions for this step') as HTMLTextAreaElement
    expect(input().value).toBe('')
    expect(input().placeholder).toContain(locale === 'zh' ? '完成要求' : 'step requirements')
    fireEvent.blur(input())
    expect(save).not.toHaveBeenCalled()
    page.rerender(<StepInspector {...props} subgoal={{ ...sg, detail: '' }} />)
    expect(input().placeholder).toContain(locale === 'zh' ? '本步标题' : 'step title')
    fireEvent.change(input(), { target: { value: '  Round to cents.  ' } })
    fireEvent.blur(input())
    expect(save).toHaveBeenCalledWith({ stepPrompt: 'Round to cents.' })
  })

  it('edits gates and dependencies separately and requires a reason when rejecting a held review', () => {
    const save = vi.fn(async () => {})
    const verdict = vi.fn(async () => {})
    const sg = step('Compare')
    const props = { taskId: 'example', subgoal: sg, steps: [step('Collect'), sg], index: 1, total: 2, refs: [],
      locale: 'en' as const, onUpdateSubgoal: save, onMove: save, onDelete: save, onDispatchSubgoal: save,
      onPrepStep: save, onPreviewRef: vi.fn(), onJumpSession: vi.fn(), onVerdict: verdict }
    const page = render(<StepInspector {...props} />)
    const field = (name: string) => page.container.querySelector('[data-role="' + name + '"]')!
    fireEvent.change(field('gate-mode'), { target: { value: 'review' } })
    expect(save).toHaveBeenLastCalledWith({ gateMode: 'review' })
    fireEvent.blur(field('expected-refs'), { target: { value: 'summary.txt\nplot.png\n' } })
    expect(save).toHaveBeenLastCalledWith({ expectedRefs: ['summary.txt', 'plot.png'] })
    fireEvent.click(page.getByText('1 · Collect'))
    expect(save).toHaveBeenLastCalledWith({ dependencies: ['Collect'] })
    expect(save.mock.calls.every((args) => !JSON.stringify(args).includes('"done"'))).toBe(true)
    page.rerender(<StepInspector {...props} removalLock="assigned" />)
    expect((field('subgoal-delete') as HTMLButtonElement).disabled).toBe(true)
    expect(field('subgoal-delete').getAttribute('title')).toContain('stop this worker')
    page.rerender(<StepInspector {...props} removalLock="selection" />)
    expect((field('subgoal-delete') as HTMLButtonElement).disabled).toBe(true)
    expect((field('subgoal-up') as HTMLButtonElement).disabled).toBe(true)
    const held: SubgoalRecord = { ...sg, status: 'verifying', gateMode: 'review', lastGateReceipt: {
      checkedAt: 1, attempt: 1, passed: false, summary: 'Needs confirmation', reviewState: 'needs_human',
      requestedModel: 'large', actualModel: 'light', modelDowngraded: true,
    } }
    page.rerender(<StepInspector {...props} subgoal={{ ...held, lastGateReceipt: {
      checkedAt: 1, attempt: 1, passed: false, summary: 'Confirmed', reviewState: 'awaiting_stop',
    } }} />)
    expect(page.getByText('Finishing review · 1/3')).toBeTruthy()
    expect(page.queryByText('Confirm pass')).toBeNull()
    expect((field('subgoal-title-input') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(page.getByText('Withdraw review and reopen'))
    expect(save).toHaveBeenLastCalledWith({ status: 'open' })
    page.rerender(<StepInspector {...props} subgoal={held} />)
    expect(page.getByText('Requested large → ran light')).toBeTruthy()
    const back = page.getByText('Send back') as HTMLButtonElement
    expect(back.disabled).toBe(true)
    fireEvent.change(page.getByLabelText('Review note'), { target: { value: 'Missing a legend' } })
    fireEvent.click(back)
    expect(verdict).toHaveBeenCalledWith(false, 'Missing a legend')
    page.rerender(<StepInspector {...props} subgoal={{ ...held,
      lastGateReceipt: { ...held.lastGateReceipt!, attempt: 2, reviewConversationId: 'next-review' },
    }} />)
    expect((page.getByLabelText('Review note') as HTMLInputElement).value).toBe('')
    expect((page.getByText('Send back') as HTMLButtonElement).disabled).toBe(true)
    const task = { phase: 'needs_you', subPhase: 'needs_input', subgoals: [held], conversations: [] } as unknown as TaskRecord
    expect(resolveTaskCta(task).action).toBe('inspect_gate')
    const stopped = { ...task, subPhase: 'blocked', subgoals: [{ ...sg, status: 'open', attemptCount: 3 }] } as TaskRecord
    expect(resolveTaskCta(stopped).action).toBe('inspect_gate')
    expect(resolveTaskCta({ ...stopped, maxSubgoalAttempts: 2, subgoals: [{ ...sg, attemptCount: 2 }] }).kbd).toBeUndefined()
    const paused = { ...task, phase: 'on_hold', subPhase: 'paused' } as const
    expect(resolveTaskCta(paused).action).toBe('resume_steps')
    expect(resolveTaskCta({ ...paused, subgoals: [{ ...sg, assignee: 'human' }] }).action).toBe('resume_steps')
    expect(resolveTaskCta({ ...paused, subgoals: [{ ...sg, gateMode: 'manual' }] }).action).toBe('resume_steps')
    expect(resolveTaskCta({ ...task, phase: 'todo', subPhase: 'idea', subgoals: [] }).action).toBe('plan_idea')
  })
})
