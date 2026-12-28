// The host accepts only the same small choice of preset IDs as the board UI.
// Never accept paths, arbitrary CSS or host configuration as a theme preference.
const families = ['modern', 'github', 'ayu', 'owl', 'rosepine', 'claude', 'maple', 'spring', 'xcode'] as const
const presets = [
  'dracula-light', 'monokai-light', 'nord-light', 'tokyo-day', 'vesper-light',
  'default-light', 'legacy-light', 'catppuccin-latte', 'everforest-light', 'gruvbox-light',
  'one-light', 'solarized-light', 'default-dark', 'legacy-dark', 'catppuccin-mocha',
  'dracula', 'everforest-dark', 'gruvbox-dark', 'monokai', 'nord', 'one-dark-pro',
  'tokyo-night', 'solarized-dark', 'vesper',
] as const

export type ExtraFamily = typeof families[number]
export type ThemePresetId = typeof presets[number] | `${ExtraFamily}-${'light' | 'dark'}`
export type ThemeSelection = 'agy' | ThemePresetId

const options: ReadonlySet<string> = new Set(['agy', ...presets, ...families.flatMap(key => [key + '-light', key + '-dark'])])

export function isThemeSelection(value: unknown): value is ThemeSelection {
  return typeof value === 'string' && options.has(value)
}
