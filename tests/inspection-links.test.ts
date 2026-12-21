import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { latestReviewState } from '../src/core/review-receipt.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { planStop } from '../src/host/goal-runner.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Link editing and independent inspection', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  function write(conversationId: string, parentConversationId?: string) {
    return fx.service.handleHookEvent({ hookEventName: 'PreToolUse', conversationId, parentConversationId,
      toolCall: { name: 'write_to_file', args: { TargetFile: 'totals.csv' } } }).decision
  }

  async function inspect(role: string) {
    const { service } = fx
    if (role === 'planner') {
      const { id } = service.createTask({ title: 'Plan totals', workspaceId: 'fixture', subPhase: 'idea' })
      return service.dispatchPlanner(id)
    }
    const { id } = service.createTask({ title: 'Review totals', workspaceId: 'fixture', phase: 'needs_you', subPhase: 'review' })
    return service.dispatchAdversarialReview(id)
  }

  function detach(action: string, id: string, conversationId: string, subgoalId = '') {
    const { service } = fx
    const input = { conversationId, subgoalId, role: 'reference' as const }
    if (action === 'role') service.updateConversationMeta(id, input)
    if (action === 'link') service.linkConversation(id, input)
    if (action === 'unlink') service.unlinkConversation(id, conversationId, subgoalId)
    if (action === 'delete') service.deleteTask(id)
    if (action === 'batch') service.batchTasks({ taskIds: [id], action: 'delete' })
  }

  const edits = ['unlink', 'role', 'link']
  describe.each(['planner', 'reviewer'])('%s', (role) => {
    it.each([...edits, 'delete', 'batch'])('keeps a detached inspection read-only through its own Stop after %s', async (action) => {
      const { task, conversationId } = await inspect(role)
      const other = fx.service.createTask({ title: 'Unrelated card' })
      detach(action, task.id, conversationId)
      if (edits.includes(action)) {
        expect(fx.get(task.id).conversations.some((c) => c.role === role)).toBe(false)
        expect(fx.get(task.id).plannerConversationId).toBeUndefined()
      }
      expect(write(conversationId)).toBe('deny')
      expect(write('child', conversationId)).toBe('deny')
      fx.asCaller(conversationId)
      expect((await fx.call('board_update', { taskId: other.id, title: 'Changed' })).ok).toBe(false)
      fx.stop('child', { parentConversationId: conversationId })
      fx.stop(conversationId, { fullyIdle: false })
      expect(write(conversationId)).toBe('deny')
      fx.stop(conversationId)
      expect(write(conversationId)).toBe('allow')
      expect(fx.get(other.id).title).toBe('Unrelated card')
    })

    it('can be detached after its Stop without indefinitely fencing the chat', async () => {
      const { task, conversationId } = await inspect(role)
      fx.stop(conversationId)
      expect(fx.get(task.id).executions).toEqual([])
      expect(write(conversationId)).toBe('deny')
      detach('unlink', task.id, conversationId)
      expect(write(conversationId)).toBe('allow')
    })

    it.each(['role', 'delete'])('releases a Stop read just before a concurrent %s operation', async (action) => {
      const { task, conversationId } = await inspect(role)
      const db = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
      try {
        const other = new BoardService(db, fx.paths, { agentBridge: fx.bridge })
        const plan = planStop(db, { conversationId, fullyIdle: true }, Date.now())
        detach(action, task.id, conversationId)
        expect(write(conversationId)).toBe('deny')
        other.applyStop(plan)
        other.flushHookEffects()
        expect(write(conversationId)).toBe('allow')
      } finally { db.close() }
    })

    it('observes the matching Stop during archival without starting new work', async () => {
      const { task, conversationId } = await inspect(role)
      fx.service.archiveTask(task.id)
      fx.stop(conversationId, { terminationReason: 'ERROR' })
      const restored = fx.service.restoreTask(task.id)
      expect(restored.conversations.at(-1)?.inspectionState).toBe('ended')
      if (role === 'reviewer') expect(restored.conversations.at(-1)?.review?.exit).toBe('interrupted')
      detach('unlink', task.id, conversationId)
      expect(write(conversationId)).toBe('allow')
      expect(fx.get(task.id).executions).toEqual([])
    })

    it('preserves the original role when adding handoff metadata or receiving a conflicting preparation ID', async () => {
      const { task, conversationId } = await inspect(role)
      fx.service.linkConversation(task.id, { conversationId, summary: 'Check the totals', includeInHandoff: true })
      expect(fx.get(task.id).conversations.at(-1)).toMatchObject({ role, inspectionState: 'open', includeInHandoff: true })
      const other = fx.service.createTask({ title: 'Check receipts', workspaceId: 'fixture', taskKind: 'human' })
      fx.bridge.startConversation = async () => ({ conversationId, raw: {} })
      await expect(fx.service.dispatchPrepConversation(other.id, { prompt: 'Prepare checklist' })).rejects.toThrow(/prep-conflict/)
      expect(write(conversationId)).toBe('deny')
      expect(fx.get(other.id).conversations).toEqual([])
    })

    it('does not assign an inspector as a worker by ID or by a conflicting host response', async () => {
      const { conversationId } = await inspect(role)
      const other = fx.service.createTask({ title: 'Unrelated card', workspaceId: 'fixture' })
      const count = fx.launches.length
      await expect(fx.service.dispatchTask(other.id, { mode: 'resume', conversationId })).rejects.toThrow(/session-busy/)
      expect(fx.launches).toHaveLength(count)
      fx.bridge.startConversation = async () => ({ conversationId, raw: {} })
      await expect(fx.service.dispatchTask(other.id, { mode: 'new' })).rejects.toThrow(/session-busy/)
      expect(fx.get(other.id).executions.some((e) => e.conversationId === conversationId)).toBe(false)
      expect(write(conversationId)).toBe('deny')
    })
  })

  async function stepReview() {
    const { service, stop, call, asCaller } = fx
    const { id } = service.createTask({ title: 'Check records', workspaceId: 'fixture',
      subgoals: [{ id: 'judge', title: 'Check totals', kind: 'review' }] })
    const worker = (await service.dispatchTask(id)).conversationId
    asCaller(worker)
    expect((await call('board_subgoal_update', { taskId: id, subgoalId: 'judge', status: 'done' })).ok).toBe(true)
    stop(worker)
    const [reviewer] = await service.drainBatons()
    asCaller(reviewer)
    return { id, reviewer }
  }

  it.each(edits)('preserves review evidence during %s through pending, submitted and human decisions', async (action) => {
    const { id, reviewer } = await stepReview()
    const remove = () => detach(action, id, reviewer, 'judge')
    expect(remove).toThrow(/review-in-use/)
    fx.service.updateConversationMeta(id, { conversationId: reviewer, subgoalId: 'judge', includeInHandoff: true })
    const verdict = { pass: true, summary: 'Checked all rows' }
    expect((await fx.call('board_subgoal_verdict', { taskId: id, subgoalId: 'judge', ...verdict })).ok).toBe(true)
    expect(remove).toThrow(/review-in-use/)
    fx.stop(reviewer, { terminationReason: 'ERROR' })
    expect(fx.get(id).subgoals[0].lastGateReceipt?.reviewState).toBe('needs_human')
    expect(remove).toThrow(/review-in-use/)
    await fx.service.confirmStepReview(id, 'judge', verdict)
    expect(remove).not.toThrow()
    expect(fx.get(id).subgoals[0].status).toBe('done')
  })

  function submit(conversationId: string, content: string) {
    const transcriptPath = join(fx.root, 'opinion.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content }))
    fx.stop(conversationId, { transcriptPath })
    fx.service.flushHookEffects()
  }

  it('cannot turn a manually labelled or reassigned chat into a verified PASS', async () => {
    const { service } = fx
    const { id } = service.createTask({ title: 'Review totals', phase: 'needs_you', subPhase: 'review' })
    service.linkConversation(id, { role: 'reviewer', conversationId: 'label', summary: 'PASS' })
    expect(latestReviewState(fx.get(id))?.passed).not.toBe(true)
    service.linkConversation(id, { role: 'reference', conversationId: 'source', summary: 'PASS' })
    service.updateConversationMeta(id, { role: 'reviewer', conversationId: 'source' })
    expect(latestReviewState(fx.get(id))?.passed).not.toBe(true)
    expect(write('source')).toBe('deny')
    service.unlinkConversation(id, 'source')
    expect(write('source')).toBe('allow')
  })

  it.each(edits)('cannot revive a superseded PASS by relinking history or using %s on a later objection', async (action) => {
    const { task, conversationId } = await inspect('reviewer')
    submit(conversationId, 'PASS')
    const next = await fx.service.dispatchAdversarialReview(task.id)
    submit(next.conversationId, 'BLOCKING: Missing rows')
    fx.service.linkConversation(task.id, { conversationId, role: 'reviewer', includeInHandoff: true })
    expect(latestReviewState(fx.get(task.id))?.verdict).toBe('BLOCKING')
    detach(action, task.id, next.conversationId)
    expect(latestReviewState(fx.get(task.id))?.passed).not.toBe(true)
    const retry = await fx.service.dispatchAdversarialReview(task.id)
    submit(retry.conversationId, 'PASS')
    expect(latestReviewState(fx.get(task.id))?.passed).toBe(true)
  })

  it('does not reclassify an active worker as a read-only inspector', async () => {
    const { service } = fx
    const { id } = service.createTask({ title: 'Produce totals', workspaceId: 'fixture' })
    const { conversationId } = await service.dispatchTask(id)
    const other = service.createTask({ title: 'Review output' })
    expect(() => service.linkConversation(other.id, { role: 'reviewer', conversationId })).toThrow(/session-busy/)
    expect(() => service.updateConversationMeta(id, { role: 'planner', conversationId })).toThrow(/session-busy/)
    expect(fx.get(id).conversations.at(-1)?.role).toBe('primary')
    expect(fx.get(other.id).conversations).toEqual([])
  })
})
