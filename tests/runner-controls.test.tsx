// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StepInspector } from '../src/client/components/StepInspector.tsx'
import { reviewCommands } from '../src/client/command-review.ts'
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
    task.subgoals![0].verifyCmd = 'node --version'
    update()
    expect(button('approve-and-dispatch').disabled).toBe(true)
    ack()
    fireEvent.click(button('approve-draft'))
    await waitFor(() => expect(callTool).toHaveBeenCalledWith('board_app_approve_draft',
      { taskId: 'example', approvalDigest: 'revision-two' }))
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
    const held: SubgoalRecord = { ...sg, status: 'verifying', gateMode: 'review', lastGateReceipt: {
      checkedAt: 1, attempt: 1, passed: false, summary: 'Needs confirmation', reviewState: 'needs_human',
      requestedModel: 'large', actualModel: 'light', modelDowngraded: true,
    } }
    page.rerender(<StepInspector {...props} subgoal={held} />)
    expect(page.getByText('Requested large → ran light')).toBeTruthy()
    const back = page.getByText('Send back') as HTMLButtonElement
    expect(back.disabled).toBe(true)
    fireEvent.change(page.getByLabelText('Review note'), { target: { value: 'Missing a legend' } })
    fireEvent.click(back)
    expect(verdict).toHaveBeenCalledWith(false, 'Missing a legend')
    const task = { phase: 'needs_you', subPhase: 'needs_input', subgoals: [held], conversations: [] } as unknown as TaskRecord
    expect(resolveTaskCta(task).action).toBe('inspect_gate')
    expect(resolveTaskCta({ ...task, phase: 'todo', subPhase: 'idea', subgoals: [] }).action).toBe('plan_idea')
  })
})
