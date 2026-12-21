import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveTaskCta } from '../src/client/cta.ts'
import { latestReviewState, parseReviewVerdict } from '../src/core/review-receipt.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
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

  it('publishes the subgoals-only example on the first call and leaves review to the owner', async () => {
    const { service, launches, asCaller, call, get } = fx
    const idea = service.createTask({
      title: 'Index project documents', workspaceId: 'fixture', subPhase: 'idea',
      prompt: 'Include only public sources.', userNotes: 'Keep the original filenames.',
    })
    asCaller((await service.dispatchPlanner(idea.id)).conversationId)
    const example = launches[0].prompt.split('\n').find(line => line.startsWith('{"subgoals":'))
    expect(example).toBeDefined()
    const submission = JSON.parse(example!)
    expect(Object.keys(submission)).toEqual(['subgoals'])
    expect(submission.subgoals).toHaveLength(1)
    expect(Object.keys(submission.subgoals[0])).toEqual(['title', 'detail', 'expectedRefs'])
    const result = await call('plan_to_board', submission)
    expect(result).toMatchObject({ ok: true, taskId: idea.id })
    const draft = get(idea.id)
    expect(draft).toMatchObject({
      workspaceId: idea.workspaceId, workspacePath: idea.workspacePath, prompt: idea.prompt, userNotes: idea.userNotes,
      phase: 'todo', subPhase: 'draft', planRevision: 1, executions: [],
    })
    expect(draft.subgoals).toHaveLength(2)
    const [work, review] = draft.subgoals
    expect(work.expectedRefs?.length).toBeGreaterThan(0)
    expect(review).toMatchObject({ gateMode: 'review', dependencies: [work.id], required: true, expectedRefs: work.expectedRefs })
    expect(review.detail).toContain(work.detail)
    expect(draft.title).toBe(idea.title)
    expect(draft.nextAction).toBe(work.title)
    expect(draft.description).toContain(idea.title + ' → ' + work.title + ' → ' + review.title)
    expect(fx.service.listTaskEvents(idea.id).some(e => e.kind === 'planner_rejected')).toBe(false)
    expect(draft.approvedAt).toBeUndefined()
  })

  const malformed = [[-1, null], [], [null, null, null], [plan.subgoals[0], null], null, undefined].map(subgoals => ({ subgoals }))
  it.each(malformed)('rejects malformed steps ($subgoals), then accepts one corrected plan', async ({ subgoals }) => {
    const { service, asCaller, get, tool, call, db } = fx
    const idea = service.createTask({ title: 'Compare monthly totals', workspaceId: 'fixture', subPhase: 'idea' })
    const { conversationId } = await service.dispatchPlanner(idea.id)
    asCaller(conversationId)
    const before = get(idea.id)
    // A previous planner sent a full text contract and replace=true, but no work objects.
    const args = {
      ...plan, taskId: idea.id, workspaceId: idea.workspaceId, workspacePath: idea.workspacePath,
      replace: true, prompt: 'Compare both periods, write dates.csv, summarize differences, then request an independent check.',
    }
    const rejected = await tool('plan_to_board', { ...args, subgoals })
    expect(rejected.isError).toBe(true)
    const message = (rejected.content as Array<{ text: string }>)[0].text
    expect(message).toContain('subgoals')
    expect(message).toContain('title')
    expect(message).toContain('expectedRefs')
    expect(get(idea.id)).toMatchObject({
      title: idea.title, prompt: idea.prompt, subPhase: 'idea', plannerConversationId: conversationId,
      planRevision: before.planRevision, subgoals: [], executions: [],
    })
    const corrected = { ...args, subgoals: [...plan.subgoals, {
      id: 'audit', title: 'Check the totals independently', gateMode: 'review', dependencies: ['scan', 'report'],
    }] }
    expect(await call('plan_to_board', corrected)).toMatchObject({ ok: true, taskId: idea.id })
    const draft = get(idea.id)
    expect(draft.subgoals.map(s => s.id)).toEqual(['scan', 'report', 'audit'])
    expect(draft.subgoals[1].commandApproved).toBe(false)
    expect(draft).toMatchObject({ subPhase: 'draft', executions: [] })
    expect(draft.approvedAt).toBeUndefined()
    expect((await call('plan_to_board', corrected)).ok).toBe(false)
    expect(db.listTasks()).toHaveLength(1)
  })

  it('requires work for new and replacement plans but keeps existing steps on a legacy metadata edit', async () => {
    const { call, tool, get, db } = fx
    const errorFor = async (args: Record<string, unknown>) => {
      const r = await tool('plan_to_board', args)
      expect(r.isError).toBe(true)
      expect((r.content as Array<{ text: string }>)[0].text).toContain('subgoals')
    }
    await errorFor({ prompt: 'Write a report and check it.' })
    expect(db.listTasks()).toHaveLength(0)
    const { taskId } = await call('plan_to_board', plan)
    const original = get(taskId)
    await errorFor({ taskId, replace: true, nextAction: 'Overwrite' })
    await errorFor({ taskId, subgoals: [], nextAction: 'Overwrite' })
    expect(get(taskId)).toMatchObject({
      planRevision: original.planRevision, nextAction: original.nextAction, subgoals: original.subgoals,
    })
    const updated = await call('plan_to_board', { taskId, nextAction: 'Check the dates again' })
    expect(updated.ok).toBe(true)
    const kept = get(taskId)
    expect(kept.nextAction).toBe('Check the dates again')
    expect(kept.subgoals.map(s => s.id)).toEqual(original.subgoals.map(s => s.id))
    expect(kept.subgoals[1]).toMatchObject({ verifyCmd: 'node --version', commandApproved: false })
    expect(kept.approvedAt).toBeUndefined()
  })

  it('rejects malformed plans before changing the idea or leaving partial cards', async () => {
    const { call, tool, service, db, asCaller, get } = fx
    expect((await tool('plan_to_board', { ...plan, subgoals: [] })).isError).toBe(true)
    for (const invalid of [
      { title: '题'.repeat(26) }, { title: '任务' }, { description: 'too short' },
      { description: 'Why → What → ' + 'x'.repeat(200) }, { nextAction: ' ' }, { subgoals: undefined },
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
    expect(fx.get(taskId).subgoals.find((sg) => sg.id === 'review')?.status).toBe('verifying')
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
    stop(reviewer, { terminationReason: 'ERROR' })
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

  it.each([true, false])('keeps the pending review if the material changed before confirmation (pass=%s)', async pass => {
    const { service, asCaller, call, get, stop, launches } = fx
    const { taskId, reviewer } = await start()
    asCaller(reviewer)
    service.handleHookEvent({ hookEventName: 'SessionStart', conversationId: reviewer, modelName: 'light' })
    expect((await call('board_subgoal_verdict', { taskId, subgoalId: 'review', pass: true })).ok).toBe(true)
    stop(reviewer)
    const shown = get(taskId)
    const route = buildBoardApiRoutes(service).find(r => r.path === '/api/tasks/review/confirm')!
    const confirm = (planReceipt?: string) => route.handler({
      taskId, subgoalId: 'review', planReceipt, pass, summary: pass ? 'Verified' : 'Missing column',
    })
    const before = launches.length
    service.addTaskRef(taskId, { kind: 'file', target: 'updated.csv' })
    await expect(confirm()).rejects.toThrow(/approval-changed/)
    await expect(confirm(shown.planReceipt)).rejects.toThrow(/approval-changed/)
    expect(get(taskId).subgoals[0]).toMatchObject({
      status: 'verifying', lastGateReceipt: { reviewState: 'needs_human' },
    })
    expect(await service.drainBatons(taskId)).toEqual([])
    expect(launches).toHaveLength(before)
    await confirm(get(taskId).planReceipt)
    expect(get(taskId).subgoals[0].status).toBe(pass ? 'done' : 'open')
    expect(await service.drainBatons(taskId)).toHaveLength(pass ? 0 : 1)
  })

  async function reviewBeforeContinuation() {
    const { id: taskId } = fx.service.createTask({ title: 'Check before writing', workspaceId: 'fixture', subgoals: [
      { id: 'review', title: 'Verify results', gateMode: 'review' },
      { id: 'write', title: 'Write report', dependencies: ['review'] },
    ] })
    const worker = await fx.service.dispatchTask(taskId)
    const reviewer = await submitForReview(taskId, worker.conversationId)
    fx.asCaller(reviewer)
    const args = { taskId, subgoalId: 'review', pass: true, summary: 'Totals checked.' }
    expect((await fx.call('board_subgoal_verdict', args)).ok).toBe(true)
    expect((await fx.call('board_subgoal_verdict', args)).error).toContain('reviewer-mismatch')
    expect(await fx.service.drainBatons(taskId)).toEqual([])
    expect(fx.get(taskId).subgoals[0].status).toBe('verifying')
    expect(latestReviewState(fx.get(taskId))?.passed).toBe(false)
    fx.asCaller('unrelated')
    expect((await fx.call('board_ref_add', { taskId, target: 'not-from-this-worker.csv' })).error).toContain('execution-owner')
    await expect(fx.service.dispatchTask(taskId)).rejects.toThrow(/review-pending/)
    return { taskId, reviewer }
  }

  it('releases the next worker once after the reviewer stops, including from a different service', async () => {
    const { taskId, reviewer } = await reviewBeforeContinuation()
    const { paths, bridge, get, stop, service } = fx
    const peer = new BoardDatabase(paths.dbPath, { recoverOrphans: false })
    try {
      const other = new BoardService(peer, paths, { agentBridge: bridge })
      expect(await other.drainBatons()).toEqual([])
      stop(reviewer, { modelName: 'review-pro' })
      service.flushHookEffects()
      stop(reviewer)
      const started = (await Promise.all([other.drainBatons(), service.drainBatons()])).flat()
      expect(started).toHaveLength(1)
      expect(get(taskId).subgoals[0].lastGateReceipt).toMatchObject({
        passed: true, reviewState: 'passed', actualModel: 'review-pro', summary: 'Totals checked.',
      })
      expect(get(taskId).executions.at(-1)?.conversationId).toBe(started[0])
    } finally { peer.close() }
  })

  it('does not let a later execution hide a downgrade first disclosed by the reviewer Stop', async () => {
    const { taskId, reviewer } = await reviewBeforeContinuation()
    const { root, stop, service, get } = fx
    const transcriptPath = join(root, 'final-model.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', modelName: 'light', content: 'PASS' }))
    stop(reviewer, { transcriptPath })
    expect(await service.drainBatons()).toEqual([])
    const held = get(taskId)
    expect(held.executions).toHaveLength(1)
    expect(held.subgoals[0]).toMatchObject({ status: 'verifying', lastGateReceipt: {
      reviewState: 'needs_human', actualModel: 'light', modelDowngraded: true, passed: false,
    } })
    expect(held.subPhase).toBe('needs_input')
    await service.confirmStepReview(taskId, 'review', { pass: true })
    expect(await service.drainBatons()).toHaveLength(1)
    expect(get(taskId).subgoals[0].status).toBe('done')
  })

  it.each(['hook', 'transcript', 'metadata', 'early'])('retains a reviewer mismatch from %s despite later model echoes', async (signal) => {
    const { taskId, reviewer } = await reviewBeforeContinuation()
    const { root, service, stop, get } = fx
    const transcriptPath = join(root, 'signals.jsonl')
    const messages = [
      { type: 'PLANNER_RESPONSE', modelName: ['hook', 'early'].includes(signal) ? 'review-pro' : 'light', content: 'PASS' },
    ]
    if (signal === 'metadata') messages.push({ type: 'METADATA', modelName: 'review-pro', content: '' })
    if (signal === 'early') {
      service.handleHookEvent({ hookEventName: 'SessionStart', conversationId: reviewer, modelName: 'light' })
      service.handleHookEvent({ hookEventName: 'PreToolUse', conversationId: reviewer, modelName: 'review-pro', toolCall: { name: 'view_file' } })
    }
    writeFileSync(transcriptPath, messages.map((m) => JSON.stringify(m)).join('\n'))
    stop(reviewer, { modelName: signal === 'hook' ? 'light' : 'review-pro', transcriptPath })
    expect(await service.drainBatons(taskId)).toEqual([])
    const held = get(taskId)
    expect(held.subgoals[0].lastGateReceipt).toMatchObject({
      reviewState: 'needs_human', actualModel: 'light', modelDowngraded: true, passed: false,
    })
    expect(latestReviewState(held)?.link.review).toMatchObject({ actualModel: 'light', modelDowngraded: true })
    await service.confirmStepReview(taskId, 'review', { pass: true })
    expect(await service.drainBatons(taskId)).toHaveLength(1)
  })

  it.each([
    { terminationReason: 'MAX_INVOCATIONS' }, { terminationReason: 'MAX_FORCED_INVOCATIONS' },
    { terminationReason: 'MAX_TOKEN_BUDGET_EXCEEDED' }, { error: 'Lost connection' },
  ])('holds a reviewer pass on an interrupted exit %j', async (exit) => {
    const { taskId, reviewer } = await reviewBeforeContinuation()
    fx.stop(reviewer, exit)
    expect(await fx.service.drainBatons(taskId)).toEqual([])
    expect(fx.get(taskId).subgoals[0].lastGateReceipt).toMatchObject({
      reviewState: 'needs_human', passed: false, summary: 'Totals checked.',
    })
    await fx.service.confirmStepReview(taskId, 'review', { pass: true })
    expect(await fx.service.drainBatons(taskId)).toHaveLength(1)
  })

  it('keeps a submitted verdict for human action if the reviewer is cancelled', async () => {
    const { taskId, reviewer } = await reviewBeforeContinuation()
    fx.stop(reviewer, { terminationReason: 'USER_CANCELLED' })
    expect(await fx.service.drainBatons(taskId)).toEqual([])
    expect(fx.get(taskId).subgoals[0].lastGateReceipt?.reviewState).toBe('needs_human')
    expect(latestReviewState(fx.get(taskId))?.passed).toBe(false)
    await fx.service.confirmStepReview(taskId, 'review', { pass: false, issues: ['Totals are missing'] })
    expect(await fx.service.drainBatons(taskId)).toHaveLength(1)
    expect(fx.launches.at(-1)?.prompt).toContain('Totals are missing')
    expect(fx.get(taskId).subgoals[1].status).toBe('open')
  })

  it('returns a terminal pass to manual review if the reviewer exits with an error', async () => {
    const { taskId, reviewer } = await start()
    fx.asCaller(reviewer)
    expect((await fx.call('board_subgoal_verdict', { taskId, subgoalId: 'review', pass: true })).ok).toBe(true)
    fx.stop(reviewer, { terminationReason: 'ERROR' })
    const held = fx.get(taskId)
    expect(held.subgoals[0]).toMatchObject({
      status: 'verifying', lastGateReceipt: { passed: false, reviewState: 'needs_human' },
    })
    expect(held.subPhase).toBe('needs_input')
    expect(resolveTaskCta(held).action).toBe('inspect_gate')
    await fx.service.confirmStepReview(taskId, 'review', { pass: true })
    fx.stop(reviewer, { error: 'Repeated exit' })
    expect(latestReviewState(fx.get(taskId))?.passed).toBe(true)
  })

  it('recovers a missing reviewer Stop without silently advancing or losing the submitted receipt', async () => {
    const { taskId, reviewer } = await reviewBeforeContinuation()
    const task = fx.get(taskId)
    await fx.service.runSchedulerTick(task.subgoals[0].lastGateReceipt!.checkedAt + 120_001)
    expect(fx.get(taskId).subgoals[0].lastGateReceipt).toMatchObject({
      reviewState: 'needs_human', summary: 'Totals checked.', passed: false,
    })
    fx.stop(reviewer)
    expect(await fx.service.drainBatons()).toEqual([])
    expect(fx.get(taskId).subPhase).toBe('needs_input')
    await fx.service.confirmStepReview(taskId, 'review', { pass: true })
    expect(await fx.service.drainBatons()).toHaveLength(1)
  })

  it('holds a missing verdict instead of inferring success from Stop', async () => {
    const { taskId, reviewer } = await start()
    fx.stop(reviewer)
    expect(fx.get(taskId)).toMatchObject({ subPhase: 'blocked', subgoals: [{ status: 'open' }] })
  })

  it.each(['relay', 'agent'] as const)('does not suggest closing an incomplete %s task in review', (taskKind) => {
    const task = fx.service.createTask({ title: 'Incomplete', taskKind, subgoals: [{ title: 'Pending' }] })
    const updated = fx.service.transitionPhase(task.id, 'needs_you', { subPhase: 'review' })
    expect(updated.subgoalRollup.requiredRemaining).toBe(1)
    expect(resolveTaskCta(updated).action).not.toBe('approve_review')
  })

  it('checks the full review before truncating the preview, including explicit conflicting conclusions', async () => {
    expect(parseReviewVerdict('Verdict: PASS\nNo blocking issues.')).toBe('PASS')
    expect(parseReviewVerdict('Verdict: PASS\n2. **复核结论**：CONCERNS')).toBe('CONCERNS')
    expect(parseReviewVerdict('PASS\nCONCERNS: warning\nBLOCKING: missing files')).toBe('BLOCKING')
    const { service, root, stop, get } = fx
    const { id } = service.createTask({ title: 'Inspect', workspaceId: 'fixture', phase: 'needs_you', subPhase: 'review' })
    const { conversationId } = await service.dispatchAdversarialReview(id)
    const transcriptPath = join(root, 'complete.jsonl')
    const content = 'Verdict: PASS\n' + 'Details. '.repeat(300) + '\nFinal verdict: BLOCKING — missing files'
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content }))
    stop(conversationId, { transcriptPath })
    const current = get(id)
    expect(latestReviewState(current)).toMatchObject({ verdict: 'BLOCKING', passed: false, current: true })
    expect(latestReviewState(current)?.link.summary).toContain('BLOCKING')
    expect(resolveTaskCta(current).action).toBe('verify_session')
    expect(resolveTaskCta(current).earnedVerifyPending).toBeFalsy()
  })

  it('retains a clear positive review only for the execution it covered', async () => {
    const { service, root, stop, get } = fx
    const { id } = service.createTask({ title: 'Inspect', workspaceId: 'fixture', phase: 'needs_you', subPhase: 'review' })
    const { conversationId } = await service.dispatchAdversarialReview(id)
    const transcriptPath = join(root, 'full.jsonl')
    const content = '1. **Verdict**: PASS\n2. Verified all assertions. No blocking issues.'
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content, modelName: 'review-pro' }))
    stop(conversationId, { transcriptPath })
    expect(latestReviewState(get(id))).toMatchObject({ passed: true, current: true })
    const worker = await service.dispatchTask(id)
    stop(worker.conversationId)
    expect(latestReviewState(get(id))).toMatchObject({ passed: false, current: false })
  })

  it('never presents an interrupted whole-task review as a confirmed pass', async () => {
    const { service, root, stop, get } = fx
    const { id } = service.createTask({ title: 'Inspect', workspaceId: 'fixture', phase: 'needs_you', subPhase: 'review' })
    const { conversationId } = await service.dispatchAdversarialReview(id)
    const transcriptPath = join(root, 'partial.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Verdict: PASS' }))
    stop(conversationId, { transcriptPath, error: 'Lost connection' })
    expect(latestReviewState(get(id))?.passed).toBe(false)
    expect(resolveTaskCta(get(id)).action).toBe('verify_session')
  })

  it('uses only the latest explicit verdict on the current plan for the acceptance button', () => {
    const task = fx.service.createTask({ title: 'Check summary', phase: 'needs_you', subPhase: 'review' })
    const link = { taskId: task.id, conversationId: 'review-1', role: 'reviewer' as const, linkedAt: 1 }
    expect(parseReviewVerdict('1. **Verdict**: PASS')).toBe('PASS')
    expect(parseReviewVerdict('not a PASS')).toBeUndefined()
    expect(resolveTaskCta({ ...task, conversations: [{ ...link, summary: 'PASS' }] }).action).toBe('approve_review')
    for (const summary of ['CONCERNS', 'BLOCKING', 'BLOCKING: unable to PASS', 'Pending', '']) {
      const current = { ...task, conversations: [{ ...link, summary: 'PASS' }, { ...link, summary, linkedAt: 2 }] }
      const cta = resolveTaskCta(current, { reviewerPassed: true, sessionViewed: true })
      expect(cta.action).toBe('verify_session')
      expect(cta.earnedVerifyPending).toBeFalsy()
    }
    expect(latestReviewState({ ...task, planRevision: 3, conversations: [{
      ...link, summary: 'PASS', review: { planRevision: 2, requestedModel: 'previous' },
    }] })?.passed).toBe(false)
  })
})
