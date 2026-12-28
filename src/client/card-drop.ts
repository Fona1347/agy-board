import { useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'
import {
  closestCenter, PointerSensor, type CollisionDetection, type DragEndEvent,
  type DroppableContainer, type Modifiers, type PointerSensorProps,
} from '@dnd-kit/core'
import { arrayMove } from '@dnd-kit/sortable'

/** The move that crosses the activation threshold may also be the last one.
 * Commit drag start once so a same-frame pointerup sees the measured slots. */
export class CardPointerSensor extends PointerSensor {
  constructor(props: PointerSensorProps) {
    super({ ...props, onStart: point => flushSync(() => props.onStart(point)) })
  }
}

type Release = Pick<PointerEvent, 'pointerId' | 'timeStamp' | 'clientX' | 'clientY'>

/** Today's rows share one timeline. Never drift sideways or into another section. */
export const focusDragBounds: Modifiers = [({ transform, activeNodeRect: row, containerNodeRect: list }) => ({
  ...transform,
  x: 0,
  y: row && list ? Math.max(list.top - row.top, Math.min(transform.y, list.bottom - row.bottom)) : transform.y,
})]

/** Match the handle to the same slot that will receive the drop. A wrapped
 * title changes the row's center. Keep all measured slots for fast releases. */
export const focusRowCollision: CollisionDetection = args => {
  const hits = closestCenter(args)
  const y = args.pointerCoordinates?.y
  if (y === undefined) return hits
  const index = hits.findIndex(({ id }) => {
    const rect = args.droppableRects.get(id)
    return rect && y >= rect.top && y < rect.bottom
  })
  if (index > 0) hits.unshift(...hits.splice(index, 1))
  return hits
}

/** dnd-kit can still report the previous frame on a quick release. Resolve only
 * a direct hit on a measured slot in this list. Keep keyboard and gap behavior. */
export function orderAfterDrop(
  cards: readonly { id: string }[],
  event: DragEndEvent,
  release: Release | null,
): string[] | undefined {
  const { active, over, activatorEvent: start, collisions } = event
  if (!over) return
  const ids = cards.map(card => card.id)
  const from = ids.indexOf(String(active.id))
  if (from < 0) return
  let to = ids.indexOf(String(over.id))
  if (release && start.type === 'pointerdown' && (start as PointerEvent).pointerId === release.pointerId &&
      start.timeStamp <= release.timeStamp) {
    const { clientX: x, clientY: y } = release
    for (const hit of collisions ?? []) {
      const slot = hit.data?.droppableContainer as DroppableContainer | undefined
      const rect = slot?.rect?.current
      if (!rect || slot?.disabled || x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) continue
      const index = ids.indexOf(String(hit.id))
      if (index < 0) continue
      to = index
      break
    }
  }
  if (to >= 0 && from !== to) return arrayMove(ids, from, to)
}

export function useCardDrop() {
  const release = useRef<Release | null>(null)
  const captureRelease = ({ pointerId, timeStamp, clientX, clientY }: ReactPointerEvent) => {
    release.current = { pointerId, timeStamp, clientX, clientY }
  }
  const reorder = (cards: readonly { id: string }[], event: DragEndEvent) => {
    const point = release.current
    release.current = null
    return orderAfterDrop(cards, event, point)
  }
  return { captureRelease, reorder }
}
