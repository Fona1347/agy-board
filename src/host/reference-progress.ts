import { createHash } from 'node:crypto'
import type { BoardDatabase } from './db.ts'

type Reader = Pick<BoardDatabase, 'db'>
type Ref = { kind: string; target: string; fileHash?: string | null }

function progressKey(taskId: string, subgoalId?: string | null): string {
  return 'ref_state:' + JSON.stringify([taskId, subgoalId || null])
}

export function referenceFingerprint(db: Reader, taskId: string, subgoalId?: string | null): string {
  const row = db.db.prepare('SELECT value FROM board_meta WHERE key=?').get(progressKey(taskId, subgoalId))
  return typeof row?.value === 'string' && /^[a-f0-9]{64}$/.test(row.value) ? row.value : '0'.repeat(64)
}

function digest(ref?: Ref): bigint {
  if (!ref) return 0n
  const hash = createHash('sha256').update(JSON.stringify([ref.kind, ref.target, ref.fileHash ?? null])).digest('hex')
  return BigInt('0x' + hash)
}

/**
 * The unique (task, kind, target) index makes references a set. XOR out the old leaf
 * and XOR in the new one under the writer lock. Reverting an edit restores the prior
 * digest. Existing boards use their pre-upgrade reference set as the zero point.
 */
export function changeReference(
  db: BoardDatabase, taskId: string, stepId: string | undefined, before: Ref | undefined, after: Ref | undefined,
): void {
  const delta = digest(before) ^ digest(after)
  if (delta === 0n) return
  const write = db.db.prepare('INSERT INTO board_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
  for (const scope of stepId ? [undefined, stepId] : [undefined]) {
    const previous = referenceFingerprint(db, taskId, scope)
    const next = (BigInt('0x' + previous) ^ delta).toString(16).padStart(64, '0')
    write.run(progressKey(taskId, scope), next)
  }
}
