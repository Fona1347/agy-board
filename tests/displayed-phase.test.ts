import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { linkPreviousUndo, undoPhase } from '../src/client/plan-undo.ts'
import type { UndoActionEntry } from '../src/client/shortcuts.ts'
import { latestReviewState } from '../src/core/review-receipt.ts'
import type { TaskRecord } from '../src/core/types.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Phase changes and undo match the result being acted on', () => {
  const fixed = Date.now()
  const base = { title: 'Check totals', workspaceId: 'fixture', prompt: 'Check table A' }
  let fx: ReturnType<typeof createRunnerFixture>
  const change = (task: TaskRecord, phase: string, subPhase: string, receipt = task.planReceipt) =>
    buildBoardApiRoutes(fx.service).find(r => r.path === '/api/tasks/transition')!.handler({
      taskId: task.id, phase, subPhase, planReceipt: receipt, approvalDigest: task.approvalDigest,
    })
  const step = (before: TaskRecord, after: TaskRecord): UndoActionEntry => ({
    id: before.id, labelZh: '更改阶段', labelEn: 'Move', ...undoPhase(before, after),
  })

  beforeEach(() => { fx = createRunnerFixture({ now: () => fixed }) })
  afterEach(async () => { vi.restoreAllMocks(); await fx.cleanup() })

  it.each(['prompt', 'cycle', 'schedule', 'notes'])('protects the new approval after changing %s', async edit => {
    const { service, call, get } = fx
    const task = service.createTask({
      ...base, schedule: { mode: 'once', enabled: true, at: fixed + 120_000, action: 'dispatch' },
    })
    const { id } = task
    if (edit === 'prompt') service.updateTask(id, { prompt: 'Check table B' })
    if (edit === 'notes') service.updateTask(id, { userNotes: 'Read the last line' })
    if (edit === 'schedule') service.setTaskSchedule(id, { mode: 'once', enabled: true, at: fixed + 240_000, action: 'dispatch' })
    if (edit === 'cycle') {
      service.transitionPhase(id, 'todo', { subPhase: 'draft' })
      service.transitionPhase(id, 'todo', { subPhase: 'ready' })
    }
    const current = get(id)
    expect(task.updatedAt).toBe(current.updatedAt)
    for (const [phase, sub] of [['todo', 'draft'], ['todo', 'backlog'], ['needs_you', 'review'],
      ['closed', 'done'], ['on_hold', 'paused']]) {
      expect(() => change(task, phase, sub)).toThrow(/approval-changed/)
    }
    const ack = await call('board_transition', { taskId: id, phase: 'closed', subPhase: 'done', planReceipt: task.planReceipt })
    expect(ack.error).toContain('approval-changed')
    expect(get(id).planReceipt).toBe(current.planReceipt)
    expect(get(id).scheduleReceipt).toBe(current.scheduleReceipt)
    expect(get(id).approvedAt).toBeDefined()
    expect(get(id).schedule?.enabled).toBe(true)
  })

  it('refuses an outdated PASS after a stronger objection on the same turn', async () => {
    const { service, get, call, stop, root } = fx
    const { id } = service.createTask({ ...base, phase: 'needs_you', subPhase: 'review' })
    const { conversationId } = await service.dispatchAdversarialReview(id)
    const transcriptPath = join(root, 'opinion.jsonl')
    const submit = (content: string) => {
      writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content }))
      stop(conversationId, { transcriptPath })
      return get(id)
    }
    const passed = submit('PASS')
    expect(latestReviewState(passed)?.passed).toBe(true)
    const rejected = submit('BLOCKING — units missing')
    expect(latestReviewState(rejected)?.passed).toBe(false)
    expect(rejected.planRevision).toBe(passed.planRevision)
    expect(() => change(passed, 'closed', 'done')).toThrow(/approval-changed/)
    const result = await call('board_transition', { taskId: id, phase: 'closed', subPhase: 'done', planReceipt: passed.planReceipt })
    expect(result.error).toContain('approval-changed')
    expect(get(id).subPhase).toBe('review')
  })

  it('rejects a replacement between the initial read and the phase write lock', () => {
    const { service, db, paths, bridge, get } = fx
    const task = service.createTask(base)
    const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(peer, paths, { agentBridge: bridge, now: () => fixed })
      const begin = db.inTransaction.bind(db)
      vi.spyOn(db, 'inTransaction').mockImplementationOnce(fn => {
        other.updateTask(task.id, { prompt: 'Replaced' })
        return begin(fn)
      })
      expect(() => change(task, 'closed', 'done')).toThrow(/approval-changed/)
      expect(get(task.id)).toMatchObject({ prompt: 'Replaced', subPhase: 'ready' })
    } finally { peer.close() }
  })

  it('requires a receipt even to withdraw, but pinning does not change it', () => {
    const task = fx.service.createTask(base)
    expect(() => change(task, 'todo', 'draft', '')).toThrow(/approval-changed/)
    fx.service.setUserMarks(task.id, { pin: true })
    change(task, 'todo', 'draft')
    expect(fx.get(task.id).approvedAt).toBeUndefined()
  })

  it('links consecutive undo only across adjacent versions of the same task', () => {
    const { service, get } = fx
    const draft = service.createTask(base, 'mcp')
    const first = service.transitionPhase(draft.id, 'todo', { subPhase: 'ready' })
    const unrelated = service.createTask(base)
    const stack = [step(draft, first), step(unrelated, unrelated)]
    const returned = service.transitionPhase(draft.id, 'todo', { subPhase: 'draft' })
    const restored = service.transitionPhase(draft.id, 'todo', { subPhase: 'ready' })
    const rebased = linkPreviousUndo(stack, step(first, returned), restored)
    expect(rebased[0].plan?.after.planReceipt).toBe(restored.planReceipt)
    expect(rebased[1]).toBe(stack[1])
    expect(stack[0].plan?.after.planReceipt).toBe(first.planReceipt)
    const edited = service.updateTask(draft.id, { prompt: 'Check a different table' })
    const second = service.transitionPhase(draft.id, 'todo', { subPhase: 'draft' })
    service.transitionPhase(draft.id, 'todo', { subPhase: 'ready' })
    expect(linkPreviousUndo(rebased, step(edited, second), get(draft.id))).toBe(rebased)
    expect(() => change(rebased[0].plan!.after, 'todo', 'draft')).toThrow(/approval-changed/)
    expect(get(draft.id).prompt).toBe('Check a different table')
  })
})
