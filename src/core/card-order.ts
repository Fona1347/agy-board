import type { TaskPhase } from './types.ts'

/** Layout only. Focus and the Kanban lanes must never change dispatch order or edit times. */
export type CardOrders = Partial<Record<'focus' | TaskPhase, string[]>>
export type CardOrderOptions = { view: 'focus' | 'kanban'; reset?: boolean }

/** Sort only the slots that the user has arranged. New deadlines keep their automatic slots. */
export function applyCardOrder<T extends { id: string }>(items: T[], order?: readonly string[]): T[] {
  if (!order?.length) return items
  const byId = new Map(items.map(item => [item.id, item]))
  const sorted: T[] = []
  for (const id of order) {
    const item = byId.get(id)
    if (item && byId.delete(id)) sorted.push(item)
  }
  let index = 0
  return items.map(item => byId.has(item.id) ? item : sorted[index++])
}

/** A filtered drag or reset only replaces the visible subset of a saved order. */
export function mergeCardOrder(previous: readonly string[], visible: readonly string[], reset = false): string[] {
  const changed = new Set(visible)
  if (reset) return previous.filter(id => !changed.has(id))
  const next = [...changed]
  let index = 0
  return previous.map(id => changed.has(id) ? next[index++] : id).concat(next.slice(index))
}
