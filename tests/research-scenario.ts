import assert from 'node:assert/strict'
import { readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hasStaleInputs, type TaskRecord } from '../src/core/index.ts'
import type { createRunnerFixture } from './runner-fixture.ts'
import { request } from './research-fixture.ts'

type Fixture = ReturnType<typeof createRunnerFixture>
type Scenario = {
  draw: (items: number[], overlap: boolean) => Promise<Buffer>
  rerun: (stale: TaskRecord) => Promise<void>
}

/** The isolated client, hooks and scheduler are real. Only workers and review judgements are scripted. */
export async function researchScenario(fx: Fixture, { draw, rerun }: Scenario) {
  const input = request()
  const rows = 'day,count\n1,2\n2,3\n3,4\n'
  const raw = join(fx.workspace, input.inputs[0].path)
  writeFileSync(raw, rows)
  const task = fx.service.instantiateResearch(input)
  const get = () => fx.get(task.id)
  const [analysis, plot, writing] = task.subgoals
  const [table, figure, paper] = task.subgoals.map((step) => join(fx.workspace, step.sandboxDir!, step.expectedRefs![0]))
  fx.service.transitionPhase(task.id, 'todo', { subPhase: 'ready' })

  const submit = async (worker: string, subgoalId: string) => {
    fx.asCaller(worker)
    const result = await fx.call('board_subgoal_update', { taskId: task.id, subgoalId, status: 'done' })
    assert.equal(result.ok, true, result.error)
    fx.stop(worker)
    fx.asCaller()
    get()
  }
  const next = async () => {
    const workers = await fx.service.drainBatons(task.id)
    assert.equal(workers.length, 1)
    return workers[0]
  }
  const review = async (subgoalId: string, verdict: Record<string, unknown>, image?: Buffer) => {
    const caller = await next()
    fx.asCaller(caller)
    const ids = { taskId: task.id, subgoalId }
    if (image) {
      const result = await fx.tool('board_review_image', { ...ids, index: 0 })
      const content = result.content as Array<{ type: string; data: string }>
      assert.equal(content[1].type, 'image')
      assert.ok(Buffer.from(content[1].data, 'base64').equals(image))
    }
    const result = await fx.call('board_subgoal_verdict', { ...ids, ...verdict })
    assert.equal(result.ok, true, result.error)
    fx.stop(caller)
    fx.asCaller()
    get()
  }

  const worker = await fx.service.dispatchTask(task.id)
  const numbers = readFileSync(raw, 'utf8').trim().split('\n').slice(1).map((s) => Number(s.split(',')[1]))
  const summarize = (values: number[]) => {
    writeFileSync(table, 'day,items\n' + values.map((v, i) => [i + 1, v].join(',')).join('\n') + '\n')
    const timestamp = new Date(2030, 0, 1)
    utimesSync(table, timestamp, timestamp)
  }
  summarize(numbers)
  await submit(worker.conversationId, analysis.id)

  const plotRound = async (session: string, overlap: boolean, retry = false) => {
    const items = readFileSync(table, 'utf8').trim().split('\n').slice(1).map((row) => Number(row.split(',')[1]))
    const bytes = await draw(items, overlap)
    writeFileSync(figure, bytes)
    await submit(session, plot.id)
    const occlusion = overlap ? 'The legend covers the last bar.' : 'The legend sits above all three bars.'
    await review(plot.id, {
      pass: !overlap, issues: overlap ? [occlusion] : [],
      visualChecks: [{ index: 0, occlusion, typeSize: 'The values are legible.', units: 'The y-axis shows items.',
        legend: 'The key identifies the daily count.', consistency: 'Bar heights match ' + items.join(', ') + ' items.' }],
      resolutions: retry ? [{ id: 'R1.1', resolved: true, evidence: occlusion }] : [],
    }, bytes)
    return bytes
  }
  const overlap = await plotRound(await next(), true)
  assert.equal(get().subgoals[1].reviewLedger?.items[0].id, 'R1.1')
  const corrected = await plotRound(await next(), false, true)
  assert.ok(!corrected.equals(overlap))

  const draft = await next()
  writeFileSync(paper, 'The treatment caused a large increase.')
  await submit(draft, writing.id)
  await review(writing.id, { pass: false, issues: ['Missing baseline and units.', 'The comparison cannot establish causation.'] })

  const writeReport = async (retry: boolean) => {
    const author = await next()
    const values = readFileSync(table, 'utf8').trim().split('\n').slice(1).map((s) => Number(s.split(',')[1]))
    writeFileSync(paper, 'Day one baseline: ' + values[0] + ' items. Final count: ' + values.at(-1) +
      ' items (summary.csv, figure.png). This is a descriptive comparison.')
    await submit(author, writing.id)
    await review(writing.id, {
      pass: true, summary: 'The values and units agree with the table and figure.',
      resolutions: retry ? [
        { id: 'R1.1', resolved: true, evidence: 'The opening sentence reports two items on day one.' },
        { id: 'R1.2', resolved: true, evidence: 'The last sentence is descriptive and makes no causal claim.' },
      ] : [],
    })
  }
  await writeReport(true)
  const accepted = get()
  assert.equal(accepted.subPhase, 'review')
  assert.deepEqual(accepted.subgoals[2].reviewLedger?.items.map((issue) => issue.resolved), [2, 2])
  fx.service.transitionPhase(task.id, 'closed', { subPhase: 'done' })
  const prior = fx.launches.length
  const previousText = readFileSync(paper, 'utf8')
  summarize([2, 3, 5])
  await fx.service.runSchedulerTick()
  const stale = get()
  assert.equal(stale.phase, 'closed')
  assert.deepEqual(stale.subgoals.map(hasStaleInputs), [false, true, true])
  assert.equal(fx.launches.length, prior)
  assert.ok(readFileSync(figure).equals(corrected))
  assert.equal(readFileSync(paper, 'utf8'), previousText)

  await rerun(stale)
  const selected = get()
  assert.deepEqual(selected.runScope?.subgoalIds, [plot.id, writing.id])
  assert.equal(selected.executions.at(-1)?.subgoalId, plot.id)
  const updated = await plotRound(selected.executions.at(-1)!.conversationId!, false)
  assert.ok(!updated.equals(corrected))
  await writeReport(false)
  await fx.service.runSchedulerTick()
  const final = get()
  assert.equal(final.subPhase, 'review')
  assert.ok(final.runScope?.finishedAt)
  assert.ok(!final.subgoals.some(hasStaleInputs))
  assert.deepEqual(final.subgoals[0].lastGateReceipt, accepted.subgoals[0].lastGateReceipt)
  assert.equal(readFileSync(raw, 'utf8'), rows)
  assert.match(readFileSync(paper, 'utf8'), /Final count: 5 items/)
  assert.deepEqual(await fx.service.drainBatons(), [])
  return final
}
