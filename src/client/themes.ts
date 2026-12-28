/**
 * Antigravity Follow Host + paired light and dark board themes
 * + 3-Seed Customizer (`Background / Foreground / Accent`) + WCAG AA Guard
 * + 3-Layer Tonal Surface Derivation (`--s0` / `--s1` / `--s2`).
 *
 * Board-only themes are independent of the host's available preset list.
 */
import type { HostThemeSnapshot } from '../core/types.ts'
import type { ExtraFamily, ThemePresetId, ThemeSelection } from '../core/theme-selection.ts'
export type { ThemePresetId, ThemeSelection } from '../core/theme-selection.ts'

export type ThemePolarity = 'light' | 'dark'
export type ContrastMode = 'default' | 'strong'

export interface CustomThemeSeeds {
  bg?: string
  fg?: string
  accent?: string
}

export interface ThemePreset {
  id: ThemePresetId
  label: string
  shortLabel: string
  polarity: ThemePolarity
  pairedId: ThemePresetId
  bg: string
  card: string
  fg: string
  mutedFg: string
  subtleFg: string
  primary: string
  primaryFg: string
  ok: string
  active: string
  warn: string
  human: string
  danger: string
}

const originalLight: readonly ThemePreset[] = [
  {
    id: 'default-light',
    label: 'Default Light',
    shortLabel: 'Default Light',
    polarity: 'light',
    pairedId: 'default-dark',
    bg: '#F9F9F7',
    card: '#FFFFFF',
    fg: '#2D2D2B',
    mutedFg: '#66645E',
    subtleFg: '#6E6A63',
    primary: '#B45309',
    primaryFg: '#FFFFFF',
    ok: '#157F3C',
    active: '#1D4ED8',
    warn: '#C26A0A',
    human: '#7E22CE',
    danger: '#DC2626',
  },
  {
    id: 'legacy-light',
    label: 'Legacy Light',
    shortLabel: 'Legacy Light',
    polarity: 'light',
    pairedId: 'legacy-dark',
    bg: '#F6F7F9',
    card: '#FFFFFF',
    fg: '#202631',
    mutedFg: '#596575',
    subtleFg: '#647082',
    primary: '#315FC4',
    primaryFg: '#FFFFFF',
    ok: '#157F3C',
    active: '#315FC4',
    warn: '#B45309',
    human: '#6D28D9',
    danger: '#DC2626',
  },
  {
    id: 'catppuccin-latte',
    label: 'Catppuccin (Light)',
    shortLabel: 'Catppuccin',
    polarity: 'light',
    pairedId: 'catppuccin-mocha',
    bg: '#EFF1F5',
    card: '#FFFFFF',
    fg: '#4C4F69',
    mutedFg: '#65687E',
    subtleFg: '#6D7087',
    primary: '#8839EF',
    primaryFg: '#FFFFFF',
    ok: '#2E7D20',
    active: '#1E66F5',
    warn: '#B56B00',
    human: '#7C3AED',
    danger: '#D20F39',
  },
  {
    id: 'everforest-light',
    label: 'Everforest (Light)',
    shortLabel: 'Everforest',
    polarity: 'light',
    pairedId: 'everforest-dark',
    bg: '#FDF6E3',
    card: '#FFFDF5',
    fg: '#4F5B62',
    mutedFg: '#6A7770',
    subtleFg: '#6E7B74',
    primary: '#4E7D34',
    primaryFg: '#FFFFFF',
    ok: '#4B6B00',
    active: '#226991',
    warn: '#996B00',
    human: '#8C3F71',
    danger: '#C43230',
  },
  {
    id: 'gruvbox-light',
    label: 'Gruvbox Material (Light)',
    shortLabel: 'Gruvbox Material',
    polarity: 'light',
    pairedId: 'gruvbox-dark',
    bg: '#FBF1C7',
    card: '#FFF9E4',
    fg: '#50392C',
    mutedFg: '#7C6F64',
    subtleFg: '#7C6F64',
    primary: '#B4430E',
    primaryFg: '#FFFFFF',
    ok: '#56631F',
    active: '#38626B',
    warn: '#965D03',
    human: '#8F3F71',
    danger: '#B83939',
  },
  {
    id: 'one-light',
    label: 'One Light',
    shortLabel: 'One Light',
    polarity: 'light',
    pairedId: 'one-dark-pro',
    bg: '#F5F5F6',
    card: '#FFFFFF',
    fg: '#383A42',
    mutedFg: '#636672',
    subtleFg: '#6B6E7B',
    primary: '#2E66E3',
    primaryFg: '#FFFFFF',
    ok: '#2F7D31',
    active: '#2E66E3',
    warn: '#9E6800',
    human: '#862E9C',
    danger: '#D1382C',
  },
  {
    id: 'solarized-light',
    label: 'Solarized Light',
    shortLabel: 'Solarized Light',
    polarity: 'light',
    pairedId: 'solarized-dark',
    bg: '#FDF6E3',
    card: '#FFFDF6',
    fg: '#475B62',
    mutedFg: '#5F757D',
    subtleFg: '#647A82',
    primary: '#1E75B3',
    primaryFg: '#FFFFFF',
    ok: '#576800',
    active: '#1E75B3',
    warn: '#8C6800',
    human: '#6C56B5',
    danger: '#C42B28',
  },
]

const originalDark: readonly ThemePreset[] = [
  {
    id: 'default-dark',
    label: 'Default Dark',
    shortLabel: 'Default Dark',
    polarity: 'dark',
    pairedId: 'default-light',
    bg: '#262624',
    card: '#31302D',
    fg: '#EDEBE6',
    mutedFg: '#A39E95',
    subtleFg: '#7E7A72',
    primary: '#E59846',
    primaryFg: '#1A1917',
    ok: '#34D399',
    active: '#60A5FA',
    warn: '#FBBF24',
    human: '#C084FC',
    danger: '#F87171',
  },
  {
    id: 'legacy-dark',
    label: 'Legacy Dark',
    shortLabel: 'Legacy Dark',
    polarity: 'dark',
    pairedId: 'legacy-light',
    bg: '#18191B',
    card: '#222428',
    fg: '#E1E3E7',
    mutedFg: '#9EA4B0',
    subtleFg: '#8F96A3',
    primary: '#85A8FF',
    primaryFg: '#111622',
    ok: '#34D399',
    active: '#85A8FF',
    warn: '#FBBF24',
    human: '#C084FC',
    danger: '#F87171',
  },
  {
    id: 'catppuccin-mocha',
    label: 'Catppuccin (Dark)',
    shortLabel: 'Catppuccin',
    polarity: 'dark',
    pairedId: 'catppuccin-latte',
    bg: '#1E1E2E',
    card: '#28283D',
    fg: '#CDD6F4',
    mutedFg: '#9BA2C0',
    subtleFg: '#939AB8',
    primary: '#CBA6F7',
    primaryFg: '#181825',
    ok: '#A6E3A1',
    active: '#89B4FA',
    warn: '#F9E2AF',
    human: '#F5C2E7',
    danger: '#F38BA8',
  },
  {
    id: 'dracula',
    label: 'Dracula',
    shortLabel: 'Dracula',
    polarity: 'dark',
    pairedId: 'dracula-light',
    bg: '#282A36',
    card: '#323544',
    fg: '#F8F8F2',
    mutedFg: '#A5ACCF',
    subtleFg: '#9BA2C6',
    primary: '#BD93F9',
    primaryFg: '#1E1F29',
    ok: '#50FA7B',
    active: '#8BE9FD',
    warn: '#FFB86C',
    human: '#FF79C6',
    danger: '#FF6E6E',
  },
  {
    id: 'everforest-dark',
    label: 'Everforest (Dark)',
    shortLabel: 'Everforest',
    polarity: 'dark',
    pairedId: 'everforest-light',
    bg: '#2D353B',
    card: '#374147',
    fg: '#D3C6AA',
    mutedFg: '#A3B0A7',
    subtleFg: '#9AA89E',
    primary: '#A7C080',
    primaryFg: '#232A2E',
    ok: '#A7C080',
    active: '#7FBBB3',
    warn: '#DBBC7F',
    human: '#D699B6',
    danger: '#E67E80',
  },
  {
    id: 'gruvbox-dark',
    label: 'Gruvbox Material (Dark)',
    shortLabel: 'Gruvbox Material',
    polarity: 'dark',
    pairedId: 'gruvbox-light',
    bg: '#282828',
    card: '#32302F',
    fg: '#D4BE98',
    mutedFg: '#A89984',
    subtleFg: '#9F907B',
    primary: '#E78A4E',
    primaryFg: '#1D2021',
    ok: '#A9B665',
    active: '#7DAEA3',
    warn: '#E78A4E',
    human: '#D3869B',
    danger: '#EA6962',
  },
  {
    id: 'monokai',
    label: 'Monokai',
    shortLabel: 'Monokai',
    polarity: 'dark',
    pairedId: 'monokai-light',
    bg: '#272822',
    card: '#32332C',
    fg: '#F8F8F2',
    mutedFg: '#ACA996',
    subtleFg: '#A09D8B',
    primary: '#FFD866',
    primaryFg: '#22231D',
    ok: '#A6E22E',
    active: '#66D9EF',
    warn: '#FFD866',
    human: '#AE81FF',
    danger: '#FF6B9D',
  },
  {
    id: 'nord',
    label: 'Nord',
    shortLabel: 'Nord',
    polarity: 'dark',
    pairedId: 'nord-light',
    bg: '#2E3440',
    card: '#3B4252',
    fg: '#ECEFF4',
    mutedFg: '#A5B1C4',
    subtleFg: '#9FAAC0',
    primary: '#88C0D0',
    primaryFg: '#1E242E',
    ok: '#A3BE8C',
    active: '#88C0D0',
    warn: '#EBCB8B',
    human: '#D0A4C8',
    danger: '#F0969E',
  },
  {
    id: 'one-dark-pro',
    label: 'One Dark Pro',
    shortLabel: 'One Dark Pro',
    polarity: 'dark',
    pairedId: 'one-light',
    bg: '#282C34',
    card: '#313640',
    fg: '#D7DAE0',
    mutedFg: '#9EA6B4',
    subtleFg: '#959EAD',
    primary: '#61AFEF',
    primaryFg: '#181A1F',
    ok: '#98C379',
    active: '#61AFEF',
    warn: '#E5C07B',
    human: '#C678DD',
    danger: '#E8838B',
  },
  {
    id: 'tokyo-night',
    label: 'Tokyo Night',
    shortLabel: 'Tokyo Night',
    polarity: 'dark',
    pairedId: 'tokyo-day',
    bg: '#1A1B26',
    card: '#24283B',
    fg: '#C0CAF5',
    mutedFg: '#8B95C9',
    subtleFg: '#8B95C9',
    primary: '#7AA2F7',
    primaryFg: '#15161E',
    ok: '#9ECE6A',
    active: '#7DCFFF',
    warn: '#E0AF68',
    human: '#BB9AF7',
    danger: '#F7768E',
  },
  {
    id: 'solarized-dark',
    label: 'Solarized Dark',
    shortLabel: 'Solarized Dark',
    polarity: 'dark',
    pairedId: 'solarized-light',
    bg: '#002B36',
    card: '#073642',
    fg: '#D2DCDC',
    mutedFg: '#8CA0A4',
    subtleFg: '#8CA0A4',
    primary: '#2AA198',
    primaryFg: '#00212B',
    ok: '#98B327',
    active: '#58A6E8',
    warn: '#D1A019',
    human: '#A59CE6',
    danger: '#F06A67',
  },
  {
    id: 'vesper',
    label: 'Vesper',
    shortLabel: 'Vesper',
    polarity: 'dark',
    pairedId: 'vesper-light',
    bg: '#101010',
    card: '#1A1A1A',
    fg: '#F2F2F2',
    mutedFg: '#A0A0A0',
    subtleFg: '#949494',
    primary: '#FFC799',
    primaryFg: '#141210',
    ok: '#99FFE4',
    active: '#99FFE4',
    warn: '#FFC799',
    human: '#D4B8FF',
    danger: '#FF8A8A',
  },
]

type PaletteSeeds = readonly [background: string, text: string, muted: string, accent: string]

// New board-only variants reuse the semantic status colors and contrast checks for their polarity.
// The host's own identifiers and existing user selections stay untouched.
function seededPreset(
  id: ThemePresetId, pairedId: ThemePresetId, shortLabel: string, polarity: ThemePolarity,
  [bg, fg, mutedFg, primary]: PaletteSeeds,
): ThemePreset {
  const light = polarity === 'light'
  const defaults = light ? originalLight[0] : originalDark[0]
  return {
    ...defaults, id, pairedId, shortLabel, label: shortLabel + (light ? ' Light' : ' Dark'), polarity,
    bg, fg, mutedFg, primary, subtleFg: mutedFg,
    card: rgbToHex(mixRgb(hexToRgb(bg)!, [255, 255, 255], light ? 0.67 : 0.05)),
    primaryFg: ensureSolidCtaPair(hexToRgb(primary)!, defaults.primaryFg).fg,
  }
}

const lightVariants = [
  seededPreset('dracula-light', 'dracula', 'Dracula', 'light', ['#F8F6FF', '#302D43', '#665E7A', '#7842CA']),
  seededPreset('monokai-light', 'monokai', 'Monokai', 'light', ['#FAF9EF', '#38382F', '#67655D', '#96670E']),
  seededPreset('nord-light', 'nord', 'Nord', 'light', ['#ECEFF4', '#2E3440', '#4C566A', '#336684']),
  seededPreset('tokyo-day', 'tokyo-night', 'Tokyo Night', 'light', ['#E1E2E7', '#343B58', '#4C5373', '#3760BF']),
  seededPreset('vesper-light', 'vesper', 'Vesper', 'light', ['#FBF7F3', '#37302D', '#6A6058', '#B25A25']),
]

// Background, foreground, secondary text and accent based on the Modex palette families.
const extraFamilies: ReadonlyArray<readonly [ExtraFamily, string, PaletteSeeds, PaletteSeeds]> = [
  ['modern', 'Modern', ['#FFFFFF', '#3B3B3B', '#606060', '#005FB8'], ['#1F1F1F', '#CCCCCC', '#9D9D9D', '#0078D4']],
  ['github', 'GitHub', ['#FFFFFF', '#1F2328', '#59636E', '#1F883D'], ['#0D1117', '#F0F6FC', '#9198A1', '#238636']],
  ['ayu', 'Ayu', ['#FCFCFC', '#5C6166', '#686F76', '#FF9940'], ['#0B0E14', '#BFBDB6', '#929BAA', '#E6B450']],
  ['owl', 'Owl', ['#FBFBFB', '#403F53', '#626279', '#4876D6'], ['#011627', '#D6DEEB', '#9EB2C3', '#82AAFF']],
  ['rosepine', 'Rosé Pine', ['#FAF4ED', '#575279', '#797593', '#B4637A'], ['#191724', '#E0DEF4', '#908CAA', '#EBBCBA']],
  ['claude', 'Claude', ['#FAFAF8', '#2A2A28', '#5C5C56', '#C2613A'], ['#1F1F1E', '#C3C1BA', '#B7B5A6', '#D87757']],
  ['maple', 'Maple', ['#FBFBFC', '#394554', '#606B7A', '#426B35'], ['#202022', '#D1D8E2', '#A6AFBC', '#8DBE74']],
  ['spring', 'Spring', ['#FFFDF8', '#282C34', '#5D645F', '#2F845E'], ['#232222', '#C9C5BC', '#B3B1AB', '#91D462']],
  ['xcode', 'Xcode', ['#FFFFFF', '#000000', '#505055', '#128CFF'], ['#232222', '#DCDCDC', '#BBBBBB', '#128CFF']],
]

// A family can opt into distinct hover, selection and status colors. Keep the
// board's navigation accent separate from success, urgency and human attention.
type ThemeDetails = Pick<ThemePreset, 'ok' | 'active' | 'warn' | 'human' | 'danger'> & {
  canvasTint: number
  sectionTint: number
  paperTint: number
  hoverTint: number
  selectionTint: number
}
const detailsByPreset: Partial<Record<ThemePresetId, ThemeDetails>> = {
  'maple-light': {
    ok: '#087466', active: '#29639E', warn: '#995108', human: '#71529B', danger: '#B7383E',
    canvasTint: 0.025, sectionTint: 0.065, paperTint: 0.004, hoverTint: 0.04, selectionTint: 0.145,
  },
  'maple-dark': {
    ok: '#5BD2BD', active: '#89BDF7', warn: '#F0BC6C', human: '#C4A9F5', danger: '#FF8D8A',
    canvasTint: 0.012, sectionTint: 0.06, paperTint: 0.016, hoverTint: 0.055, selectionTint: 0.175,
  },
}

// Navigation, the time rail and selected cards are deliberately separate. In
// Spring dark the headings stay cool, while the rail uses Maple's quieter green.
const readingPalettes = {
  'maple-light': {
    title: '#263341', hover: '#F4F5F6', outline: '#C9D0D6', current: '#EAF2E6', picked: '#E0EDDB', edge: '#568345',
    lane: '#F3F5F5', tile: '#FFFFFF', line: '#DFE4E5', rule: '#E9EDEE',
  },
  'maple-dark': {
    title: '#E3E7EB', hover: '#313235', outline: '#505359', current: '#343E33', picked: '#3A4737', edge: '#86B571',
    lane: '#202123', tile: '#2D2E30', line: '#3C3E40', rule: '#303235',
  },
  'spring-light': {
    title: '#282C34', hover: '#F2F6ED', outline: '#C9D8CF', current: '#E8F4EB', picked: '#DEF2E8', edge: '#2F845E',
    lane: '#F3F2ED', tile: '#FFFEFB', line: '#E5E3DB', rule: '#E6E6DE',
    point: '#3EA174', rail: '#3EA174', ink: '#06621E', buttonText: '#FFFFFF', soft: '#E8F4EB',
  },
  'spring-dark': {
    title: '#E7E4DB', hover: '#2D2E2A', outline: '#52584F', current: '#343E33', picked: '#3A4737', edge: '#86B571',
    lane: '#1E1D1D', tile: '#2C2C2B', line: '#403F3C', rule: '#363535',
    point: '#5EA67C', rail: '#91C079', ink: '#91D462', buttonText: '#20241C', soft: '#27392E',
  },
} as const

const lights = [...originalLight, ...lightVariants]
export const THEME_PAIRS = [
  ...originalDark.map(dark => {
    const light = lights.find(p => p.id === dark.pairedId)!
    const name = dark.shortLabel.replace(/ Dark( Pro)?$/, '')
    return { name, light, dark }
  }),
  ...extraFamilies.map(([key, name, light, dark]) => ({
    name,
    light: seededPreset(`${key}-light`, `${key}-dark`, name, 'light', light),
    dark: seededPreset(`${key}-dark`, `${key}-light`, name, 'dark', dark),
  })),
] as const
export const LIGHT_PRESETS: readonly ThemePreset[] = THEME_PAIRS.map(pair => pair.light)
export const DARK_PRESETS: readonly ThemePreset[] = THEME_PAIRS.map(pair => pair.dark)

export const ALL_PRESETS: readonly ThemePreset[] = [...LIGHT_PRESETS, ...DARK_PRESETS]
export const PRESET_BY_ID: ReadonlyMap<ThemePresetId, ThemePreset> = new Map(ALL_PRESETS.map((p) => [p.id, p]))

export type RgbTuple = [number, number, number]

export function hexToRgb(hex: string | null | undefined): RgbTuple | null {
  const m = String(hex ?? '').trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!m) return null
  const s = m[1]
  return s.length === 3
    ? [parseInt(s[0] + s[0], 16), parseInt(s[1] + s[1], 16), parseInt(s[2] + s[2], 16)]
    : [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)]
}

export function parseColorRgb(raw: string | null | undefined): RgbTuple | null {
  const s = String(raw ?? '').trim()
  if (!s || s === 'transparent' || s === 'initial' || s === 'inherit' || s === 'unset') return null
  const h = hexToRgb(s)
  if (h) return h
  const m = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)$/i)
  if (m) {
    const alpha = m[4] !== undefined ? parseFloat(m[4]) : 1
    if (alpha <= 0.05) return null
    return [Math.round(+m[1]), Math.round(+m[2]), Math.round(+m[3])]
  }
  return null
}

export function rgbToHex(rgb: RgbTuple): string {
  return (
    '#' +
    rgb
      .map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  )
}

export function mixRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

export function relativeLuminance(rgb: RgbTuple): number {
  const ch = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * ch(rgb[0]) + 0.7152 * ch(rgb[1]) + 0.0722 * ch(rgb[2])
}

export function contrastRatio(a: RgbTuple, b: RgbTuple): number {
  const l1 = relativeLuminance(a)
  const l2 = relativeLuminance(b)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

export function ensureContrastInk(
  inkRgb: RgbTuple,
  bgList: readonly RgbTuple[],
  polarity: ThemePolarity,
  minCr: number,
): string {
  const check = (c: RgbTuple) => Math.min(...bgList.map((bg) => contrastRatio(c, bg)))
  if (check(inkRgb) >= minCr) return rgbToHex(inkRgb)
  const pole: RgbTuple = polarity === 'dark' ? [255, 255, 255] : [16, 16, 15]
  let lo = 0
  let hi = 1
  for (let i = 0; i < 15; i += 1) {
    const mid = (lo + hi) / 2
    if (check(mixRgb(inkRgb, pole, mid)) >= minCr) hi = mid
    else lo = mid
  }
  return rgbToHex(mixRgb(inkRgb, pole, Math.min(1, hi + 0.025)))
}

export function ensureSolidCtaPair(
  priRgb: RgbTuple,
  prefFgHex?: string,
): { bg: string; fg: string } {
  const darkFg: RgbTuple = [22, 20, 18]
  const lightFg: RgbTuple = [255, 255, 255]
  const prefRgb = hexToRgb(prefFgHex)
  if (prefRgb && contrastRatio(priRgb, prefRgb) >= 4.75) {
    return { bg: rgbToHex(priRgb), fg: rgbToHex(prefRgb) }
  }
  const crDark = contrastRatio(priRgb, darkFg)
  const crLight = contrastRatio(priRgb, lightFg)
  if (Math.max(crDark, crLight) >= 4.75) {
    return { bg: rgbToHex(priRgb), fg: crDark >= crLight ? rgbToHex(darkFg) : '#FFFFFF' }
  }
  const useLightFg = crLight >= crDark
  const bgPole: RgbTuple = useLightFg ? [12, 12, 12] : [255, 255, 255]
  const fgRgb = useLightFg ? lightFg : darkFg
  let lo = 0
  let hi = 1
  for (let i = 0; i < 15; i += 1) {
    const mid = (lo + hi) / 2
    if (contrastRatio(mixRgb(priRgb, bgPole, mid), fgRgb) >= 4.8) hi = mid
    else lo = mid
  }
  return { bg: rgbToHex(mixRgb(priRgb, bgPole, hi)), fg: rgbToHex(fgRgb) }
}

export interface ResolvedPaletteSource {
  id: ThemePresetId | 'agy-live'
  label: string
  polarity: ThemePolarity
  bg: string
  card: string
  fg: string
  mutedFg: string
  subtleFg: string
  primary: string
  primaryFg: string
  ok: string
  active: string
  warn: string
  human: string
  danger: string
}

export function resolveHostPalette(options: {
  hostThemeSnapshot?: HostThemeSnapshot | null
  hostCssVars?: Record<string, string>
  mediaPolarity?: ThemePolarity
  explicitHostPolarity?: 'dark' | 'light' | null
}): ResolvedPaletteSource {
  const vars = options.hostCssVars ?? {}
  const snap = options.hostThemeSnapshot
  const rawBg = vars['--background']
  const hostBgRgb = parseColorRgb(rawBg)

  let pol: ThemePolarity
  if (hostBgRgb) {
    pol = relativeLuminance(hostBgRgb) >= 0.36 ? 'light' : 'dark'
  } else if (options.explicitHostPolarity === 'light' || options.explicitHostPolarity === 'dark') {
    pol = options.explicitHostPolarity
  } else if (snap?.mode === 'light' || snap?.mode === 'dark') {
    pol = snap.mode
  } else {
    pol = options.mediaPolarity ?? 'dark'
  }

  const presetId =
    pol === 'light'
      ? ((snap?.lightPreset as ThemePresetId | undefined) ?? 'default-light')
      : ((snap?.darkPreset as ThemePresetId | undefined) ?? 'default-dark')
  const presetFallback = PRESET_BY_ID.get(presetId) ?? (pol === 'light' ? LIGHT_PRESETS[0] : DARK_PRESETS[0])
  const snapCustom = pol === 'light' ? snap?.lightCustom : snap?.darkCustom

  const pickHex = (varName: string, customHex: string | undefined, fbHex: string): string => {
    const fromCss = parseColorRgb(vars[varName])
    if (fromCss) return rgbToHex(fromCss)
    const fromCustom = parseColorRgb(customHex)
    if (fromCustom) return rgbToHex(fromCustom)
    return fbHex
  }

  const bg = hostBgRgb
    ? rgbToHex(hostBgRgb)
    : parseColorRgb(snapCustom?.bg)
      ? rgbToHex(parseColorRgb(snapCustom?.bg)!)
      : presetFallback.bg
  const fg = pickHex('--foreground', snapCustom?.fg, presetFallback.fg)
  const primary = pickHex('--primary', snapCustom?.accent, presetFallback.primary)

  let card = presetFallback.card
  const cssCard = parseColorRgb(vars['--card'])
  if (cssCard) {
    card = rgbToHex(cssCard)
  } else if (snapCustom?.card && parseColorRgb(snapCustom.card)) {
    card = rgbToHex(parseColorRgb(snapCustom.card)!)
  } else if (bg.toUpperCase() !== presetFallback.bg.toUpperCase()) {
    card = rgbToHex(mixRgb(hexToRgb(bg)!, [255, 255, 255], pol === 'dark' ? 0.055 : 0.78))
  }

  return {
    id: 'agy-live',
    label: presetFallback.shortLabel,
    polarity: pol,
    bg,
    card,
    fg,
    mutedFg: pickHex('--muted-foreground', undefined, presetFallback.mutedFg),
    subtleFg: pickHex('--placeholder', undefined, presetFallback.subtleFg),
    primary,
    primaryFg: pickHex('--primary-foreground', undefined, presetFallback.primaryFg),
    // Keep semantic status hues strictly independent from host --link / --accent
    ok: presetFallback.ok,
    active: presetFallback.active,
    warn: presetFallback.warn,
    human: presetFallback.human,
    danger: presetFallback.danger,
  }
}

export interface ComputedThemeTokens {
  polarity: ThemePolarity
  contrast: ContrastMode
  selection: ThemeSelection
  seedBg: string
  seedFg: string
  seedAccent: string
  cssVars: Record<string, string>
  paletteSummary: {
    s0: string
    s1: string
    s2: string
    fg: string
    fgMuted: string
    fgSubtle: string
    primary: string
    primaryFg: string
    primarySoft: string
    primaryInk: string
  }
}

export function computeThemeTokens(options: {
  selection: ThemeSelection
  contrast: ContrastMode
  customSeeds?: Partial<Record<ThemePolarity, CustomThemeSeeds | null>>
  hostPalette: ResolvedPaletteSource
}): ComputedThemeTokens {
  const { selection, contrast, customSeeds, hostPalette } = options
  const details = selection === 'agy' ? undefined : detailsByPreset[selection]
  const baseSrc: ResolvedPaletteSource =
    selection === 'agy'
      ? hostPalette
      : (() => {
          const preset = PRESET_BY_ID.get(selection) ?? DARK_PRESETS[0]
          return {
            id: preset.id,
            label: preset.shortLabel,
            polarity: preset.polarity,
            bg: preset.bg,
            card: preset.card,
            fg: preset.fg,
            mutedFg: preset.mutedFg,
            subtleFg: preset.subtleFg,
            primary: preset.primary,
            primaryFg: preset.primaryFg,
            ok: preset.ok,
            active: preset.active,
            warn: preset.warn,
            human: preset.human,
            danger: preset.danger,
          }
        })()

  const polCustom = customSeeds?.[baseSrc.polarity]
  const effBg = polCustom?.bg && hexToRgb(polCustom.bg) ? polCustom.bg.toUpperCase() : baseSrc.bg
  const effFg = polCustom?.fg && hexToRgb(polCustom.fg) ? polCustom.fg.toUpperCase() : baseSrc.fg
  const effPrimary = polCustom?.accent && hexToRgb(polCustom.accent) ? polCustom.accent.toUpperCase() : baseSrc.primary
  const effCard =
    polCustom?.bg && hexToRgb(polCustom.bg) && effBg !== baseSrc.bg.toUpperCase()
      ? rgbToHex(mixRgb(hexToRgb(effBg)!, [255, 255, 255], baseSrc.polarity === 'dark' ? 0.055 : 0.78))
      : baseSrc.card
  const effMuted =
    polCustom?.bg || polCustom?.fg
      ? rgbToHex(mixRgb(hexToRgb(effFg)!, hexToRgb(effBg)!, 0.36))
      : baseSrc.mutedFg

  // Custom seeds and stronger contrast always go through the generated palette.
  const reading = contrast === 'default' && selection !== 'agy' && selection in readingPalettes &&
    effBg === baseSrc.bg && effFg === baseSrc.fg && effPrimary === baseSrc.primary
    ? readingPalettes[selection as keyof typeof readingPalettes] : undefined
  const spring = reading && 'point' in reading ? reading : undefined
  const isDark = baseSrc.polarity === 'dark'
  const minCr = contrast === 'strong' ? 5.4 : 4.65

  const bgRgb = hexToRgb(effBg) ?? [38, 38, 36]
  const fgRawRgb = hexToRgb(effFg) ?? [237, 235, 230]
  const s1Rgb = isDark ? mixRgb(bgRgb, [0, 0, 0], 0.24) : mixRgb(bgRgb, fgRawRgb, 0.046)
  const s1HoverRgb = isDark ? mixRgb(bgRgb, [255, 255, 255], 0.12) : mixRgb(bgRgb, fgRawRgb, 0.088)
  const s2Rgb = spring ? bgRgb : hexToRgb(effCard) ?? bgRgb
  const s2HoverRgb = isDark ? mixRgb(s2Rgb, [255, 255, 255], 0.08) : mixRgb(s2Rgb, fgRawRgb, 0.04)
  const railRgb = isDark ? mixRgb(bgRgb, [0, 0, 0], 0.28) : mixRgb(bgRgb, fgRawRgb, 0.05)

  // Maple uses a neutral canvas and reserves stronger color for interaction.
  // Start from its background so reducing the tint does not darken the whole board.
  const priBaseRgb = hexToRgb(effPrimary) ?? [229, 152, 70]
  const surfaceBase = isDark && !details ? s1Rgb : bgRgb
  const canvas = spring || selection === 'agy' || hexToRgb(polCustom?.bg)
    ? bgRgb
    : mixRgb(surfaceBase, priBaseRgb, details?.canvasTint ?? (isDark ? 0.075 : 0.055))
  const section = spring ? hexToRgb(isDark ? '#2A2C29' : '#F3F6F4')! : mixRgb(surfaceBase, priBaseRgb, details?.sectionTint ?? (isDark ? 0.15 : 0.105))
  const paper = spring ? bgRgb : mixRgb(s2Rgb, priBaseRgb, details?.paperTint ?? (isDark ? 0.04 : 0.012))
  const hover = spring ? hexToRgb(spring.hover)! : mixRgb(s2Rgb, priBaseRgb, details?.hoverTint ?? (isDark ? 0.11 : 0.065))
  const selected = spring ? hexToRgb(spring.picked)! : details ? mixRgb(s2Rgb, priBaseRgb, details.selectionTint) : undefined
  const priSoftRgb = spring ? hexToRgb(spring.soft)! : mixRgb(s2Rgb, priBaseRgb, isDark ? 0.18 : 0.12)
  // Selected cards can contain secondary text and every status.
  const themedSurfaces = [canvas, section, paper, hover, priSoftRgb]
  if (selected) themedSurfaces.push(selected)
  const allSurfaces = [bgRgb, s1Rgb, s1HoverRgb, s2Rgb, s2HoverRgb, railRgb, ...themedSurfaces]

  // The approved paper palette is contrast-tested down to its checked surface.
  const fgHex = spring ? baseSrc.fg : ensureContrastInk(fgRawRgb, allSurfaces, baseSrc.polarity, Math.max(5.8, minCr))
  const mutedHex = spring ? baseSrc.mutedFg : ensureContrastInk(hexToRgb(effMuted) ?? fgRawRgb, allSurfaces, baseSrc.polarity, minCr)
  const subtleHex = spring ? mutedHex : ensureContrastInk(hexToRgb(baseSrc.subtleFg) ?? fgRawRgb, allSurfaces, baseSrc.polarity, minCr)
  const cta = spring ? { bg: effPrimary, fg: spring.buttonText } : ensureSolidCtaPair(priBaseRgb, baseSrc.primaryFg)
  const inkSurfaces = [s2Rgb, s1Rgb, bgRgb, ...themedSurfaces]
  const priInkHex = ensureContrastInk(spring ? hexToRgb(spring.ink)! : priBaseRgb, inkSurfaces, baseSrc.polarity, minCr)

  const s0Hex = rgbToHex(bgRgb)
  const s1Hex = rgbToHex(s1Rgb)
  const s1HoverHex = rgbToHex(s1HoverRgb)
  const s2Hex = rgbToHex(s2Rgb)
  const s2HoverHex = rgbToHex(s2HoverRgb)
  const railHex = rgbToHex(railRgb)
  const priSoftHex = rgbToHex(priSoftRgb)

  const isStrong = contrast === 'strong'
  const hairlinePct = isStrong ? (isDark ? 24 : 22) : isDark ? 10 : 9
  const hairlineStrongPct = isStrong ? (isDark ? 40 : 38) : isDark ? 18 : 17
  const agyBorderPct = isStrong ? (isDark ? 24 : 22) : isDark ? 11 : 10
  const agyBorderStrongPct = isStrong ? (isDark ? 40 : 38) : isDark ? 20 : 18

  const cssVars: Record<string, string> = {
    '--l1-bg': s0Hex,
    '--l1-card': s2Hex,
    '--l1-fg': fgHex,
    '--l1-muted': mutedHex,
    '--l1-subtle': subtleHex,
    '--l1-primary': cta.bg,
    '--l1-primary-fg': cta.fg,

    '--s0': s0Hex,
    '--s1': s1Hex,
    '--s1-hover': s1HoverHex,
    '--s2': s2Hex,
    '--s2-hover': s2HoverHex,
    '--shell-rail': railHex,

    '--fg': fgHex,
    '--fg-muted': mutedHex,
    '--fg-subtle': subtleHex,
    '--section-edge': 'color-mix(in srgb, var(--primary-ink) 16%, var(--hairline))',
    '--board-canvas': rgbToHex(canvas),
    '--board-section': rgbToHex(section),
    '--board-paper': rgbToHex(paper),
    '--board-hover': rgbToHex(hover),
    '--board-selected': selected ? rgbToHex(selected) : 'color-mix(in srgb, var(--board-primary) 10%, var(--board-paper))',
    '--board-selected-edge': selected ? 'inset 3px 0 0 ' + priInkHex : 'none',
    // Always emit all of these so changing presets never retains a previous rail.
    '--task-title': reading?.title ?? fgHex,
    '--task-point': spring?.point ?? priInkHex,
    '--task-rail': spring?.rail ?? priInkHex,
    '--task-checked': selection === 'spring-dark' && spring ? '#8DBE74' : cta.bg,
    '--task-hover': reading?.hover ?? rgbToHex(hover),
    '--task-hover-line': reading?.outline ?? 'var(--hairline-strong)',
    '--task-current': reading?.current ?? priSoftHex,
    '--task-picked': reading?.picked ?? 'var(--board-selected)',
    '--task-edge': reading?.edge ?? priInkHex,
    '--task-lane': reading?.lane ?? 'var(--board-section)',
    '--task-tile': reading?.tile ?? 'var(--board-paper)',
    '--task-line': reading?.line ?? 'var(--hairline-strong)',
    '--task-rule': reading?.rule ?? 'var(--hairline)',
    '--board-primary': cta.bg,
    '--board-primary-fg': cta.fg,
    '--primary-soft': priSoftHex,
    '--primary-ink': priInkHex,
    '--hairline': `color-mix(in srgb, ${fgHex} ${hairlinePct}%, transparent)`,
    '--hairline-strong': `color-mix(in srgb, ${fgHex} ${hairlineStrongPct}%, transparent)`,
    '--glass-bar': `color-mix(in srgb, ${s0Hex} 86%, transparent)`,
    '--glass-dock': `color-mix(in srgb, ${s2Hex} 88%, transparent)`,

    // Legacy `--agy-*` aliases for full backward compatibility across modals & existing components
    '--agy-surface-0': s0Hex,
    '--agy-surface-1': s1Hex,
    '--agy-surface-2': s2Hex,
    '--agy-bg': s0Hex,
    '--agy-card': s2Hex,
    '--agy-card-hover': s2HoverHex,
    '--agy-card-elevated': s2Hex,
    '--agy-chrome-bg': railHex,
    '--agy-recessed-bg': s1Hex,
    '--agy-muted': s1Hex,
    '--agy-code-bg': s1Hex,
    '--agy-code-fg': fgHex,
    '--agy-border': `color-mix(in srgb, ${fgHex} ${agyBorderPct}%, transparent)`,
    '--agy-border-strong': `color-mix(in srgb, ${fgHex} ${agyBorderStrongPct}%, transparent)`,
    '--agy-fg': fgHex,
    '--agy-fg-strong': fgHex,
    '--agy-fg-muted': mutedHex,
    '--agy-muted-fg': mutedHex,
    '--agy-fg-subtle': subtleHex,
    '--agy-primary': cta.bg,
    '--agy-primary-fg': cta.fg,
    '--agy-primary-text': priInkHex,
    '--agy-primary-ink': priInkHex,
  }

  const roles = (selection === 'spring-dark' || selection === 'spring-light'
    ? detailsByPreset[isDark ? 'maple-dark' : 'maple-light'] : details) ?? baseSrc
  const semSpecs: Array<[string, string]> = [
    ['ok', roles.ok],
    ['active', roles.active],
    ['warn', roles.warn],
    ['human', roles.human || effPrimary],
    ['danger', roles.danger],
  ]
  for (const [prefix, baseHex] of semSpecs) {
    const baseRgb = hexToRgb(baseHex) ?? priBaseRgb
    const pillBgRgb = mixRgb(s2Rgb, baseRgb, isDark ? 0.18 : 0.12)
    const washBgRgb = mixRgb(s2Rgb, baseRgb, isDark ? 0.08 : 0.06)
    const pillInk = ensureContrastInk(baseRgb, [pillBgRgb, washBgRgb, ...inkSurfaces], baseSrc.polarity, minCr)
    const pillBgHex = rgbToHex(pillBgRgb)
    const washBgHex = rgbToHex(washBgRgb)
    cssVars[`--l1-${prefix}`] = baseHex
    cssVars[`--${prefix}`] = pillInk
    cssVars[`--${prefix}-bg`] = pillBgHex
    cssVars[`--${prefix}-wash`] = washBgHex
    cssVars[`--${prefix}-ink`] = pillInk
    cssVars[`--agy-${prefix}`] = pillInk
    cssVars[`--agy-${prefix}-fg`] = pillInk
    cssVars[`--agy-${prefix}-bg`] = pillBgHex
  }

  return {
    polarity: baseSrc.polarity,
    contrast,
    selection,
    seedBg: s0Hex,
    seedFg: fgHex,
    seedAccent: effPrimary,
    cssVars,
    paletteSummary: {
      s0: s0Hex,
      s1: s1Hex,
      s2: s2Hex,
      fg: fgHex,
      fgMuted: mutedHex,
      fgSubtle: subtleHex,
      primary: cta.bg,
      primaryFg: cta.fg,
      primarySoft: priSoftHex,
      primaryInk: priInkHex,
    },
  }
}

export function flipThemeSelection(
  currentSelection: ThemeSelection,
  currentPolarity: ThemePolarity,
  lastLight: ThemePresetId = 'default-light',
  lastDark: ThemePresetId = 'default-dark',
): ThemePresetId {
  if (currentSelection !== 'agy') {
    const cur = PRESET_BY_ID.get(currentSelection)
    if (cur?.pairedId) return cur.pairedId
  }
  return currentPolarity === 'dark' ? lastLight : lastDark
}
