// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StepInspector } from '../src/client/components/StepInspector.tsx'
import { BEFORE_SLOT, type SubgoalRecord } from '../src/core/index.ts'

describe('Human appointment controls', () => {
  afterEach(cleanup)
  function open(locale: 'zh' | 'en', appointment = false) {
    const update = vi.fn(async () => {})
    const step: SubgoalRecord = {
      id: 'visit', taskId: 'monthly', title: 'Check report', status: 'open', kind: 'custom', detail: '',
      required: true, assignee: 'human', addedBy: 'user', createdAt: 1, sortOrder: 0, dependencies: [],
      ...(appointment ? { timeSlot: '09:00-11:00', reminderTime: BEFORE_SLOT } : {}),
    }
    const handler = async () => {}
    render(<StepInspector taskId={step.taskId} subgoal={step} index={0} total={1} refs={[]} locale={locale}
      onUpdateSubgoal={update} onDelete={handler} onMove={handler} onPrepStep={handler}
      onDispatchSubgoal={handler} onPreviewRef={handler} onJumpSession={handler} />)
    return {
      update,
      offset: screen.getByRole('button', { name: /提前 30 分钟|30 min before/ }),
      slot: screen.getByLabelText(/自定义时段|Custom time slot/),
    }
  }

  it.each(['zh', 'en'] as const)('explains why a relative reminder needs a start time (%s)', (locale) => {
    const { update, offset, slot } = open(locale)
    expect(offset).toBeDisabled()
    expect(offset.title).toContain('14:30')
    fireEvent.click(offset)
    expect(update).not.toHaveBeenCalled()
    fireEvent.change(slot, { target: { value: '10:45 – 11:00' } })
    fireEvent.blur(slot)
    expect(update).toHaveBeenCalledWith({ timeSlot: '10:45 – 11:00' })
    expect(offset).toBeEnabled()
    fireEvent.click(offset)
    expect(update).toHaveBeenCalledWith({ reminderTime: BEFORE_SLOT }, expect.any(String))
    expect(screen.getByRole('button', { name: '09:00' })).toBeEnabled()
  })

  it.each(['zh', 'en'] as const)('hides the stored token and never submits malformed slot edits (%s)', (locale) => {
    const { update, offset, slot } = open(locale, true)
    expect(offset).toHaveAttribute('aria-pressed', 'true')
    expect(document.body).not.toHaveTextContent(BEFORE_SLOT)
    fireEvent.change(slot, { target: { value: '25:35' } })
    fireEvent.blur(slot)
    expect(screen.getByRole('alert')).toHaveTextContent('14:30')
    expect(offset).toBeDisabled()
    expect(update).not.toHaveBeenCalled()
    fireEvent.change(slot, { target: { value: '' } })
    fireEvent.blur(slot)
    expect(update).toHaveBeenCalledWith({ timeSlot: null })
  })
})
