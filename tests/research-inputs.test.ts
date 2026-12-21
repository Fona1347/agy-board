import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { linkSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BoardDatabase, BoardScheduler, BoardService } from '../src/host/index.ts'
import { hasStaleInputs, rerunSelection, type TaskRecord } from '../src/core/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'
import { request } from './research-fixture.ts'

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, open: vi.fn(fs.open) }
})

describe('Research input fingerprints on native tasks', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let raw: string
  const data = 'day,count\n1,2\n2,3\n'
  const date = new Date(2030, 0, 1)
  const write = (path: string, value: string) => {
    writeFileSync(path, value)
    utimesSync(path, date, date)
  }
  beforeEach(() => {
    fx = createRunnerFixture()
    raw = join(fx.workspace, 'trial.csv')
    write(raw, data)
  })
  afterEach(async () => { await fx.cleanup() })

  function start(count: number, group = false) {
    const input = request()
    input.template.stages = Array.from({ length: count }, (_, i) => ({
      role: 'analysis', title: 'Calculate totals ' + (i + 1), detail: 'Compare all days.', output: 'table-' + (i + 1) + '.csv',
    }))
    const main = fx.service.instantiateResearch({ ...input, group })
    const id = group ? main.researchBranches![0].id : main.id
    return fx.service.transitionPhase(id, 'todo', { subPhase: 'ready' })
  }

  const output = (task: TaskRecord, i: number) =>
    join(fx.workspace, task.subgoals[i].sandboxDir!, task.subgoals[i].expectedRefs![0])
  const complete = (task: TaskRecord, i: number) =>
    fx.call('board_subgoal_update', { taskId: task.id, subgoalId: task.subgoals[i].id, status: 'done' })

  async function run(task: TaskRecord, count = task.subgoals.length) {
    let worker = (await fx.service.dispatchTask(task.id)).conversationId
    for (let i = 0; i < count; i++) {
      fx.asCaller(worker)
      write(output(task, i), data)
      expect((await complete(task, i)).ok).toBe(true)
      fx.stop(worker)
      fx.get(task.id)
      if (i < count - 1) [worker] = await fx.service.drainBatons()
    }
    fx.asCaller(undefined)
    return fx.get(task.id)
  }

  it('flags direct and indirect dependents of a same-length edit with unchanged mtime, never rewriting them', async () => {
    const task = await run(start(3))
    const steps = task.subgoals
    expect(steps.map((s) => s.inputFingerprints?.length)).toEqual([1, 2, 3])
    expect(steps[2].inputFingerprints![1]).toEqual({
      path: 'table-1.csv', sourceStepId: 's1', hash: createHash('sha256').update(data).digest('hex'),
      mtime: statSync(output(task, 0)).mtimeMs, bytes: data.length,
    })
    write(output(task, 0), data.replace('2,3', '2,9'))
    await fx.service.runSchedulerTick()
    const current = fx.get(task.id)
    expect(current.subgoals.map(hasStaleInputs)).toEqual([false, true, true])
    expect(current.subgoals.every((s) => s.status === 'done')).toBe(true)
    expect(current.subgoals[2].staleInputs).toEqual([{ path: 'table-1.csv', sourceStepId: 's1', reason: 'changed' }])
    expect(readFileSync(output(current, 2), 'utf8')).toBe(data)
    expect(fx.launches).toHaveLength(3)
    expect(() => fx.service.transitionPhase(task.id, 'closed', { subPhase: 'done' })).toThrow(/stale-inputs/)
    const revision = fx.db.getRevision()
    await fx.service.runSchedulerTick()
    expect(fx.db.getRevision()).toBe(revision)
    write(output(task, 0), data)
    await fx.service.runSchedulerTick()
    expect(fx.get(task.id).subgoals.some(hasStaleInputs)).toBe(false)
  })

  it('avoids repeated large-file reads only on scheduler scans, with periodic rechecks and a fresh dispatch check', async () => {
    const sample = '2,'.repeat(192 * 1024)
    write(raw, sample)
    const task = await run(start(2), 1)
    const reads = () => vi.mocked(open).mock.calls.filter(([file]) => String(file) === raw).length
    const now = Date.now()
    // Measure only passive monitoring. Do not consume the auto handoff inside the scheduler.
    fx.service.setUserMarks(task.id, { snoozeUntil: now + 600_000 })
    const before = reads()
    await fx.service.runSchedulerTick(now)
    expect(reads()).toBe(before + 1)
    await fx.service.runSchedulerTick(now + 15_000)
    expect(reads()).toBe(before + 1)
    await fx.service.runSchedulerTick(now + 300_001)
    expect(reads()).toBe(before + 2)
    fx.service.setUserMarks(task.id, { snoozeUntil: null })
    expect(await fx.service.drainBatons(task.id)).toHaveLength(1)
    expect(reads()).toBeGreaterThan(before + 2)
  })

  it('detects changes in the middle of a warm large file with the original size and timestamp', async () => {
    const segment = '2,'.repeat(96 * 1024)
    write(raw, segment + '1' + segment)
    const task = await run(start(1))
    fx.service.transitionPhase(task.id, 'closed', { subPhase: 'done' })
    await fx.service.runSchedulerTick()
    const before = statSync(raw)
    write(raw, segment + '9' + segment)
    expect(statSync(raw)).toMatchObject({ size: before.size, mtimeMs: before.mtimeMs })
    await fx.service.runSchedulerTick()
    expect(fx.get(task.id).subgoals[0].staleInputs).toEqual([{ path: 'trial.csv', reason: 'changed' }])
    write(raw, segment + '1' + segment)
    await fx.service.runSchedulerTick()
    expect(fx.get(task.id).subgoals.some(hasStaleInputs)).toBe(false)
    expect(fx.get(task.id).phase).toBe('closed')
    expect(fx.launches).toHaveLength(1)
  })

  it('tracks timestamp changes in raw inputs, keeps a closed branch closed and alerts once across windows', async () => {
    const task = await run(start(2, true))
    fx.service.transitionPhase(task.id, 'closed', { subPhase: 'done' })
    const parent = task.parentTaskId!
    fx.service.updateNotifications({ enabled: true, upstream: true, quietEnabled: false, locale: 'en' })
    const messages: string[] = []
    const receive = async (m: { title: string }) => { messages.push(m.title) }
    const other = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    const a = new BoardScheduler(fx.service, 15_000, { notify: receive })
    const b = new BoardScheduler(new BoardService(other, fx.paths, { agentBridge: fx.bridge }), 15_000, { notify: receive })
    try {
      await a.tick()
      expect(messages).toEqual(['Agy Board · My turn']) // The group's initial human handoff.
      messages.length = 0
      utimesSync(raw, date, new Date(date.getTime() + 4000))
      await Promise.all([a.tick(), b.tick()])
      a.stop()
      await b.tick()
      expect(messages).toEqual(['Agy Board · Input data changed'])
      expect(fx.get(task.id)).toMatchObject({ phase: 'closed', subPhase: 'done', completedAt: expect.any(Number) })
      expect(fx.get(task.id).subgoals.map(hasStaleInputs)).toEqual([true, true])
      expect(fx.get(parent).researchBranches![0].stale).toBe(true)
      expect(() => fx.service.transitionPhase(parent, 'closed', { subPhase: 'done' })).toThrow(/stale-inputs/)
      expect(fx.launches).toHaveLength(2)
      write(raw, data)
      await b.tick()
      expect(fx.get(parent).researchBranches![0].stale).toBeFalsy()
      write(raw, data + '3,4\n')
      await b.tick()
      expect(messages).toHaveLength(2)
    } finally { a.stop(); b.stop(); other.close() }
  })

  it('rejects changes between dispatch and gate and refuses a missing or linked input before launch', async () => {
    const task = start(1)
    const moved = join(fx.workspace, 'moved.csv')
    renameSync(raw, moved)
    await expect(fx.service.dispatchTask(task.id)).rejects.toThrow(/input-unavailable/)
    linkSync(moved, raw)
    await expect(fx.service.dispatchTask(task.id)).rejects.toThrow(/input-unavailable/)
    expect(fx.launches).toEqual([])
    renameSync(raw, join(fx.workspace, 'other.csv'))
    write(raw, data)
    const { conversationId } = await fx.service.dispatchTask(task.id)
    fx.asCaller(conversationId)
    write(output(task, 0), data)
    write(raw, data.replace('2,3', '2,9'))
    expect((await complete(task, 0)).ok).toBe(false)
    expect(fx.get(task.id).subgoals[0].lastGateReceipt?.summary).toContain('input-changed')
    expect(fx.get(task.id).subgoals[0].status).not.toBe('done')
  })

  it('checks again on an immediate baton wake and excludes stale work from automatic entry points', async () => {
    const task = await run(start(2), 1)
    write(raw, data + '3,4\n')
    expect(await fx.service.drainBatons()).toEqual([])
    expect(fx.get(task.id).subgoals[0].staleInputs?.[0].path).toBe('trial.csv')
    expect((await fx.call('next_ready_task')).task).toBeNull()
    await expect(fx.service.dispatchTask(task.id)).rejects.toThrow(/stale-inputs/)
    expect(fx.launches).toHaveLength(1)
  })

  it('stops the active worker if a completed prerequisite becomes stale, including at the hard limit', async () => {
    for (const reason of ['NO_TOOL_CALL', 'MAX_INVOCATIONS']) {
      const task = await run(start(2), 1)
      const [worker] = await fx.service.drainBatons()
      write(raw, data + reason + '\n')
      await fx.service.runSchedulerTick()
      expect(fx.stop(worker, { terminationReason: reason })).toEqual({ decision: 'allow' })
      expect(fx.get(task.id)).toMatchObject({ phase: 'needs_you', subPhase: 'blocked' })
      expect(fx.get(task.id).executions.at(-1)?.result).toBe('failed')
      expect(await fx.service.drainBatons()).toEqual([])
      write(raw, data)
    }
  })

  it('checks the dependency chain, missing inputs and selected outputs before reopening a closed task', async () => {
    const task = await run(start(3))
    fx.service.transitionPhase(task.id, 'closed', { subPhase: 'done' })
    renameSync(raw, join(fx.root, 'backup.csv'))
    await fx.service.runSchedulerTick()
    const stale = fx.get(task.id)
    expect(stale.subgoals[0].staleInputs?.[0].reason).toBe('unavailable')
    const last = { startSubgoalId: 's3', endSubgoalId: 's3', rerun: true }
    await expect(fx.service.startRunScope(task.id, last)).rejects.toThrow(/stale-dependency/)
    const first = { ...last, startSubgoalId: 's1', endSubgoalId: 's1', expectedStepIds: ['s1'] }
    await expect(fx.service.startRunScope(task.id, first)).rejects.toThrow(/input-unavailable/)
    expect(fx.get(task.id).phase).toBe('closed')
    write(raw, data + '3,4\n')
    await expect(fx.service.startRunScope(task.id, {
      ...first, expectedRerun: rerunSelection([stale.subgoals[0]]),
    })).rejects.toThrow(/scope-changed/)
    const current = fx.get(task.id)
    const selected = await fx.service.startRunScope(task.id, {
      ...first, expectedRerun: rerunSelection([current.subgoals[0]]), planReceipt: current.planReceipt,
    })
    expect(selected.subgoals.map(hasStaleInputs)).toEqual([false, true, true])
    expect(selected.executions.at(-1)!.subgoalId).toBe('s1')
    expect(selected.subgoals[1].lastGateReceipt).toEqual(task.subgoals[1].lastGateReceipt)
  })

  it('does not apply a pending file scan after a step has been reopened', async () => {
    const task = await run(start(1))
    write(raw, data + '3,4\n')
    const pending = fx.service.runSchedulerTick()
    fx.service.updateSubgoal(task.id, 's1', { status: 'open' })
    await pending
    const step = fx.get(task.id).subgoals[0]
    expect(step.staleInputs).toBeUndefined()
    expect(step.inputFingerprints).toBeUndefined()
  })

  it('checks both the raw data and the submitted manuscript before passing a verdict', async () => {
    const input = request()
    input.template.stages = input.template.stages.filter((s) => s.role === 'writing')
    const task = fx.service.instantiateResearch(input)
    fx.service.transitionPhase(task.id, 'todo', { subPhase: 'ready' })
    const { conversationId } = await fx.service.dispatchTask(task.id)
    fx.asCaller(conversationId)
    const path = output(task, 0)
    write(path, 'Counts increased to three items.')
    expect((await complete(task, 0)).ok).toBe(true)
    fx.stop(conversationId)
    const [reviewer] = await fx.service.drainBatons()
    fx.asCaller(reviewer)
    const verdict = (pass: boolean) => fx.call('board_subgoal_verdict', {
      taskId: task.id, subgoalId: 's1', pass, summary: pass ? 'Looks fine' : 'Resubmit against the new data.',
    })
    write(raw, data + '3,4\n')
    expect((await verdict(true)).ok).toBe(false)
    write(raw, data)
    write(path, 'Counts decreased to zero items.')
    expect((await verdict(true)).ok).toBe(false)
    expect(fx.get(task.id).subgoals[0].status).toBe('verifying')
    expect((await verdict(false)).ok).toBe(true)
    expect(fx.get(task.id).subgoals[0].status).toBe('open')
  })
})
