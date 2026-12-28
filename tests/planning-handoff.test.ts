import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildAdversarialReviewPrompt, buildDispatchPrompt, buildReworkPrompt, stepInstruction } from '../src/core/index.ts'
import { reviewInstructions } from '../src/host/review-gate.ts'
import { createRunnerFixture } from './runner-fixture.ts'

const brief = '请只读本卡目录的 before.csv 和 after.csv，帮我规划怎么核对两期月报、整理变动明细 changes.csv，最后让独立会话复核，只在原卡留草稿，不运行命令、不改文件、不看别的目录或任务、不派发。'
const work = { id: 'diff', title: '核对月报差异', detail: '按编号比对，生成 changes.csv。', expectedRefs: ['changes.csv'] }

describe('From a read-only idea to approved work', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  async function plan(fields: { description: string; prompt?: string; nextAction?: string; userNotes?: string }, extra = {}) {
    const idea = fx.service.createTask({ title: '核对月报', workspaceId: 'fixture', subPhase: 'idea', ...fields })
    const { conversationId } = await fx.service.dispatchPlanner(idea.id)
    expect(fx.launches[0].prompt).toContain(fields.description)
    if (fields.prompt) expect(fx.launches[0].prompt).toContain(fields.prompt)
    fx.asCaller(conversationId)
    expect(await fx.call('plan_to_board', { subgoals: [work], ...extra })).toMatchObject({ ok: true, taskId: idea.id })
    fx.stop(conversationId)
    return fx.get(idea.id)
  }

  it('keeps the original request in planning and shows the execution brief before approving the compact draft', async () => {
    const draft = await plan({ description: brief, userNotes: '原表永远只读。' })
    expect(draft.description).not.toMatch(/只在原卡留草稿|不改文件|不派发|帮我规划/)
    for (const text of ['before.csv', 'after.csv', '核对两期月报', '不看别的目录或任务']) {
      expect(draft.description).toContain(text)
    }
    expect(draft.approvedAt).toBeUndefined()
    await expect(fx.service.dispatchTask(draft.id)).rejects.toThrow(/draft-not-approved/)
    fx.service.transitionPhase(draft.id, 'todo', {
      source: 'ui', subPhase: 'ready', planReceipt: draft.planReceipt, approvalDigest: draft.approvalDigest,
    })
    const { conversationId } = await fx.service.dispatchTask(draft.id)
    const started = fx.get(draft.id)
    const worker = fx.launches.at(-1)!.prompt
    const scoped = buildDispatchPrompt(started, { subgoal: started.subgoals[0] })
    for (const text of [worker, scoped]) {
      expect(text).toContain('The owner approved this plan.')
      expect(text).toContain(draft.description)
      expect(text).toContain('原表永远只读。')
      expect(text).toContain(work.detail)
      expect(text).not.toMatch(/只在原卡留草稿|不改文件|不派发|帮我规划/)
    }
    expect(started.executions[0].contractSnapshot?.description).toBe(draft.description)
    const hook = fx.service.handleHookEvent({ hookEventName: 'SessionStart', conversationId })
    expect(JSON.stringify(hook)).toContain(work.detail)
    expect(fx.stop(conversationId)).toMatchObject({ decision: 'continue', reason: expect.stringContaining(work.detail) })
  })

  it.each([
    ['只拆计划、不改文件', '只在原卡留草稿，不执行、不派发。'],
    ['Plan only. Do not modify files.', 'During planning, do not run commands.'],
  ])('builds a work brief from real steps when only planning limits were supplied (%s)', async (description, prompt) => {
    const draft = await plan({ description, prompt, nextAction: description })
    expect(draft.description).toContain('核对月报 → 核对月报差异 → 独立复核')
    expect(draft.prompt).toBe('')
    expect(draft.nextAction).toBe(work.title)
    expect(draft.approvedAt).toBeUndefined()
    expect(buildDispatchPrompt(draft)).not.toContain('The owner approved this plan.')
    expect(draft.executions).toEqual([])
  })

  it('preserves actual file boundaries, quoted text and commands that are forbidden after approval', async () => {
    const prompt = '仅规划，不改文件。审批后只读访问 input.csv，禁止执行命令。'
    const detail = '显示“只拆计划，不改文件”的原文。'
    const draft = await plan({ description: detail, prompt }, { subgoals: [{ ...work, detail }] })
    expect(draft.prompt).toBe('审批后只读访问 input.csv，禁止执行命令。')
    expect(draft.description).toContain(detail)
    expect(draft.subgoals[0].detail).toBe(detail)
    expect(buildDispatchPrompt(draft)).toContain(draft.prompt)
  })

  it('separates an echoed planning request from explicit requirements for later execution', async () => {
    const description = '只拆计划，不改文件。核对两期金额，列出差异，复算总额。'
    const prompt = '规划阶段只读，不运行命令、不执行。审批后只能写入 reports 目录，禁止修改原始文件。'
    const nextAction = '只拆计划，不执行'
    const draft = await plan({ description, prompt, nextAction }, { description, prompt, nextAction })
    expect(draft.description).toContain('核对两期金额')
    expect(draft.prompt).toBe('审批后只能写入 reports 目录，禁止修改原始文件。')
    expect(draft.nextAction).toBe(work.title)
    expect(buildDispatchPrompt(draft)).not.toMatch(/只拆计划|规划阶段只读|不改文件|不执行/)
  })

  it.each([
    ['只拆计划，', '不改文件、删除目录或发布新版。'],
    ['Plan only. ', 'Do not run commands, edit files, or upload data.'],
  ])('keeps a shared negative intact when a planning limit is followed by a bare verb (%s)', async (marker, restriction) => {
    const draft = await plan({ description: '核对两期金额', prompt: marker + restriction })
    expect(draft.prompt).toBe(restriction)
    expect(buildDispatchPrompt(draft)).toContain(restriction)
    expect(buildAdversarialReviewPrompt(draft)).toContain(restriction)
  })

  it('recognizes an explicit change of phase within the same sentence', async () => {
    const draft = await plan({ description: '核对两期金额', prompt: '只拆计划，不能改文件，审批后只允许写入 changes.csv。' })
    expect(draft.prompt).toBe('审批后只允许写入 changes.csv。')
  })

  it('does not turn an enduring read-only task into permission to write', async () => {
    const field = '只读检查 → 不改文件 → 只在聊天中汇报'
    const rules = '任何阶段都不改文件。审批后仍不运行命令。'
    const userNotes = '只拆计划，不改文件。等我另行授权。'
    const draft = await plan({ description: field, prompt: rules, userNotes, nextAction: '只读检查' })
    expect(draft).toMatchObject({ description: field, prompt: rules, userNotes, nextAction: '只读检查' })
    const text = buildDispatchPrompt(draft)
    for (const term of [rules, field, userNotes]) expect(text).toContain(term)
  })

  it.each(['', '  ' + work.detail + '  ', '金额保留到小数点后两位。'])(
    'uses the requirements once through dispatch, continuation, rework and review with supplement "%s"', async stepPrompt => {
      const draft = await plan({ description: '核对两期金额' }, { subgoals: [{ ...work, stepPrompt }] })
      const [step, review] = draft.subgoals
      expect(step.stepPrompt).toBe(stepPrompt.trim() || undefined)
      const prompts = [
        buildDispatchPrompt(draft), buildDispatchPrompt(draft, { subgoal: step }), stepInstruction(step),
        buildReworkPrompt(draft, '复核并修正负数。', step), reviewInstructions(draft, review),
        reviewInstructions(draft, { ...review, detail: step.detail, stepPrompt: step.stepPrompt }),
        buildAdversarialReviewPrompt(draft),
      ]
      for (const text of new Set([work.detail, stepPrompt.trim()].filter(Boolean))) {
        for (const prompt of prompts) expect(prompt.split(text), prompt).toHaveLength(2)
      }
    },
  )

  it('sends the original requirements again on a scoped rework without a separate step prompt', async () => {
    const draft = await plan({ description: '核对两期金额', userNotes: '保留原表。' })
    fx.service.transitionPhase(draft.id, 'todo', {
      source: 'ui', subPhase: 'ready', planReceipt: draft.planReceipt, approvalDigest: draft.approvalDigest,
    })
    const { conversationId } = await fx.service.dispatchTask(draft.id, { subgoalId: work.id })
    fx.service.settleExecution(draft.id, 'succeeded', { summary: '已核对。' })
    const result = await fx.service.dispatchTask(draft.id, {
      mode: 'rework', conversationId, subgoalId: work.id, reworkInstructions: '复核并修正负数。',
    })
    expect(result.action).toBe('rework')
    const message = fx.launches.at(-1)!.prompt
    for (const text of ['保留原表。', '复核并修正负数。', work.detail]) expect(message).toContain(text)
    expect(message).not.toContain(draft.subgoals[1].title)
  })

  it('keeps plain tasks intact and handles an old planned card without rewriting it', async () => {
    const plain = fx.service.createTask({ title: 'Monthly report', description: brief, workspaceId: 'fixture' })
    expect(buildDispatchPrompt(plain)).toContain(brief)
    const draft = await plan({ description: '核对两期金额' })
    const old = { ...draft, description: brief, prompt: 'Plan only. Do not edit files. After approval, preserve input.csv.' }
    for (const text of [buildDispatchPrompt(old), buildDispatchPrompt(old, { subgoal: old.subgoals[0] }), buildAdversarialReviewPrompt(old)]) {
      expect(text).not.toMatch(/只在原卡留草稿|不改文件|不派发|Plan only\.|Do not edit files\./)
      expect(text).toContain('After approval, preserve input.csv.')
    }
    expect(old.description).toBe(brief)
    expect(old.prompt).toContain('Plan only.')
  })
})
