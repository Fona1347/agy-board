import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { latestReviewState } from '../src/core/review-receipt.ts'
import { createRunnerFixture } from './runner-fixture.ts'
import { request } from './research-fixture.ts'

describe('A recurring task accepts only this round and opens the next with fresh checks', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  const day = (d: number, h = 8) => new Date(2031, 0, d, h).getTime()
  const schedule = { enabled: true, mode: 'cron', cron: '0 8 * * *', action: 'dispatch', sessionMode: 'new' } as const
  const base = { title: 'Daily totals', workspaceId: 'fixture', schedule }
  let now: number
  beforeEach(() => {
    now = day(3, 7)
    fx = createRunnerFixture({ now: () => now })
  })
  afterEach(async () => fx.cleanup())

  it.each(['file', 'command', 'step-review', 'task-review'] as const)(
    'runs four approved rounds without exhausting the %s gate or retaining the old verdict', async kind => {
      const { get, service, call, stop, asCaller } = fx
      const flags = kind === 'command' ? { verifyCmd: 'node -e "process.exit(process.env.CI ? 0 : 1)"' }
        : kind === 'file' ? { expectedRefs: ['totals.txt'] }
          : kind === 'step-review' ? { kind: 'acceptance' as const } : {}
      const { id } = service.createTask({ ...base, subgoals: [{ id: 'w', title: 'Check totals', ...flags }] })
      const approval = get(id).approvalDigest
      const events = () => service.listTaskEvents(id).filter(e => e.kind === 'cycle_accepted')
      for (let round = 1; round <= 4; round++) {
        expect((await service.runSchedulerTick(now = day(2 + round))).firedSchedules).toEqual([id])
        const worker = get(id).executions.find(e => e.endedAt === undefined)?.conversationId
        if (!worker) throw new Error('No worker assigned for this round.')
        asCaller(worker)
        writeFileSync(join(fx.workspace, 'totals.txt'), String(round))
        expect((await call('board_subgoal_update', { taskId: id, subgoalId: 'w', status: 'done' })).ok).toBe(true)
        stop(worker)
        if (kind === 'step-review') {
          const [reviewer] = await service.drainBatons()
          expect(reviewer).toBeTruthy()
          asCaller(reviewer)
          expect((await call('board_subgoal_verdict', {
            taskId: id, subgoalId: 'w', pass: true, summary: 'Read the totals',
          })).ok).toBe(true)
          stop(reviewer)
        } else if (kind === 'task-review') {
          const { conversationId } = await service.dispatchAdversarialReview(id)
          const transcriptPath = join(fx.root, 'review.jsonl')
          writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'PASS\nChecked totals' }))
          stop(conversationId, { transcriptPath })
        }
        const before = get(id)
        if (kind.endsWith('review')) expect(latestReviewState(before)).toMatchObject({ passed: true, current: true })
        if (kind !== 'task-review') expect(before.subgoals[0].attemptCount).toBe(1)
        const next = service.completeScheduleCycle(id, {}, 'ui', before.scheduleReceipt)
        expect(next.planRevision).toBe(before.planRevision + 1)
        expect(next.subgoals[0]).toMatchObject({ status: 'open', attemptCount: 0 })
        expect(next.subgoals[0].lastGateReceipt).toBeUndefined()
        expect(next.subgoals[0].closedAt).toBeUndefined()
        expect(next.approvalDigest).toBe(approval)
        if (kind === 'command') expect(next.subgoals[0].commandApproved).toBe(true)
        if (kind.endsWith('review')) expect(latestReviewState(next)).toMatchObject({ passed: false, current: false })
        expect(next.executions).toEqual(before.executions)
        expect(next.schedule).toMatchObject({ runCount: round, nextRunAt: day(3 + round) })
        const accepted = events()
        expect(accepted).toHaveLength(round)
        const record = accepted.find(e => e.payload.round === round)!
        expect(record.payload.planRevision).toBe(before.planRevision)
        if (kind !== 'task-review') expect(record.payload.checks).toMatchObject([
          { id: 'w', attemptCount: 1, receipt: { passed: true } },
        ])
      }
    },
  )

  it('retires a whole-task PASS even when the task has no steps and its content is unchanged', async () => {
    const { id } = fx.service.createTask({ ...base, phase: 'needs_you', subPhase: 'review' })
    const { conversationId } = await fx.service.dispatchAdversarialReview(id)
    const transcriptPath = join(fx.root, 'review.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'PASS\nCounts checked' }))
    fx.stop(conversationId, { transcriptPath })
    expect(latestReviewState(fx.get(id))?.passed).toBe(true)
    const next = fx.service.completeScheduleCycle(id)
    expect(latestReviewState(next)).toMatchObject({ passed: false, current: false })
    expect(next.conversations.find(c => c.conversationId === conversationId)?.review?.verdict).toBe('PASS')
  })

  it('keeps evidence on the accepted round only, and checks inputs afresh on the next submission', async () => {
    const { service, workspace, get, call, asCaller, stop } = fx
    const spec = request()
    spec.template.stages = spec.template.stages.filter(stage => stage.role === 'writing')
    writeFileSync(join(workspace, 'trial.csv'), 'day,count\n1,2\n')
    const { id } = service.instantiateResearch(spec)
    service.transitionPhase(id, 'todo', { subPhase: 'ready' })
    service.setTaskSchedule(id, schedule)
    const [step] = get(id).subgoals
    const { conversationId } = await service.dispatchTask(id)
    asCaller(conversationId)
    writeFileSync(join(workspace, step.sandboxDir!, step.expectedRefs![0]), 'Two entries.')
    expect((await call('board_subgoal_update', { taskId: id, subgoalId: step.id, status: 'done' })).ok).toBe(true)
    stop(conversationId)
    const [reviewer] = await service.drainBatons()
    asCaller(reviewer)
    expect((await call('board_subgoal_verdict', {
      taskId: id, subgoalId: step.id, pass: true, summary: 'Verified the count.',
    })).ok).toBe(true)
    stop(reviewer)
    const before = get(id)
    expect(before.subgoals[0].inputFingerprints).toHaveLength(1)
    expect(before.subgoals[0].reviewLedger?.round).toBe(1)
    const after = service.completeScheduleCycle(id)
    expect(after.subgoals[0].reviewLedger).toBeUndefined()
    expect(after.subgoals[0].inputFingerprints).toBeUndefined()
    expect(after.subgoals[0].research).toEqual(step.research)
    expect(after.refs).toEqual(before.refs)
    const event = service.listTaskEvents(id).find(e => e.kind === 'cycle_accepted')
    expect(event?.payload.checks).toMatchObject([{
      id: step.id, ledger: before.subgoals[0].reviewLedger, inputs: before.subgoals[0].inputFingerprints,
    }])
    writeFileSync(join(workspace, 'trial.csv'), 'day,count\n1,3\n')
    await service.runSchedulerTick(now = day(3))
    expect(get(id).subgoals[0].staleInputs).toBeUndefined()
    expect(get(id).subgoals[0].status).toBe('in_progress')
  })

  it.each(['draft', 'backlog', 'closed', 'paused', 'mcp'] as const)(
    'does not use force acceptance to release a %s task or bypass human control', kind => {
      const { id } = fx.service.createTask({ ...base, subgoals: [{ title: 'Verify' }] })
      if (kind === 'draft' || kind === 'backlog') fx.service.transitionPhase(id, 'todo', { subPhase: kind })
      if (kind === 'closed') fx.service.transitionPhase(id, 'closed', { subPhase: 'done', force: true })
      if (kind === 'paused') fx.service.transitionPhase(id, 'on_hold', { subPhase: 'paused' })
      const before = fx.get(id)
      expect(() => fx.service.completeScheduleCycle(id, { force: true }, kind === 'mcp' ? 'mcp' : 'ui'))
        .toThrow(/draft-not-approved|schedule-inactive|human-override-required/)
      expect(fx.get(id)).toEqual(before)
    },
  )

  it('does not reset a live or parked selection before its explicit release', async () => {
    const { service, get } = fx
    const { id } = service.createTask({ ...base, subgoals: [{ id: 'a', title: 'Collect' }, { id: 'b', title: 'Report' }] })
    const active = await service.startRunScope(id, { startSubgoalId: 'a', endSubgoalId: 'a' })
    const worker = active.executions[0].conversationId!
    expect(() => service.completeScheduleCycle(id, { force: true })).toThrow(/scope-active/)
    fx.asCaller(worker)
    expect((await fx.call('board_subgoal_update', { taskId: id, subgoalId: 'a', status: 'done' })).ok).toBe(true)
    fx.stop(worker)
    expect(get(id).runScope?.finishedAt).toBeDefined()
    expect(() => service.completeScheduleCycle(id, { force: true })).toThrow(/scope-active/)
    expect(get(id).subgoals.map(s => s.status)).toEqual(['done', 'open'])
    expect(get(id).runScope).toEqual(expect.objectContaining({ id: active.runScope!.id }))
  })
})
