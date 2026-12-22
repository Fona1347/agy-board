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
    for (const selection of ['maple-dark', 'maple-light', 'default-light', 'default-dark', 'agy']) {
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
