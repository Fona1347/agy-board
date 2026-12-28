// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/client/App.tsx'
import { createDemoSandboxController, createDemoSandboxSnapshot } from '../src/client/demoSandbox.ts'
import { setBoardApiSandbox } from '../src/client/api.ts'
import { NotificationSettings } from '../src/client/components/NotificationSettings.tsx'
import { DEFAULT_NOTIFICATIONS } from '../src/core/notifications.ts'

afterEach(() => {
  cleanup()
  setBoardApiSandbox(null)
  localStorage.clear()
})

function showSettings() {
  fireEvent.click(screen.getByRole('button', { name: /筛选与设置|Filters & Settings/ }))
  const panel = screen.getByTestId('notice-settings')
  fireEvent.click(panel.querySelector('summary')!)
  return within(panel)
}

describe('Notification controls', () => {
  it('saves only edited values and keeps the demo fully separate, including reset', async () => {
    const ctrl = createDemoSandboxController()
    setBoardApiSandbox(ctrl.api)
    const save = vi.spyOn(ctrl.api, 'updateNotifications')
    render(<App initialSnapshot={ctrl.getSnapshot()} />)
    const panel = showSettings()
    expect(panel.getByTestId('notice-enabled')).not.toBeChecked()
    fireEvent.click(panel.getByTestId('notice-enabled'))
    expect(panel.getByTestId('notice-title')).not.toBeChecked()
    expect(panel.getByTestId('notice-hours')).toHaveValue(24)
    fireEvent.click(panel.getByTestId('notice-quiet'))
    fireEvent.click(panel.getByTestId('notice-review'))
    fireEvent.change(panel.getByTestId('notice-hours'), { target: { value: '8' } })
    fireEvent.change(panel.getByTestId('notice-from'), { target: { value: '23:30' } })
    fireEvent.change(panel.getByTestId('notice-to'), { target: { value: '07:00' } })
    fireEvent.click(panel.getByTestId('notice-save'))
    await waitFor(() => expect(panel.getByTestId('notice-save')).toBeDisabled())
    expect(save).toHaveBeenCalledWith({
      enabled: true, quietEnabled: true, quietStart: '23:30', quietEnd: '07:00',
      review: false, leadHours: 8, locale: expect.stringMatching(/^(zh|en)$/),
    })
    expect(ctrl.getSnapshot().notifications?.preferences).toMatchObject({ enabled: true, leadHours: 8 })
    expect(ctrl.reset().notifications?.preferences).toMatchObject({ enabled: false, leadHours: 24 })
  })

  it('opens the selected alert from settings, ignoring stale task IDs', async () => {
    const snapshot = createDemoSandboxSnapshot()
    const task = snapshot.tasks.find((t) => !t.archivedAt && t.phase === 'todo')!
    snapshot.notifications = {
      preferences: { ...DEFAULT_NOTIFICATIONS, enabled: true },
      recent: [{ taskId: task.id, kind: 'deadline', at: Date.now() }, { taskId: 'missing', kind: 'review', at: Date.now() }],
    }
    render(<App initialSnapshot={snapshot} />)
    const panel = showSettings()
    expect(document.querySelectorAll('.notice-recent button')).toHaveLength(1)
    fireEvent.click(panel.getByTitle(task.title))
    expect(screen.queryByTestId('filter-popover')).toBeNull()
    const detail = await screen.findByTestId('task-detail-drawer')
    expect(within(detail).getByDisplayValue(task.title)).toBeVisible()
  })

  it('retains a failed edit, explains transport failure and avoids dropping an open task draft', async () => {
    const snapshot = createDemoSandboxSnapshot()
    const task = snapshot.tasks.find((t) => !t.archivedAt && t.phase !== 'closed')!
    const save = vi.fn().mockRejectedValue(new Error('offline'))
    render(<NotificationSettings state={{
      preferences: { ...DEFAULT_NOTIFICATIONS, enabled: true }, unavailable: true,
      recent: [{ taskId: task.id, kind: 'handoff', at: Date.now() }],
    }} tasks={snapshot.tasks} locale="en" demo={false} detailDirty onSave={save} onFocus={vi.fn()} />)
    fireEvent.click(screen.getByText('Desktop notifications'))
    expect(screen.getByTitle(task.title)).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Desktop delivery unavailable')
    fireEvent.click(screen.getByTestId('notice-handoff'))
    fireEvent.click(screen.getByTestId('notice-save'))
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(screen.getByTestId('notice-handoff')).not.toBeChecked()
    expect(screen.getByTestId('notice-save')).toBeEnabled()
  })
})
