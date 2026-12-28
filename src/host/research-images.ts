import { crc32, createInflate } from 'node:zlib'
import type { SubmittedFigure } from '../core/research.ts'
import type { SubgoalRecord } from '../core/types.ts'
import { DomainError } from './domain-error.ts'
import { readEvidence } from './research-files.ts'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_SCAN_BYTES = 256 * 1024 * 1024
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]
const formats: Record<number, [number, number[]]> = {
  0: [1, [1, 2, 4, 8, 16]], 2: [3, [8, 16]], 3: [1, [1, 2, 4, 8]], 4: [2, [8, 16]], 6: [4, [8, 16]],
}

/** Validate the actual compressed rows, not just a plausible IHDR. No full pixel buffer is allocated. */
async function validatePng(data: Buffer): Promise<{ width: number; height: number }> {
  const bad = (): never => { throw new DomainError('invalid-figure', 'Submit a complete PNG with valid image data.') }
  if (!data.subarray(0, 8).equals(signature) || data.length < 57) bad()
  let width = 0, height = 0, depth = 0, color = 0, interlace = 0
  let ended = false, palette = false, closed = false, chunks = 0
  const pieces: Buffer[] = []
  for (let pos = 8; pos < data.length;) {
    if (pos + 12 > data.length || ended || ++chunks > 65_536) bad()
    const size = data.readUInt32BE(pos)
    const chunk = data.toString('latin1', pos + 4, pos + 8)
    const end = pos + 8 + size
    if (end + 4 > data.length || !/^[a-zA-Z]{4}$/.test(chunk) ||
        crc32(data.subarray(pos + 4, end)) !== data.readUInt32BE(end)) bad()
    const payload = data.subarray(pos + 8, end)
    if (pos === 8 && chunk !== 'IHDR') bad()
    if (pieces.length && chunk !== 'IDAT') closed = true
    switch (chunk) {
      case 'IHDR':
        if (pos !== 8 || size !== 13) bad()
        width = payload.readUInt32BE(0)
        height = payload.readUInt32BE(4)
        depth = payload[8]
        color = payload[9]
        interlace = payload[12]
        if (!width || !height || !formats[color]?.[1].includes(depth) || payload[10] || payload[11] || interlace > 1) bad()
        break
      case 'PLTE':
        if (palette || pieces.length || !size || size % 3 || size > 768 || [0, 4].includes(color) ||
            (color === 3 && size > 3 * 2 ** depth)) bad()
        palette = true
        break
      case 'IDAT':
        if (closed || (color === 3 && !palette)) bad()
        pieces.push(payload)
        break
      case 'IEND':
        if (size || !pieces.length) bad()
        ended = true
        break
      default:
        if (/^[A-Z]/.test(chunk) || chunk === 'acTL') bad()
    }
    pos = end + 4
  }
  if (!ended) bad()
  const passes = (interlace ? adam7 : [[0, 0, 1, 1]]).flatMap(([x, y, dx, dy]) => {
    const w = Math.ceil((width - x) / dx)
    const rows = Math.ceil((height - y) / dy)
    return w > 0 && rows > 0 ? [{ rows, stride: 1 + Math.ceil(w * depth * formats[color][0] / 8) }] : []
  })
  const total = passes.reduce((sum, p) => sum + p.rows * p.stride, 0)
  if (total > MAX_SCAN_BYTES || width * height > 64_000_000) {
    throw new DomainError('figure-too-large', 'Export a PNG of at most 64 megapixels and 256 MiB of decoded scanlines.')
  }
  const input = Buffer.concat(pieces)
  const inflater = createInflate()
  let pass = 0, remaining = 0
  try {
    inflater.end(input)
    for await (const block of inflater) {
      let offset = 0
      while (offset < block.length) {
        if (!remaining) {
          if (pass === passes.length || block[offset] > 4) bad()
          remaining = passes[pass].stride
          if (--passes[pass].rows === 0) pass++
        }
        const count = Math.min(block.length - offset, remaining)
        offset += count
        remaining -= count
      }
    }
    if (inflater.bytesWritten !== input.length || remaining || pass !== passes.length) bad()
  } catch { bad() }
  finally { inflater.destroy() }
  return { width, height }
}

export async function checkFigures(root: string, step: SubgoalRecord): Promise<SubmittedFigure[]> {
  const figures: SubmittedFigure[] = []
  const minWidth = step.research?.minWidth ?? 1
  const minHeight = step.research?.minHeight ?? 1
  const files = (step.expectedRefs ?? []).filter((path) => path.toLowerCase().endsWith('.png'))
  if (!files.length) throw new DomainError('missing-figure', 'A figure review needs a PNG output.')
  for (const path of files) {
    const { file, data } = readEvidence(root, path, MAX_IMAGE_BYTES)
    const size = await validatePng(data)
    if (size.width < minWidth || size.height < minHeight) {
      throw new DomainError('figure-resolution', path + ' is ' + size.width + ' × ' + size.height +
        ' px. Export at least ' + minWidth + ' × ' + minHeight + ' px.')
    }
    figures.push({ ...file, ...size })
  }
  return figures
}

export function verifiedImage(root: string, figure: SubmittedFigure): Buffer {
  const { file, data } = readEvidence(root, figure.path, MAX_IMAGE_BYTES)
  if (file.hash !== figure.hash) {
    throw new DomainError('review-output-changed', 'The submitted figure changed. Reject this round and submit the updated file.')
  }
  return data
}
