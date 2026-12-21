import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, type Stats } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { EvidenceFile } from '../core/research.ts'
import { DomainError } from './domain-error.ts'

function invalid(path: string): never {
  throw new DomainError('invalid-evidence', 'Choose a regular file inside the assigned directory. Check ' + path)
}

/** Check each component, then compare the opened file identity. Never follow a replacement link. */
export function evidencePath(base: string, path: string): { absolute: string; stat: Stats } {
  if (!path || /[:\0\r\n]/.test(path) || /^[\\/]/.test(path) ||
      path.split(/[\\/]/).some((p) => !p || p === '..' || p === '.' || /[ .]$/.test(p))) invalid(path)
  const root = realpathSync(base)
  let absolute = root
  for (const part of path.split(/[\\/]/)) {
    absolute = resolve(absolute, part)
    if (lstatSync(absolute).isSymbolicLink()) invalid(path)
  }
  const rel = relative(root, absolute)
  if (!rel || isAbsolute(rel) || rel.startsWith('..' + sep) || relative(absolute, realpathSync(absolute))) invalid(path)
  const stat = lstatSync(absolute)
  if (!stat.isFile() || stat.nlink !== 1 || !stat.size) invalid(path)
  return { absolute, stat }
}

export function sameFile(before: Stats, after: Stats): boolean {
  return before.dev === after.dev && before.ino === after.ino && before.size === after.size &&
    before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs && after.nlink === 1 && after.isFile()
}

export function readEvidence(root: string, path: string, limit: number): { file: EvidenceFile; data: Buffer } {
  const { absolute, stat } = evidencePath(root, path)
  if (stat.size > limit) throw new DomainError('evidence-too-large', 'Reduce the size of ' + path + ' to ' + limit / 1024 / 1024 + ' MiB or less for review.')
  const fd = openSync(absolute, 'r')
  try {
    if (!sameFile(stat, fstatSync(fd))) invalid(path)
    const data = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, offset)
      if (!n) invalid(path)
      offset += n
    }
    if (!sameFile(stat, fstatSync(fd))) invalid(path)
    const hash = createHash('sha256').update(data).digest('hex')
    return { file: { path, hash, bytes: data.length, mtime: stat.mtimeMs }, data }
  } finally { closeSync(fd) }
}
