/**
 * Syncs built Agy Board plugin runtime artifacts into the local Antigravity plugin cache.
 * Supports `--dry-run` so callers can inspect copy targets without modifying any running plugin.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import { join, resolve } from 'node:path'

const DRY_RUN = process.argv.includes('--dry-run')
const TARGET_ROOT =
  process.env.AGY_PLUGIN_TARGET ||
  join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-board')
const REPO_ROOT = resolve(import.meta.dirname, '..')

/**
 * In-place recursive file sync safe on Windows even when Antigravity Sidecar/MCP
 * holds an open directory handle on `sidecars/board` or `dist` (avoids EPERM on `rmSync(dir)`).
 */
function syncDirInPlace(srcDir, dstDir) {
  mkdirSync(dstDir, { recursive: true })
  const srcEntries = readdirSync(srcDir, { withFileTypes: true })
  const keepNames = new Set(srcEntries.map((e) => e.name))

  for (const entry of srcEntries) {
    const srcPath = join(srcDir, entry.name)
    const dstPath = join(dstDir, entry.name)
    if (entry.isDirectory()) {
      syncDirInPlace(srcPath, dstPath)
    } else if (entry.isFile()) {
      copyFileSync(srcPath, dstPath)
    }
  }

  for (const existing of readdirSync(dstDir, { withFileTypes: true })) {
    if (!keepNames.has(existing.name)) {
      const stalePath = join(dstDir, existing.name)
      try {
        rmSync(stalePath, { recursive: true, force: true })
      } catch {
        // Ignore locked transient files on Windows
      }
    }
  }
}

const ENTRIES = [
  { src: 'plugin.json', dir: false, required: true },
  { src: 'mcp_config.json', dir: false, required: true },
  { src: 'hooks.json', dir: false, required: false },
  { src: 'agy-kit.compat.json', dir: false, required: false },
  { src: 'sidecars', dir: true, required: true },
  { src: 'dist', dir: true, required: true },
  { src: 'skills', dir: true, required: true },
  { src: 'rules', dir: true, required: false },
]

for (const entry of ENTRIES) {
  const from = join(REPO_ROOT, entry.src)
  if (entry.required && !existsSync(from)) {
    throw new Error(`Missing build artifact: ${from}. Run "npm run build" first.`)
  }
}

console.log(`${DRY_RUN ? '[dry-run] ' : ''}Sync target: ${TARGET_ROOT}`)

if (!DRY_RUN) {
  mkdirSync(TARGET_ROOT, { recursive: true })
}

for (const entry of ENTRIES) {
  const from = join(REPO_ROOT, entry.src)
  if (!existsSync(from)) continue
  const to = join(TARGET_ROOT, entry.src)
  console.log(`${DRY_RUN ? '[dry-run] ' : ''}  ${entry.src} -> ${to}`)
  if (!DRY_RUN) {
    if (entry.dir && statSync(from).isDirectory()) {
      syncDirInPlace(from, to)
    } else {
      copyFileSync(from, to)
    }
  }
}

console.log(DRY_RUN ? 'Dry-run complete (no files modified).' : 'Local plugin sync complete.')
