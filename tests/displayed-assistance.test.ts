import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe.each(['plan-idea', 'review/dispatch', 'prep-dispatch', 'step-prep'])('Displayed request for %s', action => {
  const fixed = Date.now()
  let fx: ReturnType<typeof createRunnerFixture>
  let service: BoardService
  let taskId: string

  beforeEach(() => {
    fx = createRunnerFixture({ now: () => fixed })
    service = new BoardService(fx.db, fx.paths, { agentBridge: fx.bridge, maxConcurrentLaunches: 1, now: () => fixed })
    const prep = action.includes('prep')
    taskId = service.createTask({
      title: 'Check the monthly totals', workspaceId: 'fixture', taskKind: prep ? 'human' : 'agent',
      phase: action === 'review/dispatch' ? 'needs_you' : 'todo',
      subPhase: prep ? 'ready' : action === 'plan-idea' ? 'idea' : 'review',
      subgoals: [{ id: 'check', title: 'Read data', assignee: prep ? 'human' : 'agent' }],
    }).id
  })
  afterEach(async () => { await fx.cleanup() })

  async function send(planReceipt?: string) {
    const path = action === 'step-prep' ? 'prep-dispatch' : action
    const route = buildBoardApiRoutes(service).find(r => r.path === '/api/tasks/' + path)!
    return route.handler({
      taskId, planReceipt, prompt: 'Assemble a checklist', subgoalId: action === 'step-prep' ? 'check' : undefined,
    })
  }

  it('rejects a stale or missing plan without opening a session or leaving a claim behind', async () => {
    const shown = fx.get(taskId)
    const fresh = fx.service.updateTask(taskId, { userNotes: 'Use the corrected version' })
    expect(shown.updatedAt).toBe(fresh.updatedAt)
    await expect(send(shown.planReceipt)).rejects.toThrow(/approval-changed/)
    await expect(send()).rejects.toThrow(/approval-changed/)
    expect(fx.launches).toHaveLength(0)
    expect(fx.get(taskId).conversations).toHaveLength(0)
    fx.service.setUserMarks(taskId, { pin: true })
    await send(fresh.planReceipt)
    expect(fx.launches).toHaveLength(1)
    expect(fx.get(taskId).conversations).toHaveLength(1)
  })

  it('checks new feedback while waiting behind another launch and releases the slot', async () => {
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    service.admissionQueue.enqueue({ groupId: 'busy', start: () => wait, abandon: release })
    const pending = send(fx.get(taskId).planReceipt)
    try {
      await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(1))
      fx.service.addTaskComment(taskId, { bodyMd: 'The report changed. Please check the new table.' })
    } finally { release() }
    await expect(pending).rejects.toThrow(/plan-changed|review-changed|prep-changed/)
    expect(fx.launches).toHaveLength(0)
    await send(fx.get(taskId).planReceipt)
    expect(fx.launches).toHaveLength(1)
  })
})
