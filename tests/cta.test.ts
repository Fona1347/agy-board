import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { TaskRecord } from '../src/core/types.ts'
import { resolveTaskCta } from '../src/client/cta.ts'
import {
  ALL_PRESETS,
  DARK_PRESETS,
  LIGHT_PRESETS,
  THEME_PAIRS,
  computeThemeTokens,
  contrastRatio,
  flipThemeSelection,
  hexToRgb,
  resolveHostPalette,
  type ThemeSelection,
} from '../src/client/themes.ts'

function makeTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  const now = Date.now()
  return {
    id: 't-1',
    title: 'Sample Task',
    description: '',
    prompt: '',
    phase: 'todo',
    subPhase: 'ready',
    status: 'pending',
    priority: 'normal',
    sortOrder: 0,
    writeGate: 'unlocked',
    reuseSession: true,
    tags: [],
    planRevision: 1,
    createdAt: now,
    updatedAt: now,
    subgoals: [],
    subgoalRollup: {
      total: 0,
      done: 0,
      inProgress: 0,
      open: 0,
      skipped: 0,
      requiredTotal: 0,
      requiredDone: 0,
      requiredRemaining: 0,
      allRequiredDone: true,
      readyForReview: false,
    },
    refs: [],
    conversations: [],
    executions: [],
    taskKind: 'agent',
    ...overrides,
  }
}

describe('Wave 2: resolveTaskCta single primary CTA guardrail', () => {
  it('returns lifecycle CTA for pure agent tasks and flips Earned Primary on code-change reviews', () => {
    expect(resolveTaskCta(makeTask({ phase: 'todo', subPhase: 'draft' })).action).toBe('approve_draft')
    expect(resolveTaskCta(makeTask({ phase: 'todo', subPhase: 'ready' })).action).toBe('dispatch')
    expect(resolveTaskCta(makeTask({ phase: 'active', subPhase: 'running' })).action).toBe('open_session')
    expect(resolveTaskCta(makeTask({ phase: 'closed', subPhase: 'done' })).disabled).toBe(true)

    const codeReview = makeTask({
      phase: 'needs_you',
      subPhase: 'review',
      worktreePath: '/repo/wt/1',
      conversations: [{ taskId: 't-1', conversationId: 'c1', role: 'primary', linkedAt: 1 }],
    })
    const beforeInspect = resolveTaskCta(codeReview, { sessionViewed: false })
    expect(beforeInspect.action).toBe('verify_session')
    expect(beforeInspect.earnedVerifyPending).toBe(true)

    const afterInspect = resolveTaskCta(codeReview, { sessionViewed: true })
    expect(afterInspect.action).toBe('approve_review')
    expect(afterInspect.labelZh).toBe('验收通过')

    const afterReviewer = resolveTaskCta(codeReview, { reviewerPassed: true })
    expect(afterReviewer.action).toBe('approve_review')
  })

  it.each(['PASS', 'BLOCKING', 'CONCERNS', 'stale'] as const)('offers main acceptance only after checking %s and every branch', verdict => {
    const task = makeTask({
      taskKind: 'human', phase: 'needs_you', subPhase: 'review',
      researchBranches: [{ id: 'child', phase: 'closed', subPhase: 'done', title: 'Count totals', refs: [] }],
      conversations: [{ taskId: 't-1', conversationId: 'peer', role: 'reviewer', linkedAt: 2,
        review: { planRevision: 1, requestedModel: 'default', verdict: verdict === 'stale' ? 'PASS' : verdict, stale: verdict === 'stale' } }],
    })
    const inspect = verdict !== 'PASS'
    expect(resolveTaskCta(task).action).toBe(inspect ? 'verify_session' : 'complete_human')
    expect(resolveTaskCta({ ...task, subPhase: 'human_turn' }).action).toBe(inspect ? 'verify_session' : 'complete_human')
    expect(resolveTaskCta({ ...task, researchBranches: undefined }).action).toBe(inspect ? 'verify_session' : 'complete_human')
    expect(resolveTaskCta({ ...task, researchBranches: [] })).toMatchObject({ disabled: true, labelEn: 'Waiting for branches' })
    expect(resolveTaskCta({ ...task, schedule: { enabled: true, mode: 'cron', action: 'remind', cron: '0 8 * * *', runCount: 0 } })
      .action).toBe(inspect ? 'verify_session' : 'accept_round')
    task.researchBranches![0].subPhase = 'cancelled'
    expect(resolveTaskCta(task).disabled).toBe(true)
  })

  it('returns Mark Done for human tasks and switches baton CTAs for relay tasks', () => {
    const humanTask = makeTask({ taskKind: 'human', phase: 'todo', subPhase: 'ready' })
    const humanCta = resolveTaskCta(humanTask)
    expect(humanCta.action).toBe('complete_human')
    expect(humanCta.labelZh).toBe('标记为已完成')

    const relayHumanTurn = makeTask({
      taskKind: 'relay',
      phase: 'needs_you',
      subPhase: 'human_turn',
      subgoals: [
        { id: 'r1', taskId: 't-1', title: 'Baton 1 AI', detail: '', kind: 'custom', required: true, status: 'done', sortOrder: 0, dependencies: [], addedBy: 'user', createdAt: 1, assignee: 'agent' },
        { id: 'r2', taskId: 't-1', title: 'Baton 2 Me', detail: '', kind: 'custom', required: true, status: 'open', sortOrder: 1, dependencies: [], addedBy: 'user', createdAt: 2, assignee: 'human' },
      ],
    })
    expect(resolveTaskCta(relayHumanTurn).action).toBe('complete_human_baton')

    const relayNextAi = makeTask({
      taskKind: 'relay',
      phase: 'todo',
      subPhase: 'ready',
      subgoals: [
        { id: 'r1', taskId: 't-1', title: 'Baton 1 AI', detail: '', kind: 'custom', required: true, status: 'done', sortOrder: 0, dependencies: [], addedBy: 'user', createdAt: 1, assignee: 'agent' },
        { id: 'r2', taskId: 't-1', title: 'Baton 2 Me', detail: '', kind: 'custom', required: true, status: 'done', sortOrder: 1, dependencies: [], addedBy: 'user', createdAt: 2, assignee: 'human' },
        { id: 'r3', taskId: 't-1', title: 'Baton 3 AI', detail: '', kind: 'custom', required: true, status: 'open', sortOrder: 2, dependencies: [], addedBy: 'user', createdAt: 3, assignee: 'agent' },
      ],
    })
    expect(resolveTaskCta(relayNextAi).action).toBe('dispatch_next_baton')
  })
})

describe('Paired board themes and contrast guard', () => {
  it('pairs every light and dark option in both directions without changing existing defaults', () => {
    expect(THEME_PAIRS).toHaveLength(20)
    expect(new Set(ALL_PRESETS.map(p => p.id)).size).toBe(40)
    expect(new Set(THEME_PAIRS.map(pair => pair.name)).size).toBe(20)
    for (const [i, { light, dark }] of THEME_PAIRS.entries()) {
      expect(LIGHT_PRESETS[i]).toBe(light)
      expect(DARK_PRESETS[i]).toBe(dark)
      expect(light.polarity).toBe('light')
      expect(dark.polarity).toBe('dark')
      expect(flipThemeSelection(light.id, 'light')).toBe(dark.id)
      expect(flipThemeSelection(dark.id, 'dark')).toBe(light.id)
    }

    const defLight = LIGHT_PRESETS.find((p) => p.id === 'default-light')!
    expect(defLight.bg).toBe('#F9F9F7')
    expect(defLight.fg).toBe('#2D2D2B')
    expect(defLight.primary).toBe('#B45309')

    const defDark = DARK_PRESETS.find((p) => p.id === 'default-dark')!
    expect(defDark.bg).toBe('#262624')
    expect(defDark.fg).toBe('#EDEBE6')
    expect(defDark.primary).toBe('#E59846')

    const hostPal = resolveHostPalette({ explicitHostPolarity: 'dark' })
    const defDarkTokens = computeThemeTokens({
      selection: 'default-dark',
      contrast: 'default',
      hostPalette: hostPal,
    })
    expect(defDarkTokens.paletteSummary.s0).toBe('#262624')
    expect(defDarkTokens.paletteSummary.fg).toBe('#EDEBE6')
    expect(defDarkTokens.paletteSummary.primary).toBe('#E59846')
    expect(flipThemeSelection('default-dark', 'dark')).toBe('default-light')
    expect(flipThemeSelection('tokyo-night', 'dark')).toBe('tokyo-day')
    expect(flipThemeSelection('agy', 'dark', 'nord-light', 'tokyo-night')).toBe('nord-light')
    expect(flipThemeSelection('agy', 'light', 'nord-light', 'tokyo-night')).toBe('tokyo-night')
  })

  it('keeps Follow Host (agy) semantic hues strictly independent from host brown/amber --link and --accent', () => {
    const lightHost = resolveHostPalette({
      hostCssVars: {
        '--background': '#F9F9F7',
        '--card': '#FFFFFF',
        '--foreground': '#2D2D2B',
        '--primary': '#B45309',
        '--link': '#B45309',
        '--accent': '#B45309',
      },
    })
    expect(lightHost.polarity).toBe('light')
    expect(lightHost.primary).toBe('#B45309')
    expect(lightHost.active).toBe('#1D4ED8')
    expect(lightHost.human).toBe('#7E22CE')
    expect(lightHost.ok).toBe('#157F3C')

    const darkHost = resolveHostPalette({
      hostCssVars: {
        '--background': '#262624',
        '--card': '#31302D',
        '--foreground': '#EDEBE6',
        '--primary': '#E59846',
        '--link': '#E59846',
        '--accent': '#E59846',
      },
    })
    expect(darkHost.polarity).toBe('dark')
    expect(darkHost.primary).toBe('#E59846')
    expect(darkHost.active).toBe('#60A5FA')
    expect(darkHost.human).toBe('#C084FC')
    expect(darkHost.ok).toBe('#34D399')

    const darkTokens = computeThemeTokens({ selection: 'agy', contrast: 'default', hostPalette: darkHost })
    expect(darkTokens.cssVars['--active']).not.toBe(darkTokens.cssVars['--board-primary'])
    expect(darkTokens.cssVars['--human']).not.toBe(darkTokens.cssVars['--board-primary'])
  })

  it('guarantees >= 4.5:1 WCAG AA contrast across the host and all preset pairs in Default/Strong', () => {
    const selections: ThemeSelection[] = ['agy', ...ALL_PRESETS.map((p) => p.id)]
    const hostPal = resolveHostPalette({
      hostThemeSnapshot: { mode: 'dark', lightPreset: 'default-light', darkPreset: 'default-dark' },
    })

    for (const sel of selections) {
      for (const contrast of ['default', 'strong'] as const) {
        const res = computeThemeTokens({ selection: sel, contrast, hostPalette: hostPal })
        const s0 = hexToRgb(res.paletteSummary.s0)!
        const s1 = hexToRgb(res.paletteSummary.s1)!
        const s2 = hexToRgb(res.paletteSummary.s2)!
        const fg = hexToRgb(res.paletteSummary.fg)!
        const muted = hexToRgb(res.paletteSummary.fgMuted)!
        const subtle = hexToRgb(res.paletteSummary.fgSubtle)!
        const pri = hexToRgb(res.paletteSummary.primary)!
        const priFg = hexToRgb(res.paletteSummary.primaryFg)!
        const priInk = hexToRgb(res.paletteSummary.primaryInk)!
        const priSoft = hexToRgb(res.cssVars['--primary-soft'])!

        expect(contrastRatio(fg, s0)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(fg, s1)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(fg, s2)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(muted, s0)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(muted, s2)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(subtle, s2)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(priFg, pri)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(priInk, priSoft)).toBeGreaterThanOrEqual(4.5)

        for (const sem of ['ok', 'active', 'warn', 'human', 'danger']) {
          const semInk = hexToRgb(res.cssVars[`--${sem}-ink`])!
          const semBg = hexToRgb(res.cssVars[`--${sem}-bg`])!
          expect(contrastRatio(semInk, semBg)).toBeGreaterThanOrEqual(4.5)
          expect(contrastRatio(semInk, s2)).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })

  it('carries accent changes through board surfaces while respecting host and custom backgrounds', () => {
    const hostPalette = resolveHostPalette({ hostCssVars: { '--background': '#1B2025' } })
    const palette = (selection: ThemeSelection, dark?: { accent?: string; bg?: string }) =>
      computeThemeTokens({ selection, hostPalette, contrast: 'default', customSeeds: { dark } }).cssVars

    expect(palette('agy')['--board-canvas']).toBe('#1B2025')
    expect(palette('maple-dark', { bg: '#181B1C' })['--board-canvas']).toBe('#181B1C')
    const maple = palette('maple-dark')
    const orange = palette('maple-dark', { accent: '#D87757' })
    for (const key of ['--board-canvas', '--board-section', '--board-paper', '--board-hover']) {
      expect(maple[key]).not.toBe(orange[key])
      expect(maple[key]).not.toBe(palette('claude-dark')[key])
      expect(palette('xcode-light')[key]).not.toBe(palette('github-light')[key])
    }
    for (const role of ['warn', 'danger', 'ok', 'active', 'human']) {
      expect(orange['--l1-' + role]).toBe(maple['--l1-' + role])
    }
  })

  it('keeps Maple backgrounds neutral and separates cards from the canvas in both modes', () => {
    const hostPalette = resolveHostPalette({})
    for (const selection of ['maple-dark', 'maple-light'] as const) {
      for (const contrast of ['default', 'strong'] as const) {
        const { cssVars } = computeThemeTokens({ selection, hostPalette, contrast })
        const color = (key: string) => hexToRgb(cssVars['--' + key])!
        for (const key of ['s0', 's2', 'board-canvas', 'board-paper', 'board-section']) {
          const rgb = color(key)
          // Avoid cumulative green tints on large surfaces. Group headings can carry a little more color.
          const spread = Math.max(...rgb) - Math.min(...rgb)
          expect(spread, selection + ' ' + key).toBeLessThanOrEqual(key === 'board-section' ? 4 : 2)
        }
        const paper = color('board-paper')
        const separation = contrastRatio(paper, color('board-canvas'))
        expect(separation).toBeGreaterThan(selection === 'maple-dark' ? 1.12 : 1.04)
        expect(contrastRatio(color('fg'), paper)).toBeGreaterThan(8)
        for (const key of ['fg', 'fg-muted', 'fg-subtle']) {
          const [red, green, blue] = color(key)
          expect(green).toBeLessThanOrEqual(Math.max(red, blue))
        }
      }
    }
  })

  it('keeps secondary and status text legible on tinted surfaces and selected cards', () => {
    const hostPalette = resolveHostPalette({})
    const surfaces = ['--board-canvas', '--board-section', '--board-paper', '--board-hover', '--primary-soft']
    const inks = ['--fg', '--fg-muted', '--fg-subtle', '--primary-ink', '--ok-ink', '--warn-ink',
      '--danger-ink', '--active-ink', '--human-ink']
    for (const preset of ALL_PRESETS) {
      for (const contrast of ['default', 'strong'] as const) {
        const { cssVars } = computeThemeTokens({ selection: preset.id, hostPalette, contrast })
        for (const surface of surfaces) {
          const bg = hexToRgb(cssVars[surface])!
          for (const ink of inks) {
            const ratio = contrastRatio(hexToRgb(cssVars[ink])!, bg)
            expect(ratio, `${preset.id} ${contrast} ${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5)
          }
        }
      }
    }
  })

  it('produces stronger hairline tokens in Contrast: Strong mode and leaks zero var(--accent) in stylesheets', () => {
    const hostPal = resolveHostPalette({
      hostThemeSnapshot: { mode: 'dark', lightPreset: 'default-light', darkPreset: 'default-dark' },
    })
    const norm = computeThemeTokens({ selection: 'agy', contrast: 'default', hostPalette: hostPal })
    const strong = computeThemeTokens({ selection: 'agy', contrast: 'strong', hostPalette: hostPal })

    const pct = (val: string) => Number(val.match(/(\d+(?:\.\d+)?)%/)?.[1] ?? 0)
    expect(pct(strong.cssVars['--hairline'])).toBeGreaterThan(pct(norm.cssVars['--hairline']))
    expect(pct(strong.cssVars['--hairline-strong'])).toBeGreaterThan(pct(norm.cssVars['--hairline-strong']))
    expect(pct(strong.cssVars['--agy-border'])).toBeGreaterThan(pct(norm.cssVars['--agy-border']))
    expect(pct(strong.cssVars['--agy-border-strong'])).toBeGreaterThan(pct(norm.cssVars['--agy-border-strong']))

    const stylesCss = fs.readFileSync(path.join(process.cwd(), 'src/client/styles.css'), 'utf8')
    const viewsCss = fs.readFileSync(path.join(process.cwd(), 'src/client/views.css'), 'utf8')
    expect(stylesCss).not.toMatch(/var\(--accent\b/)
    expect(viewsCss).not.toMatch(/var\(--accent\b/)

    // Light --s1 uses airy 4.4%-5.0% tint, not heavy 7.5% gray
    const lightHost = resolveHostPalette({ explicitHostPolarity: 'light' })
    const lightTokens = computeThemeTokens({ selection: 'agy', contrast: 'default', hostPalette: lightHost })
    const [r, g, b] = hexToRgb(lightTokens.paletteSummary.s1)!
    expect(r).toBeGreaterThanOrEqual(235)
    expect(g).toBeGreaterThanOrEqual(235)
    expect(b).toBeGreaterThanOrEqual(235)

    // Topbar .icon-btn rests with transparent background and .ddl-rail uses continuous border-right
    const iconBtnMatch = stylesCss.match(/\.icon-btn\s*\{[^}]*\}/)
    expect(iconBtnMatch).not.toBeNull()
    expect(iconBtnMatch![0]).toMatch(/background:\s*transparent/)
    const ddlRailMatch = stylesCss.match(/\.ddl-rail\s*\{[^}]*\}/)
    expect(ddlRailMatch).not.toBeNull()
    expect(ddlRailMatch![0]).toMatch(/border-right:\s*1px\s+solid/)
    expect(stylesCss).not.toMatch(/\.focus-timeline-row:only-child\s+\.ddl-rail::before/)

    // Selected list row uses soft full-row highlight without inset 2.5px left corner-hook
    const listSelectedMatch = stylesCss.match(/\.list-row\.is-selected\s*\{[^}]*\}/)
    expect(listSelectedMatch).not.toBeNull()
    expect(listSelectedMatch![0]).not.toMatch(/inset\s+2\.5px\s+0\s+0/)

    // Quiet Pool strictly single-line (no flex-wrap: wrap) & snooze label has no pill box
    const poolMainMatch = viewsCss.match(/\.quiet-pool-row-main\s*\{[^}]*\}/)
    expect(poolMainMatch).not.toBeNull()
    expect(poolMainMatch![0]).not.toMatch(/flex-wrap:\s*wrap/)
    const narrowPoolMatch = viewsCss.match(/\.board-shell\.is-narrow\s+\.quiet-pool-row\s*\{[^}]*\}/)
    expect(narrowPoolMatch).not.toBeNull()
    expect(narrowPoolMatch![0]).not.toMatch(/flex-wrap:\s*wrap/)
    const snoozeMetaMatch = viewsCss.match(/\.quiet-pool-time\.is-snoozed\s*\{[^}]*\}/)
    expect(snoozeMetaMatch).not.toBeNull()
    expect(snoozeMetaMatch![0]).not.toMatch(/background:|border-radius:/)
  })
})
