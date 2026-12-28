import { describe, expect, it } from 'vitest'
import { rerunSelection } from '../src/core/index.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { createRunnerFixture } from './runner-fixture.ts'
import { png } from './research-fixture.ts'
import { researchScenario } from './research-scenario.ts'

describe('End-to-end research relay', () => {
  it('redraws a rejected plot, revises a paper, then reruns only the affected range after a data correction', async () => {
    const fx = createRunnerFixture()
    const plots: number[][] = []
    try {
      const task = await researchScenario(fx, {
        async draw(items, overlap) {
          plots.push(items)
          const stride = 1200 * 3 + 1
          const rows = Buffer.alloc(800 * stride)
          const rect = (x: number, y: number, w: number, h: number, value: number) => {
            for (let i = y; i < y + h; i++) rows.fill(value, i * stride + 1 + x * 3, i * stride + 1 + (x + w) * 3)
          }
          rect(0, 0, 1200, 800, 255)
          items.forEach((n, i) => rect(200 + 300 * i, 700 - n * 100, 160, n * 100, 80))
          rect(850, overlap ? 340 : 80, 240, 55, 210)
          return png(1200, 800, rows)
        },
        async rerun(stale) {
          const route = buildBoardApiRoutes(fx.service).find((r) => r.path === '/api/tasks/run-scope')!
          const selection = stale.subgoals.slice(1)
          await route.handler({
            taskId: stale.id, startSubgoalId: selection[0].id, endSubgoalId: selection[1].id,
            expectedStepIds: selection.map((s) => s.id), expectedRerun: rerunSelection(selection),
            rerun: true, approvalDigest: stale.approvalDigest ?? null, planReceipt: stale.planReceipt,
          })
        },
      })
      expect(plots).toEqual([[2, 3, 4], [2, 3, 4], [2, 3, 5]])
      expect(task.subgoals.map((s) => s.status)).toEqual(['done', 'done', 'done'])
      expect(task.subgoals.map((s) => s.reviewLedger?.round)).toEqual([undefined, 3, 3])
      expect(task.subgoals[2].reviewLedger?.items.every((i) => i.evidence && i.resolved)).toBe(true)
      expect(task.subgoals[2].inputFingerprints?.map((f) => f.path)).toEqual(['trial.csv', 'summary.csv', 'figure.png'])
    } finally { await fx.cleanup() }
  }, 15_000)
})
