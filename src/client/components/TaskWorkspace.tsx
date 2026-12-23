import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { usePicking } from './CardOrganizer.tsx'

// A slim task column needs 328px and the full editor needs 392px. Measure
// the actual webview, not the monitor or the surrounding editor window.
export const MIN_SPLIT_WIDTH = 328 + 392

const Layout = createContext<{ expanded: boolean; toggle: () => void } | null>(null)
export const useDetailLayout = () => useContext(Layout)

type Props = {
  children: ReactNode
  detail: ReactNode
  narrow: boolean
  taskId?: string
  list?: boolean
}

/** Only change the layout on resize. Neither the master (folds, scroll, filters)
 * nor an open editor (unsaved steps, comments) is recreated at the breakpoint. */
export function TaskWorkspace({ children, detail, narrow, taskId, list }: Props) {
  const picking = usePicking()
  const master = useRef<HTMLDivElement>(null)
  const open = !!taskId && !picking
  const [expandedId, expand] = useState<string>()
  const expanded = !!taskId && taskId === expandedId
  const drill = open && (narrow || expanded)
  useLayoutEffect(() => { expand(undefined) }, [taskId])
  const layout = !open ? 'single' : drill ? 'drill' : 'split'

  useLayoutEffect(() => {
    const el = master.current
    if (drill || !el || !taskId) return
    const card = [...el.querySelectorAll<HTMLElement>('[data-organize-id]')].find(row =>
      row.dataset.organizeId === taskId && !row.closest('[inert], [hidden]'))
    if (!card || !card.getClientRects().length) return
    const frame = requestAnimationFrame(() => card.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [taskId, drill, open])

  return (
    <div className={'task-workspace' + (list ? ' list-master-detail' : '') + (narrow ? ' is-narrow' : '')}
      data-layout-mode={layout} data-testid={list ? 'list-view' : undefined}>
      <div ref={master} className="task-master" hidden={drill} inert={drill}>
        {children}
      </div>
      <aside className="task-inspector" hidden={!open} inert={!open}>
        <Layout.Provider value={narrow ? null : { expanded, toggle: () => expand(expanded ? undefined : taskId) }}>
          {detail}
        </Layout.Provider>
      </aside>
    </div>
  )
}
