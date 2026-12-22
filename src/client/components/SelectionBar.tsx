import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Archive, ArchiveRestore, Ellipsis, Inbox, MoonStar, Target, Trash2, X } from 'lucide-react'
import { hasPlannedTime, type BatchTaskAction, type TaskPriority, type TaskRecord, type WorkspaceRecord } from '../../core/types.ts'
import { formatPriorityLabel, tr, type Locale } from '../i18n.ts'
import { placementOptions, taskLocked, type Placement } from '../organization.ts'
import { PopoverMenu } from './PopoverMenu.tsx'

export interface BatchOptions {
  priority?: TaskPriority
  workspaceId?: string | null
  workspacePath?: string | null
  subPhase?: 'ready' | 'backlog'
}

type Selection = ReadonlyMap<string, TaskRecord>
type Review = { selection: Selection; action: Placement | 'delete'; ids: string[] }

interface Props {
  locale: Locale
  now: number
  selection: Selection
  items: TaskRecord[]
  list: boolean
  archived: boolean
  workspaces: WorkspaceRecord[]
  busy: boolean
  run: (action: BatchTaskAction, items: TaskRecord[], options?: BatchOptions) => void
  scopeCount?: number
  selectAll: () => void
  clearChecks: () => void
  exit: () => void
}

export function SelectionBar({
  locale, now, selection, items, list, archived, workspaces, busy, run, scopeCount, selectAll, clearChecks, exit,
}: Props) {
  const [pending, setPending] = useState<Review>()
  const [more, setMore] = useState(false)
  const barRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!more) return
    const close = (event: Event) => {
      if (event.target instanceof Element && !barRef.current?.contains(event.target) &&
        !event.target.closest('.popover-menu-list, .popover-backdrop')) setMore(false)
    }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [more])
  useEffect(() => { setMore(false) }, [selection, pending, busy])
  const zh = locale === 'zh'
  const count = items.length
  const locked = items.filter(taskLocked).length
  const disabled = busy || !count || !!locked
  const groups = placementOptions(items, now)
  const laterCount = groups.return_to_queue.length
  const timed = items.filter(t => hasPlannedTime(t, now)).length
  const labels = {
    pin: zh ? '加入今日' : 'Add to Today', unpin: zh ? '移出今日' : 'Remove from Today',
    move_later: tr(locale, 'moveLater'), return_to_queue: tr(locale, 'returnQueue'),
    delete: tr(locale, 'delete'),
  }
  function placement(action: Placement) {
    const eligible = groups[action]
    const partial = eligible.length > 0 && eligible.length !== count
    const Icon = action === 'move_later' ? MoonStar : action === 'return_to_queue' ? Inbox : Target
    const shortcut = (action === 'move_later' || action === 'return_to_queue') && eligible.length === count ? 'L' : undefined
    return <button type="button" className="btn btn-xs placement-btn" data-placement={action}
      disabled={busy || !eligible.length} aria-keyshortcuts={shortcut}
      title={action === 'move_later' || action === 'return_to_queue' ? hint || undefined : undefined}
      onClick={() => partial ? setPending({ selection, action, ids: eligible.map(t => t.id) }) : run(action, eligible)}>
      <Icon size={13} aria-hidden="true" />{labels[action]}
      {partial && <span className="eligible-count">{eligible.length}/{count}</span>}
    </button>
  }

  // Never silently shrink a batch. A change in selection or eligibility cancels the review.
  const reviewItems = pending?.action === 'delete' ? items : pending ? groups[pending.action] : []
  const review = pending && pending.selection === selection && pending.ids.length === reviewItems.length &&
    pending.ids.every((id, i) => id === reviewItems[i].id) ? pending : undefined
  const unavailable = !!count && !archived && laterCount !== count && groups.move_later.length < count
  const hint = locked
    ? (zh ? `有 ${locked} 项正在执行或检查，取消勾选后可整批归档或删除` : `Deselect ${locked} running or verifying to archive or delete the batch`)
    : unavailable && (timed || !groups.move_later.length) ? timed
      ? (zh ? `${timed} 项已有时间安排，不能移到远期` : `${timed} scheduled item(s) cannot move to Later`)
      : (zh ? '仅空闲且没有时间安排的待办可移到远期' : 'Only idle, unscheduled tasks can move to Later')
    : laterCount === count && count > 0 ? (zh ? '先移回待办，再加入今日' : 'Move back before adding to Today') : ''
  const multiDirection = (groups.pin.length > 0 && groups.unpin.length > 0) || (laterCount > 0 && laterCount < count)
  const allSelected = count > 0 && count === scopeCount
  const selectLabel = list ? (zh ? '全选 ' + scopeCount + ' 项' : 'Select all ' + scopeCount)
    : (zh ? '全选可见项' : 'Select visible')
  const extras = list && count > 0 && !archived && !laterCount
  // Count the actions that actually fit, including partial batches in both directions.
  const requiredWidth = archived ? (zh ? 325 : 410) :
    (zh ? 680 : 855) + (extras ? 60 : 0) + (multiDirection ? (zh ? 155 : 210) : 0)
  const [width, setWidth] = useState(Infinity)
  useLayoutEffect(() => {
    const bar = barRef.current
    if (!bar || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(bar)
    return () => observer.disconnect()
  }, [])
  const compact = width < requiredWidth
  const confirmDelete = review?.action === 'delete'
  return (
    <div ref={barRef} role="group" className={'organize-bar' + (list ? ' list-batch-bar' : '') + (compact ? ' is-compact' : '')}
      data-testid={list ? 'list-batch-bar' : 'organize-bar'} aria-label={tr(locale, 'organizeCards')}
      data-has-extra={extras || undefined} data-open-tools={more || undefined} data-archived={archived || undefined}
      data-confirming-delete={confirmDelete || undefined} data-reviewing-selection={!!review || undefined}>
      {review ? (
        <div className="selection-review">
          <div className="selection-review-text" role="status">
            <strong>{confirmDelete
              ? (zh ? `永久删除 ${count} 张卡片？此操作无法撤销。` : `Permanently delete ${count} card(s)? This cannot be undone.`)
              : (zh ? `${labels[review.action]} · 仅处理 ${reviewItems.length} 项，其余 ${count - reviewItems.length} 项不变`
                    : `${labels[review.action]} · Only ${reviewItems.length} will change, ${count - reviewItems.length} untouched`)}</strong>
            <ul className="selection-review-names">
              {reviewItems.map(t => <li key={t.id}>{t.title}</li>)}
            </ul>
          </div>
          <button type="button" className="btn btn-xs btn-ghost cancel-review" autoFocus disabled={busy} onClick={() => setPending(undefined)}>{tr(locale, 'cancel')}</button>
          <button type="button" className={`btn btn-xs ${confirmDelete ? 'btn-danger' : 'btn-primary'}`}
            disabled={busy || (confirmDelete && disabled)} onClick={() => {
              setPending(undefined)
              run(review.action, reviewItems)
            }}>{confirmDelete ? tr(locale, 'confirmDelete') : zh ? `确认${labels[review.action]}` : labels[review.action]}</button>
        </div>
      ) : (
        <>
          <div className="selection-summary">
            <strong aria-live="polite">{zh ? '已选 ' + count + ' 项' : count + ' selected'}</strong>
            {!allSelected && <button type="button" className="btn btn-xs btn-ghost select-scope" disabled={busy}
              aria-keyshortcuts="Control+A Meta+A" title={list ? (zh ? '当前筛选结果，含折叠的组 (Ctrl+A)' : 'Filtered tasks, including folded groups') :
                (zh ? '只选已展开的卡片 (Ctrl+A)' : 'Only tasks in expanded groups')}
              onClick={selectAll}>{selectLabel}</button>}
            {count > 0 && <button type="button" className="btn btn-xs btn-ghost clear-selection"
              data-complete={allSelected || undefined} disabled={busy} onClick={clearChecks}>
              {zh ? '取消选择' : 'Clear'}</button>}
          </div>
          {count === 0 ? <span className="selection-hint">{zh ? '勾选任意组的卡片，按住 Shift 可连续选择' : 'Select across groups. Shift-click for a range.'}</span> :
            <div className="selection-actions">
              <div className="selection-menu">
                {!archived && <>
                  {(groups.pin.length > 0 || !groups.unpin.length) && placement('pin')}
                  {groups.unpin.length > 0 && placement('unpin')}
                  <PopoverMenu compact ariaLabel={zh ? '批量优先级' : 'Batch priority'} value="" disabled={busy}
                    placeholder={tr(locale, 'priority')}
                    options={(['urgent', 'high', 'normal', 'low'] as const).map(value => ({ value, label: formatPriorityLabel(value, locale) }))}
                    onChange={value => { if (value) run('set_priority', items, { priority: value }) }} />
                  {laterCount < count && placement('move_later')}
                  {laterCount > 0 && placement('return_to_queue')}
                </>}
                {extras && <div className="selection-extras">
                  <button type="button" className="btn btn-xs btn-ghost" disabled={disabled || !items.some(t => t.phase === 'todo')}
                    onClick={() => run('set_sub_phase', items, { subPhase: 'ready' })}>
                    {zh ? '审校转为就绪' : 'Set Ready'}</button>
                  <button type="button" className="btn btn-xs btn-ghost" disabled={disabled || !items.some(t => t.phase === 'todo')}
                    onClick={() => run('set_sub_phase', items, { subPhase: 'backlog' })}>
                    {zh ? '移回备选' : 'Set Backlog'}</button>
                  <PopoverMenu compact ariaLabel={zh ? '批量工作区' : 'Batch workspace'} value="" disabled={disabled}
                    placeholder={zh ? '工作区' : 'Workspace'}
                    options={[{ value: '__unbound__', label: tr(locale, 'unboundBadge') }, ...workspaces.map(ws => ({ value: ws.id, label: ws.name }))]}
                    onChange={val => {
                      if (val === '__unbound__') run('set_workspace', items, { workspaceId: null, workspacePath: null })
                      else if (val) run('set_workspace', items, { workspaceId: val, workspacePath: workspaces.find(w => w.id === val)?.rootPath ?? null })
                    }} />
                </div>}
                {hint && <span className="selection-note">{hint}</span>}
                <button type="button" className="btn btn-xs btn-ghost selection-delete" disabled={disabled}
                  onClick={() => setPending({ selection, action: 'delete', ids: items.map(t => t.id) })}>
                  <Trash2 size={13} />{tr(locale, 'delete')}
                </button>
              </div>
              <button type="button" className="btn btn-xs btn-ghost selection-more" disabled={busy}
                aria-expanded={more} aria-label={zh ? '更多批量操作' : 'More batch actions'}
                onClick={() => setMore(value => !value)}>
                <Ellipsis size={15} /><span>{zh ? '更多' : 'More'}</span>
              </button>
              <button type="button" className="btn btn-xs" disabled={disabled} aria-keyshortcuts="E"
                onClick={() => run(archived ? 'unarchive' : 'archive', items)}>
                {archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}{tr(locale, archived ? 'restore' : 'archive')}
              </button>
            </div>}
          <button type="button" className="btn btn-xs btn-ghost exit-selection" disabled={busy}
            onClick={exit} title="Esc" aria-label={zh ? '退出多选' : 'Exit selection'}>
            <X size={14} /><span>{zh ? '退出多选' : 'Exit selection'}</span>
          </button>
        </>
      )}
    </div>
  )
}
