import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { readBoardTheme } from '../src/host/theme-preference.ts'
import { isThemeSelection } from '../src/core/theme-selection.ts'
import { ALL_PRESETS, computeThemeTokens, contrastRatio, hexToRgb, resolveHostPalette } from '../src/client/themes.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Personal board appearance', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => { await fx.cleanup() })
  const open = () => {
    const routes = buildBoardApiRoutes(fx.service)
    return (path: string, data: Record<string, unknown> = {}) => routes.find(r => r.path === '/api/' + path)!.handler(data)
  }

  it('shares a choice across ports without changing the host, the board revision or any task', () => {
    const first = open()
    const file = join(fx.paths.boardDir, 'theme-preference.json')
    const revision = fx.db.getRevision()
    expect(first('revision')).toHaveProperty('themeSelection', undefined)
    expect(existsSync(file)).toBe(false)
    const original = fx.service.getSnapshot()
    for (const selection of ['maple-dark', 'maple-light', 'spring-light', 'spring-dark', 'default-light', 'default-dark', 'agy']) {
      expect(first('preferences/theme', { selection, other: true })).toEqual({ ok: true })
      const second = open()
      expect(second('snapshot')).toMatchObject({ themeSelection: selection, revision, tasks: original.tasks })
      expect(second('revision')).toMatchObject({ themeSelection: selection, revision, hostTheme: original.hostTheme })
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ selection })
    }
    expect(fx.db.getRevision()).toBe(revision)
    expect(readdirSync(fx.paths.boardDir).filter(f => f.endsWith('.tmp'))).toEqual([])
    expect(fx.launches).toHaveLength(0)
  })

  it('falls back safely on unreadable preferences and rejects unknown choices without replacing a valid one', () => {
    const api = open()
    const file = join(fx.paths.boardDir, 'theme-preference.json')
    for (const invalid of ['not json', '{}', '{"selection":"unknown"}', 'null']) {
      writeFileSync(file, invalid)
      expect(readBoardTheme(fx.paths.boardDir)).toBeUndefined()
    }
    api('preferences/theme', { selection: 'maple-dark' })
    for (const selection of ['unknown', '', ' maple-dark', 'maple', 'constructor', {}, true, undefined]) {
      expect(() => api('preferences/theme', { selection })).toThrow('Choose a board theme')
    }
    expect(readBoardTheme(fx.paths.boardDir)).toBe('maple-dark')
  })
})

it('accepts every real board preset, with a separate explicit follow-host option', () => {
  expect(ALL_PRESETS.every(p => isThemeSelection(p.id))).toBe(true)
  expect(isThemeSelection('agy')).toBe(true)
})

it('keeps Maple actions, completion, hover and checked cards distinct in both modes', () => {
  const hostPalette = resolveHostPalette({ explicitHostPolarity: 'light' })
  for (const selection of ['maple-light', 'maple-dark'] as const) {
    for (const contrast of ['default', 'strong'] as const) {
      const { cssVars: colors } = computeThemeTokens({ selection, contrast, hostPalette })
      expect(colors['--board-primary']).toBe(selection === 'maple-dark' ? '#8DBE74' : '#426B35')
      const checked = hexToRgb(colors['--board-selected'])!
      expect(colors['--board-selected-edge']).toContain(colors['--primary-ink'])
      expect(colors['--ok-ink']).not.toBe(colors['--primary-ink'])
      expect(contrastRatio(checked, hexToRgb(colors['--board-hover'])!)).toBeGreaterThan(1.1)
      for (const ink of ['fg', 'fg-muted', 'fg-subtle', 'primary-ink', 'danger-ink', 'ok-ink', 'warn-ink', 'active-ink', 'human-ink']) {
        expect(contrastRatio(checked, hexToRgb(colors['--' + ink])!)).toBeGreaterThanOrEqual(4.5)
      }
    }
  }
  for (const selection of ['agy', 'default-light', 'default-dark'] as const) {
    const { cssVars: colors } = computeThemeTokens({ selection, contrast: 'default', hostPalette })
    expect(colors['--board-selected-edge']).toBe('none')
    expect(colors['--board-primary']).not.toBe('#8DBE74')
  }
})

it('pairs Spring independently and clears its reading colors for custom seeds and other presets', () => {
  const hostPalette = resolveHostPalette({ explicitHostPolarity: 'dark' })
  const colors = (selection: 'spring-dark' | 'spring-light' | 'maple-dark' | 'agy', accent?: string) =>
    computeThemeTokens({ selection, contrast: 'default', hostPalette, customSeeds: { dark: { accent } } }).cssVars
  const dark = colors('spring-dark')
  const light = colors('spring-light')
  expect(dark).toMatchObject({
    '--board-paper': '#232222', '--fg': '#C9C5BC', '--fg-muted': '#B3B1AB', '--task-title': '#E7E4DB',
    '--board-primary': '#91D462', '--task-point': '#5EA67C', '--task-rail': '#91C079',
    '--task-current': '#343E33', '--task-picked': '#3A4737', '--task-edge': '#86B571',
  })
  expect(light).toMatchObject({
    '--board-paper': '#FFFDF8', '--fg': '#282C34', '--primary-ink': '#06621E',
    '--board-primary': '#2F845E', '--task-rail': '#3EA174', '--task-current': '#E8F4EB',
  })
  expect(colors('maple-dark')['--board-primary']).toBe('#8DBE74')
  for (const palette of [light, dark]) {
    for (const ink of ['--task-title', '--fg-muted', '--primary-ink', '--warn-ink', '--danger-ink']) {
      for (const bg of ['--board-paper', '--task-current', '--task-picked', '--task-tile']) {
        expect(contrastRatio(hexToRgb(palette[ink])!, hexToRgb(palette[bg])!)).toBeGreaterThanOrEqual(4.5)
      }
    }
  }
  for (const other of [colors('spring-dark', '#CBA6F7'), colors('agy')]) {
    expect(other['--task-point']).toEqual(other['--primary-ink'])
    expect(other['--task-rail']).not.toBe(dark['--task-rail'])
    expect(other['--task-picked']).not.toBe(dark['--task-picked'])
  }
})
