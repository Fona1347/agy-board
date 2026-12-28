import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isThemeSelection, type ThemeSelection } from '../core/theme-selection.ts'
import { DomainError } from './domain-error.ts'

// Sidecar origins change on restart. Keep one personal choice next to the board,
// separate from the plugin, task database and Antigravity's own configuration.
const filename = 'theme-preference.json'

export function readBoardTheme(boardDir: string): ThemeSelection | undefined {
  try {
    const saved = JSON.parse(readFileSync(join(boardDir, filename), 'utf8'))
    if (isThemeSelection(saved?.selection)) return saved.selection
  } catch { /* First run, read-only directory or an unreadable preference: use the local fallback. */ }
  return undefined
}

export function saveBoardTheme(boardDir: string, selection: unknown): void {
  if (!isThemeSelection(selection)) throw new DomainError('invalid-theme', 'Choose a board theme.')
  const target = join(boardDir, filename)
  const temp = target + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, JSON.stringify({ selection }) + '\n', { flag: 'wx', mode: 0o600 })
    renameSync(temp, target)
  } catch {
    try { unlinkSync(temp) } catch { /* Keep the original preference on any failure. */ }
    throw new DomainError('theme-write-failed', 'Could not save this board theme.')
  }
}
