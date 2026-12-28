import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TaskRecord } from '../src/core/types.ts'
import { filterKanbanTasks, partitionFocusTasks, splitQuietPool } from '../src/client/viewFilters.ts'
import { BoardDatabase } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('An explicit choice to set a task aside', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  const now = Date.now()
  beforeEach(() => { fx = createRunnerFixture({ now: () => now }) })
  afterEach(async () => { await fx.cleanup() })
  const move = (task: TaskRecord, back = false) => fx.service.batchTasks({
    action: back ? 'return_to_queue' : 'move_later', taskIds: [task.id], planReceipts: { [task.id]: task.planReceipt },
  }).tasks[0]

  it('does not turn a draft into an approved task, even after reopening the database', async () => {
    const draft = fx.service.createTask({ title: 'Maybe upgrade', priority: 'low' }, 'mcp')
    const later = move(draft)
    expect(later.subPhase).toBe('draft')
    expect(later.approvedAt).toBeUndefined()
    expect(later.userMarks?.laterAt).toBe(now)
    const other = new BoardDatabase(fx.paths.dbPath)
    try {
      expect(other.getTask(draft.id)?.userMarks?.laterAt).toBe(now)
    } finally { other.close() }
    expect(() => move(draft)).toThrow(/approval-changed/)
    expect(() => fx.service.transitionPhase(later.id, 'todo', { subPhase: 'ready' })).toThrow(/task-later/)
    const back = move(later, true)
    expect(back.userMarks?.laterAt).toBeUndefined()
    expect(back.subPhase).toBe('draft')
    await expect(fx.service.dispatchTask(back.id)).rejects.toThrow(/draft-not-approved/)
  })

  it('keeps prior approval but blocks work, selection by AI and timers until explicitly returned', async () => {
    const task = fx.service.createTask({ title: 'Test the upgrade', priority: 'urgent', workspaceId: 'fixture' })
    fx.service.setUserMarks(task.id, { pin: true })
    expect((await fx.call('next_ready_task')).task.id).toBe(task.id)
    const later = move(fx.get(task.id))
    expect(later.approvedAt).toBe(task.approvedAt)
    expect(later.userMarks?.pinnedAt).toBeUndefined()
    expect((await fx.call('next_ready_task')).task).toBeNull()
    expect(partitionFocusTasks([later], now).todayTodos).toEqual([])
    expect(filterKanbanTasks([later], now).readyTodos).toEqual([])
    expect(() => fx.service.setTaskReminder(task.id, now)).toThrow(/task-later/)
    expect(() => fx.service.setTaskSchedule(task.id, { mode: 'once', at: now + 1000, action: 'dispatch' })).toThrow(/task-later/)
    await expect(fx.service.dispatchTask(task.id)).rejects.toThrow(/task-later/)
    expect(fx.launches).toHaveLength(0)
    move(later, true)
    expect(fx.launches).toHaveLength(0)
    expect((await fx.call('next_ready_task')).task.id).toBe(task.id)
  })

  it('does not silently reclassify unplanned work, far dates or timed snoozes', () => {
    const low = fx.service.createTask({ title: 'Brainstorm', priority: 'low', subPhase: 'backlog' })
    const draft = fx.service.createTask({ title: 'Question' }, 'mcp')
    const event = fx.service.createTask({ title: 'Seminar', dueAt: now + 7 * 86400000 }, 'mcp')
    const wake = fx.service.setUserMarks(fx.service.createTask({ title: 'Read' }).id, { snoozeUntil: now + 60000 })
    const later = move(fx.service.createTask({ title: 'Wait for funding' }))
    const groups = splitQuietPool(partitionFocusTasks([low, draft, event, wake, later], now).quietPool, now)
    expect(groups.queue.map(t => t.id).sort()).toEqual([low.id, draft.id].sort())
    expect(groups.dated.map(t => t.id)).toEqual([wake.id, event.id])
    expect(groups.later.map(t => t.id)).toEqual([later.id])
    expect(() => fx.service.batchTasks({ action: 'move_later', taskIds: [low.id, event.id] })).toThrow(/later-unavailable/)
    expect(fx.get(low.id).userMarks?.laterAt).toBeUndefined()
    expect(() => fx.service.batchTasks({ action: 'return_to_queue', taskIds: [later.id] }, 'mcp')).toThrow(/human-override-required/)
    expect(() => move(wake)).toThrow(/later-unavailable/)
  })
})
