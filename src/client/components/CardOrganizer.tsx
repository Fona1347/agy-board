import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState,
  type MouseEvent, type ReactNode, type RefObject,
} from 'react'
import { Archive, ArchiveRestore, CheckSquare2, Ellipsis, Inbox, ListChecks, Moon, Square, Trash2, X } from 'lucide-react'
import { canMoveToLater, hasOpenExecution, type TaskRecord } from '../../core/types.ts'
import { boardApi } from '../api.ts'
import { tr, type Locale } from '../i18n.ts'
import { undoArchive } from '../plan-undo.ts'
import { boardKeyTarget, boardOverlayOpen, keepBoardFocus, shouldIgnoreBoardShortcut, type UndoActionEntry } from '../shortcuts.ts'

type Action = 'archive' | 'unarchive' | 'delete' | 'move_later' | 'return_to_queue'
type Selection = Map<string, TaskRecord>
interface Menu {
  task: TaskRecord
  x: number
  y: number
  anchor: HTMLElement
  confirm?: boolean
}

function locked(task: TaskRecord) {
  return hasOpenExecution(task) || task.subgoals.some(s => s.status === 'verifying')
}

interface Organizer {
  locale: Locale
  busy: boolean
  selection: Selection | null
  openId?: string
  open: (menu: Menu) => void
  run: (action: Action, tasks: TaskRecord[]) => void
  toggle: (task: TaskRecord, rangeRoot?: Element | null) => void
  forget: (id: string) => void
  start: () => void
}

const Context = createContext<Organizer | null>(null)

/** A menu / range always refers to the version seen at the time of the click. */
export function CardOrganizer({ children, boardRef, detail, locale, tasks, now, scope, list, onUndo, onToast, onChanged, hasPendingEdit }: {
  children: ReactNode
  boardRef: RefObject<HTMLDivElement | null>
  detail: TaskRecord | null
  locale: Locale
  tasks: TaskRecord[]
  now: number
  scope: string
  list: boolean
  onUndo: (entry: UndoActionEntry) => void
  onToast: (message: string, options?: { canUndo?: boolean }) => void
  onChanged: (ids: string[]) => Promise<void>
  hasPendingEdit: (id: string) => boolean
}) {
  const [menu, setMenu] = useState<Menu | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [deleting, setDeleting] = useState<Selection | null>(null)
  const [busy, setBusy] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<string | null>(null)
  const zh = locale === 'zh'
  const clear = useCallback(() => {
    setMenu(null)
    setSelection(null)
    setDeleting(null)
    anchor.current = null
  }, [])
  useLayoutEffect(clear, [clear, scope])
  const forget = useCallback((id: string) => {
    setSelection(prev => {
      if (!prev?.has(id)) return prev
      const next = new Map(prev)
      next.delete(id)
      return next
    })
    setMenu(prev => prev?.task.id === id ? null : prev)
    if (anchor.current === id) anchor.current = null
  }, [])

  function start(task?: TaskRecord) {
    setMenu(null)
    setDeleting(null)
    setSelection(task ? new Map([[task.id, task]]) : new Map())
    anchor.current = task?.id ?? null
  }

  function toggle(task: TaskRecord, rangeRoot?: Element | null) {
    if (busy) return
    const next = new Map(selection)
    const ids = [...(rangeRoot?.querySelectorAll<HTMLElement>('[data-organize-id]') ?? [])].map(el => el.dataset.organizeId!)
    const a = anchor.current ? ids.indexOf(anchor.current) : -1
    const b = ids.indexOf(task.id)
    if (a >= 0 && b >= 0 && a !== b) {
      const range = new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1))
      for (const item of tasks) if (range.has(item.id) && !next.has(item.id)) next.set(item.id, item)
    } else if (next.has(task.id)) next.delete(task.id)
    else next.set(task.id, task)
    anchor.current = task.id
    setDeleting(null)
    setSelection(next)
  }

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!menu || !el) return
    const box = el.getBoundingClientRect()
    el.style.left = Math.max(6, Math.min(menu.x - box.width, window.innerWidth - box.width - 6)) + 'px'
    el.style.top = Math.max(6, Math.min(menu.y, window.innerHeight - box.height - 6)) + 'px'
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    const close = () => setMenu(null)
    const outside = (event: Event) => {
      if (event.target instanceof Node && !el.contains(event.target) && !menu.anchor.contains(event.target)) close()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', outside, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  async function run(action: Action, items: TaskRecord[]) {
    if (busy || !items.length || items.some(t => hasPendingEdit(t.id))) return
    keepBoardFocus(boardRef.current)
    setBusy(true)
    setMenu(null)
    setDeleting(null)
    try {
      const result = await boardApi.batchTasks({
        action, taskIds: items.map(t => t.id), planReceipts: Object.fromEntries(items.map(t => [t.id, t.planReceipt])),
      })
      clear()
      const count = result.affectedIds.length
      const canUndo = action === 'archive' && result.tasks.length > 0
      if (canUndo) onUndo(undoArchive(result.tasks))
      await onChanged(result.affectedIds)
      const message = {
        archive: zh ? `已归档 ${count} 张卡片` : `Archived ${count} card(s)`,
        unarchive: zh ? `已恢复 ${count} 张卡片` : `Restored ${count} card(s)`,
        delete: zh ? `已删除 ${count} 张卡片` : `Deleted ${count} card(s)`,
        move_later: zh ? '已移到远期，暂不执行' : 'Moved to Later. Execution is paused.',
        return_to_queue: zh ? '已移出远期，原审批状态保留' : 'Moved back. Approval unchanged.',
      }[action]
      onToast(message, { canUndo })
    } catch (err) {
      if (err instanceof Error && /approval-changed|task-not-found|execution-open|later-unavailable/.test(err.message)) {
        clear()
        await onChanged([])
        onToast(zh ? '卡片已变化或正在执行，请重新选择' : 'Cards changed or busy. Select again.')
      } else onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const selected = [...(selection?.values() ?? [])]
  const disabled = busy || selected.length === 0 || selected.some(locked)
  const archived = menu?.task.archivedAt !== undefined
  const movingBack = menu?.task.userMarks?.laterAt !== undefined
  const movingAllBack = selected.length > 0 && selected.every(t => t.userMarks?.laterAt !== undefined)
  const canMove = selected.length > 0 && selected.every(t => canMoveToLater(t, now))

  useEffect(() => {
    const shell = boardRef.current
    if (!shell) return
    const organize = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase()
      if (!['e', 'l', 'x', 'b', 'escape', 'arrowup', 'arrowdown', 'enter'].includes(key)) return
      const target = boardKeyTarget(shell, event)
      if (!target || busy) return
      // The selection checkbox is the sole input allowed to act on a card.
      if (target.matches('input.list-row-check[type=checkbox]')) {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      } else if (shouldIgnoreBoardShortcut(event)) return
      const consume = () => {
        event.preventDefault()
        event.stopPropagation()
      }
      if (key === 'escape' && (menu || (selection && !boardOverlayOpen(shell)))) {
        consume()
        if (menu) {
          setMenu(null)
          menu.anchor.focus({ preventScroll: true })
        } else if (deleting) setDeleting(null)
        else clear()
        return
      }
      if (menu || deleting || boardOverlayOpen(shell) || shell.querySelector('[data-confirming-delete]')) return
      const batch = shell.querySelector<HTMLElement>('.organize-bar, .list-batch-bar')
      const drawer = target.closest<HTMLElement>('[data-detail-id]')
      if (!drawer && shell.querySelector('.drawer-panel') && !target.closest('.board-header')) return
      if (key === 'b' && !batch) {
        const box = shell.querySelector<HTMLButtonElement>('.archive-box-trigger')
        if (!box) return
        consume()
        box.focus({ preventScroll: true })
        box.click()
        return
      }
      const row = target.closest<HTMLElement>('[data-organize-id]')
      if ((key === 'arrowup' || key === 'arrowdown') && (target === row || target === shell || target.matches('.archive-box-trigger'))) {
        const rows = [...shell.querySelectorAll<HTMLElement>('.board-main [data-organize-id]')]
        if (!rows.length) return
        consume()
        const i = rows.indexOf(target)
        const next = key === 'arrowdown' ? Math.min(i + 1, rows.length - 1) : i < 0 ? rows.length - 1 : Math.max(i - 1, 0)
        rows[next].focus()
        return
      }
      if (key === 'enter' && row === target) {
        consume()
        row.click()
        return
      }
      const task = row ? tasks.find(t => t.id === row.dataset.organizeId)
        : drawer && drawer.dataset.detailId === detail?.id ? detail : null
      if (key === 'x' && task && row) {
        consume()
        row.focus({ preventScroll: true })
        if (list) row.querySelector<HTMLInputElement>('.list-row-check')?.click()
        else if (selection?.size === 1 && selection.has(task.id)) clear()
        else toggle(task)
        return
      }
      if (key !== 'e' && key !== 'l') return
      if (batch) {
        // Respect the visible selection, its plan receipts and disabled actions. Never fall back to one card.
        if (!row && !batch.contains(target)) return
        const button = batch.querySelector<HTMLButtonElement>(`button[aria-keyshortcuts="${key.toUpperCase()}"]:enabled`)
        if (button) { consume(); button.click() }
        return
      }
      if (!task || locked(task)) return
      if (key === 'e') {
        consume()
        void run(task.archivedAt === undefined ? 'archive' : 'unarchive', [task])
      } else if (task.archivedAt === undefined && (task.userMarks?.laterAt !== undefined || canMoveToLater(task, now))) {
        consume()
        void run(task.userMarks?.laterAt === undefined ? 'move_later' : 'return_to_queue', [task])
      }
    }
    shell.addEventListener('keydown', organize, true)
    return () => shell.removeEventListener('keydown', organize, true)
  })

  return (
    <Context.Provider value={{
      locale, busy, selection, openId: menu?.task.id, run, toggle, forget,
      open: value => setMenu(prev => prev?.anchor === value.anchor ? null : value),
      start: () => selection ? clear() : start(),
    }}>
      {children}
      {menu && (
        <div ref={menuRef} className="organize-menu" role="menu" aria-label={menu.task.title}
          onBlur={e => { if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget) &&
            !menu.anchor.contains(e.relatedTarget)) setMenu(null) }}
          onKeyDown={e => {
            if (e.key === 'Tab') { setMenu(null); return }
            if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
            e.preventDefault()
            const buttons = [...e.currentTarget.querySelectorAll('button:not(:disabled)')] as HTMLButtonElement[]
            const idx = buttons.indexOf(e.target as HTMLButtonElement)
            buttons[(idx + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
          }}>
          {menu.confirm ? (
            <>
              <strong className="organize-confirm-title">{menu.task.title}</strong>
              <span className="organize-note">{zh ? '删除后无法恢复，可改用归档。' : 'Deletion is permanent. Archive to keep it.'}</span>
              <button type="button" role="menuitem" onClick={() => setMenu(null)}>{tr(locale, 'cancel')}</button>
              <button type="button" role="menuitem" className="is-danger" onClick={() => void run('delete', [menu.task])}>
                <Trash2 size={14} />{tr(locale, 'confirmDelete')}
              </button>
            </>
          ) : (
            <>
              {!list && <button type="button" role="menuitem" onClick={() => start(menu.task)}>
                <ListChecks size={14} />{tr(locale, 'organizeCards')}
              </button>}
              {!archived && (movingBack || canMoveToLater(menu.task, now)) && (
                <button type="button" role="menuitem" onClick={() => void run(movingBack ? 'return_to_queue' : 'move_later', [menu.task])}>
                  {movingBack ? <Inbox size={14} /> : <Moon size={14} />}
                  {tr(locale, movingBack ? 'returnQueue' : 'moveLater')}
                </button>
              )}
              <button type="button" role="menuitem" disabled={locked(menu.task)}
                onClick={() => void run(archived ? 'unarchive' : 'archive', [menu.task])}>
                {archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}{tr(locale, archived ? 'restore' : 'archive')}
              </button>
              <div className="organize-rule" />
              {locked(menu.task) && <span className="organize-note">{zh ? '执行或检查结束后可整理' : 'Wait for execution or checks to finish.'}</span>}
              <button type="button" role="menuitem" className="is-danger" disabled={locked(menu.task)}
                onClick={() => setMenu({ ...menu, confirm: true })}>
                <Trash2 size={14} />{tr(locale, 'delete')}…
              </button>
            </>
          )}
        </div>
      )}
      {selection && (
        <div role="group" className="organize-bar" aria-label={tr(locale, 'organizeCards')} data-testid="organize-bar">
          {deleting === selection ? (
            <>
              <span>{zh ? `永久删除 ${selected.length} 张卡片？` : `Permanently delete ${selected.length} card(s)?`}</span>
              <button type="button" className="btn btn-xs" onClick={() => setDeleting(null)}>{tr(locale, 'cancel')}</button>
              <button type="button" className="btn btn-xs btn-danger" disabled={disabled} onClick={() => void run('delete', selected)}>
                {tr(locale, 'confirmDelete')}
              </button>
            </>
          ) : (
            <>
              <strong aria-live="polite">{zh ? `已选 ${selected.length} 项` : `${selected.length} selected`}</strong>
              {selected.some(locked) ? <span>{zh ? '请取消选择执行中的卡片' : 'Deselect running cards'}</span> : (
                <>
                  {(canMove || movingAllBack) && <button type="button" className="btn btn-xs btn-ghost" disabled={disabled} aria-keyshortcuts="L"
                    onClick={() => void run(movingAllBack ? 'return_to_queue' : 'move_later', selected)}>
                    {tr(locale, movingAllBack ? 'returnQueue' : 'moveLater')}
                  </button>}
                  <button type="button" className="btn btn-xs" disabled={disabled} aria-keyshortcuts="E" onClick={() => void run('archive', selected)}>
                    <Archive size={13} />{tr(locale, 'archive')}
                  </button>
                  <button type="button" className="btn btn-xs btn-ghost" disabled={disabled} onClick={() => setDeleting(selection)}>
                    <Trash2 size={13} />{tr(locale, 'delete')}
                  </button>
                </>
              )}
              <button type="button" className="icon-btn" onClick={clear} aria-label={tr(locale, 'cancel')} title="Esc"><X size={14} /></button>
            </>
          )}
        </div>
      )}
    </Context.Provider>
  )
}

export function ReturnToQueue({ task }: { task: TaskRecord }) {
  const state = useContext(Context)
  if (!state || state.selection) return null
  return <button type="button" className="quiet-pool-action-btn" disabled={state.busy} aria-keyshortcuts="L" title={tr(state.locale, 'returnQueue') + ' (L)'}
    onClick={event => { event.stopPropagation(); state.run('return_to_queue', [task]) }}>
    <Inbox size={13} />{state.locale === 'zh' ? '移回' : 'Return'}
  </button>
}

export function OrganizeButton() {
  const state = useContext(Context)
  if (!state) return null
  return <button type="button" className={`icon-btn organize-trigger${state.selection ? ' is-active' : ''}`}
    aria-pressed={!!state.selection} aria-label={tr(state.locale, 'organizeCards')} title={tr(state.locale, 'organizeCards')}
    onClick={state.start}><ListChecks size={16} /><span>{state.locale === 'zh' ? '多选' : 'Select'}</span></button>
}

/** Reuse the card's click target for selection. Child controls and drag handles must not also fire. */
export function useCardRows() {
  const state = useContext(Context)
  return (task: TaskRecord) => !state ? {} : ({
    'data-organize-id': task.id,
    tabIndex: 0,
    'aria-label': task.title,
    'aria-keyshortcuts': 'X',
    'data-pick': state.selection ? state.selection.has(task.id) ? 'checked' : 'available' : undefined,
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      if (state.selection || state.busy) return
      event.preventDefault()
      event.stopPropagation()
      const anchor = event.currentTarget.querySelector<HTMLElement>('.card-more') ?? event.currentTarget
      const box = anchor.getBoundingClientRect()
      state.open({ task, anchor, x: event.clientX || box.right, y: event.clientY || box.bottom })
    },
    onPointerDownCapture: state.selection ? (event: MouseEvent) => event.stopPropagation() : undefined,
    onClickCapture: (event: MouseEvent) => {
      if (state.selection || ((event.ctrlKey || event.metaKey) && !event.currentTarget.classList.contains('list-row'))) {
        event.stopPropagation()
        state.toggle(task, event.shiftKey ? event.currentTarget.closest('.board-main') : null)
      }
    },
  })
}

export function CardTools({ task }: { task: TaskRecord }) {
  const state = useContext(Context)
  const forget = state?.forget
  useLayoutEffect(() => () => forget?.(task.id), [forget, task.id])
  if (!state) return null
  const { locale, selection, busy } = state
  if (selection) return (
    <button type="button" className="card-pick" role="checkbox" aria-checked={selection.has(task.id)}
      aria-label={`${locale === 'zh' ? '选择' : 'Select'} ${task.title}`}>
      {selection.has(task.id) ? <CheckSquare2 size={16} /> : <Square size={16} />}
    </button>
  )
  const archived = task.archivedAt !== undefined
  const label = tr(locale, archived ? 'restore' : 'archive')
  return (
    <span className="card-tools" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
      {!locked(task) && <button type="button" className={archived ? 'card-archive card-restore' : 'card-archive'} disabled={busy} title={label + ' (E)'} aria-label={label} aria-keyshortcuts="E"
        onClick={() => state.run(archived ? 'unarchive' : 'archive', [task])}>
        {archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
      </button>}
      <button type="button" className="card-more" aria-expanded={state.openId === task.id} aria-haspopup="menu"
        aria-label={tr(locale, 'moreTaskActions')} title={tr(locale, 'moreTaskActions')} disabled={busy}
        onClick={e => {
          const anchor = e.currentTarget
          const box = anchor.getBoundingClientRect()
          state.open({ task, x: box.right, y: box.bottom + 3, anchor })
        }}><Ellipsis size={15} /></button>
    </span>
  )
}
