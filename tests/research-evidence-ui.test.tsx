// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GateControls } from '../src/client/components/RunnerControls.tsx'
import type { SubgoalRecord } from '../src/core/types.ts'
import { checks } from './research-fixture.ts'

afterEach(cleanup)
const step = (): SubgoalRecord => ({
  id: 's2', taskId: 'series', title: 'Plot', detail: 'Check units', status: 'verifying', kind: 'review', gateMode: 'review',
  dependencies: [], required: true, addedBy: 'ui', sortOrder: 0, createdAt: 1, expectedRefs: ['figure.png'],
  research: { role: 'figure', minWidth: 1200, minHeight: 800 },
  lastGateReceipt: {
    summary: 'Inspect source', attempt: 2, passed: false, checkedAt: 1, reviewState: 'pending',
    figures: [{ width: 1500, height: 900, path: 'figure.png', bytes: 700, hash: 'digest', mtime: 10 }],
  },
})

describe('Research evidence in the existing step inspector', () => {
  it('shows file dimensions, retrieval status and observations on the correct image', () => {
    const sg = step()
    const save = vi.fn()
    const { rerender } = render(<GateControls step={sg} locale="zh" save={save} />)
    expect(screen.getByTestId('research-evidence')).toHaveTextContent('1500 × 900 px · 尚未取图')
    expect(screen.getByText(/PNG ≥ 1200/)).toBeVisible()
    sg.lastGateReceipt!.figures![0].viewedAt = 99
    sg.lastGateReceipt!.visualChecks = [checks()]
    rerender(<GateControls step={sg} locale="zh" save={save} />)
    fireEvent.click(screen.getByText(/复核会话已取图/))
    expect(screen.getByText('图文一致')).toBeVisible()
    expect(screen.getByText(checks().consistency)).toBeVisible()
    expect(save).not.toHaveBeenCalled()
  })

  it('shows the issue ledger when a new round starts and keeps evidence after resolution', () => {
    const sg = step()
    sg.reviewLedger = {
      round: 3, stalled: 2,
      items: [{ id: 'R1.1', text: 'Missing input', raised: 1, resolved: 2, evidence: 'See Table 1' },
        { id: 'R2.1', text: 'Missing legend', raised: 2 }],
    }
    render(<GateControls step={sg} locale="en" save={vi.fn()} />)
    const view = screen.getByTestId('research-ledger')
    expect(view).toHaveTextContent('Open 1/2')
    expect(screen.getByText(/R1.1 · Resolved in round 2/)).toBeVisible()
    expect(screen.getByText('See Table 1')).toBeVisible()
    expect(screen.getByText(/R2.1 · Open/)).toBeVisible()
    expect(screen.getByText(/Try a different approach/)).toBeVisible()
  })
})
