import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState,
  type MouseEvent, type ReactNode, type RefObject,
} from 'react'
import { Archive, ArchiveRestore, Check, ChevronLeft, ChevronRight, Clock, Ellipsis, EyeOff, Flag, Inbox, ListChecks, Moon, Target, Trash2, X } from 'lucide-react'
import { canMoveToLater, type BatchTaskAction, type TaskRecord, type WorkspaceRecord } from '../../core/types.ts'
import { boardApi } from '../api.ts'
import { formatPriorityLabel, tr, type Locale } from '../i18n.ts'
import { undoArchive } from '../plan-undo.ts'
import { boardKeyTarget, boardOverlayOpen, isEditableElement, keepBoardFocus, shouldIgnoreBoardShortcut, type UndoActionEntry } from '../shortcuts.ts'

import { computeSnoozeTarget, isTaskSnoozed } from '../viewFilters.ts'
import { canChooseToday, taskLocked as locked } from '../organization.ts'
import { SelectionBar, type BatchOptions } from './SelectionBar.tsx'

type Selection = Map<string, TaskRecord>
interface Menu {
  task: TaskRecord
  x: number
  y: number
  anchor: HTMLElement
  confirm?: boolean
  priority?: boolean
  snooze?: boolean
  compact?: boolean
  context?: boolean
}

interface Organizer {
  locale: Locale
  busy: boolean
  selection: Selection | null
  openId?: string
  open: (menu: Menu) => void
  run: (action: BatchTaskAction, tasks: TaskRecord[], options?: BatchOptions) => void
  toggleGroup: (tasks: TaskRecord[]) => void
  toggle: (task: TaskRecord, rangeRoot?: Element | null) => void
  forget: (id: string) => void
  register: (ids: string[]) => void
  start: () => void
}

const Context = createContext<Organizer | null>(null)

export function useOrganizer() { return useContext(Context) }
export function usePicking() { return !!useOrganizer()?.selection }


/** The view owns membership, independent of which groups have mounted rows.
 * Keep just ids here. A selection itself holds the receipts seen by the user. */
export function useSelectionScope(items: readonly TaskRecord[]) {
  const register = useOrganizer()?.register
  useLayoutEffect(() => {
    register?.([...new Set(items.map(t => t.id))])
  }, [register, items])
}

/** A menu / range always refers to the version seen at the time of the click. */
export function CardOrganizer({ children, boardRef, detail, locale, tasks, now, scope, list, archived: archiveBox = false, workspaces = [], onUndo, onToast, onChanged, hasPendingEdit,
  onTogglePin, onSnoozeTask, onToggleIgnore, onToggleTodoSubPhase,
}: {
  children: ReactNode
  boardRef: RefObject<HTMLDivElement | null>
  detail: TaskRecord | null
  locale: Locale
  tasks: TaskRecord[]
  now: number
  scope: string
  list: boolean
  archived?: boolean
  workspaces?: WorkspaceRecord[]
  onUndo?: (entry: UndoActionEntry) => void
  onToast: (message: string, options?: { canUndo?: boolean }) => void
  onChanged: (ids: string[]) => Promise<void>
  hasPendingEdit: (id: string) => boolean
  onTogglePin?: (id: string, pinned: boolean) => void
  onSnoozeTask?: (id: string, until: number | null) => void
  onToggleIgnore?: (id: string, ignore: boolean) => void
  onToggleTodoSubPhase?: (task: TaskRecord) => void
}) {
  const [menu, setMenu] = useState<Menu | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [busy, setBusy] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<string | null>(null)
  const zh = locale === 'zh'
  const clear = useCallback(() => {
    setMenu(null)
    setSelection(null)
    anchor.current = null
  }, [])
  useLayoutEffect(clear, [clear, scope])
  const [membership, setMembership] = useState<string[]>([])
  const register = useCallback((ids: string[]) => {
    setMembership(prev => ids.length === prev.length && ids.every((id, i) => id === prev[i]) ? prev : ids)
  }, [])
  const byId = new Map(tasks.map(t => [t.id, t]))
  const scopeItems = (list ? [...byId.values()] : membership.flatMap(id => byId.get(id) ?? [])).filter(t => !locked(t))
  const selectable = new Set(scopeItems.map(t => t.id))
  useLayoutEffect(() => {
    if (!selection || [...selection.keys()].every(id => selectable.has(id))) return
    // Changing a filter or a task becoming busy must cancel any pending review.
    setSelection(new Map([...selection].filter(([id]) => selectable.has(id))))
  }, [selection, selectable])
  const forget = useCallback((id: string) => {
    setMenu(prev => prev?.task.id === id ? null : prev)
    if (anchor.current === id) anchor.current = null
  }, [])
  const blocked = () => busy || (!!detail && hasPendingEdit(detail.id))

  function start(task?: TaskRecord) {
    if (blocked() || task && !selectable.has(task.id)) return
    keepBoardFocus(boardRef.current)
    setMenu(null)
    setSelection(task ? new Map([[task.id, task]]) : new Map())
    anchor.current = task?.id ?? null
  }

  function visibleIds(root?: Element | null) {
    const rows = Array.from(root?.querySelectorAll<HTMLElement>('[data-organize-id]') ?? [])
    return [...new Set(rows.filter(row => !row.closest('[inert],[hidden]')).map(row => row.dataset.organizeId!))]
  }
  function toggleGroup(group: TaskRecord[], selectOnly = false) {
    if (blocked()) return
    const eligible = group.filter(t => selectable.has(t.id))
    if (!eligible.length) return
    anchor.current = null
    setMenu(null)
    setSelection(previous => {
      const next = new Map(previous)
      const remove = !selectOnly && eligible.every(t => next.has(t.id))
      for (const item of eligible) {
        if (remove) next.delete(item.id)
        // Never replace the receipt seen at selection time with a newer one.
        else if (!next.has(item.id)) next.set(item.id, item)
      }
      return next
    })
  }

  function toggle(task: TaskRecord, rangeRoot?: Element | null) {
    if (blocked() || !selectable.has(task.id)) return
    const ids = visibleIds(rangeRoot)
    const a = ids.indexOf(anchor.current ?? detail?.id ?? '')
    const b = ids.indexOf(task.id)
    anchor.current = task.id
    setSelection(previous => {
      const next = new Map(previous)
      if (!previous && detail && task.id !== detail.id && selectable.has(detail.id)) next.set(detail.id, detail)
      if (a >= 0 && b >= 0 && a !== b) {
        for (const id of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) {
          const item = byId.get(id)
          if (item && selectable.has(id) && !next.has(id)) next.set(id, item)
        }
      } else if (next.has(task.id)) next.delete(task.id)
      else next.set(task.id, task)
      return next
    })
  }

  const selectAll = () => {
    // The Select all button disappears when every eligible id is selected.
    // Preserve keyboard ownership before unmounting that button.
    if (boardRef.current?.ownerDocument.activeElement?.matches('.select-scope')) keepBoardFocus(boardRef.current)
    toggleGroup(scopeItems, true)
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

  async function run(action: BatchTaskAction, items: TaskRecord[], options: BatchOptions = {}) {
    if (busy || !items.length || items.some(t => hasPendingEdit(t.id))) return
    keepBoardFocus(boardRef.current)
    setBusy(true)
    setMenu(null)
    const metadata = action === 'pin' || action === 'unpin' || action === 'set_priority'
    try {
      const result = await boardApi.batchTasks({
        action, taskIds: items.map(t => t.id), ...options,
        ...(!metadata ? { planReceipts: Object.fromEntries(items.map(t => [t.id, t.planReceipt])) } : {}),
      })
      if (!metadata) clear()
      const count = result.affectedIds.length
      const skipped = result.skippedIds.length
      const canUndo = action === 'archive' && result.tasks.length > 0 && !!onUndo
      if (canUndo) onUndo(undoArchive(result.tasks))
      await onChanged(metadata ? [] : result.affectedIds)
      if (skipped && action === 'set_sub_phase' && options.subPhase === 'ready') {
        onToast(zh ? '已批准 ' + count + ' 项，另有 ' + skipped + ' 项请逐张审校'
          : 'Approved ' + count + '. Review ' + skipped + ' individually.')
        return
      }
      const messages: Partial<Record<BatchTaskAction, string>> = {
        archive: zh ? '已归档 ' + count + ' 张卡片' : 'Archived ' + count + ' card(s)',
        unarchive: zh ? '已恢复 ' + count + ' 张卡片' : 'Restored ' + count + ' card(s)',
        delete: zh ? '已删除 ' + count + ' 张卡片' : 'Deleted ' + count + ' card(s)',
        pin: zh ? '已加入今日聚焦' : 'Added to Today',
        unpin: zh ? '已移出今日聚焦，原有提醒保留' : 'Removed from Today. Reminders kept.',
        move_later: zh ? '已移到远期，暂不执行' : 'Moved to Later. Execution is paused.',
        return_to_queue: zh ? '已移出远期，原审批状态保留' : 'Moved back. Approval unchanged.',
      }
      const message = messages[action] ?? (zh ? '已更新 ' + count + ' 项' : 'Updated ' + count + ' item(s)')
      onToast(message + (skipped ? (zh ? '，跳过 ' + skipped + ' 项' : ', skipped ' + skipped) : ''), { canUndo })
    } catch (err) {
      if (err instanceof Error && /approval-changed|task-not-found|execution-open|later-unavailable/.test(err.message)) {
        clear()
        await onChanged([])
        onToast(zh ? '卡片已变化或正在执行，请重新选择' : 'Cards changed or busy. Select the tasks again.')
      } else onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  // Show current eligibility, but submit only the plan the user actually selected.
  const selected = [...(selection?.values() ?? [])].map(t => {
    const current = byId.get(t.id)
    return current && current !== t ? { ...current, planReceipt: t.planReceipt } : t
  })
  const archived = menu?.task.archivedAt !== undefined
  const movingBack = menu?.task.userMarks?.laterAt !== undefined
  const pinned = menu?.task.userMarks?.pinnedAt !== undefined
  const ignored = menu?.task.userMarks?.ignoredAt !== undefined
  const menuRow = menu?.anchor.closest('[data-organize-id]')
  const showToday = menu && canChooseToday(menu.task, now) &&
    (menu.context || menu.compact || !menuRow?.querySelector('.today-toggle'))
  const chooseAction = (action: () => void) => {
    if (!menu || busy || hasPendingEdit(menu.task.id)) return
    menu.anchor.focus({ preventScroll: true })
    setMenu(null)
    action()
  }

  useEffect(() => {
    const shell = boardRef.current
    if (!shell) return
    const organize = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase()
      const all = selection && key === 'a' && (event.ctrlKey !== event.metaKey) && !event.altKey && !event.shiftKey
      if (!all && !['e', 'l', 'x', 'b', 'escape', 'arrowup', 'arrowdown', 'enter'].includes(key)) return
      const target = boardKeyTarget(shell, event)
      if (!target || busy) return
      if (all && !boardOverlayOpen(shell) && !shell.querySelector('[data-reviewing-selection], [data-open-tools]') &&
          (target === shell || target.matches('input.list-row-check, input.card-pick, .list-master-pane') ||
            (target.closest('.organize-bar, [data-organize-id], .select-group, .list-group-select-btn') && !isEditableElement(target)))) {
        event.preventDefault()
        event.stopPropagation()
        selectAll()
        return
      }
      // The selection checkbox is the sole input allowed to act on a card.
      if (target.matches('input.list-row-check[type=checkbox],input.card-pick[type=checkbox]')) {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      } else if (shouldIgnoreBoardShortcut(event)) return
      const consume = () => {
        event.preventDefault()
        event.stopPropagation()
      }
      const review = shell.querySelector<HTMLElement>('[data-reviewing-selection]')
      if (key === 'escape' && (menu || (selection && !boardOverlayOpen(shell)))) {
        consume()
        if (menu) {
          setMenu(null)
          menu.anchor.focus({ preventScroll: true })
        } else if (shell.querySelector('[data-open-tools]')) shell.querySelector<HTMLButtonElement>('.selection-more')?.click()
        else if (review) review.querySelector<HTMLButtonElement>('.cancel-review')?.click()
        else { keepBoardFocus(shell); clear() }
        return
      }
      if (menu || review || boardOverlayOpen(shell) || shell.querySelector('[data-open-tools]')) return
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
          .filter(row => !row.closest('[inert],[hidden]'))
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
        if (selection?.size === 1 && selection.has(task.id)) clear()
        else toggle(task)
        return
      }
      if (key !== 'e' && key !== 'l') return
      if (batch) {
        // Respect the visible selection, its plan receipts and disabled actions. Never fall back to one card.
        if (!row && !batch.contains(target) && target !== shell && !target.closest('.select-group, .list-group-select-btn, .list-master-pane')) return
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

  const bar = selection && <SelectionBar locale={locale} now={now} selection={selection} items={selected}
    list={list} archived={archiveBox} workspaces={workspaces} busy={busy} run={run}
    scopeCount={scopeItems.length}
    selectAll={selectAll}
    clearChecks={() => start()} exit={() => { keepBoardFocus(boardRef.current); clear() }} />

  return (
    <Context.Provider value={{
      locale, busy, selection, openId: menu?.task.id, run, toggle, toggleGroup, forget, register,
      open: value => setMenu(prev => prev?.anchor === value.anchor ? null : value),
      start: () => { if (!busy) selection ? clear() : start() },
    }}>
      {bar}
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
          {menu.snooze ? (
            <>
              <button type="button" role="menuitem" onClick={() => setMenu({ ...menu, snooze: false })}>
                <ChevronLeft size={14} />{tr(locale, 'snooze')}
              </button>
              {(['2h', 'tonight', 'tomorrow', 'nextMonday'] as const).map(preset => {
                const at = computeSnoozeTarget(preset, now)
                if (preset === 'tonight' && new Date(at).getDate() !== new Date(now).getDate()) return null
                const label = { '2h': 'snooze2h', tonight: 'snoozeTonight', tomorrow: 'snoozeTomorrow', nextMonday: 'snoozeNextMonday' } as const
                return <button type="button" key={preset} role="menuitem"
                  onClick={() => chooseAction(() => onSnoozeTask?.(menu.task.id, at))}>
                  <Clock size={14} />{tr(locale, label[preset])}
                </button>
              })}
            </>
          ) : menu.priority ? (
            <>
              <button type="button" role="menuitem" onClick={() => setMenu({ ...menu, priority: false })}>
                <ChevronLeft size={14} />{tr(locale, 'priority')}
              </button>
              {(['urgent', 'high', 'normal', 'low'] as const).map(value => (
                <button key={value} type="button" role="menuitemradio" aria-checked={menu.task.priority === value}
                  onClick={() => menu.task.priority === value ? setMenu(null) : void run('set_priority', [menu.task], { priority: value })}>
                  <Check size={14} style={{ visibility: menu.task.priority === value ? 'visible' : 'hidden' }} />
                  {formatPriorityLabel(value, locale)}
                </button>
              ))}
            </>
          ) : menu.confirm ? (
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
              <button type="button" role="menuitem" disabled={locked(menu.task)} onClick={() => start(menu.task)}>
                <ListChecks size={14} />{tr(locale, 'organizeCards')}
              </button>
              {!archived && menu.task.phase !== 'closed' && <button type="button" role="menuitem"
                onClick={() => setMenu({ ...menu, priority: true })}>
                <Flag size={14} />{tr(locale, 'priority')}
                <span className="menu-priority">{formatPriorityLabel(menu.task.priority, locale)}</span><ChevronRight size={13} />
              </button>}
              {showToday && <button type="button" role="menuitem"
                onClick={() => onTogglePin ? chooseAction(() => onTogglePin(menu.task.id, !pinned))
                  : void run(pinned ? 'unpin' : 'pin', [menu.task])}>
                <Target size={14} />{tr(locale, pinned ? 'unpinFromFocus' : 'pinToFocus')}
              </button>}
              {!archived && !movingBack && !ignored && !locked(menu.task) && onSnoozeTask &&
                (menu.task.phase === 'todo' || menu.task.phase === 'needs_you') &&
                (isTaskSnoozed(menu.task, now) ? <button type="button" role="menuitem"
                  onClick={() => chooseAction(() => onSnoozeTask(menu.task.id, null))}>
                  <Clock size={14} />{tr(locale, 'unsnooze')}
                </button> : <button type="button" role="menuitem" onClick={() => setMenu({ ...menu, snooze: true })}>
                  <Clock size={14} />{tr(locale, 'snooze')}<ChevronRight size={13} />
                </button>)}
              {onToggleTodoSubPhase && list && menu.compact && !archived && !movingBack &&
                menu.task.phase === 'todo' && menu.task.subPhase !== 'idea' && !locked(menu.task) &&
                <button type="button" role="menuitem" onClick={() => chooseAction(() => onToggleTodoSubPhase(menu.task))}>
                  <Check size={14} />{menu.task.subPhase === 'draft' ? tr(locale, 'approveDraft')
                    : menu.task.subPhase === 'backlog' ? zh ? '转为就绪' : 'Set Ready' : zh ? '移回备选' : 'Move to Backlog'}
                </button>}
              {onToggleIgnore && !archived && !movingBack && menu.task.phase !== 'closed' && !locked(menu.task) &&
                <button type="button" role="menuitem" onClick={() => chooseAction(() => onToggleIgnore(menu.task.id, !ignored))}>
                  <EyeOff size={14} />{tr(locale, ignored ? 'recover' : 'ignoreTask')}
                </button>}
              {!archived && ((movingBack && (menu.context || menu.compact)) || canMoveToLater(menu.task, now)) && (
                <button type="button" role="menuitem" onClick={() => void run(movingBack ? 'return_to_queue' : 'move_later', [menu.task])}>
                  {movingBack ? <Inbox size={14} /> : <Moon size={14} />}
                  {tr(locale, movingBack ? 'returnQueue' : 'moveLater')}
                </button>
              )}
              {menu.context && <button type="button" role="menuitem" disabled={locked(menu.task)}
                onClick={() => void run(archived ? 'unarchive' : 'archive', [menu.task])}>
                {archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}{tr(locale, archived ? 'restore' : 'archive')}
              </button>}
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
    </Context.Provider>
  )
}

export function TodayButton({ task, locale, now, onToggle, text = false }: {
  task: TaskRecord
  locale: Locale
  now: number
  onToggle?: (id: string, pin: boolean) => void
  text?: boolean
}) {
  const state = useOrganizer()
  if ((!onToggle && !state) || !canChooseToday(task, now)) return null
  const added = task.userMarks?.pinnedAt !== undefined
  const label = tr(locale, added ? 'unpinFromFocus' : 'pinToFocus')
  const shortLabel = locale === 'zh' ? '加入今日' : 'Add to Today'
  return <button type="button" className={text && !added ? 'today-toggle has-label' : 'today-toggle'}
    title={label} aria-label={label} aria-pressed={added} disabled={state?.busy}
    onClick={event => {
      event.stopPropagation()
      if (onToggle) onToggle(task.id, !added)
      else state?.run(added ? 'unpin' : 'pin', [task])
    }}>
    <Target size={14} aria-hidden="true" />{text && !added && <span>{shortLabel}</span>}
  </button>
}

export function ReturnToQueue({ task }: { task: TaskRecord }) {
  const state = useContext(Context)
  if (!state) return null
  return <button type="button" className="quiet-pool-action-btn" disabled={state.busy} aria-keyshortcuts="L" title={tr(state.locale, 'returnQueue') + ' (L)'}
    onClick={event => { event.stopPropagation(); state.run('return_to_queue', [task]) }}>
    <Inbox size={13} />{state.locale === 'zh' ? '移回' : 'Return'}
  </button>
}

export function OrganizeButton() {
  const state = useContext(Context)
  if (!state) return null
  const label = state.selection ? (state.locale === 'zh' ? '退出多选' : 'Exit selection') : tr(state.locale, 'organizeCards')
  return <button type="button" className={`icon-btn organize-trigger${state.selection ? ' is-active' : ''}`}
    aria-pressed={!!state.selection} aria-label={label} title={label} disabled={state.busy}
    onClick={state.start}>{state.selection ? <X size={16} /> : <ListChecks size={16} />}
    <span>{state.selection ? (state.locale === 'zh' ? '退出' : 'Exit') : (state.locale === 'zh' ? '多选' : 'Select')}</span></button>
}

export function SelectionBox({ task, list = false }: { task: TaskRecord; list?: boolean }) {
  const state = useOrganizer()
  if (!state?.selection) return null
  return <input type="checkbox"
    className={list ? 'list-row-check is-visible' : 'card-pick'}
    checked={state.selection.has(task.id)} disabled={state.busy || locked(task)} onChange={() => {}}
    aria-label={(state.locale === 'zh' ? '选择 ' : 'Select ') + task.title}
    onClick={e => {
      e.stopPropagation()
      state.toggle(task, e.shiftKey ? e.currentTarget.closest('.board-main, .list-master-pane') : null)
    }} />
}

export function SelectGroup({ items }: { items: TaskRecord[] }) {
  const state = useOrganizer()
  if (!state?.selection || !items.length) return null
  const eligible = items.filter(t => !locked(t))
  if (!eligible.length) return null
  const n = eligible.filter(t => state.selection!.has(t.id)).length
  const all = n === eligible.length
  return <button type="button" className="select-group" disabled={state.busy} aria-pressed={n && !all ? 'mixed' : all}
    onClick={() => state.toggleGroup(eligible)}>{tr(state.locale, all ? 'deselectAllGroup' : 'selectAllGroup')}</button>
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
      state.open({ task, anchor, context: true, x: event.clientX || box.right, y: event.clientY || box.bottom })
    },
    onPointerDownCapture: state.selection ? (event: MouseEvent) => event.stopPropagation() : undefined,
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      if ((event.target as Element).closest('input.card-pick,input.list-row-check')) return
      if (state.selection || event.ctrlKey || event.metaKey || event.shiftKey) {
        event.stopPropagation()
        event.currentTarget.focus({ preventScroll: true })
        state.toggle(task, event.shiftKey ? event.currentTarget.closest('.board-main, .list-master-pane') : null)
      }
    },
  })
}

export function CardTools({ task }: { task: TaskRecord }) {
  const state = useContext(Context)
  const forget = state?.forget
  useLayoutEffect(() => () => forget?.(task.id), [forget, task.id])
  if (!state) return null
  const { locale, busy } = state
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
          const compact = getComputedStyle(anchor).getPropertyValue('--compact-tools').trim() === '1'
          state.open({ task, x: box.right, y: box.bottom + 3, anchor, compact })
        }}><Ellipsis size={15} /></button>
    </span>
  )
}
