import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRunnerFixture } from './runner-fixture.ts'
import { checks, png, request } from './research-fixture.ts'

describe('Independent research review on the existing gate', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => {
    fx = createRunnerFixture({ defaultModel: 'review-full' })
    writeFileSync(join(fx.workspace, 'trial.csv'), 'day,count\n1,2\n2,3\n')
  })
  afterEach(async () => { await fx.cleanup() })

  async function start(role: 'figure' | 'writing', two = false) {
    const input = request()
    input.template.stages = input.template.stages.filter((s) => s.role === role)
    const task = fx.service.instantiateResearch(input)
    const step = task.subgoals[0]
    if (two) fx.service.updateSubgoal(task.id, step.id, { expectedRefs: [...step.expectedRefs!, 'other.png'] })
    fx.service.transitionPhase(task.id, 'todo', { subPhase: 'ready' })
    const result = await fx.service.dispatchTask(task.id)
    fx.asCaller(result.conversationId)
    const ids = { taskId: task.id, subgoalId: step.id }
    const path = join(fx.workspace, step.sandboxDir!, step.expectedRefs![0])
    const data = role === 'figure' ? png(1200, 800) : Buffer.from('Items rose from 2 to 3 (trial.csv).')
    writeFileSync(path, data)
    if (two) writeFileSync(join(fx.workspace, step.sandboxDir!, 'other.png'), png(1210, 810))
    return { ids, worker: result.conversationId, data, path }
  }
  type Ids = Awaited<ReturnType<typeof start>>['ids']
  const submit = (ids: Ids) => fx.call('board_subgoal_update', { ...ids, status: 'done' })
  const check = (ids: Ids, input: Record<string, unknown>) => fx.call('board_subgoal_verdict', { ...ids, ...input })
  const read = (ids: Ids, index = 0) => fx.call('board_review_image', { ...ids, index })
  const handoff = async (ids: Ids, worker: string) => {
    fx.asCaller(worker)
    expect((await submit(ids)).ok).toBe(true)
    fx.stop(worker)
    const [reviewer] = await fx.service.drainBatons()
    expect(reviewer).toBeDefined()
    fx.asCaller(reviewer)
    return reviewer
  }

  it('rejects unreadable and low-resolution PNGs before starting a reviewer', async () => {
    const { ids, path, data, worker } = await start('figure')
    writeFileSync(path, 'not an image')
    expect((await submit(ids)).ok).toBe(false)
    expect(fx.get(ids.taskId).subgoals[0].lastGateReceipt?.summary).toContain('invalid-figure')
    writeFileSync(path, png(1199, 800))
    expect((await submit(ids)).ok).toBe(false)
    expect(fx.get(ids.taskId).subgoals[0].lastGateReceipt?.summary).toContain('1200 × 800')
    expect(fx.launches).toHaveLength(1)
    writeFileSync(path, data)
    await handoff(ids, worker)
    expect(fx.launches).toHaveLength(2)
    expect(fx.launches[1].prompt).toContain('board_review_image')
    expect(fx.get(ids.taskId).subgoals[0].lastGateReceipt).toMatchObject({
      attempt: 3, reviewState: 'pending', figures: [{ width: 1200, height: 800 }],
    })
  })

  it('supplies the actual PNG to the assigned reviewer only and requires all five observations for each image', async () => {
    const { ids, data, worker } = await start('figure', true)
    const reviewer = await handoff(ids, worker)
    const verdict = { pass: true, visualChecks: [checks(), checks(1)] }
    expect((await check(ids, verdict)).error).toContain('image-not-reviewed')
    for (const id of [worker, 'other', undefined]) {
      fx.asCaller(id)
      expect((await read(ids)).ok).toBe(false)
    }
    fx.asCaller(reviewer)
    expect((await read(ids, 2)).ok).toBe(false)
    expect((await read({ ...ids, subgoalId: 'incorrect' })).ok).toBe(false)
    const response = await fx.tool('board_review_image', { ...ids, index: 0 })
    const content = response.content as Array<{ type: string; data?: string; mimeType?: string }>
    expect(content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' })
    expect(Buffer.from(content[1].data!, 'base64').equals(data)).toBe(true)
    expect((await check(ids, verdict)).error).toContain('image-not-reviewed')
    expect((await read(ids, 1)).ok).toBe(true)
    for (const visualChecks of [[], [checks()], [checks(), checks()], [checks(), { ...checks(1), units: ' ' }]]) {
      expect((await check(ids, { pass: true, visualChecks })).error).toContain('incomplete-visual-checks')
    }
    expect((await check(ids, verdict)).ok).toBe(true)
    expect((await read(ids)).ok).toBe(false)
    const accepted = fx.get(ids.taskId)
    expect(accepted.subPhase).toBe('review')
    expect(accepted.subgoals[0].lastGateReceipt?.visualChecks).toEqual(verdict.visualChecks)
  })

  it('requires a new submission and a fresh image read after a file changed, even with valid resolutions', async () => {
    const { ids, path, worker } = await start('figure')
    const first = await handoff(ids, worker)
    expect((await read(ids)).ok).toBe(true)
    writeFileSync(path, png(1500, 900))
    const pass = { pass: true, visualChecks: [checks()] }
    expect((await read(ids)).error).toContain('review-output-changed')
    expect((await check(ids, pass)).error).toContain('review-output-changed')
    expect((await check(ids, { pass: false, issues: ['Output changed during review'] })).ok).toBe(true)
    const [retry] = await fx.service.drainBatons()
    const second = await handoff(ids, retry)
    expect(second).not.toBe(first)
    const resolutions = [{ id: 'R1.1', resolved: true, evidence: 'Read the new file at 1500 × 900 px.' }]
    expect((await check(ids, { ...pass, resolutions })).error).toContain('image-not-reviewed')
    expect((await read(ids)).width).toBe(1500)
    expect((await check(ids, { ...pass, resolutions })).ok).toBe(true)
    expect(fx.get(ids.taskId).subgoals[0].reviewLedger?.items[0].resolved).toBe(2)
  })

  it('requires explicit evidence for each earlier writing issue, retaining resolved items across rounds', async () => {
    const { ids, worker } = await start('writing')
    await handoff(ids, worker)
    const issues = ['Missing baseline', 'Unsupported conclusion']
    expect((await check(ids, { pass: false, issues })).ok).toBe(true)
    const [retry] = await fx.service.drainBatons()
    expect(fx.launches.at(-1)?.prompt).toContain(issues[1])
    await handoff(ids, retry)
    const prompt = fx.launches.at(-1)!.prompt
    expect(prompt).toContain('R1.1 · OPEN · Missing baseline')
    expect(prompt).toContain('R1.2 · OPEN · Unsupported conclusion')
    const baseline = { id: 'R1.1', resolved: true, evidence: 'Line 1 names the baseline.' }
    const conclusion = { id: 'R1.2', resolved: false, evidence: 'The last sentence still needs a source.' }
    for (const resolutions of [[], [baseline], [baseline, baseline], [baseline, { ...conclusion, id: 'bad' }],
      [baseline, { ...conclusion, evidence: ' ' }]]) {
      expect((await check(ids, { pass: true, resolutions })).error).toContain('review-ledger-incomplete')
    }
    expect((await check(ids, { pass: true, resolutions: [baseline, conclusion] })).error).toContain('review-ledger-open')
    expect((await check(ids, { pass: false, resolutions: [baseline, conclusion] })).ok).toBe(true)
    const second = fx.get(ids.taskId).subgoals[0].reviewLedger!
    expect(second.stalled).toBe(0)
    expect(second.items).toHaveLength(2)
    expect(second.items[0]).toMatchObject({ resolved: 2, evidence: baseline.evidence })
    const [last] = await fx.service.drainBatons()
    expect(fx.launches.at(-1)?.prompt).toContain('R1.2 · Unsupported conclusion')
    expect(fx.launches.at(-1)?.prompt).toContain(conclusion.evidence)
    await handoff(ids, last)
    expect(fx.launches.at(-1)!.prompt).toContain('R1.1 · RESOLVED')
    const final = { ...conclusion, resolved: true, evidence: 'Cites table 1.' }
    expect((await check(ids, { pass: true, resolutions: [final] })).ok).toBe(true)
    const task = fx.get(ids.taskId)
    expect(task.subPhase).toBe('review')
    expect(task.subgoals[0].reviewLedger?.items.map((issue) => issue.resolved)).toEqual([2, 3])
  })

  it('suggests a different approach after two idle rounds and blocks the third with no queued retries', async () => {
    const { ids, worker } = await start('writing')
    let current = worker
    for (let round = 1; round <= 3; round++) {
      await handoff(ids, current)
      const resolutions = round === 1 ? [] : [{ id: 'R1.1', resolved: false, evidence: 'Still missing.' }]
      expect((await check(ids, { pass: false, issues: ['Missing baseline'], resolutions })).ok).toBe(true)
      const step = fx.get(ids.taskId).subgoals[0]
      expect(step.reviewLedger?.items).toHaveLength(1)
      expect(step.reviewLedger?.stalled).toBe(round)
      if (round === 2) expect(step.lastGateReceipt?.reviewHint).toContain('different approach')
      if (round === 3) break
      const [retry] = await fx.service.drainBatons()
      expect(retry).toBeDefined()
      if (round === 2) expect(fx.launches.at(-1)?.prompt).toContain('different approach')
      current = retry
    }
    expect(fx.get(ids.taskId)).toMatchObject({ phase: 'needs_you', subPhase: 'blocked' })
    expect(await fx.service.drainBatons()).toEqual([])
    expect(fx.launches).toHaveLength(6)
  })

  it('reopens only the selected boundary when a late transcript reveals a reviewer downgrade', async () => {
    const task = fx.service.instantiateResearch(request())
    fx.service.transitionPhase(task.id, 'todo', { subPhase: 'ready' })
    const ids = { taskId: task.id, subgoalId: 's2' }
    const scoped = await fx.service.startRunScope(task.id, { startSubgoalId: 's1', endSubgoalId: 's2' })
    const [analysis, plot] = scoped.subgoals
    fx.asCaller(scoped.executions[0].conversationId)
    writeFileSync(join(fx.workspace, analysis.sandboxDir!, 'summary.csv'), 'count\n2\n')
    expect((await submit({ ...ids, subgoalId: 's1' })).ok).toBe(true)
    fx.stop(scoped.executions[0].conversationId!)
    const [worker] = await fx.service.drainBatons()
    writeFileSync(join(fx.workspace, plot.sandboxDir!, 'figure.png'), png(1200, 800))
    const reviewer = await handoff(ids, worker)
    expect((await read(ids)).ok).toBe(true)
    expect((await check(ids, { pass: true, visualChecks: [checks()] })).ok).toBe(true)
    expect(fx.get(task.id).runScope?.finishedAt).toBeDefined()
    const transcriptPath = join(fx.root, 'late.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', modelName: 'review-light', content: 'PASS' }))
    fx.stop(reviewer, { transcriptPath })
    expect(fx.get(task.id).subgoals[1].lastGateReceipt?.reviewState).toBe('needs_human')
    const accepted = await fx.service.confirmStepReview(task.id, 's2', { pass: true })
    expect(accepted.runScope?.finishedAt).toBeDefined()
    expect(accepted.subgoals[2].status).toBe('open')
    expect(await fx.service.drainBatons()).toEqual([])
  })

  it('holds a downgraded visual verdict for human confirmation without losing the evidence', async () => {
    const { ids, worker } = await start('figure')
    const reviewer = await handoff(ids, worker)
    fx.service.handleHookEvent({ hookEventName: 'SessionStart', conversationId: reviewer, modelName: 'review-flash' })
    expect((await read(ids)).ok).toBe(true)
    expect((await check(ids, { pass: true, visualChecks: [checks()] })).ok).toBe(true)
    expect(fx.get(ids.taskId).subgoals[0].lastGateReceipt?.reviewState).toBe('needs_human')
    const task = await fx.service.confirmStepReview(ids.taskId, ids.subgoalId, { pass: true })
    expect(task.subPhase).toBe('review')
    expect(task.subgoals[0].lastGateReceipt?.visualChecks).toEqual([checks()])
    expect(task.subgoals[0].reviewLedger?.round).toBe(1)
  })
})
