import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRunnerFixture } from './runner-fixture.ts'

const first = { id: 'diff', title: '核对差异', detail: '按编号比对两期原表，不得修改原始记录。', expectedRefs: ['diff.csv'] }
const second = { id: 'sum', title: '汇总月报', detail: '汇总差异并列出异常原因。', dependencies: ['diff'], expectedRefs: ['report.md'] }

describe('Compact planning for an assigned idea', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  async function start(title = '核对月报', description = '', nextAction?: string) {
    const idea = fx.service.createTask({
      title, description, nextAction, subPhase: 'idea', workspaceId: 'fixture',
      priority: 'high', userNotes: '保留输入文件。', tags: ['dev'], refs: [{ target: 'input.csv', kind: 'file' }],
    })
    const { conversationId } = await fx.service.dispatchPlanner(idea.id)
    fx.asCaller(conversationId)
    return { idea, conversationId, taskId: idea.id }
  }

  it('takes the work alone from draft to a separate review of the real files after approval', async () => {
    const { call, service, launches, get, stop, workspace } = fx
    const { idea, taskId, conversationId } = await start('核对月报', '差异需要解释 → 对照原表 → 复算并确认原因', '确认报表范围')
    expect(await call('plan_to_board', { subgoals: [first, second] })).toMatchObject({ ok: true, taskId })
    stop(conversationId)
    const draft = get(taskId)
    expect(draft).toMatchObject({
      subPhase: 'draft', title: idea.title, description: idea.description, nextAction: idea.nextAction, workspaceId: idea.workspaceId,
      userNotes: idea.userNotes, priority: idea.priority, tags: idea.tags, refs: idea.refs, executions: [],
    })
    expect(draft.approvedAt).toBeUndefined()
    await expect(service.dispatchTask(taskId)).rejects.toThrow(/draft-not-approved/)
    const review = draft.subgoals[2]
    expect(review).toMatchObject({
      gateMode: 'review', required: true, dependencies: ['diff', 'sum'], expectedRefs: ['diff.csv', 'report.md'],
    })
    service.transitionPhase(taskId, 'todo', { subPhase: 'ready', source: 'ui', approvalDigest: draft.approvalDigest, planReceipt: draft.planReceipt })
    const { conversationId: worker } = await service.dispatchTask(taskId)
    expect(launches.at(-1)?.prompt).toContain(first.detail)
    expect(launches.at(-1)?.prompt).not.toContain(second.detail)
    fx.asCaller(worker)
    const done = (subgoalId: string) => call('board_subgoal_update', { taskId, subgoalId, status: 'done' })
    writeFileSync(join(workspace, 'diff.csv'), 'id,delta\n1,2\n')
    expect(await done('diff')).toMatchObject({ ok: true, nextStep: { id: 'sum' }, instruction: expect.stringContaining(second.detail) })
    writeFileSync(join(workspace, 'report.md'), 'One change')
    expect(await done('sum')).toMatchObject({ ok: true, nextStep: { id: review.id } })
    expect(await done(review.id)).toMatchObject({ ok: true, stop: true, subPhase: 'verifying' })
    stop(worker)
    const [reviewer] = await service.drainBatons()
    expect(reviewer).toBeTruthy()
    expect([worker, conversationId]).not.toContain(reviewer)
    for (const value of [first.detail, second.detail, 'diff.csv', 'report.md']) expect(launches.at(-1)?.prompt).toContain(value)
    fx.asCaller(reviewer)
    expect(await call('board_subgoal_verdict', { taskId, subgoalId: review.id, pass: true, summary: '复算一致。' }))
      .toMatchObject({ ok: true, subPhase: 'review' })
    expect(get(taskId).subgoals.every(s => s.status === 'done')).toBe(true)
  })

  it('preserves a human handoff, an unapproved command and a custom review without adding a second review', async () => {
    const { taskId } = await start('核对月报', '找出两期差异')
    const custom = {
      id: 'audit', title: '独立复算', gateMode: 'review', detail: '根据两份原表复算。',
      dependencies: ['sum'], expectedRefs: ['input.csv', 'diff.csv', 'report.md'],
    }
    const subgoals = [
      { ...first, verifyCmd: 'node check.mjs' },
      { id: 'human', title: '确认范围', assignee: 'human', dependencies: ['diff'] },
      { ...second, dependencies: ['human'] }, custom,
    ]
    expect(await fx.call('plan_to_board', { subgoals })).toMatchObject({ ok: true, taskId })
    const task = fx.get(taskId)
    expect(task.taskKind).toBe('relay')
    expect(task.description).toContain('找出两期差异 → 核对差异 / 确认范围 / 汇总月报 → 独立复算')
    expect(task.nextAction).toBe(first.title)
    expect(task.subgoals).toHaveLength(4)
    expect(task.subgoals[0]).toMatchObject({ verifyCmd: 'node check.mjs', commandApproved: false })
    expect(task.subgoals[1]).toMatchObject(subgoals[1])
    expect(task.subgoals[3]).toMatchObject({ ...custom, dependencies: ['sum', 'diff', 'human'] })
    expect(task.executions).toEqual([])
  })

  it('requests only missing metadata for an unsuitable title and an overlong idea, leaving both intact on failure', async () => {
    const { taskId, idea } = await start('待办', '需要逐条核对两份原始报表'.repeat(18))
    const prompt = fx.launches[0].prompt
    expect(prompt).toContain('Also supply title')
    expect(prompt).toContain('Also supply a concise description')
    const partial = { subgoals: [first], title: '核对月报' }
    expect(await fx.call('plan_to_board', partial)).toMatchObject({ ok: false, remaining: 2 })
    expect(fx.get(taskId)).toMatchObject({ title: idea.title, description: idea.description, subPhase: 'idea' })
    expect(await fx.call('plan_to_board', { ...partial, description: '核对差异 → 按编号检查 → 复核差额' })).toMatchObject({ ok: true, taskId })
  })

  it('can reuse an intact action as a missing label only on an assigned idea, preserving checks and full instructions', async () => {
    const work = {
      id: 'handoff', detail: '整理差异和交付物清单，生成交接文档。', expectedRefs: ['handoff.md'],
      stepPrompt: '按日期汇总，附原始文件名。',
    }
    const review = {
      gateMode: 'review', detail: 'Compare both sources. Verify the dates independently.',
      dependencies: ['handoff'], expectedRefs: ['handoff.md', 'input.csv'],
    }
    const subgoals = [work, review]
    const ordinary = { title: '核对月报', description: '核对差异 → 整理清单 → 复核日期', nextAction: '核对输入', subgoals }
    expect((await fx.call('plan_to_board', ordinary)).ok).toBe(false)
    expect(fx.db.listTasks()).toHaveLength(0)
    const { taskId } = await start()
    expect(await fx.call('plan_to_board', { subgoals })).toMatchObject({ ok: true, taskId })
    expect(fx.get(taskId).subgoals).toMatchObject([
      { ...work, title: '整理差异和交付物清单' }, { ...review, title: 'Compare both sources' },
    ])
    expect(fx.get(taskId).approvedAt).toBeUndefined()
  })

  it('does not label placeholders or accept a blank title, file name or command as work', async () => {
    const { taskId } = await start()
    const subgoals = [
      { title: '', detail: first.detail, expectedRefs: ['a.csv'] },
      { id: 'work', expectedRefs: ['a.csv'] },
      { detail: '输出清单.csv', expectedRefs: ['输出清单.csv'] },
      { detail: 'node check.mjs', verifyCmd: 'node check.mjs' },
      { detail: 'this is too long to serve as an intact label for the intended work', expectedRefs: ['a.csv'] },
      { detail: 'TODO', expectedRefs: ['a.csv'] },
      { detail: '确认范围', assignee: 'human' },
    ]
    const rejected = await fx.call('plan_to_board', { subgoals })
    expect(rejected.error).toContain('1, 2, 3, 4, 5, 6, 7')
    expect(fx.get(taskId)).toMatchObject({ subPhase: 'idea', subgoals: [], executions: [] })
  })

  it('does not turn a bare form into a new task or fabricate proof when step data is absent', async () => {
    expect((await fx.call('plan_to_board', { subgoals: [first] })).ok).toBe(false)
    expect(fx.db.listTasks()).toHaveLength(0)
    const { taskId } = await start()
    const submit = (subgoals: unknown[]) => fx.call('plan_to_board', { subgoals })
    expect(await submit([{ title: '独立复算', gateMode: 'review' }])).toMatchObject({ ok: false, remaining: 2 })
    expect(await submit([{ title: '检查数据', detail: first.detail }])).toMatchObject({ ok: false, remaining: 1 })
    expect(await submit([{ ...first, dependencies: ['missing'] }])).toMatchObject({ ok: false, stopReason: 'limit' })
    expect(fx.get(taskId)).toMatchObject({ subPhase: 'idea', subgoals: [], executions: [] })
  })
})
