/**
 * Runtime path resolution for agy-board.
 * Supports explicit overrides (for tests & embedded deployments) and Antigravity plugin env vars.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { HostCustomColors, HostThemeSnapshot } from '../core/index.ts'

export interface HostPaths {
  dbPath: string
  boardDir: string
  geminiConfigDir: string
  antigravityDataDir: string
  brainDir: string
  daemonDir: string
  projectsDir: string
  conversationSummariesDb: string
  summariesDbPath: string
  devToolsActivePortFile: string
  pluginDataDir?: string
}

export interface HostPathOverrides {
  dbPath?: string
  geminiConfigDir?: string
  antigravityDataDir?: string
  devToolsActivePortFile?: string
}

function deriveAppDataDirFromEnv(envVar: string | undefined, expectedAncestor: string): string | undefined {
  if (!envVar || envVar.includes('${')) return undefined
  let cur = resolve(envVar)
  for (let i = 0; i < 6; i += 1) {
    const parent = dirname(cur)
    if (basename(cur) === expectedAncestor) {
      return parent
    }
    if (parent === cur) break
    cur = parent
  }
  return undefined
}

export function resolveDevToolsPortFileCandidates(home = homedir()): string[] {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(home, 'AppData', 'Roaming')
    return [
      join(appData, 'Antigravity', 'DevToolsActivePort'),
      join(appData, 'antigravity', 'DevToolsActivePort'),
      join(appData, 'Antigravity IDE', 'DevToolsActivePort'),
    ]
  }
  if (process.platform === 'darwin') {
    const appSupport = join(home, 'Library', 'Application Support')
    return [
      join(appSupport, 'Antigravity', 'DevToolsActivePort'),
      join(appSupport, 'antigravity', 'DevToolsActivePort'),
      join(appSupport, 'Antigravity IDE', 'DevToolsActivePort'),
    ]
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME || join(home, '.config')
  return [
    join(xdgConfig, 'antigravity', 'DevToolsActivePort'),
    join(xdgConfig, 'Antigravity', 'DevToolsActivePort'),
    join(xdgConfig, 'Antigravity IDE', 'DevToolsActivePort'),
  ]
}

export function resolveHostPaths(overrides: HostPathOverrides = {}): HostPaths {
  const home = homedir()
  const geminiConfigDir = resolve(
    overrides.geminiConfigDir ??
      process.env.AGY_BOARD_GEMINI_CONFIG_DIR ??
      process.env.ANTIGRAVITY_CONFIG_DIR ??
      join(home, '.gemini', 'config'),
  )

  const rawPluginData = [process.env.PLUGIN_DATA, process.env.AGY_BOARD_PLUGIN_DATA].find(
    (v) => typeof v === 'string' && v.trim() !== '' && !v.includes('${'),
  )

  let antigravityDataDir = overrides.antigravityDataDir ?? process.env.AGY_BOARD_ANTIGRAVITY_DATA_DIR
  if (!antigravityDataDir) {
    antigravityDataDir = deriveAppDataDirFromEnv(process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR, 'sidecar_data')
  }
  if (!antigravityDataDir && rawPluginData) {
    const candidate = deriveAppDataDirFromEnv(rawPluginData, 'plugin_data')
    if (candidate && (existsSync(join(candidate, 'brain')) || existsSync(join(candidate, 'conversation_summaries.db')))) {
      antigravityDataDir = candidate
    }
  }
  if (!antigravityDataDir) {
    const defaultCandidates = ['antigravity', 'antigravity-ide', 'antigravity-cli'].map((p) =>
      join(home, '.gemini', p),
    )
    antigravityDataDir =
      defaultCandidates.find(
        (c) => existsSync(join(c, 'conversation_summaries.db')) || existsSync(join(c, 'brain')),
      ) ?? defaultCandidates[0]
  }
  antigravityDataDir = resolve(antigravityDataDir)

  const explicitDataDir = process.env.AGY_BOARD_DATA_DIR
  const dbPath = resolve(
    overrides.dbPath ??
      process.env.AGY_BOARD_DB_PATH ??
      (explicitDataDir ? join(explicitDataDir, 'board.db') : join(antigravityDataDir, 'agy-board', 'board.db')),
  )

  const devToolsCandidates = resolveDevToolsPortFileCandidates(home)
  const detectedPortFile = devToolsCandidates.find((p) => existsSync(p)) ?? devToolsCandidates[0]
  const devToolsActivePortFile = resolve(
    overrides.devToolsActivePortFile ?? process.env.AGY_BOARD_DEVTOOLS_PORT_FILE ?? detectedPortFile,
  )

  const summariesDbPath = join(antigravityDataDir, 'conversation_summaries.db')

  return {
    dbPath,
    boardDir: dirname(dbPath),
    geminiConfigDir,
    antigravityDataDir,
    brainDir: join(antigravityDataDir, 'brain'),
    daemonDir: join(antigravityDataDir, 'daemon'),
    projectsDir: join(geminiConfigDir, 'projects'),
    conversationSummariesDb: summariesDbPath,
    summariesDbPath,
    devToolsActivePortFile,
    ...(rawPluginData ? { pluginDataDir: resolve(rawPluginData) } : {}),
  }
}

interface PresetSeedSignature {
  id: string
  polarity: 'light' | 'dark'
  bg: string
  fg: string
  accent: string
  aliases: string[]
}

const HOST_PRESET_SIGNATURES: readonly PresetSeedSignature[] = [
  // 7 Light Presets
  { id: 'default-light', polarity: 'light', bg: '#F9F9F7', fg: '#2D2D2B', accent: '#B45309', aliases: ['default light', 'default-light', 'default'] },
  { id: 'legacy-light', polarity: 'light', bg: '#F6F7F9', fg: '#202631', accent: '#315FC4', aliases: ['legacy light', 'legacy-light'] },
  { id: 'catppuccin-latte', polarity: 'light', bg: '#EFF1F5', fg: '#4C4F69', accent: '#8839EF', aliases: ['catppuccin', 'catppuccin latte', 'catppuccin-latte'] },
  { id: 'everforest-light', polarity: 'light', bg: '#FDF6E3', fg: '#4F5B62', accent: '#4E7D34', aliases: ['everforest', 'everforest light', 'everforest-light'] },
  { id: 'gruvbox-light', polarity: 'light', bg: '#FBF1C7', fg: '#50392C', accent: '#B4430E', aliases: ['gruvbox material', 'gruvbox material light', 'gruvbox light', 'gruvbox-light', 'gruvbox'] },
  { id: 'one-light', polarity: 'light', bg: '#F5F5F6', fg: '#383A42', accent: '#2E66E3', aliases: ['one light', 'one-light'] },
  { id: 'solarized-light', polarity: 'light', bg: '#FDF6E3', fg: '#475B62', accent: '#1E75B3', aliases: ['solarized light', 'solarized-light', 'solarized'] },
  // 12 Dark Presets
  { id: 'default-dark', polarity: 'dark', bg: '#262624', fg: '#C9C5BC', accent: '#E59846', aliases: ['default dark', 'default-dark', 'default'] },
  { id: 'legacy-dark', polarity: 'dark', bg: '#18191B', fg: '#E1E3E7', accent: '#85A8FF', aliases: ['legacy dark', 'legacy-dark'] },
  { id: 'catppuccin-mocha', polarity: 'dark', bg: '#1E1E2E', fg: '#CDD6F4', accent: '#CBA6F7', aliases: ['catppuccin', 'catppuccin mocha', 'catppuccin-mocha'] },
  { id: 'dracula', polarity: 'dark', bg: '#282A36', fg: '#F8F8F2', accent: '#BD93F9', aliases: ['dracula'] },
  { id: 'everforest-dark', polarity: 'dark', bg: '#2D353B', fg: '#D3C6AA', accent: '#A7C080', aliases: ['everforest', 'everforest dark', 'everforest-dark'] },
  { id: 'gruvbox-dark', polarity: 'dark', bg: '#282828', fg: '#D4BE98', accent: '#E78A4E', aliases: ['gruvbox material', 'gruvbox material dark', 'gruvbox dark', 'gruvbox-dark', 'gruvbox'] },
  { id: 'monokai', polarity: 'dark', bg: '#272822', fg: '#F8F8F2', accent: '#FFD866', aliases: ['monokai'] },
  { id: 'nord', polarity: 'dark', bg: '#2E3440', fg: '#ECEFF4', accent: '#88C0D0', aliases: ['nord'] },
  { id: 'one-dark-pro', polarity: 'dark', bg: '#282C34', fg: '#D7DAE0', accent: '#61AFEF', aliases: ['one dark pro', 'one-dark-pro', 'one dark'] },
  { id: 'tokyo-night', polarity: 'dark', bg: '#1A1B26', fg: '#C0CAF5', accent: '#7AA2F7', aliases: ['tokyo night', 'tokyo-night'] },
  { id: 'solarized-dark', polarity: 'dark', bg: '#002B36', fg: '#D2DCDC', accent: '#2AA198', aliases: ['solarized dark', 'solarized-dark', 'solarized'] },
  { id: 'vesper', polarity: 'dark', bg: '#101010', fg: '#F2F2F2', accent: '#FFC799', aliases: ['vesper'] },
]

function normalizeHexColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  const m6 = trimmed.match(/^#([0-9a-fA-F]{6})$/)
  if (m6) return `#${m6[1].toUpperCase()}`
  const m3 = trimmed.match(/^#([0-9a-fA-F]{3})$/)
  if (m3) {
    const [r, g, b] = m3[1].toUpperCase().split('')
    return `#${r}${r}${g}${g}${b}${b}`
  }
  return undefined
}

function extractCustomSeeds(rawSeeds: unknown): HostCustomColors | undefined {
  if (!rawSeeds || typeof rawSeeds !== 'object') return undefined
  const obj = rawSeeds as Record<string, unknown>
  const bg = normalizeHexColor(obj.background ?? obj.bg)
  const card = normalizeHexColor(obj.card)
  const fg = normalizeHexColor(obj.foregroundOverride ?? obj.fg ?? obj.foreground)
  const accent = normalizeHexColor(obj.primary ?? obj.accent)
  if (!bg && !card && !fg && !accent) return undefined
  return {
    ...(bg ? { bg } : {}),
    ...(card ? { card } : {}),
    ...(fg ? { fg } : {}),
    ...(accent ? { accent } : {}),
  }
}

function resolvePresetId(
  polarity: 'light' | 'dark',
  explicitName: unknown,
  custom: HostCustomColors | undefined,
): string | undefined {
  const candidates = HOST_PRESET_SIGNATURES.filter((p) => p.polarity === polarity)
  if (typeof explicitName === 'string' && explicitName.trim()) {
    const norm = explicitName.trim().toLowerCase().replace(/_/g, '-')
    const byName = candidates.find((p) => p.id === norm || p.aliases.includes(norm))
    if (byName) return byName.id
  }
  if (!custom) {
    return polarity === 'light' ? 'default-light' : 'default-dark'
  }
  if (custom.bg && custom.accent) {
    const exactBgAccent = candidates.find((p) => p.bg === custom.bg && p.accent === custom.accent)
    if (exactBgAccent) return exactBgAccent.id
  }
  if (custom.bg && custom.fg) {
    const exactBgFg = candidates.find((p) => p.bg === custom.bg && p.fg === custom.fg)
    if (exactBgFg) return exactBgFg.id
  }
  if (custom.bg) {
    const bgMatches = candidates.filter((p) => p.bg === custom.bg)
    if (bgMatches.length === 1) return bgMatches[0].id
  }
  return undefined
}

/**
 * Safely reads ONLY theme-related fields from `${geminiConfigDir}/config.json` -> `userSettings`.
 * Never reads or returns tokens, plugin secrets, or unrelated host settings.
 */
export function readHostThemeSnapshot(geminiConfigDir: string): HostThemeSnapshot {
  const fallback: HostThemeSnapshot = {
    mode: 'system',
    lightPreset: 'default-light',
    darkPreset: 'default-dark',
  }
  try {
    const cfgFile = join(geminiConfigDir, 'config.json')
    if (!existsSync(cfgFile)) return fallback
    const st = statSync(cfgFile)
    if (!st.isFile() || st.size > 1024 * 1024) return fallback
    const raw = readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, '')
    if (raw.length > 1024 * 1024) return fallback

    const parsed = JSON.parse(raw) as { userSettings?: Record<string, unknown> }
    const us = parsed?.userSettings
    if (!us || typeof us !== 'object') return fallback

    const rawMode = typeof us.themeMode === 'string' ? us.themeMode.trim() : ''
    let mode: 'dark' | 'light' | 'system' = 'system'
    if (rawMode === 'THEME_MODE_LIGHT' || rawMode.toLowerCase() === 'light') {
      mode = 'light'
    } else if (rawMode === 'THEME_MODE_DARK' || rawMode.toLowerCase() === 'dark') {
      mode = 'dark'
    }

    const lightCustom = extractCustomSeeds(us.customThemeSeedsLight ?? us.lightCustom)
    const darkCustom = extractCustomSeeds(us.customThemeSeedsDark ?? us.darkCustom)
    const lightPreset = resolvePresetId(
      'light',
      us.lightPreset ?? us.lightThemePreset ?? us.themePresetLight,
      lightCustom,
    )
    const darkPreset = resolvePresetId(
      'dark',
      us.darkPreset ?? us.darkThemePreset ?? us.themePresetDark,
      darkCustom,
    )

    return {
      mode,
      ...(lightPreset ? { lightPreset } : {}),
      ...(darkPreset ? { darkPreset } : {}),
      ...(lightCustom ? { lightCustom } : {}),
      ...(darkCustom ? { darkCustom } : {}),
    }
  } catch {
    return fallback
  }
}

export function readHostThemeMode(geminiConfigDir: string): 'dark' | 'light' | 'system' | undefined {
  try {
    const cfgFile = join(geminiConfigDir, 'config.json')
    if (!existsSync(cfgFile)) return undefined
    const raw = readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, '')
    if (raw.length > 1024 * 1024) return undefined
    const parsed = JSON.parse(raw) as { userSettings?: { themeMode?: string } }
    const mode = parsed?.userSettings?.themeMode
    if (mode === 'THEME_MODE_LIGHT' || mode === 'light') return 'light'
    if (mode === 'THEME_MODE_DARK' || mode === 'dark') return 'dark'
    if (
      mode === 'THEME_MODE_SYSTEM' ||
      mode === 'THEME_MODE_INHERIT' ||
      mode === 'THEME_MODE_UNSPECIFIED' ||
      mode === 'system' ||
      mode === 'inherit'
    ) {
      return 'system'
    }
  } catch {
    // ignore invalid/unreadable config.json
  }
  return undefined
}
