import { crc32, deflateSync } from 'node:zlib'
import type { ResearchRequest, VisualChecks } from '../src/core/index.ts'
import { builtinTemplates } from '../src/core/research-templates.ts'

export const request = (): ResearchRequest => ({
  title: 'Compare daily counts', locale: 'en', template: builtinTemplates('en')[1], group: false,
  workspaceIds: ['fixture'], claim: 'Compare counts with the baseline', baseline: 'Day one', constraints: 'Report all observations',
  inputs: [{ path: 'trial.csv', units: 'items' }],
})

export const checks = (index = 0): VisualChecks => ({
  index, occlusion: 'The plot area is clear.', typeSize: 'All labels are readable.', units: 'Counts are in items.',
  legend: 'Both series are identified.', consistency: 'Values match the table.',
})

export function chunk(tag: string, bytes: Buffer): Buffer {
  const data = Buffer.alloc(12 + bytes.length)
  data.writeUInt32BE(bytes.length)
  data.write(tag, 4)
  bytes.copy(data, 8)
  data.writeUInt32BE(crc32(data.subarray(4, data.length - 4)), data.length - 4)
  return data
}

export function png(width: number, height: number, rows?: Buffer): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows ?? Buffer.alloc(height * (width * 3 + 1)))), chunk('IEND', Buffer.alloc(0))])
}
