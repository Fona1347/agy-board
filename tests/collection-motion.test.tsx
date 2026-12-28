// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Fold } from '../src/client/components/CollectionMotion.tsx'

afterEach(cleanup)

function setup(initial = true) {
  const renderGroup = (open: boolean) => <Fold id="items" open={open}><button>Task</button></Fold>
  const { container, rerender } = render(renderGroup(initial))
  const fold = container.querySelector<HTMLDivElement>('#items')!
  return {
    fold,
    toggle(open: boolean) {
      let finish!: () => void, cancel!: () => void
      const finished = new Promise<void>((resolve, reject) => {
        finish = resolve
        cancel = () => reject(new Error('transition cancelled'))
      })
      // jsdom doesn't run CSS transitions. Simulate their finish and cancellation separately.
      Object.defineProperty(fold, 'getAnimations', { configurable: true, value: () => [
        { transitionProperty: 'background-color', finished: Promise.resolve() },
        { transitionProperty: 'grid-template-rows', finished },
      ] })
      rerender(renderGroup(open))
      return { finish, cancel }
    },
    withoutMotion(open: boolean) {
      Object.defineProperty(fold, 'getAnimations', { configurable: true, value: () => [] })
      rerender(renderGroup(open))
    },
  }
}

describe('collection folding', () => {
  it('disables interaction immediately and keeps the closed wrapper after the rows unmount', async () => {
    const { fold, toggle } = setup()
    const closing = toggle(false)
    expect(fold).toHaveAttribute('aria-hidden', 'true')
    expect(fold).toHaveAttribute('inert')
    await act(async () => {})
    expect(fold).toHaveAttribute('data-folding')
    expect(screen.getByText('Task')).toBeInTheDocument()
    await act(async () => closing.finish())
    expect(screen.queryByText('Task')).toBeNull()
    expect(fold).toHaveAttribute('aria-hidden', 'true')
    expect(fold).not.toHaveAttribute('data-folding')
    const opening = toggle(true)
    expect(fold).not.toHaveAttribute('inert')
    expect(screen.getByRole('button')).toBeVisible()
    await act(async () => opening.finish())
    expect(fold).not.toHaveAttribute('data-folding')
  })

  it('ignores stale callbacks when a partial fold reverses in either direction', async () => {
    const { fold, toggle } = setup(false)
    const open = toggle(true)
    const close = toggle(false)
    expect(screen.getByText('Task')).toBeInTheDocument()
    const reopen = toggle(true)
    await act(async () => { open.cancel(); close.finish() })
    expect(fold).toHaveAttribute('data-folding')
    expect(fold).toHaveAttribute('aria-hidden', 'false')
    await act(async () => reopen.finish())
    expect(screen.getByRole('button')).toBeVisible()
    expect(fold).not.toHaveAttribute('data-folding')
    const last = toggle(false)
    await act(async () => last.cancel())
    expect(screen.queryByText('Task')).toBeNull()
    expect(fold).not.toHaveAttribute('data-folding')
  })

  it('settles immediately with reduced motion or no transition', () => {
    const { fold, withoutMotion } = setup()
    withoutMotion(false)
    expect(screen.queryByText('Task')).toBeNull()
    expect(fold).not.toHaveAttribute('data-folding')
    withoutMotion(true)
    expect(screen.getByRole('button')).toBeVisible()
    expect(fold).not.toHaveAttribute('data-folding')
  })
})
