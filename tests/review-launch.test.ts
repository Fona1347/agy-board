import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

function barrier() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => { release = resolve })
  return { wait, release }
}

describe('Admission and ownership of independent reviewers', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  let service: BoardService
  beforeEach(() => {
    fx = createRunnerFixture()
    service = new BoardService(fx.db, fx.paths, { agentBridge: fx.bridge, maxConcurrentLaunches: 1 })
  })
  afterEach(async () => fx.cleanup())

  const create = () => service.createTask({
    title: 'Review totals', workspaceId: 'fixture', phase: 'needs_you', subPhase: 'review',
  }).id

  const write = (conversationId: string) => service.handleHookEvent({
    hookEventName: 'PreToolUse', conversationId, toolCall: { name: 'write_to_file', args: { TargetFile: 'report.txt' } },
  }).decision

  async function change(id: string, action: string) {
    if (action === 'pause' || action === 'resume') service.transitionPhase(id, 'on_hold', { force: true })
    if (action === 'resume') service.transitionPhase(id, 'needs_you', { subPhase: 'review', force: true })
    if (action === 'archive') service.archiveTask(id)
    if (action === 'close') service.transitionPhase(id, 'closed', { force: true })
    if (action === 'withdraw') service.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
    if (action === 'notes') service.updateTask(id, { userNotes: 'Compare all three years.' })
    if (action === 'edit') service.updateTask(id, { description: 'Recheck the revised dataset.' })
    if (action === 'files') service.addTaskRef(id, { kind: 'file', target: 'changed.csv' })
    if (action === 'priority') service.updateTask(id, { priority: 'high' })
    if (action === 'rework') await fx.service.dispatchTask(id, { mode: 'resume', conversationId: 'new-worker' })
  }

  it.each(['pause', 'resume', 'archive', 'close', 'withdraw', 'notes', 'edit', 'files', 'rework'])(
    'does not send an outdated inspection after %s while waiting for admission', async (action) => {
      const id = create()
      const busy = barrier()
      service.admissionQueue.enqueue({ groupId: 'busy', start: () => busy.wait, abandon: busy.release })
      const request = service.dispatchAdversarialReview(id)
      try {
        await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(1))
        await change(id, action)
      } finally { busy.release() }
      await expect(request).rejects.toThrow(/review-changed/)
      expect(fx.launches).toHaveLength(action === 'rework' ? 1 : 0)
      expect(fx.get(id).conversations.some((c) => c.role === 'reviewer')).toBe(false)
    },
  )

  it.each(['pause', 'archive', 'close', 'withdraw', 'edit', 'rework'])(
    'keeps the late session after %s unlinked and read-only until the matching Stop', async (action) => {
      const id = create()
      const admitted = barrier(), reply = barrier()
      fx.bridge.startConversation = async () => {
        admitted.release()
        await reply.wait
        return { conversationId: 'late-review', raw: {} }
      }
      const request = service.dispatchAdversarialReview(id)
      await admitted.wait
      try { await change(id, action) } finally { reply.release() }
      await expect(request).rejects.toThrow(/review-changed/)
      const after = fx.get(id)
      expect(after.conversations.some((c) => c.role === 'reviewer')).toBe(false)
      expect(write('late-review')).toBe('deny')
      fx.asCaller('late-review')
      expect((await fx.tool('board_update', { taskId: id, title: 'Late edit' })).isError).toBe(true)
      fx.stop('other')
      fx.stop('late-review', { fullyIdle: false })
      expect(write('late-review')).toBe('deny')
      fx.stop('late-review')
      expect(write('late-review')).toBe('allow')
      expect(fx.get(id).title).toBe('Review totals')
      expect(fx.get(id).phase).toBe(after.phase)
    },
  )

  it('serializes requests for the same card across connections but tolerates a priority change', async () => {
    const id = create()
    const busy = barrier()
    service.admissionQueue.enqueue({ groupId: 'busy', start: () => busy.wait, abandon: busy.release })
    const request = service.dispatchAdversarialReview(id)
    const db = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    try {
      await vi.waitFor(() => expect(service.admissionQueue.pendingCount).toBe(1))
      const peer = new BoardService(db, fx.paths, { agentBridge: fx.bridge })
      await expect(peer.dispatchAdversarialReview(id)).rejects.toThrow(/review-pending/)
      await change(id, 'priority')
    } finally {
      db.close()
      busy.release()
      await Promise.allSettled([request])
    }
    const result = await request
    expect(result.task.priority).toBe('high')
    expect(write(result.conversationId)).toBe('deny')
    expect(fx.launches).toHaveLength(1)
  })

  it.each(['origin', 'reviewer', 'worker', 'reserved'])('does not appropriate a %s session', async (role) => {
    const id = create()
    const other = create()
    const conversationId = 'assigned'
    const busy = barrier()
    let pending: Promise<unknown> | undefined
    if (role === 'reserved' || role === 'worker') {
      if (role === 'reserved') service.admissionQueue.enqueue({ groupId: 'busy', start: () => busy.wait, abandon: busy.release })
      pending = service.dispatchTask(other, { mode: 'resume', conversationId })
      if (role === 'worker') await pending
    } else {
      service.linkConversation(role === 'origin' ? id : other, { conversationId, role: role === 'origin' ? 'origin' : 'reviewer' })
    }
    fx.bridge.startConversation = async () => ({ conversationId, raw: {} })
    try {
      await expect(fx.service.dispatchAdversarialReview(id)).rejects.toThrow(/reviewer-conflict/)
      expect(fx.get(id).conversations.some((c) => c.role === 'reviewer')).toBe(false)
    } finally {
      busy.release()
      await pending
    }
    if (role === 'worker' || role === 'reserved') {
      expect(fx.get(other).executions.at(-1)?.conversationId).toBe(conversationId)
      expect(write(conversationId)).toBe('allow')
    }
  })

  it.each(['released', 'rejected'])('does not damage a replacement step review after a late host response (%s)', async (kind) => {
    const { id } = service.createTask({ title: 'Compare totals', workspaceId: 'fixture',
      subgoals: [{ id: 'review', title: 'Check inputs', gateMode: 'review' }] })
    const submit = async () => {
      const { conversationId } = await fx.service.dispatchTask(id, { mode: 'new' })
      await fx.service.updateSubgoalAndHandoff(id, 'review', { status: 'done' }, 'mcp')
      fx.stop(conversationId)
    }
    await submit()
    const start = fx.bridge.startConversation
    const admitted = barrier(), reply = barrier()
    fx.bridge.startConversation = async () => {
      admitted.release()
      await reply.wait
      if (kind === 'rejected') throw new Error('Host unavailable')
      return { conversationId: 'old-reviewer', raw: {} }
    }
    const draining = service.drainBatons(id)
    await admitted.wait
    fx.bridge.startConversation = start
    try {
      service.transitionPhase(id, 'on_hold', { force: true })
      service.transitionPhase(id, 'todo', { subPhase: 'ready', force: true })
      await submit()
    } finally {
      reply.release()
      await draining
    }
    const next = [...await draining, ...await service.drainBatons(id)]
    expect(next).toHaveLength(1)
    expect(fx.get(id).subgoals[0].lastGateReceipt?.reviewConversationId).toBe(next[0])
    expect(fx.get(id).subPhase).toBe('verifying')
    expect(write('old-reviewer')).toBe(kind === 'released' ? 'deny' : 'allow')
  })
})
