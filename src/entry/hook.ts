/**
 * Antigravity lifecycle hook entrypoint (`SessionStart`, `PreToolUse`, `PostToolUse`, `Stop`).
 * Reads hook JSON from stdin and writes contract-compliant JSON to stdout.
 */
import { existsSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathComparisonKey } from '../core/index.ts'
import { BoardDatabase, BoardService, resolveHostPaths, type HostPathOverrides } from '../host/index.ts'
import { planStop } from '../host/goal-runner.ts'
import { installEpipeGuard } from './server-core.ts'

export function processHookInput(
  rawInput: string,
  pathOverrides?: HostPathOverrides,
  emitDecision?: (decision: Record<string, unknown>) => void,
): Record<string, unknown> {
  const trimmed = rawInput.trim()
  if (!trimmed) return { decision: 'allow' }
  let payload: Record<string, unknown>
  try {
    const parsed = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { decision: 'allow' }
    payload = parsed as Record<string, unknown>
  } catch {
    return { decision: 'allow' }
  }

  let db: BoardDatabase | undefined
  let response: Record<string, unknown> = { decision: 'allow' }
  try {
    const paths = resolveHostPaths(pathOverrides)
    if (paths.dbPath !== ':memory:' && !existsSync(paths.dbPath)) {
      return { decision: 'allow' }
    }
    if (payload.hookEventName !== 'Stop') {
      db = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
      return new BoardService(db, paths).handleHookEvent(payload)
    }
    const plan = BoardDatabase.readForStop(paths.dbPath, (reader) => planStop(reader, payload, Date.now()))
    if (plan) response = plan.decision
    emitDecision?.(response)
    if (plan && (plan.run || plan.withdrawnId || plan.auxiliary?.length)) {
      db = new BoardDatabase(paths.dbPath, { hookOnly: true })
      const service = new BoardService(db, paths)
      service.applyStop(plan)
      service.flushHookEffects()
    }
    return response
  } catch {
    return response
  } finally {
    try {
      db?.close()
    } catch {
      // ignore
    }
  }
}

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function main(): Promise<void> {
  installEpipeGuard()
  const input = await readAllStdin()
  let sent = false
  const send = (result: Record<string, unknown>) => {
    if (sent) return
    sent = true
    process.stdout.write(`${JSON.stringify(result)}\n`)
  }
  send(processHookInput(input, undefined, send))
}

function isMainHook(): boolean {
  if (!process.argv[1]) return false
  try {
    return (
      pathComparisonKey(realpathSync(resolve(process.argv[1]))) ===
      pathComparisonKey(realpathSync(fileURLToPath(import.meta.url)))
    )
  } catch {
    return process.argv[1].endsWith('hook.mjs') || process.argv[1].endsWith('hook.ts')
  }
}

if (isMainHook()) {
  void main()
}
