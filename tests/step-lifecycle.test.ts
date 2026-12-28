import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveTaskCta } from '../src/client/cta.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Manual edits during handoff and independent review', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  async function start(review = true) {
    const { id } = fx.service.createTask({
      title: 'Compare numbers', taskKind: 'relay', workspaceId: 'fixture', subgoals: [
        { id: 'verify', title: 'Verify counts', gateMode: review ? 'review' : 'auto' },
        { id: 'write', title: 'Report results', dependencies: ['verify'], handoffTrigger: 'auto' },
      ],
    })
    const { conversationId } = await fx.service.dispatchTask(id)
    fx.asCaller(conversationId)
    return { id, worker: conversationId }
  }

  async function handOff(review = true) {
    const { id, worker } = await start(review)
    const result = await fx.call('board_subgoal_update', { taskId: id, subgoalId: 'verify', status: 'done' })
    expect(result.ok).toBe(true)
    fx.stop(worker)
    fx.get(id)
    return id
  }
  const verdict = (id: string) => fx.call('board_subgoal_verdict', { taskId: id, subgoalId: 'verify', pass: true })
  const pending = (id: string) => fx.db.db.prepare(
    "SELECT kind FROM task_baton_queue WHERE task_id=? AND state IN ('claimed','pending')",
  ).all(id)

  it.each(['delete', 'reopen'] as const)('does not strand an active review after a human chooses to %s the step', async (action) => {
    const id = await handOff()
    const [reviewer] = await fx.service.drainBatons(id)
    expect(reviewer).toBeTruthy()
    if (action === 'delete') fx.service.deleteSubgoal(id, 'verify')
    else fx.service.updateSubgoal(id, 'verify', { status: 'open' })
    fx.asCaller(reviewer)
    expect((await verdict(id)).ok).toBe(false)
    fx.stop(reviewer)
    expect(await fx.service.drainBatons(id)).toEqual([])
    const task = fx.get(id)
    expect(task.phase).toBe('needs_you')
    expect(task.subPhase).toBe('needs_input')
    expect(resolveTaskCta(task).action).toBe('dispatch_next_baton')
    expect(task.subgoals[0].dependencies).toEqual([])
    expect(task.subgoals[0].status).toBe('open')
    await fx.service.dispatchTask(id)
    expect(fx.get(id).executions.at(-1)?.subgoalId).toBe(action === 'delete' ? 'write' : 'verify')
  })

  it('discards an obsolete review when adding a command returns the task to draft', async () => {
    const id = await handOff()
    const draft = fx.service.addSubgoal(id, { title: 'Check environment', verifyCmd: 'node --version' })
    expect(draft.approvedAt).toBeUndefined()
    expect(draft.subPhase).toBe('draft')
    expect(resolveTaskCta(draft).action).toBe('approve_draft')
    expect(draft.subgoals[0]).toMatchObject({ status: 'open', attemptCount: 0 })
    expect(pending(id)).toHaveLength(0)
    fx.service.transitionPhase(id, 'todo', { subPhase: 'ready', approvalDigest: draft.approvalDigest })
    const run = await fx.service.dispatchTask(id)
    expect(run.task.executions.at(-1)?.subgoalId).toBe('verify')
  })

  it('invalidates a reviewer when the plan is extended in a new revision', async () => {
    const id = await handOff()
    const [reviewer] = await fx.service.drainBatons(id)
    const extended = fx.service.planBreakdown({ taskId: id, subgoals: [{ title: 'Show totals' }] }, 'ui')
    expect(extended.subgoals[0].status).toBe('open')
    expect(extended.subPhase).toBe('needs_input')
    fx.asCaller(reviewer)
    expect((await verdict(id)).ok).toBe(false)
    fx.stop(reviewer)
    expect(await fx.service.drainBatons()).toEqual([])
    expect(fx.get(id).subPhase).toBe('needs_input')
  })

  it('cancels a queued review before the reviewer starts', async () => {
    const id = await handOff()
    expect(pending(id)).toHaveLength(1)
    const reopened = fx.service.updateSubgoal(id, 'verify', { status: 'open' })
    expect(pending(id)).toHaveLength(0)
    expect(reopened.subPhase).toBe('needs_input')
    expect(await fx.service.drainBatons()).toEqual([])
    expect(fx.launches).toHaveLength(1)
  })

  it.each(['single', 'batch'])('does not resurrect an abandoned reviewer on %s archive and restore', async (mode) => {
    const id = await handOff()
    const [reviewer] = await fx.service.drainBatons(id)
    if (mode === 'single') fx.service.archiveTask(id)
    else fx.service.batchTasks({ action: 'archive', taskIds: [id] })
    fx.stop(reviewer)
    if (mode === 'single') fx.service.restoreTask(id)
    else fx.service.batchTasks({ action: 'unarchive', taskIds: [id] })
    fx.asCaller(reviewer)
    expect((await verdict(id)).ok).toBe(false)
    const restored = fx.get(id)
    expect(restored.subPhase).toBe('needs_input')
    expect(restored.subgoals[0]).toMatchObject({ status: 'open', attemptCount: 0 })
    expect(await fx.service.drainBatons()).toEqual([])
    expect(fx.launches).toHaveLength(2)
  })

  it('retains a submitted verdict for manual checks across archive without launching the next worker', async () => {
    const id = await handOff()
    const [reviewer] = await fx.service.drainBatons(id)
    fx.asCaller(reviewer)
    expect((await verdict(id)).ok).toBe(true)
    fx.service.archiveTask(id)
    fx.stop(reviewer)
    const restored = fx.service.restoreTask(id)
    expect(restored.subgoals[0].lastGateReceipt?.reviewState).toBe('needs_human')
    expect(restored.subPhase).toBe('needs_input')
    expect(await fx.service.drainBatons()).toEqual([])
    await fx.service.confirmStepReview(id, 'verify', { pass: true })
    expect(await fx.service.drainBatons(id)).toHaveLength(1)
  })

  it('keeps an assigned step in place while its worker runs, and never logs a success from deleting it', async () => {
    const { id, worker } = await start(false)
    expect(() => fx.service.deleteSubgoal(id, 'verify')).toThrow(/execution-open/)
    expect(fx.get(id).subgoals).toHaveLength(2)
    fx.stop(worker, { terminationReason: 'USER_CANCELLED' })
    const task = fx.service.deleteSubgoal(id, 'verify')
    expect(task.executions[0].result).toBe('cancelled')
    expect(task.phase).toBe('on_hold')
  })

  it('offers acceptance after the queued final step is removed but withdraws it if work is added or reopened', async () => {
    const id = await handOff(false)
    const reduced = fx.service.deleteSubgoal(id, 'write')
    expect(reduced.subPhase).toBe('review')
    expect(resolveTaskCta(reduced).action).toBe('approve_review')
    expect(pending(id)).toHaveLength(0)
    const extended = fx.service.addSubgoal(id, { title: 'Review again' })
    expect(extended.subPhase).toBe('needs_input')
    expect(resolveTaskCta(extended).action).toBe('dispatch_next_baton')
    const checked = fx.service.updateSubgoal(id, extended.subgoals[1].id, { status: 'done' })
    expect(checked.subPhase).toBe('review')
    const reopened = fx.service.updateSubgoal(id, 'verify', { status: 'open' })
    expect(reopened.subPhase).toBe('needs_input')
    expect(resolveTaskCta(reopened).action).toBe('dispatch_next_baton')
    expect(await fx.service.drainBatons(id)).toEqual([])
  })
})
