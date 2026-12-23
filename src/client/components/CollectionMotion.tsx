import { useDndContext } from '@dnd-kit/core'
import type { useSortable } from '@dnd-kit/sortable'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export const ease = 'cubic-bezier(.2,.75,.3,1)'
export function reducedMotion() {
  return typeof window === 'undefined' || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

/** Measure the real height (including wrapped titles). A second click reverses
 * from the current frame. Folded rows immediately leave keyboard navigation. */
export function Fold({ open, id, children }: { open: boolean; id?: string; children: ReactNode }) {
  const [present, setPresent] = useState(open)
  const ref = useRef<HTMLDivElement>(null)
  const previous = useRef(open)
  const current = useRef<Animation | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || previous.current === open) return
    previous.current = open
    const from = current.current || !open ? el.getBoundingClientRect().height : 0
    current.current?.cancel()
    const to = open ? el.getBoundingClientRect().height : 0
    const finish = () => {
      delete el.dataset.folding
      setPresent(open)
      current.current = null
    }
    if (!el.animate || reducedMotion() || from === to) return finish()
    el.dataset.folding = 'true'
    setPresent(true)
    const animation = el.animate([
      { height: from + 'px', opacity: from ? 1 : 0 },
      { height: to + 'px', opacity: open ? 1 : 0 },
    ], { duration: open ? 202 : 175, easing: ease })
    current.current = animation
    animation.onfinish = () => { if (current.current === animation) finish() }
  }, [open])
  useLayoutEffect(() => () => current.current?.cancel(), [])
  return <div className="collection-fold" id={id} ref={ref} hidden={!open && !present} aria-hidden={!open} inert={!open}>
    {(open || present) && children}
  </div>
}

/** DnD owns transform. Settle the actual node from its last painted rectangle,
 * using independent translate so a fast release never restarts at the origin. */
export function useLanding(drag: ReturnType<typeof useSortable>) {
  const from = useRef<DOMRect | null>(null)
  const settle = useRef<Animation | null>(null)
  useLayoutEffect(() => {
    const el = drag.node.current
    if (!el?.animate || reducedMotion()) return
    if (drag.isDragging) {
      settle.current?.cancel()
      from.current = el.getBoundingClientRect()
      return
    }
    const old = from.current
    if (!old) return
    from.current = null
    const box = el.getBoundingClientRect()
    const dx = old.left - box.left, dy = old.top - box.top
    if (Math.abs(dx) + Math.abs(dy) < 0.8) return
    settle.current = el.animate([
      { translate: dx + 'px ' + dy + 'px', zIndex: 4 },
      { translate: '0px 0px', zIndex: 4 },
    ], { duration: Math.min(210, 126 + Math.hypot(dx, dy) * 0.3), easing: ease })
  }, [drag.isDragging, drag.transform?.x, drag.transform?.y, drag.node])
  useLayoutEffect(() => () => settle.current?.cancel(), [])
}

export function LandingSlot({ items }: { items: readonly { id: string }[] }) {
  const { active, over, droppableRects } = useDndContext()
  if (!active || !over || !items.length) return null
  const from = items.findIndex(t => t.id === active.id)
  const to = items.findIndex(t => t.id === over.id)
  if (from < 0 || to < 0) return null
  const start = droppableRects.get(active.id), end = droppableRects.get(over.id)
  const first = droppableRects.get(items[0].id)
  if (!first || !start || !end) return null
  const top = (to > from ? end.bottom - start.height : end.top) - first.top
  return <span aria-hidden="true" className="landing-zone"
    style={{ top, left: end.left - first.left, width: start.width, height: start.height }} />
}
