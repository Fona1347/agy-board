// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/client/App.tsx'
import { TaskDetailView } from '../src/client/components/TaskDetailDrawer.tsx'
import { createDemoSandboxSnapshot } from '../src/client/demoSandbox.ts'

const base = createDemoSandboxSnapshot(Date.now(), 'en')
function snapshot(revision: number) {
  const template = base.tasks.find(t => t.id === 'demo-permission-pending')!
  const task = { ...template, id: 'live', title: 'Live report ' + revision, planReceipt: 'plan-' + revision }
  return { ...base, revision, tasks: [task] }
}
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
function delayedResponse() {
  let release!: (response: Response) => void
  const wait = new Promise<Response>(resolve => { release = resolve })
  return { wait, release }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

async function openBoard() {
  let revision = 1
  let delayedCount = 0
  const pending = delayedResponse()
  vi.stubGlobal('EventSource', undefined)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input)
    if (path.includes('/api/revision')) return json({ revision, serverTime: base.serverTime })
    if (path.includes('/api/snapshot')) {
      if (revision === 2 && ++delayedCount === 1) return pending.wait
      return json(snapshot(revision))
    }
    if (path.includes('/api/tasks/get')) return json({ task: snapshot(revision).tasks[0], events: [], revision })
    return json({ ok: true })
  }))
  localStorage.setItem('agy-board:locale', 'en')
  const refresh = (next: number) => {
    revision = next
    act(() => { window.dispatchEvent(new Event('focus')) })
  }
  render(<App />)
  await screen.findByText('Live report 1')
  refresh(2)
  await waitFor(() => expect(delayedCount).toBe(1))
  const reply = async (response = json(snapshot(2))) => {
    await act(async () => {
      pending.release(response)
      await pending.wait
    })
  }
  return { refresh, reply }
}

describe('Board refresh ordering', () => {
  it.each([[true, true], [true, false], [false, true], [false, false]])(
    'keeps a dropped row in place until the save resolves (success=%s, manual=%s)', async (success, manual) => {
    const tasks = ['short', 'wrapped'].map((id, i) => ({
      ...base.tasks[0], id, title: id, phase: 'todo' as const, subPhase: 'ready' as const,
      dueAt: Date.now() + (i + 1) * 60000, userMarks: manual ? { taskId: id, pinnedAt: 1, updatedAt: 1 } : undefined, archivedAt: undefined,
    }))
    const pending = delayedResponse()
    const writes: unknown[] = []
    let saved = false
    vi.stubGlobal('EventSource', undefined)
    vi.stubGlobal('fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes('/api/tasks/reorder')) {
        writes.push(JSON.parse(String(init?.body)))
        return pending.wait
      }
      return json({ ...base, tasks, revision: saved ? 2 : 1, cardOrders: saved ? { focus: ['wrapped', 'short'] } : {} })
    })
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('focus-sortable')) {
        return this.matches(':first-child') ? new DOMRect(0, 100, 720, 56) : new DOMRect(0, 156, 720, 80)
      }
      return new DOMRect(0, 0, 720, 600)
    })
    try {
      localStorage.setItem('agy-board:viewMode', 'focus')
      render(<App />)
      const list = await screen.findByTestId(manual ? 'focus-today-list' : 'focus-attention-list')
      const order = () => Array.from(list.querySelectorAll('.focus-row-title'), el => el.textContent)
      const grip = list.querySelector('.focus-drag-handle')!
      const row = grip.closest<HTMLElement>('.focus-sortable')!
      const pointer = (type: string, clientY: number) => fireEvent(grip, Object.assign(
        new MouseEvent(type, { bubbles: true, clientX: 120, clientY, button: 0 }), { isPrimary: true, pointerId: 7 },
      ))
      expect(order()).toEqual(['short', 'wrapped'])
      pointer('pointerdown', 118)
      pointer('pointermove', 130)
      pointer('pointermove', 174)
      expect(row).toHaveClass('is-dragging')
      expect(row.style.transform).toContain('translate')
      expect(row.style.transform).not.toContain('scale')
      pointer('pointerup', 174)
      expect(order()).toEqual(['wrapped', 'short'])
      expect(writes).toEqual([expect.objectContaining({ view: 'focus', orderedIds: ['wrapped', 'short'] })])
      await act(async () => {
        saved = success
        pending.release(success ? json({ ok: true }) : json({ error: 'Could not save order' }, 503))
        await pending.wait
      })
      expect(order()).toEqual(success ? ['wrapped', 'short'] : ['short', 'wrapped'])
      if (!success) expect(screen.getByText(/Could not save order/)).toBeVisible()
    } finally {
      measure.mockRestore()
    }
  })

  it.each(['success', 'failure'])('ignores a late %s after a newer snapshot', async kind => {
    const { refresh, reply } = await openBoard()
    refresh(3)
    await screen.findByText('Live report 3')
    await reply(kind === 'failure' ? json({ error: 'Old error' }, 503) : undefined)
    expect(screen.getByText('Live report 3')).toBeVisible()
    expect(screen.queryByText('Old error')).toBeNull()
  })

  it('retries the same board revision after a temporary read failure', async () => {
    const { refresh, reply } = await openBoard()
    await reply(json({ error: 'Temporarily offline' }, 503))
    await screen.findByText('Temporarily offline')
    refresh(2)
    await screen.findByText('Live report 2')
    expect(screen.queryByText('Temporarily offline')).toBeNull()
  })

  it.each(['enter', 'reset', 'exit'])('does not import delayed live cards into the demo after %s', async action => {
    const { reply } = await openBoard()
    fireEvent.click(screen.getByRole('button', { name: 'Filters & Settings' }))
    fireEvent.click(await screen.findByTestId('demo-sandbox-toggle'))
    await screen.findByTestId('demo-sandbox-banner')
    if (action === 'reset') fireEvent.click(screen.getByTestId('demo-sandbox-reset'))
    if (action === 'exit') {
      fireEvent.click(screen.getByTestId('demo-sandbox-exit'))
      await screen.findByText('Live report 2')
      await reply(json(snapshot(1)))
      expect(screen.getByText('Live report 2')).toBeVisible()
      return
    }
    await reply()
    expect(screen.getByTestId('demo-sandbox-banner')).toBeVisible()
    const waiting = screen.getByRole('button', { name: /Waiting for you|等你处理/ })
    expect(waiting).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(waiting)
    expect(screen.getByTestId('task-card-demo-reminder-due')).toBeInTheDocument()
    expect(screen.queryByText('Live report 2')).toBeNull()
  })

  it.each([false, true])('protects newer detail data at identical timestamps with an unsaved title=%s', async editing => {
    const pending = delayedResponse()
    const first = snapshot(1).tasks[0], next = snapshot(2).tasks[0]
    const request = vi.fn().mockImplementationOnce(() => pending.wait)
      .mockImplementation(() => Promise.resolve(json({ task: first, events: [], revision: 1 })))
    vi.stubGlobal('fetch', request)
    const view = (task: typeof first, revision: number) => <TaskDetailView task={task} boardRevision={revision}
      locale="en" workspaces={[]} recentConversations={[]} sessionDefaultPermission="read-only"
      onClose={vi.fn()} onTaskUpdated={vi.fn()} onToast={vi.fn()} />
    const page = render(view(first, 1))
    const title = () => page.container.querySelector<HTMLTextAreaElement>('.frameless-title-input')!
    await waitFor(() => expect(request).toHaveBeenCalled())
    if (editing) fireEvent.change(title(), { target: { value: 'My draft' } })
    page.rerender(view(next, 2))
    await act(async () => {
      pending.release(json({ task: first, events: [], revision: 1 }))
      await pending.wait
    })
    expect(title().value).toBe(editing ? 'My draft' : next.title)
  })
})
