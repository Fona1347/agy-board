import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { latestReviewState } from '../src/core/review-receipt.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { request } from './research-fixture.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Research group acceptance follows the evidence in every workspace', () => {
  const fixed = Date.now()
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture({ now: () => fixed }) })
  afterEach(async () => { vi.restoreAllMocks(); await fx.cleanup() })

  function group() {
    const { service, get, root } = fx
    const alt = join(root, 'second')
    mkdirSync(alt)
    const ws = service.registerCustomWorkspace({ rootPath: alt, name: 'Validation' })
    const parent = service.instantiateResearch({ ...request(), group: true, workspaceIds: ['fixture', ws.id] })
    const ids = parent.researchBranches!.map(b => b.id)
    for (const [i, id] of ids.entries()) {
      service.transitionPhase(id, 'todo', { subPhase: 'ready' })
      service.addTaskRef(id, { kind: 'file', target: 'outputs/' + i + '.csv' })
      service.transitionPhase(id, 'closed', { subPhase: 'done', force: true })
    }
    service.transitionPhase(parent.id, 'todo', { subPhase: 'ready' })
    const card = service.transitionPhase(parent.id, 'needs_you', { subPhase: 'review' })
    const accept = (receipt = card.planReceipt) =>
      buildBoardApiRoutes(service).find(r => r.path === '/api/tasks/transition')!.handler({
        taskId: card.id, phase: 'closed', subPhase: 'done', planReceipt: receipt,
      })
    const current = () => get(card.id)
    const projection = () => readFileSync(join(root, 'taskspace', card.id + '.md'), 'utf8')
    const child = get(ids[1])
    const output = child.refs.find(r => r.target === 'outputs/1.csv')!
    return { card, child, output, accept, current, projection }
  }

  it.each(['new', 'replace', 'remove', 'rename', 'reaccept'])('rejects stale acceptance and PASS after %s', async change => {
    const { service, root, stop, call } = fx
    const { card, child, output, current, accept } = group()
    const { conversationId } = await service.dispatchAdversarialReview(card.id)
    const transcriptPath = join(root, 'opinion.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'PASS' }))
    stop(conversationId, { transcriptPath })
    const displayed = current()
    expect(latestReviewState(displayed)?.passed).toBe(true)

    if (change === 'new') service.addTaskRef(child.id, { kind: 'file', target: 'outputs/check.csv' })
    if (change === 'replace' || change === 'remove') service.removeTaskRef(child.id, output.id)
    if (change === 'replace') service.addTaskRef(child.id, { kind: 'file', target: output.target })
    if (change === 'rename') service.updateTask(child.id, { title: 'New comparison' })
    if (change === 'reaccept') {
      service.transitionPhase(child.id, 'todo', { subPhase: 'ready' })
      service.transitionPhase(child.id, 'closed', { subPhase: 'done', force: true })
    }

    expect(current().updatedAt).toBe(displayed.updatedAt)
    expect(latestReviewState(current())).toMatchObject({ stale: true, passed: false })
    expect(() => accept(displayed.planReceipt)).toThrow(/approval-changed/)
    expect(() => service.batchTasks({
      action: 'close', taskIds: [card.id], planReceipts: { [card.id]: displayed.planReceipt! },
    })).toThrow(/approval-changed/)
    const ack = await call('board_transition', {
      taskId: card.id, phase: 'closed', subPhase: 'done', planReceipt: displayed.planReceipt,
    })
    expect(ack.error).toContain('approval-changed')
    expect(current().subPhase).toBe('review')
    accept(current().planReceipt)
    expect(current().subPhase).toBe('done')
  })

  it.each(['single', 'batch'])('refreshes the handoff after %s deletion and protects the remaining branches', mode => {
    const { child, output, accept, projection, current } = group()
    expect(projection()).toContain(output.target)
    if (mode === 'single') fx.service.deleteTask(child.id)
    else fx.service.batchTasks({ action: 'delete', taskIds: [child.id] })
    expect(projection()).not.toContain(output.target)
    expect(projection()).toContain('outputs/0.csv')
    expect(current().researchBranches).toHaveLength(1)
    expect(() => accept()).toThrow(/approval-changed/)
  })

  it('checks a concurrent branch replacement again under the write lock', () => {
    const { db, paths, bridge } = fx
    const { child, output, accept, current } = group()
    const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(peer, paths, { agentBridge: bridge, now: () => fixed })
      const begin = db.inTransaction.bind(db)
      vi.spyOn(db, 'inTransaction').mockImplementationOnce(fn => {
        other.removeTaskRef(child.id, output.id)
        return begin(fn)
      })
      expect(() => accept()).toThrow(/approval-changed/)
      expect(current().subPhase).toBe('review')
    } finally { peer.close() }
  })

  it('includes group evidence in recurring acceptance, keeping commands and pins private', () => {
    const { service } = fx
    const { card, child, output, projection, current } = group()
    service.setTaskSchedule(card.id, { enabled: true, mode: 'cron', action: 'remind', cron: '0 8 * * *', maxRuns: 3 })
    const displayed = current()
    service.addTaskRef(child.id, { kind: 'command', target: 'private command' })
    service.setUserMarks(child.id, { pin: true })
    expect(current().planReceipt).toBe(displayed.planReceipt)
    expect(current().scheduleReceipt).toBe(displayed.scheduleReceipt)
    expect(JSON.stringify(current().researchBranches)).not.toContain('private command')
    expect(projection()).not.toContain('private command')
    service.removeTaskRef(child.id, output.id)
    expect(() => service.completeScheduleCycle(card.id, {}, 'ui', displayed.scheduleReceipt)).toThrow(/schedule-changed/)
    expect(service.completeScheduleCycle(card.id, {}, 'ui', current().scheduleReceipt).subPhase).toBe('ready')
  })
})
