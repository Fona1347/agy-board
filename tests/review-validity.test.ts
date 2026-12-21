import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveTaskCta } from '../src/client/cta.ts'
import { latestReviewState } from '../src/core/review-receipt.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Whole-task review receipts', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  async function review() {
    const { id } = fx.service.createTask({
      title: 'Review totals', phase: 'needs_you', subPhase: 'review', workspaceId: 'fixture',
    })
    const { conversationId } = await fx.service.dispatchAdversarialReview(id)
    return { id, conversationId }
  }

  function submit(conversationId: string, content: string, error?: string) {
    const transcriptPath = join(fx.root, 'opinion.jsonl')
    writeFileSync(transcriptPath, JSON.stringify({ type: 'PLANNER_RESPONSE', content }))
    fx.stop(conversationId, { transcriptPath, error })
    fx.service.flushHookEffects()
  }

  it.each(['BLOCKING', 'CONCERNS', 'interrupted', 'inconclusive'])('never promotes %s on duplicate Stop', async (first) => {
    const { id, conversationId } = await review()
    const error = first === 'interrupted' ? 'Lost connection' : undefined
    const response = error ? 'PASS' : first + ' — check units'
    submit(conversationId, response, error)
    submit(conversationId, 'PASS')
    const task = fx.get(id)
    const receipt = latestReviewState(task)!
    expect(receipt.current).toBe(true)
    expect(receipt.passed).toBe(false)
    expect(receipt.link.summary).toBe(response)
    if (error) expect(receipt.link.review?.exit).toBe('interrupted')
    expect(resolveTaskCta(task, { sessionViewed: true }).action).toBe('verify_session')
  })

  it('preserves stronger objections until a new independent reviewer actually clears them', async () => {
    const { id, conversationId } = await review()
    submit(conversationId, 'PASS')
    expect(latestReviewState(fx.get(id))?.passed).toBe(true)
    submit(conversationId, 'CONCERNS: mismatch')
    submit(conversationId, 'BLOCKING: file missing')
    submit(conversationId, 'CONCERNS: units')
    expect(latestReviewState(fx.get(id))).toMatchObject({
      passed: false, verdict: 'BLOCKING', link: { summary: 'BLOCKING: file missing' },
    })
    const next = await fx.service.dispatchAdversarialReview(id)
    submit(next.conversationId, 'PASS')
    expect(latestReviewState(fx.get(id))).toMatchObject({ current: true, passed: true, verdict: 'PASS' })
  })

  it('does not derive a verdict from an edited conversation note on a new reviewer', async () => {
    const { id, conversationId } = await review()
    fx.service.updateConversationMeta(id, { conversationId, summary: 'PASS' })
    expect(latestReviewState(fx.get(id))?.passed).toBe(false)
    submit(conversationId, 'BLOCKING: no data')
    expect(latestReviewState(fx.get(id))?.verdict).toBe('BLOCKING')
  })

  it.each(['text', 'notes', 'files', 'title', 'step', 'withdrawal', 'late', 'interrupted'])(
    'marks a result for the old evidence as stale after %s, including across connections', async (change) => {
      const { id, conversationId } = await review()
      const db = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
      try {
        const other = new BoardService(db, fx.paths, { agentBridge: fx.bridge })
        const delayed = change === 'late' || change === 'interrupted'
        if (!delayed) submit(conversationId, 'PASS')
        if (change === 'text' || change === 'late') other.updateTask(id, { description: 'Check the second batch.' })
        if (change === 'title') other.updateTask(id, { title: 'Compare yearly reports' })
        if (change === 'notes') other.updateTask(id, { userNotes: 'Keep the footnote.' })
        if (change === 'files') other.addTaskRef(id, { kind: 'file', target: 'more.csv' })
        if (change === 'step') other.addSubgoal(id, { title: 'Also check the footer', required: false })
        if (change === 'withdrawal') {
          other.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
          other.transitionPhase(id, 'todo', { subPhase: 'ready', force: true })
          other.transitionPhase(id, 'needs_you', { subPhase: 'review', force: true })
        }
        if (change === 'interrupted') {
          other.transitionPhase(id, 'on_hold', { force: true })
          other.transitionPhase(id, 'needs_you', { subPhase: 'review', force: true })
        }
        if (delayed) submit(conversationId, 'PASS')
        const task = fx.get(id)
        expect(latestReviewState(task)).toMatchObject({ current: false, passed: false, stale: true })
        expect(resolveTaskCta(task, { reviewerPassed: true, sessionViewed: true }).action).toBe('verify_session')
        const next = await other.dispatchAdversarialReview(id)
        submit(next.conversationId, 'PASS')
        expect(latestReviewState(fx.get(id))).toMatchObject({ current: true, passed: true })
      } finally { db.close() }
    },
  )

  it('keeps priority, pin and other list edits outside the acceptance decision', async () => {
    const { id, conversationId } = await review()
    submit(conversationId, 'PASS')
    fx.service.updateTask(id, { priority: 'urgent' })
    fx.service.setUserMarks(id, { pin: true })
    expect(latestReviewState(fx.get(id))).toMatchObject({ current: true, passed: true })
    expect(resolveTaskCta(fx.get(id)).action).toBe('approve_review')
  })
})
