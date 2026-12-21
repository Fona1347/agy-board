// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RunScopeControl } from '../src/client/components/RunScopeControl.tsx'
import { createDemoSandboxSnapshot } from '../src/client/demoSandbox.ts'
import { resolveTaskCta } from '../src/client/cta.ts'
import { rerunSelection } from '../src/core/subgoals.ts'
import type { TaskRecord } from '../src/core/types.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

function setup() {
  const original = createDemoSandboxSnapshot().tasks.find((t) => t.subgoals.length)!
  const task: TaskRecord = {
    ...original, taskKind: 'relay', phase: 'todo', subPhase: 'ready', archivedAt: undefined,
    approvalDigest: 'displayed', planReceipt: 'current', workspaceId: 'fixture', executions: [], runScope: undefined,
    subgoals: ['a', 'b', 'c'].map((id, i) => ({
      ...original.subgoals[0], title: 'Step ' + id, id, status: i ? 'open' : 'done', expectedRefs: [id + '.csv'],
    })),
  }
  return { task, busy: false, locale: 'zh' as const, onStart: vi.fn(), onRelease: vi.fn() }
}

describe('Selected steps in the detail drawer', () => {
  it('defaults to one open step, includes the chosen end and restricts its options', () => {
    const props = setup()
    render(<RunScopeControl {...props} />)
    fireEvent.click(screen.getByText('只跑选中步骤'))
    const to = screen.getByTestId('scope-to')
    expect(to).toHaveValue('b')
    expect(to).not.toHaveTextContent('Step a')
    fireEvent.change(to, { target: { value: 'c' } })
    fireEvent.click(screen.getByTestId('scope-start'))
    expect(props.onStart).toHaveBeenCalledWith({ startSubgoalId: 'b', endSubgoalId: 'c',
      expectedStepIds: ['b', 'c'], approvalDigest: 'displayed', planReceipt: 'current', rerun: false })
  })

  it('shows only the affected files and does nothing on cancellation', () => {
    const props = setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<RunScopeControl {...props} locale="en" />)
    fireEvent.click(screen.getByText('Run selected steps'))
    fireEvent.change(screen.getByTestId('scope-from'), { target: { value: 'a' } })
    fireEvent.click(screen.getByTestId('scope-start'))
    expect(confirm.mock.calls[0][0]).toContain('a.csv')
    expect(confirm.mock.calls[0][0]).not.toContain('b.csv')
    expect(props.onStart).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByTestId('scope-start'))
    expect(props.onStart).toHaveBeenCalledWith(expect.objectContaining({ expectedStepIds: ['a'], rerun: true }))
  })

  it('shows affected steps on a closed task, confirms their outputs and preserves a completed selection until rerun', () => {
    const props = setup()
    const { task } = props
    task.approvedAt = 1
    task.phase = 'closed'
    task.subPhase = 'done'
    task.runScope = { id: 'old', startSubgoalId: 'a', endSubgoalId: 'a', subgoalIds: ['a'], startedAt: 1, finishedAt: 2 }
    task.subgoals.forEach((s, i) => {
      s.status = 'done'
      s.assignee = 'agent'
      if (i > 0) s.staleInputs = [{ path: 'a.csv', sourceStepId: 'a', reason: 'changed' }]
    })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<RunScopeControl {...props} />)
    expect(screen.getByTestId('stale-inputs')).toHaveTextContent('a.csv')
    expect(screen.getByTestId('stale-inputs')).toHaveTextContent('2 Step b · 3 Step c')
    expect(resolveTaskCta(task).action).toBe('inspect_inputs')
    fireEvent.click(screen.getByText('重跑第 2–3 步'))
    expect(confirm.mock.calls[0][0]).toContain('b.csv')
    expect(confirm.mock.calls[0][0]).not.toContain('a.csv')
    expect(props.onStart).not.toHaveBeenCalled()
    expect(props.onRelease).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByTestId('rerun-affected'))
    expect(props.onStart).toHaveBeenCalledWith({ startSubgoalId: 'b', endSubgoalId: 'c',
      expectedStepIds: ['b', 'c'], expectedRerun: rerunSelection(task.subgoals.slice(1)), approvalDigest: 'displayed', planReceipt: 'current', rerun: true })
  })

  it('does not include an unaffected checkpoint or silently rerun an unavailable input', () => {
    const props = setup()
    const { task } = props
    task.approvedAt = 1
    task.phase = 'needs_you'
    task.subPhase = 'review'
    task.handover = undefined
    task.permission = 'read-only'
    task.subgoals.forEach((s, i) => {
      s.status = 'done'
      s.assignee = i === 1 ? 'human' : 'agent'
      if (i !== 1) s.staleInputs = [{ path: 'trial.csv', reason: 'unavailable' }]
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const { rerender } = render(<RunScopeControl {...props} locale="en" />)
    expect(screen.getByTestId('rerun-affected')).toBeDisabled()
    expect(screen.getByTestId('stale-inputs')).toHaveTextContent('trial.csv (unavailable)')
    expect(resolveTaskCta(task).action).toBe('inspect_inputs')
    task.subgoals[0].staleInputs![0].reason = 'changed'
    rerender(<RunScopeControl {...props} locale="en" />)
    fireEvent.click(screen.getByText('Rerun step 1'))
    expect(props.onStart).toHaveBeenCalledWith(expect.objectContaining({ expectedStepIds: ['a'], rerun: true }))
  })

  it('only disarms the displayed scope and locks it while a worker is active', () => {
    const props = setup()
    props.task.runScope = { id: 'selection', startSubgoalId: 'b', endSubgoalId: 'c', subgoalIds: ['b', 'c'], startedAt: 1 }
    props.task.executions = [{ id: 'execution', taskId: props.task.id, startedAt: 2 }]
    const { rerender } = render(<RunScopeControl {...props} />)
    expect(screen.getByTestId('scope-release')).toBeDisabled()
    props.task.executions[0].endedAt = 3
    props.task.runScope.finishedAt = 3
    rerender(<RunScopeControl {...props} />)
    expect(screen.getByRole('status')).toHaveTextContent('停靠')
    fireEvent.click(screen.getByTestId('scope-release'))
    expect(props.onRelease).toHaveBeenCalledWith('selection')
    expect(props.onStart).not.toHaveBeenCalled()
  })
})
