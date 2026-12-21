import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TASK_TEXT_FIELDS, type TaskRecord } from '../src/core/types.ts'
import { buildBoardApiRoutes, formatApiError } from '../src/entry/router.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Saving text from two windows', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let peer: BoardService
  let initial: TaskRecord
  const update = (patch: object, receipts: unknown = initial.textReceipts, taskId = initial.id) => {
    const route = buildBoardApiRoutes(fx.service).find(r => r.path === '/api/tasks/update')!
    try {
      return { status: 200, body: route.handler({ taskId, patch, textReceipts: receipts }) }
    } catch (error) { return formatApiError(error) }
  }
  beforeEach(() => {
    const now = Date.now()
    fx = createRunnerFixture({ now: () => now })
    peer = new BoardService(new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false }), fx.paths, {
      agentBridge: fx.bridge, now: () => now,
    })
    initial = fx.service.createTask({
      workspaceId: 'fixture', title: 'Work', description: 'Brief', userNotes: 'My note',
      prompt: 'Do this', nextAction: 'Read', phase: 'todo', subPhase: 'draft',
    })
  })
  afterEach(async () => { peer.db.close(); await fx.cleanup() })

  it.each(TASK_TEXT_FIELDS)('prevents stale %s from overwriting or partially saving a patch', field => {
    const changed = peer.updateTask(initial.id, { [field]: 'Other window' })
    expect(changed.updatedAt).toBe(initial.updatedAt)
    const revision = fx.db.getRevision()
    const patch = { priority: 'urgent', [field]: 'My edit' }
    expect(update(patch)).toMatchObject({ status: 409, body: { error: expect.stringContaining('text-changed') } })
    expect(fx.db.getRevision()).toBe(revision)
    expect(fx.get(initial.id)).toEqual(changed)
    expect(update(patch, changed.textReceipts)).toMatchObject({ status: 200, body: { task: patch } })
  })

  it('accepts independent edits and clearing a field without replaying other text', () => {
    peer.updateTask(initial.id, { title: 'New', prompt: 'Updated' })
    expect(update({ userNotes: '', nextAction: null }).status).toBe(200)
    const result = fx.get(initial.id)
    expect(result).toMatchObject({ title: 'New', prompt: 'Updated', userNotes: '' })
    expect(result.nextAction).toBeUndefined()
    expect(update({ nextAction: 'Old' }).status).toBe(409)
    expect(update({ priority: 'urgent' }, null).status).toBe(200)
  })

  it('rejects missing, mixed or cross-task versions before writing any changes', () => {
    const copy = fx.service.createTask({ title: initial.title, workspaceId: 'fixture' })
    const revision = fx.db.getRevision()
    for (const receipts of [null, {}, [], 'old', copy.textReceipts, { title: initial.textReceipts!.prompt }]) {
      expect(update({ title: 'No' }, receipts).status).toBe(409)
    }
    expect(update({ title: 'No', userNotes: 'No' }, { title: initial.textReceipts!.title }).status).toBe(409)
    expect(fx.db.getRevision()).toBe(revision)
    expect(fx.get(initial.id)).toEqual(initial)
  })

  it('keeps human notes exclusive and checks versioned edits from the embedded card', async () => {
    const taskId = initial.id
    const shown = initial.textReceipts!
    const latest = peer.updateTask(taskId, { title: 'Changed', userNotes: 'Human update' })
    const revision = fx.db.getRevision()
    const args = { taskId, title: 'My title', description: 'Do not partially apply' }
    expect((await fx.call('board_update', { ...args, textReceipts: shown })).error).toContain('text-changed')
    for (const noteReceipt of [undefined, shown.userNotes]) {
      expect((await fx.call('board_app_save_user_notes', { taskId, userNotes: 'My edit', noteReceipt })).error)
        .toContain('text-changed')
    }
    expect(fx.db.getRevision()).toBe(revision)
    expect(fx.get(taskId)).toEqual(latest)
    expect((await fx.call('board_update', { ...args, textReceipts: latest.textReceipts })).ok).toBe(true)
    expect((await fx.call('board_app_save_user_notes', {
      taskId, userNotes: 'Mine', noteReceipt: latest.textReceipts!.userNotes,
    })).ok).toBe(true)
    expect(fx.get(taskId)).toMatchObject({ title: 'My title', userNotes: 'Mine' })
    expect(() => peer.updateTask(taskId, { userNotes: 'No' }, 'mcp')).toThrow(/user-notes-human-only/)
    expect(fx.launches).toHaveLength(0)
  })
})
