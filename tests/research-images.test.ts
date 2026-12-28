import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { deflateSync } from 'node:zlib'
import type { SubgoalRecord } from '../src/core/types.ts'
import { checkFigures, verifiedImage } from '../src/host/research-images.ts'
import { chunk, png } from './research-fixture.ts'

describe('PNG submission checks', () => {
  let root: string
  const step: SubgoalRecord = {
    id: 's1', taskId: 'task', title: 'Plot', detail: '', status: 'open', kind: 'review', gateMode: 'review',
    dependencies: [], required: true, addedBy: 'ui', sortOrder: 0, createdAt: 1, expectedRefs: ['figure.png'],
    research: { role: 'figure', minWidth: 16, minHeight: 12 },
  }
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'board-png-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true, maxRetries: 3 }) })
  const check = async (data: Buffer) => {
    writeFileSync(join(root, 'figure.png'), data)
    return checkFigures(root, step)
  }

  it('checks all required images including subfolders, and rechecks content before returning bytes', async () => {
    const data = png(16, 12)
    mkdirSync(join(root, 'output'))
    writeFileSync(join(root, 'figure.png'), data)
    writeFileSync(join(root, 'output', 'second.PNG'), png(17, 13))
    const results = await checkFigures(root, { ...step, expectedRefs: ['figure.png', 'table.csv', 'output/second.PNG'] })
    expect(results).toHaveLength(2)
    expect(results[1]).toMatchObject({ path: 'output/second.PNG', width: 17, height: 13, hash: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(verifiedImage(root, results[0]).equals(data)).toBe(true)
    writeFileSync(join(root, 'figure.png'), png(18, 12))
    expect(() => verifiedImage(root, results[0])).toThrow(/review-output-changed/)
  })

  it('rejects short, corrupt, undersized and fake header-only images, including valid CRCs with broken scanlines', async () => {
    const valid = png(16, 12)
    const changed = Buffer.from(valid)
    changed[changed.length - 1] ^= 1
    const badFilter = Buffer.alloc(12 * 49)
    badFilter[49] = 5
    const prefix = valid.subarray(0, 33)
    const tail = valid.subarray(-12)
    const corrupt = [
      changed, Buffer.alloc(80), valid.subarray(0, -1), prefix, Buffer.concat([valid, tail]),
      png(16, 12, badFilter), png(16, 12, Buffer.alloc(49)), png(16, 12, Buffer.alloc(12 * 49 + 1)),
      Buffer.concat([prefix, chunk('IDAT', Buffer.from('invalid')), tail]),
      Buffer.concat([prefix, chunk('IDAT', deflateSync(Buffer.alloc(12 * 49))), chunk('IDAT', Buffer.from('extra')), tail]),
    ]
    for (const bytes of corrupt) await expect(check(bytes)).rejects.toThrow(/invalid-figure/)
    await expect(check(png(15, 12))).rejects.toThrow(/figure-resolution/)
    await expect(check(png(16, 11))).rejects.toThrow(/figure-resolution/)
    await expect(check(png(32000, 32000, Buffer.from('oversized')))).rejects.toThrow(/figure-too-large/)
    await expect(checkFigures(root, { ...step, expectedRefs: ['table.csv'] })).rejects.toThrow(/missing-figure/)
  })

  it('refuses traversal, links and files over the image transfer limit', async () => {
    await expect(checkFigures(root, { ...step, expectedRefs: ['../other.png'] })).rejects.toThrow(/invalid-evidence/)
    await expect(check(Buffer.alloc(8 * 1024 * 1024 + 1))).rejects.toThrow(/evidence-too-large/)
    writeFileSync(join(root, 'figure.png'), png(16, 12))
    linkSync(join(root, 'figure.png'), join(root, 'shared.png'))
    await expect(checkFigures(root, step)).rejects.toThrow(/invalid-evidence/)
  })
})
