import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskRecord } from '../src/core/types.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Accept the displayed round from an embedded card', () => {
  const day = (d: number, h = 8) => new Date(2031, 0, d, h).getTime()
  const base = { title: 'Check daily totals', workspaceId: 'fixture' }
  const schedule = { enabled: true, mode: 'cron', action: 'remind', cron: '0 8 * * *', maxRuns: 3 } as const
  const personal = { ...base, taskKind: 'human', schedule } as const
  const review = { ...base, phase: 'needs_you', subPhase: 'review', schedule: { ...schedule, action: 'dispatch' } } as const
  let fx: ReturnType<typeof createRunnerFixture>
  let now: number
  const accept = (task: TaskRecord, patch: Record<string, unknown> = {}) => fx.call('board_app_accept_round', {
    taskId: task.id, planReceipt: task.planReceipt, scheduleReceipt: task.scheduleReceipt, ...patch,
  })

  beforeEach(() => {
    now = day(3, 7)
    fx = createRunnerFixture({ now: () => now })
  })
  afterEach(async () => { vi.restoreAllMocks(); await fx.cleanup() })

  it.each(['cron', 'after_completion'] as const)('keeps the next %s reminder and its checklist', async mode => {
    const { get, service } = fx
    const rule = mode === 'cron' ? schedule : {
      enabled: true, mode, action: 'remind' as const, intervalDays: 2, atHour: 8, atMinute: 0,
    }
    const { id } = service.createTask({ ...personal, schedule: rule, subgoals: [{ id: 'read', title: 'Read totals', assignee: 'human' }] })
    const first = mode === 'cron' ? 3 : 5
    const second = mode === 'cron' ? 4 : 7
    expect((await service.runSchedulerTick(now = day(first))).firedSchedules).toEqual([id])
    expect((await accept(get(id))).error).toContain('required-subgoals-open')
    await service.updateSubgoalAndHandoff(id, 'read', { status: 'done' })
    const displayed = get(id)
    expect((await accept(displayed)).ok).toBe(true)
    expect((await accept(displayed)).error).toMatch(/approval-changed|schedule-changed/)
    expect(get(id)).toMatchObject({ subPhase: 'ready', schedule: { enabled: true, runCount: 1, nextRunAt: day(second) } })
    expect(get(id).subgoals[0].status).toBe('open')
    expect(service.listTaskEvents(id).filter(e => e.kind === 'cycle_accepted')).toHaveLength(1)
    expect((await service.runSchedulerTick(now = day(second))).firedSchedules).toEqual([id])
    expect(get(id).subPhase).toBe('reminder_due')
    expect(fx.launches).toHaveLength(0)
  })

  it.each(['agent', 'relay'] as const)('returns the next %s round in the same card', async taskKind => {
    const task = fx.service.createTask({ ...review, taskKind })
    const response = await fx.tool('board_app_accept_round', {
      taskId: task.id, planReceipt: task.planReceipt, scheduleReceipt: task.scheduleReceipt,
    })
    expect(response.structuredContent).toMatchObject({ ok: true, task: {
      id: task.id, phase: 'todo', subPhase: 'ready', planRevision: task.planRevision + 1,
      schedule: { enabled: true, nextRunAt: day(3) }, scheduleReceipt: expect.any(String), planReceipt: expect.any(String),
    } })
    expect(fx.launches).toHaveLength(0)
  })

  it.each(['draft', 'once', 'paused', 'not-submitted', 'review', 'stale', 'edited', 'plan', 'rule'])(
    'refuses an invalid or incomplete card (%s)', async kind => {
      const { get, service } = fx
      const task = kind === 'once' ? service.createTask({ ...personal, schedule: { enabled: true, mode: 'once', action: 'remind', at: day(5) } })
        : kind === 'draft' ? service.createTask(personal, 'mcp')
        : kind === 'not-submitted' ? service.createTask({ ...base, schedule: review.schedule })
        : service.createTask(review)
      const { id } = task
      if (kind === 'paused') service.transitionPhase(id, 'on_hold', { subPhase: 'paused' })
      if (kind === 'review') {
        const { conversationId } = await service.dispatchAdversarialReview(id)
        const transcriptPath = join(fx.root, 'verdict.jsonl')
        writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'BLOCKING' }))
        fx.stop(conversationId, { transcriptPath })
      }
      if (kind === 'stale') service.setTaskSchedule(id, { ...review.schedule, cron: '10 9 * * *' })
      if (kind === 'edited') service.updateTask(id, { userNotes: 'Read the updated table' })
      const before = get(id)
      const displayed = kind === 'stale' || kind === 'edited' ? task : before
      const result = await accept(displayed, kind === 'plan' ? { planReceipt: 'old' } : kind === 'rule' ? { scheduleReceipt: 'old' } : {})
      expect(result.ok).toBe(false)
      expect(get(id)).toEqual(before)
    },
  )

  it('refuses a change to the evidence between the card check and acceptance', async () => {
    const { service, get } = fx
    const task = service.createTask(review)
    const complete = service.completeScheduleCycle.bind(service)
    vi.spyOn(service, 'completeScheduleCycle').mockImplementationOnce((...args) => {
      service.addTaskRef(task.id, { kind: 'file', target: 'new.csv' })
      return complete(...args)
    })
    expect((await accept(task)).error).toMatch(/approval-changed|schedule-changed/)
    expect(get(task.id).subPhase).toBe('review')
    expect(get(task.id).schedule?.enabled).toBe(true)
  })
})
