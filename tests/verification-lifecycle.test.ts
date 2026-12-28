import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { request } from './research-fixture.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Verification ownership while a command is being prepared or run', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture({ gateTimeoutMs: 8_000 }) })
  afterEach(async () => { await fx.cleanup() })

  async function start() {
    const { workspace, service, get } = fx
    writeFileSync(join(workspace, 'trial.csv'), 'day,count\n1,5\n')
    const { id } = service.instantiateResearch(request())
    service.updateSubgoal(id, 's1', { verifyCmd: "node -e \"require('node:fs').writeFileSync('verified.flag','approved')\"" })
    service.transitionPhase(id, 'todo', { subPhase: 'ready', approvalDigest: get(id).approvalDigest })
    const run = await service.dispatchTask(id)
    const step = run.task.subgoals[0]
    const root = join(workspace, step.sandboxDir!)
    writeFileSync(join(root, step.expectedRefs![0]), 'total\n5\n')
    return { id, executionId: run.executionId, marker: join(root, 'verified.flag') }
  }

  it.each(['replace', 'draft', 'close', 'pause', 'settle', 'reapprove'])(
    'does not start an obsolete command after %s during the input scan',
    async (action) => {
      const { id, executionId, marker } = await start()
      const { service, get, db } = fx
      const pending = service.updateSubgoalAndHandoff(id, 's1', { status: 'done' }, 'mcp')
      const lease = () => db.db.prepare('SELECT gate_lease FROM task_subgoals WHERE id=? AND task_id=?').get('s1', id)?.gate_lease
      expect(lease()).toBeTruthy()
      if (action === 'replace') service.updateSubgoal(id, 's1', { verifyCmd: 'node --version' }, 'mcp')
      if (action === 'draft' || action === 'reapprove') service.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
      if (action === 'reapprove') service.transitionPhase(id, 'todo', { subPhase: 'ready', approvalDigest: get(id).approvalDigest })
      if (action === 'close') service.transitionPhase(id, 'closed', { subPhase: 'cancelled', force: true })
      if (action === 'pause') service.transitionPhase(id, 'on_hold', { subPhase: 'paused', force: true })
      if (action === 'settle') service.settleExecution(id, 'cancelled', { executionId })
      await expect(pending).rejects.toThrow(/gate-changed/)
      expect(existsSync(marker)).toBe(false)
      const step = get(id).subgoals[0]
      expect(step.attemptCount).toBe(0)
      expect(step.lastGateReceipt).toBeUndefined()
      expect(lease()).toBeNull()
      if (action === 'reapprove') {
        // The old attempt must not consume the new approval, even for an identical command.
        await service.dispatchTask(id)
        await service.updateSubgoalAndHandoff(id, 's1', { status: 'done' }, 'mcp')
        expect(existsSync(marker)).toBe(true)
        expect(get(id).subgoals[0].status).toBe('done')
      }
    },
  )

  it('does not start a human-requested command after its displayed plan changes during the input scan', async () => {
    const { id, marker } = await start()
    const { service, get } = fx
    const { planReceipt } = get(id)
    const pending = service.updateSubgoalAndHandoff(id, 's1', { status: 'done' }, 'ui', undefined, planReceipt)
    service.updateTask(id, { userNotes: 'Check a different range' })
    await expect(pending).rejects.toThrow(/approval-changed/)
    expect(existsSync(marker)).toBe(false)
    expect(get(id).subgoals[0].lastGateReceipt).toBeUndefined()
    await expect(service.updateSubgoalAndHandoff(id, 's1', { status: 'done' }, 'ui', undefined, planReceipt))
      .rejects.toThrow(/approval-changed/)
    expect(existsSync(marker)).toBe(false)
    await service.updateSubgoalAndHandoff(id, 's1', { status: 'done' }, 'ui', undefined, get(id).planReceipt)
    expect(existsSync(marker)).toBe(true)
    expect(get(id).subgoals[0].attemptCount).toBe(1)
  })

  it('executes the approved command normally after checking the input and records exactly one receipt', async () => {
    const { id, marker } = await start()
    const pending = fx.service.updateSubgoalAndHandoff(id, 's1', { status: 'done' }, 'mcp')
    fx.service.updateTask(id, { userNotes: 'Keep this finding' })
    const result = await pending
    expect(result.task.userNotes).toBe('Keep this finding')
    expect(existsSync(marker)).toBe(true)
    expect(result.task.subgoals[0]).toMatchObject({
      status: 'done', attemptCount: 1, lastGateReceipt: { passed: true, exitCode: 0 },
    })
  })

  it('stops a running check if a second window revokes its approval, without waiting for the timeout', async () => {
    const { service, paths, bridge, workspace, get } = fx
    const db = new BoardDatabase(paths.dbPath)
    try {
      const other = new BoardService(db, paths, { agentBridge: bridge })
      const { id } = service.createTask({
        title: 'Run check', workspaceId: 'fixture', subgoals: [{
          id: 'job', title: 'Verify output',
          verifyCmd: "node -e \"require('node:fs').writeFileSync('started.flag','1');setTimeout(()=>{},30000)\"",
        }],
      })
      const pending = service.updateSubgoalAndHandoff(id, 'job', { status: 'done' }, 'mcp')
      const completed = pending.then(() => 'success', (error) => error.code)
      await vi.waitFor(() => expect(existsSync(join(workspace, 'started.flag'))).toBe(true), { timeout: 4_000 })
      other.transitionPhase(id, 'todo', { subPhase: 'draft' })
      const startMs = Date.now()
      expect(await completed).toBe('gate-changed')
      expect(Date.now() - startMs).toBeLessThan(4_000)
      const step = get(id).subgoals[0]
      expect(step.status).toBe('open')
      expect(step.lastGateReceipt).toBeUndefined()
      expect(step.attemptCount).toBe(0)
    } finally {
      db.close()
    }
  }, 15_000)
})
