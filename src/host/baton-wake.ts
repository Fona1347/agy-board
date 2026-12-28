import { request } from 'node:http'
import { SidecarOwner } from './scheduler.ts'

/** Only a nudge. No task data travels over HTTP, and a lost nudge is covered by the next owner tick. */
export function requestBatonWake(dbPath: string): boolean {
  const owner = new SidecarOwner(dbPath).readCurrent()
  if (!owner?.wakePort || !Number.isInteger(owner.wakePort) || owner.wakePort < 1 || owner.wakePort > 65535 ||
      owner.heartbeatAt + owner.ttlMs <= Date.now()) return false
  const req = request({
    hostname: '127.0.0.1', port: owner.wakePort, path: '/api/internal/wake-baton', method: 'POST',
    headers: { 'Content-Type': 'application/json' }, agent: false, timeout: 200,
  }, (res) => { res.resume() })
  req.on('timeout', () => req.destroy())
  req.on('error', () => { /* a closing sidecar will be replaced by another owner */ })
  req.end(JSON.stringify({ ownerId: owner.ownerId }))
  return true
}
