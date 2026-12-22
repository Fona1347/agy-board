import { describe, expect, it } from 'vitest'
import type { DragEndEvent } from '@dnd-kit/core'
import { focusDragBounds, focusRowCollision, orderAfterDrop } from '../src/client/card-drop.ts'
import { applyCardOrder, mergeCardOrder } from '../src/core/card-order.ts'
import { partitionFocusTasks } from '../src/client/viewFilters.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Card display order', () => {
  const slots = ['a', 'b', 'c'].map(id => ({ id }))
  const drop = (over: string, type = 'pointerdown') => ({
    active: { id: 'a' }, over: { id: over },
    activatorEvent: { type, pointerId: 7, timeStamp: 10 },
    collisions: slots.map(({ id }, i) => ({
      id, data: { droppableContainer: { rect: { current: { left: 0, right: 60, top: i * 50, bottom: i * 50 + 40 } } } },
    })),
  }) as unknown as DragEndEvent
  const point = { clientX: 12, clientY: 124, pointerId: 7, timeStamp: 20 }

  it('uses the grip for a wrapped row preview, keeping the other slots for the final release', () => {
    const box = (top: number, height: number) => ({ top, height, bottom: top + height, left: 0, right: 60, width: 60 })
    const args = {
      droppableContainers: slots,
      droppableRects: new Map([['a', box(0, 56)], ['b', box(56, 80)], ['c', box(136, 56)]]),
      collisionRect: box(38, 56),
      pointerCoordinates: { x: 12, y: 55 },
    } as unknown as Parameters<typeof focusRowCollision>[0]
    expect(focusRowCollision(args).map(hit => hit.id)).toEqual(['a', 'b', 'c'])
    expect(focusRowCollision({ ...args, pointerCoordinates: { x: 12, y: 56 } })[0].id).toBe('b')
    expect(focusRowCollision({ ...args, pointerCoordinates: null })[0].id).toBe('b')
  })

  it('keeps the date rail aligned and the active row inside Today', () => {
    const move = (y: number) => focusDragBounds[0]({
      transform: { x: 26, y, scaleX: 1, scaleY: 1 },
      activeNodeRect: { top: 30, bottom: 90 },
      containerNodeRect: { top: 10, bottom: 170 },
    } as Parameters<typeof focusDragBounds[number]>[0])
    expect(move(-80)).toMatchObject({ x: 0, y: -20 })
    expect(move(25)).toMatchObject({ x: 0, y: 25 })
    expect(move(99)).toMatchObject({ x: 0, y: 80 })
  })

  it('uses the slot at release even if a fast drag was last seen on the first or second card', () => {
    for (const over of ['a', 'b', 'c']) {
      expect(orderAfterDrop(slots, drop(over), point)).toEqual(['b', 'c', 'a'])
    }
    expect(orderAfterDrop(slots, drop('b'), { ...point, clientY: 10 })).toBeUndefined()
    expect(slots.map(t => t.id)).toEqual(['a', 'b', 'c'])
  })

  it('keeps the drag target for keyboard input, other pointers, gaps and stale releases', () => {
    const middle = ['b', 'a', 'c']
    expect(orderAfterDrop(slots, drop('b', 'keydown'), point)).toEqual(middle)
    for (const release of [null, { ...point, clientX: 75 }, { ...point, clientY: 95 },
      { ...point, pointerId: 8 }, { ...point, timeStamp: 9 }]) {
      expect(orderAfterDrop(slots, drop('b'), release)).toEqual(middle)
    }
    expect(orderAfterDrop(slots.slice(0, 2), drop('b'), point)).toEqual(['b', 'a'])
    expect(orderAfterDrop(slots, { ...drop('a'), over: null }, point)).toBeUndefined()
  })

  it('does not reorder across completion groups or use a disabled or unmeasured slot', () => {
    expect(orderAfterDrop(slots.slice(1), drop('b'), point)).toBeUndefined()
    expect(orderAfterDrop(slots.slice(0, 2), drop('c'), point)).toBeUndefined()
    const drag = drop('a')
    const target = drag.collisions![2].data!.droppableContainer
    target.disabled = true
    expect(orderAfterDrop(slots, drag, point)).toBeUndefined()
    target.disabled = false
    target.rect.current = null
    expect(orderAfterDrop(slots, drag, point)).toBeUndefined()
  })

  it('keeps automatic positions for new cards and never moves hidden cards on a filtered drag', () => {
    const items = ['urgent', 'a', 'b', 'c', 'd'].map(id => ({ id }))
    const previous = ['a', 'b', 'c', 'd']
    const ranked = mergeCardOrder(previous, ['d', 'a'])
    expect(ranked).toEqual(['d', 'b', 'c', 'a'])
    expect(applyCardOrder(items, ranked).map(t => t.id)).toEqual(['urgent', ...ranked])
    expect(mergeCardOrder(ranked, ['a', 'd'], true)).toEqual(['b', 'c'])
    expect(applyCardOrder(items, ['d', 'gone', 'd', 'b']).map(t => t.id)).toEqual(['urgent', 'a', 'd', 'c', 'b'])
  })

  it('saves manual order across restarts without changing timestamps, deadlines, execution or the other view', async () => {
    let now = Date.now()
    const fx = createRunnerFixture({ now: () => now })
    try {
      const first = fx.service.createTask({ title: 'Urgent', priority: 'urgent', dueAt: now + 40000, pin: true })
      const next = fx.service.createTask({ title: 'Starred', priority: 'low', pin: true })
      const before = fx.service.getSnapshot()
      const ids = [next.id, first.id]
      now += 1000
      fx.service.reorderPhaseTasks('todo', ids, { view: 'focus' })
      fx.service.reorderPhaseTasks('todo', [...ids].reverse(), { view: 'kanban' })
      const db = new BoardDatabase(fx.paths.dbPath)
      try {
        const service = new BoardService(db, fx.paths, { agentBridge: fx.bridge, now: () => now })
        const snapshot = service.getSnapshot()
        const natural = partitionFocusTasks(snapshot.tasks, now).todayTodos
        expect(natural.map(t => t.id)).toEqual([first.id, next.id])
        expect(applyCardOrder(natural, snapshot.cardOrders?.focus).map(t => t.id)).toEqual(ids)
        expect(snapshot.tasks).toEqual(before.tasks)
        expect(snapshot.revision).toBeGreaterThan(before.revision)
        expect(() => service.reorderPhaseTasks('todo', ['missing', first.id], { view: 'focus' })).toThrow(/order-changed/)
        expect(service.getSnapshot().cardOrders?.focus).toEqual(ids)
        service.reorderPhaseTasks('todo', ids, { view: 'focus', reset: true })
        expect(service.getSnapshot().cardOrders).toEqual({ todo: [first.id, next.id] })
        expect(fx.launches).toHaveLength(0)
      } finally { db.close() }
    } finally { await fx.cleanup() }
  })
})
