import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskRecord } from '../src/core/types.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardDatabase } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Consistent reads across board, hooks and detail requests', () => {
  const fixed = Date.now()
  let fx: ReturnType<typeof createRunnerFixture>
  let peer: BoardDatabase
  beforeEach(() => {
    fx = createRunnerFixture({ now: () => fixed })
    peer = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    peer.close()
    await fx.cleanup()
  })

  it.each(['card', 'list', 'linked', 'snapshot', 'detail'])(
    'does not mix a new approval with the old %s while a second connection commits', async mode => {
      const { db, service } = fx
      const { id } = service.createTask({
        title: 'First version', reminderAt: fixed + 60_000, subgoals: [{ id: 'check', title: 'Read A' }],
      })
      db.db.prepare('INSERT INTO task_conversations(task_id,conversation_id,linked_at) VALUES (?,?,?)')
        .run(id, 'discussion', fixed)
      const first = db.getTask(id)!
      const revision = db.getRevision()
      let committed = false
      const prepare = db.db.prepare.bind(db.db)
      vi.spyOn(db.db, 'prepare').mockImplementation(sql => {
        // Pause after the parent row has been read, before the steps are loaded.
        if (!committed && sql.includes('FROM task_subgoals')) {
          peer.inTransaction(() => {
            peer.db.prepare("UPDATE tasks SET title='Second version' WHERE id=?").run(id)
            peer.db.prepare("UPDATE task_subgoals SET title='Read B' WHERE task_id=?").run(id)
            peer.db.prepare("INSERT INTO task_events(id,task_id,kind,source,created_at) VALUES ('change',?,'phase_changed','ui',?)")
              .run(id, fixed)
            peer.bumpRevision()
          })
          committed = true
        }
        return prepare(sql)
      })
      const read = async (): Promise<TaskRecord> => {
        if (mode === 'card') return db.getTask(id)!
        if (mode === 'list') return db.listTasks()[0]
        if (mode === 'linked') return db.findTasksByConversationId('discussion')[0]
        if (mode === 'snapshot') {
          const board = service.getSnapshot()
          expect(board.revision).toBe(revision)
          return board.tasks[0]
        }
        const detail = buildBoardApiRoutes(service).find(r => r.path === '/api/tasks/get')!
        const result = await detail.handler({ taskId: id }) as ReturnType<typeof service.getTaskDetail>
        expect(result.revision).toBe(revision)
        expect(result.events.some(e => e.id === 'change')).toBe(false)
        return result.task
      }
      const seen = await read()
      expect(committed).toBe(true)
      expect(seen.title).toBe('First version')
      expect(seen.subgoals[0].title).toBe('Read A')
      expect(seen.planReceipt).toBe(first.planReceipt)
      expect(seen.reminderReceipt).toBe(first.reminderReceipt)
      const latest = service.getTaskDetail(id)
      expect(latest.revision).toBe(revision + 1)
      expect(latest.task.title).toBe('Second version')
      expect(latest.task.subgoals[0].title).toBe('Read B')
      expect(latest.task.reminderReceipt).toBe('change')
      expect(latest.task.planReceipt).not.toBe(first.planReceipt)
      expect(latest.events.some(e => e.id === 'change')).toBe(true)
    },
  )

  it('selects the latest event and approval cycle per task for equal timestamps', () => {
    const { service, db } = fx
    const tasks = Array.from({ length: 24 }, (_, i) => service.createTask({
      title: 'Check ' + i, reminderAt: fixed + 120_000,
      schedule: i % 2 ? undefined : { enabled: true, action: 'remind', mode: 'once', at: fixed + 90_000 },
    }))
    for (const [i, task] of tasks.entries()) {
      if (i % 3 === 0) {
        service.transitionPhase(task.id, 'todo', { subPhase: 'draft' })
        service.transitionPhase(task.id, 'todo', { subPhase: 'ready' })
      }
      service.setUserMarks(task.id, { pin: true })
    }
    const byId = new Map(db.listTasks().map(task => [task.id, task]))
    for (const [i, task] of tasks.entries()) {
      const current = byId.get(task.id)!
      const single = db.getTask(task.id)!
      expect(current.planReceipt).toBe(single.planReceipt)
      expect(current.planReceipt === task.planReceipt).toBe(i % 3 !== 0)
      expect(current.scheduleReceipt).toBe(single.scheduleReceipt)
      const event = db.db.prepare('SELECT id FROM task_events WHERE task_id=? ORDER BY rowid DESC LIMIT 1').get(task.id)
      expect(current.reminderReceipt).toBe(event?.id)
    }
  })

  it('releases a failed read and never commits an outer write', () => {
    const { db, service } = fx
    const { id } = service.createTask({ title: 'Before' })
    expect(() => db.readSnapshot(() => { throw new Error('Read failed') })).toThrow('Read failed')
    expect(() => db.inTransaction(() => {
      db.db.prepare("UPDATE tasks SET title='Pending' WHERE id=?").run(id)
      expect(db.getTask(id)?.title).toBe('Pending')
      expect(peer.getTask(id)?.title).toBe('Before')
      throw new Error('Cancel')
    })).toThrow('Cancel')
    expect(db.getTask(id)?.title).toBe('Before')
  })
})
