import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveTaskCta } from '../src/client/cta.ts'
import { latestReviewState, parseReviewVerdict } from '../src/core/review-receipt.ts'
import { createRunnerFixture } from './runner-fixture.ts'

const plan = {
  title: '修正报表汇总误差',
  description: '旧报表重复计数 → 按日期行去重并生成报表 → 对照原始记录核验汇总值',
  nextAction: '按日期查找重复行',
  tags: ['dev', 'new-unapproved-tag'],
  subgoals: [
    { id: 'scan', title: '检查输入', detail: '找出重复日期', expectedRefs: ['dates.csv'] },
    { id: 'report', title: '生成汇总', stepPrompt: '导出明细', verifyCmd: 'node --version', dependencies: ['scan'] },
  ],
}

describe('Wave 3 · read-only planner and independent review', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture({ defaultModel: 'review-pro' }) })
  afterEach(async () => fx.cleanup())

  it('binds a single planner to the original idea, prevents mutation and compiles an approved-tag draft with a final barrier', async () => {
    const { service, get, launches, call, asCaller, stop } = fx
    const task = service.createTask({ title: '把报表算对', workspaceId: 'fixture', subPhase: 'idea' })
    expect(task.approvedAt).toBeUndefined()
    await expect(service.dispatchTask(task.id)).rejects.toThrow(/draft-not-approved/)
    const { conversationId } = await service.dispatchPlanner(task.id)
    expect(launches[0].prompt).toContain('plan_to_board')
    expect(get(task.id).conversations.at(-1)?.role).toBe('planner')
    const check = (name: string, args = {}, child = false) => service.handleHookEvent({
      hookEventName: 'PreToolUse', conversationId: child ? 'conv-child' : conversationId,
      parentConversationId: child ? conversationId : undefined, toolCall: { name, args },
    })
    expect(check('grep_search').decision).toBe('allow')
    for (const tool of ['run_command', 'edit_file', 'write_file', 'apply_patch', 'board_update', 'board_dispatch']) {
      expect(check(tool).decision).toBe('deny')
      expect(check(tool, {}, true).decision).toBe('deny')
    }
    expect(check('mcp_agy-board_plan_to_board', { taskId: task.id }).decision).toBe('allow')
    expect(check('plan_to_board', { taskId: 'other' }).decision).toBe('deny')
    expect((await call('plan_to_board', { taskId: task.id, ...plan })).error).toContain('planner-mismatch')
    asCaller(conversationId)
    expect((await call('board_update', { taskId: task.id, title: 'Mutate' })).error).toContain('read-only-session')
    const result = await call('plan_to_board', plan)
    expect(result.ok).toBe(true)
    expect(result.taskId).toBe(task.id)
    const draft = get(task.id)
    expect(draft).toMatchObject({ phase: 'todo', subPhase: 'draft', title: plan.title, nextAction: plan.nextAction })
    expect(draft.tags.map((t) => t.name)).toEqual(['dev'])
    expect(draft.subgoals.at(-1)).toMatchObject({ gateMode: 'review', required: true, dependencies: ['scan', 'report'] })
    expect(draft.subgoals[1].commandApproved).toBe(false)
    expect((await call('plan_to_board', plan)).ok).toBe(false)
    stop(conversationId)
    expect(get(task.id).executions).toHaveLength(0)
    await expect(service.dispatchTask(task.id)).rejects.toThrow(/draft-not-approved/)
  })

  it('rejects malformed plans before changing the idea or leaving partial cards', async () => {
    const { call, service, db, asCaller, get } = fx
    for (const invalid of [
      { title: '题'.repeat(26) }, { title: '任务' }, { description: 'too short' },
      { description: 'Why → What → ' + 'x'.repeat(200) }, { nextAction: ' ' }, { subgoals: [] },
      { subgoals: [{ title: 'No proof' }] }, { subgoals: [{ title: 'Cycle', expectedRefs: ['a'], dependencies: ['missing'] }] },
    ]) expect((await call('plan_to_board', { ...plan, ...invalid })).ok).toBe(false)
    expect(db.listTasks()).toHaveLength(0)
    const idea = service.createTask({ title: 'Check totals', subPhase: 'idea' })
    asCaller((await service.dispatchPlanner(idea.id)).conversationId)
    expect((await call('plan_to_board', { ...plan, subgoals: [{ title: 'Bad path', expectedRefs: ['../root'] }] })).ok).toBe(false)
    expect(get(idea.id)).toMatchObject({ subPhase: 'idea', title: 'Check totals', subgoals: [] })
  })

  async function submitForReview(taskId: string, worker: string) {
    fx.asCaller(worker)
    const done = await fx.call('board_subgoal_update', { taskId, subgoalId: 'review', status: 'done' })
    expect(done).toMatchObject({ ok: true, subPhase: 'verifying', stop: true })
    expect(fx.get(taskId).subgoals.at(-1)?.status).toBe('verifying')
    expect(await fx.service.drainBatons()).toEqual([])
    fx.stop(worker)
    const [reviewer] = await fx.service.drainBatons()
    expect(reviewer).toBeTruthy()
    expect(reviewer).not.toBe(worker)
    expect(fx.launches.at(-1)?.prompt).toContain('board_subgoal_verdict')
    return reviewer
  }

  async function start() {
    const task = fx.service.createTask({ title: 'Review report', workspaceId: 'fixture', subgoals: [
      { id: 'review', title: 'Independent check', kind: 'acceptance' },
    ] })
    const { conversationId } = await fx.service.dispatchTask(task.id)
    return { taskId: task.id, worker: conversationId, reviewer: await submitForReview(task.id, conversationId) }
  }

  it('accepts only the assigned clean reviewer once and never overwrites a verdict from transcript text', async () => {
    const { taskId, worker, reviewer } = await start()
    const { service, get, call, asCaller, root, stop } = fx
    const args = { taskId, subgoalId: 'review', pass: true, summary: 'Totals verified against input.' }
    expect((await call('board_subgoal_verdict', args)).error).toContain('reviewer-mismatch')
    expect(get(taskId).executions[0].conversationId).toBe(worker)
    asCaller(reviewer)
    expect((await call('board_subgoal_update', { taskId, subgoalId: 'review', status: 'done' })).ok).toBe(false)
    expect((await call('board_subgoal_verdict', { ...args, taskId: 'other' })).ok).toBe(false)
    expect(service.handleHookEvent({ hookEventName: 'PreToolUse', conversationId: reviewer, toolCall: { name: 'run_command' } }).decision).toBe('deny')
    expect((await call('board_subgoal_verdict', args)).subPhase).toBe('review')
    expect((await call('board_subgoal_verdict', args)).error).toContain('reviewer-mismatch')
    const transcriptPath = join(root, 'review.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'A generic reply' }))
    stop(reviewer, { transcriptPath })
    expect(get(taskId).subgoals[0]).toMatchObject({ status: 'done', lastGateReceipt: { reviewState: 'passed' } })
    expect(latestReviewState(get(taskId))?.passed).toBe(true)
    expect(get(taskId).conversations.at(-1)?.summary).toContain('Totals verified')
    expect(get(taskId).executions).toHaveLength(1)
  })

  it('rejects unsubstantiated verdicts, sends defects back and stops after three rejected rounds', async () => {
    const initial = await start()
    const { taskId } = initial
    const { call, asCaller, service, get, launches } = fx
    let reviewer = initial.reviewer
    for (let attempt = 1; attempt <= 3; attempt++) {
      asCaller(reviewer)
      const args = { taskId, subgoalId: 'review', pass: false }
      expect((await call('board_subgoal_verdict', args)).ok).toBe(false)
      const rejected = await call('board_subgoal_verdict', { ...args, issues: ['Missing daily delta ' + attempt] })
      expect(rejected.ok).toBe(true)
      expect(get(taskId).subgoals[0]).toMatchObject({ status: 'open', attemptCount: attempt })
      if (attempt === 3) break
      const [nextWorker] = await service.drainBatons()
      expect(launches.at(-1)?.prompt).toContain('Missing daily delta ' + attempt)
      reviewer = await submitForReview(taskId, nextWorker)
      expect(launches.at(-1)?.prompt).toContain('Missing daily delta ' + attempt)
      asCaller(initial.reviewer)
      expect((await call('board_subgoal_verdict', { ...args, pass: true })).ok).toBe(false)
    }
    expect(get(taskId)).toMatchObject({ subPhase: 'blocked', phase: 'needs_you' })
    expect(await service.drainBatons()).toEqual([])
    expect(launches).toHaveLength(6)
  })

  it.each(['hook', 'transcript'])('requires a human when reviewer downgrade is discovered through %s', async (channel) => {
    const { service, asCaller, call, get, root, stop } = fx
    const { taskId, reviewer } = await start()
    asCaller(reviewer)
    if (channel === 'hook') service.handleHookEvent({ hookEventName: 'SessionStart', conversationId: reviewer, modelName: 'light' })
    const verdict = { taskId, subgoalId: 'review', pass: true }
    expect((await call('board_subgoal_verdict', verdict)).ok).toBe(true)
    if (channel === 'transcript') {
      const transcriptPath = join(root, 'late.jsonl')
      writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', modelName: 'light', content: 'PASS' }))
      stop(reviewer, { transcriptPath })
    }
    const held = get(taskId)
    expect(held.subPhase).toBe('needs_input')
    expect(held.subgoals[0].lastGateReceipt).toMatchObject({
      reviewState: 'needs_human', modelDowngraded: true, actualModel: 'light', requestedModel: 'review-pro',
    })
    expect((await call('board_subgoal_verdict', verdict)).ok).toBe(false)
    const checked = await service.confirmStepReview(taskId, 'review', { pass: true, summary: 'Manually checked' })
    expect(checked.subgoals[0].status).toBe('done')
    expect(checked.subPhase).toBe('review')
    expect(latestReviewState(checked)?.passed).toBe(true)
  })

  it('holds a missing verdict instead of inferring success from Stop', async () => {
    const { taskId, reviewer } = await start()
    fx.stop(reviewer)
    expect(fx.get(taskId)).toMatchObject({ subPhase: 'blocked', subgoals: [{ status: 'open' }] })
  })

  it('uses only the latest explicit verdict on the current plan for the acceptance button', () => {
    const task = fx.service.createTask({ title: 'Check summary', phase: 'needs_you', subPhase: 'review' })
    const link = { taskId: task.id, conversationId: 'review-1', role: 'reviewer' as const, linkedAt: 1 }
    expect(parseReviewVerdict('1. **Verdict**: PASS')).toBe('PASS')
    expect(parseReviewVerdict('not a PASS')).toBeUndefined()
    expect(resolveTaskCta({ ...task, conversations: [{ ...link, summary: 'PASS' }] }).action).toBe('approve_review')
    for (const summary of ['CONCERNS', 'BLOCKING', 'BLOCKING: unable to PASS', 'Pending', '']) {
      const current = { ...task, conversations: [{ ...link, summary: 'PASS' }, { ...link, summary, linkedAt: 2 }] }
      expect(resolveTaskCta(current, { reviewerPassed: true, sessionViewed: true }).action).toBe('verify_session')
    }
    expect(latestReviewState({ ...task, planRevision: 3, conversations: [{
      ...link, summary: 'PASS', review: { planRevision: 2, requestedModel: 'previous' },
    }] })?.passed).toBe(false)
  })
})
