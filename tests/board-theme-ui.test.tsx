// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from '../src/client/App.tsx'
import { createDemoSandboxSnapshot } from '../src/client/demoSandbox.ts'
import { useBoardTheme } from '../src/client/useBoardTheme.ts'
import type { ThemeSelection } from '../src/client/themes.ts'

const json = (body: unknown) => new Response(JSON.stringify(body))
const snapshot = createDemoSandboxSnapshot(Date.now(), 'en')

afterEach(() => {
  cleanup()
  localStorage.clear()
  document.documentElement.removeAttribute('style')
  vi.unstubAllGlobals()
})

it('remembers Maple after the webview origin changes, then persists Follow without writing on open', async () => {
  let choice: ThemeSelection | undefined
  const writes: string[] = []
  vi.stubGlobal('EventSource', undefined)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith('/api/revision')) return json({ revision: snapshot.revision, themeSelection: choice })
    if (url.startsWith('/api/snapshot')) return json({ ...snapshot, themeSelection: choice })
    if (url === '/api/preferences/theme') {
      expect(init?.method).toBe('POST')
      const { selection } = JSON.parse(String(init?.body))
      choice = selection
      writes.push(selection)
    }
    return json({ ok: true })
  }))
  const select = (id: string) => {
    fireEvent.click(screen.getByTestId('board-theme-btn'))
    fireEvent.click(document.querySelector('[data-theme-option="' + id + '"]')!)
  }
  const root = document.documentElement
  const first = render(<App />)
  await screen.findByTestId('board-theme-btn')
  expect(root.dataset.themeSource).toBe('host')
  expect(writes).toEqual([])
  select('maple-dark')
  await waitFor(() => expect(choice).toBe('maple-dark'))
  first.unmount()
  localStorage.clear()
  const reopen = render(<App />)
  await waitFor(() => expect(root.style.getPropertyValue('--board-primary')).toBe('#8DBE74'))
  expect(root.dataset.theme).toBe('dark')
  expect(root.dataset.themeSource).toBe('user')
  expect(writes).toEqual(['maple-dark'])
  fireEvent.click(screen.getByTestId('board-polarity-flip'))
  await waitFor(() => expect(choice).toBe('maple-light'))
  expect(root.style.getPropertyValue('--board-primary')).toBe('#426B35')
  select('agy')
  await waitFor(() => expect(choice).toBe('agy'))
  reopen.unmount()
  localStorage.setItem('agy-board:themeSelection', 'maple-dark')
  render(<App />)
  await waitFor(() => expect(root.dataset.themeSource).toBe('host'))
  expect(root.style.getPropertyValue('--board-selected-edge')).toBe('none')
  expect(writes).toEqual(['maple-dark', 'maple-light', 'agy'])
})

it('never lets an old read win over a newer user choice, including rapid dark/light flips', async () => {
  const writes: string[] = []
  let finish!: () => void
  const barrier = new Promise<void>(resolve => { finish = resolve })
  vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
    writes.push(JSON.parse(String(init?.body)).selection)
    if (writes.length === 1) await barrier
    return json({ ok: true })
  })
  const { result } = renderHook(() => useBoardTheme(undefined, false, false, vi.fn()))
  const old = result.current.beginThemeRead()
  act(() => {
    result.current.persistThemeSelection('maple-dark', 'dark')
    result.current.persistThemeSelection('maple-light', 'light')
  })
  await waitFor(() => expect(writes).toEqual(['maple-dark']))
  const polling = result.current.beginThemeRead()
  act(() => { old('agy') })
  expect(result.current.themeSelection).toBe('maple-light')
  await act(async () => { finish(); await barrier })
  expect(writes).toEqual(['maple-dark', 'maple-light'])
  act(() => { polling('maple-dark') })
  expect(result.current.themeSelection).toBe('maple-light')
  act(() => { result.current.beginThemeRead()('default-light') })
  expect(result.current.themeSelection).toBe('default-light')
})

it('keeps a failed save local and a demo selection out of the real board', async () => {
  const fetch = vi.fn(async () => new Response('', { status: 503 }))
  const error = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const { result, rerender } = renderHook(demo => useBoardTheme('maple-dark', false, demo, error), { initialProps: true })
  act(() => { result.current.persistThemeSelection('default-light', 'light') })
  expect(result.current.themeSelection).toBe('default-light')
  expect(fetch).not.toHaveBeenCalled()
  expect(localStorage.getItem('agy-board:themeSelection')).toBeNull()
  rerender(false)
  expect(result.current.themeSelection).toBe('maple-dark')
  act(() => { result.current.persistThemeSelection('maple-light', 'light') })
  await waitFor(() => expect(error).toHaveBeenCalledOnce())
  act(() => { result.current.beginThemeRead()('maple-dark') })
  expect(result.current.themeSelection).toBe('maple-light')
})
