import { useCallback, useEffect, useRef, useState } from 'react'
import { isThemeSelection, type ThemeSelection } from '../core/theme-selection.ts'
import { boardApi } from './api.ts'
import type { ThemePolarity } from './themes.ts'

function legacyChoice(): ThemeSelection {
  try {
    const saved = globalThis.localStorage?.getItem('agy-board:themeSelection')
    if (isThemeSelection(saved)) return saved
    const legacy = globalThis.localStorage?.getItem('agy-board:theme')
    if (legacy === 'light') return 'default-light'
    if (legacy === 'dark') return 'default-dark'
  } catch { /* Storage may be disabled in the webview. */ }
  return 'agy'
}

export function useBoardTheme(
  initial: ThemeSelection | undefined, preview: boolean, demo: boolean, onFailure: () => void,
) {
  const [saved, setSaved] = useState<ThemeSelection>(() => isThemeSelection(initial) ? initial : legacyChoice())
  const [demoChoice, setDemoChoice] = useState<ThemeSelection>()
  useEffect(() => { if (!demo) setDemoChoice(undefined) }, [demo])
  const state = useRef({ issued: 0, applied: 0, localOnly: false, queue: Promise.resolve() })

  // A slow snapshot or revision poll must never restore the previous theme during a switch.
  const beginThemeRead = useCallback(() => {
    const sync = state.current
    const order = ++sync.issued
    return (value?: ThemeSelection) => {
      if (sync.localOnly || order < sync.applied || !isThemeSelection(value)) return
      sync.applied = order
      setSaved(value)
    }
  }, [])

  const persistThemeSelection = useCallback((next: ThemeSelection, polarity: ThemePolarity) => {
    if (demo) { setDemoChoice(next); return }
    setSaved(next)
    try {
      globalThis.localStorage?.setItem('agy-board:themeSelection', next)
      if (next === 'agy') globalThis.localStorage?.removeItem('agy-board:theme')
      else globalThis.localStorage?.setItem('agy-board:theme', polarity)
    } catch { /* The board preference also works without webview storage. */ }
    if (preview) return

    // Save explicit choices in click order. Merely opening a pane never overwrites a preference.
    const sync = state.current
    sync.localOnly = true
    const queued = sync.queue.then(async () => {
      try {
        await boardApi.saveTheme(next)
        if (sync.queue !== queued) return
        sync.applied = ++sync.issued
        sync.localOnly = false
      } catch {
        if (sync.queue === queued) onFailure()
      }
    })
    sync.queue = queued
  }, [demo, preview, onFailure])

  return { themeSelection: demo && demoChoice ? demoChoice : saved, persistThemeSelection, beginThemeRead }
}
