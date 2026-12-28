import { startTransition, useEffect, useMemo, useOptimistic, useState, type ReactNode } from 'react'
import {
  DndContext,
  KeyboardSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  pointerWithin,
  type CollisionDetection,
} from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { Activity, CircleDashed, CircleCheck, FolderGit2, Layers, MessageCircleMore, Play, RotateCcw, ShieldAlert } from 'lucide-react'
import { applyCardOrder, mergeCardOrder, type CardOrders } from '../../core/card-order.ts'
import { CardPointerSensor, useCardDrop } from '../card-drop.ts'
import { requiresPermissionConfirmation } from '../../core/handover.ts'
import type { TaskPermission, TaskPhase, TaskRecord, WorkspaceRecord } from '../../core/types.ts'
import { isPathEqualOrInside, pathComparisonKey } from '../../core/workspace.ts'
import { tr, type Locale } from '../i18n.ts'
import { bucketClosedTasks, formatWorkspaceBadge, pathBasename } from '../utils.ts'
import { filterKanbanTasks } from '../viewFilters.ts'
import type { ListGroupBy } from './ListView.tsx'
import { PopoverMenu } from './PopoverMenu.tsx'
import { LandingSlot } from './CollectionMotion.tsx'
import { TaskGroup, TaskStorage, useGroupChoices, type Pool } from './TaskGroup.tsx'
import { ReturnToQueue, usePicking, useSelectionScope } from './CardOrganizer.tsx'
import { taskLocked } from '../organization.ts'
import { canRequestDispatch } from '../cta.ts'
import { SortableTaskCard, TaskCard } from './TaskCard.tsx'

export type BoardLayoutTier = 'narrow' | 'medium' | 'wide'
export type KanbanGroupBy = 'columns' | 'tracks' | 'repos'

interface KanbanViewProps {
  tasks: TaskRecord[]
  searching?: boolean
  workspaces?: WorkspaceRecord[]
  activeWorkspacePaths?: string[]
  selectedTaskId?: string | null
  locale: Locale
  layoutTier: BoardLayoutTier
  sessionDefaultPermission: TaskPermission
  maxConcurrentLaunches?: number
  now: number
  showWorkspaceTag?: boolean
  currentConversationTaskIds?: ReadonlySet<string>
  onOpenTask: (taskId: string) => void
  onFilterWorkspace: (wsKey: string) => void
  onToggleManualComplete?: (task: TaskRecord) => void
  onJump: (conversationId: string, options?: { split?: 'right' }) => void
  onJumpTask?: (taskId: string, conversationId: string, options?: { split?: 'right' }) => void
  onConfirmPermission: (taskId: string) => void
  onApproveAndClose: (taskId: string) => void
  onApproveDraft?: (task: TaskRecord) => void
  onAcceptScheduleCycle?: (taskId: string) => void
  cardOrders?: CardOrders
  onMovePhase: (taskId: string, targetPhase: TaskPhase, visibleOrder?: string[]) => void
  onReorderPhase: (phase: TaskPhase, orderedIds: string[], reset?: boolean) => void | Promise<void>
  onDispatchTask?: (taskId: string) => Promise<void> | void
  onConfirmAndDispatch?: (taskId: string) => Promise<void> | void
  onSwitchToList?: (groupBy?: ListGroupBy) => void
}

function DroppableZone({
  id,
  className,
  disabled = false,
  children,
}: {
  id: string
  className: string
  disabled?: boolean
  children: ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({ id, disabled })
  return (
    <div
      ref={setNodeRef}
      className={`${className}${!disabled && isOver ? ' is-over' : ''}${disabled ? ' is-drop-disabled' : ''}`}
      data-dropzone={id}
    >
      {children}
    </div>
  )
}

// A pointer must be inside a card or its actual lane. Nearest-corner fallback
// alone can accidentally move a task when releasing in the gutter or storage.
const laneCollision: CollisionDetection = args => {
  if (!args.pointerCoordinates) return closestCorners(args)
  const hits = pointerWithin(args)
  return hits.sort((a, b) => Number(String(a.id).startsWith('col:')) - Number(String(b.id).startsWith('col:')))
}

export function KanbanView({
  tasks, searching,
  workspaces = [],
  activeWorkspacePaths = [],
  selectedTaskId = null,
  locale,
  layoutTier,
  sessionDefaultPermission,
  maxConcurrentLaunches = 3,
  now,
  showWorkspaceTag = true,
  currentConversationTaskIds,
  onOpenTask,
  onFilterWorkspace,
  onToggleManualComplete,
  onJump,
  onJumpTask,
  onConfirmPermission,
  onApproveAndClose,
  onApproveDraft,
  onAcceptScheduleCycle,
  cardOrders,
  onMovePhase,
  onReorderPhase,
  onDispatchTask,
  onConfirmAndDispatch,
  onSwitchToList,
}: KanbanViewProps) {
  const [folds, setFolds] = useGroupChoices(searching)
  const picking = usePicking()
  const zh = locale === 'zh'
  const fold = (id: string) => {
    const open = folds[id] ?? true
    return { open, toggle: () => setFolds(prev => ({ ...prev, [id]: !open })) }
  }
  const [pendingLaunch, setPendingLaunch] = useState<{ taskId: string; receipt?: string; visibleOrder?: string[] } | null>(null)
  const [launching, setLaunching] = useState(false)
  const [tickSec, setTickSec] = useState(0)
  const [repoScope, setRepoScope] = useState<'single' | 'all'>('all')
  const [kanbanGroupBy, setKanbanGroupBy] = useState<KanbanGroupBy>('columns')
  const [trackFilter, setTrackFilter] = useState<string>('__all__')

  const activeWsMatch = useMemo(() => {
    if (activeWorkspacePaths.length === 0) return null
    for (const ws of workspaces) {
      const wsPaths = ws.folderPaths.length > 0 ? ws.folderPaths : ws.rootPath ? [ws.rootPath] : []
      if (
        wsPaths.some((fp) =>
          activeWorkspacePaths.some((ap) => isPathEqualOrInside(fp, ap) || isPathEqualOrInside(ap, fp)),
        )
      ) {
        return ws
      }
    }
    return null
  }, [workspaces, activeWorkspacePaths])

  const repoCount = useMemo(() => {
    const keys = new Set<string>()
    for (const ws of workspaces) {
      keys.add(ws.rootPath ? pathComparisonKey(ws.rootPath) : ws.id)
    }
    for (const t of tasks) {
      if (t.workspacePath) keys.add(pathComparisonKey(t.workspacePath))
      else if (t.workspaceId) keys.add(t.workspaceId)
    }
    return keys.size
  }, [workspaces, tasks])

  const hasMultiRepoSwitch = activeWorkspacePaths.length > 0 && repoCount > 1
  const effectiveRepoScope: 'single' | 'all' = hasMultiRepoSwitch ? repoScope : 'all'
  const activeRepoLabel =
    activeWsMatch?.name || (activeWorkspacePaths[0] ? pathBasename(activeWorkspacePaths[0]) : tr(locale, 'thisWorkspace'))

  const repoScopedTasks = useMemo(() => {
    if (effectiveRepoScope !== 'single' || activeWorkspacePaths.length === 0) return tasks
    return tasks.filter((t) => {
      if (activeWsMatch && t.workspaceId === activeWsMatch.id) return true
      if (!t.workspacePath) return false
      return activeWorkspacePaths.some(
        (ap) => isPathEqualOrInside(t.workspacePath!, ap) || isPathEqualOrInside(ap, t.workspacePath!),
      )
    })
  }, [tasks, effectiveRepoScope, activeWorkspacePaths, activeWsMatch])

  const trackOptions = useMemo(() => {
    const named = new Set<string>()
    let hasUnassigned = false
    for (const t of repoScopedTasks) {
      if (t.archivedAt !== undefined || t.userMarks?.ignoredAt !== undefined) continue
      const trk = t.trackName?.trim()
      if (trk) named.add(trk)
      else hasUnassigned = true
    }
    const opts = [
      { value: '__all__', label: locale === 'zh' ? '全部主线' : 'All Tracks' },
      ...[...named].sort((a, b) => a.localeCompare(b)).map((trk) => ({ value: trk, label: trk })),
    ]
    if (hasUnassigned && named.size > 0) {
      opts.push({
        value: '__unassigned__',
        label: locale === 'zh' ? '未归入主线' : 'Unassigned Track',
      })
    }
    return opts
  }, [repoScopedTasks, locale])

  const trackScopedTasks = useMemo(() => {
    if (trackFilter === '__all__') return repoScopedTasks
    if (trackFilter === '__unassigned__') {
      return repoScopedTasks.filter((t) => !t.trackName?.trim())
    }
    return repoScopedTasks.filter((t) => t.trackName?.trim() === trackFilter)
  }, [repoScopedTasks, trackFilter])

  useEffect(() => {
    if (trackFilter !== '__all__' && !trackOptions.some((o) => o.value === trackFilter)) {
      setTrackFilter('__all__')
    }
  }, [trackFilter, trackOptions])

  const {
    needsYou,
    active,
    onHold,
    readyTodos,
    recentClosed,
    backlogCount,
    laterCount,
    scheduledFutureCount,
    olderClosedCount,
  } = filterKanbanTasks(trackScopedTasks, now)

  useEffect(() => {
    setTickSec(0)
  }, [now])

  useEffect(() => {
    if (active.length === 0) return
    const timer = setInterval(() => {
      setTickSec((s) => s + 1)
    }, 1000)
    return () => clearInterval(timer)
  }, [active.length])

  const effectiveNow = now + tickSec * 1000

  const { captureRelease, reorder } = useCardDrop()
  const sensors = useSensors(
    useSensor(CardPointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const [orders, previewOrder] = useOptimistic(cardOrders, (prior, { phase, ids }: { phase: TaskPhase; ids: string[] }) =>
    ({ ...prior, [phase]: mergeCardOrder(prior?.[phase] ?? [], ids) }))
  const byPhase: Record<TaskPhase, TaskRecord[]> = {
    needs_you: applyCardOrder(needsYou, orders?.needs_you),
    active: applyCardOrder(active, orders?.active),
    on_hold: onHold,
    todo: applyCardOrder(readyTodos, orders?.todo),
    closed: applyCardOrder(recentClosed, orders?.closed),
  }
  const closedBuckets = bucketClosedTasks(byPhase.closed, now)
  const resetSort = (phase: TaskPhase) => {
    const order = orders?.[phase]
    if (searching || !order?.length || !byPhase[phase].some(t => order.includes(t.id))) return null
    return (
      <button type="button" title={tr(locale, 'resetManualOrder')} aria-label={tr(locale, 'resetManualOrder')}
        className="order-reset" onClick={() => onReorderPhase(phase, byPhase[phase].map(t => t.id), true)}>
        <RotateCcw size={14} />
      </button>
    )
  }

  const pendingLaunchTask = pendingLaunch && byPhase.todo.find(t =>
    t.id === pendingLaunch.taskId && t.planReceipt === pendingLaunch.receipt && !taskLocked(t))
  useEffect(() => {
    if (picking || !pendingLaunchTask || kanbanGroupBy !== 'columns') setPendingLaunch(null)
  }, [picking, pendingLaunchTask, kanbanGroupBy])

  const resolveDropPhase = (overId: string): TaskPhase | undefined => {
    if (overId === 'col:needs_you') return 'needs_you'
    if (overId === 'col:active') return 'active'
    if (overId === 'col:on_hold') return undefined
    if (overId === 'col:todo') return 'todo'
    if (overId === 'col:closed') return 'closed'
    const overTask = tasks.find((t) => t.id === overId)
    if (!overTask || overTask.phase === 'on_hold') return undefined
    return overTask.phase
  }

  const handleDragEnd = (event: DragEndEvent) => {
    if (picking || searching || pendingLaunch || launching) return
    const { active: dragActive, over } = event
    if (!over) return
    const activeId = String(dragActive.id)
    const overId = String(over.id)
    const activeTask = tasks.find((t) => t.id === activeId)
    if (!activeTask || taskLocked(activeTask) || activeTask.phase === 'on_hold') return

    const targetPhase = resolveDropPhase(overId)
    if (!targetPhase || targetPhase === 'on_hold') return

    if (activeTask.phase === targetPhase) {
      // Completion dates define separate groups. Dragging must not change a completion date.
      const list = targetPhase === 'closed'
        ? closedBuckets.find(b => b.tasks.some(t => t.id === activeId))?.tasks ?? []
        : byPhase[targetPhase]
      const next = reorder(list, event)
      if (next) startTransition(async () => {
        previewOrder({ phase: targetPhase, ids: next })
        await onReorderPhase(targetPhase, next)
      })
      return
    }

    const targetIdx = byPhase[targetPhase].findIndex((t) => t.id === overId)
    const visibleOrder = targetIdx >= 0 ? byPhase[targetPhase].map(t => t.id) : undefined
    visibleOrder?.splice(targetIdx, 0, activeId)

    if (activeTask.phase === 'todo' && targetPhase === 'active') {
      setFolds(prev => ({ ...prev, active: true }))
      setPendingLaunch({ taskId: activeTask.id, receipt: activeTask.planReceipt, visibleOrder })
      return
    }

    onMovePhase(activeTask.id, targetPhase, visibleOrder)
  }

  const showCardWorkspaceTag = showWorkspaceTag && effectiveRepoScope !== 'single' && kanbanGroupBy !== 'repos'

  const cardProps = (task: TaskRecord) => ({
    task, locale, sessionDefaultPermission,
    now: task.phase === 'active' ? effectiveNow : now,
    compact: task.phase === 'closed',
    selected: selectedTaskId === task.id,
    showWorkspaceTag: showCardWorkspaceTag,
    isCurrentConversation: !!currentConversationTaskIds?.has(task.id),
    onOpen: onOpenTask, onFilterWorkspace, onToggleManualComplete, onJump, onJumpTask,
    onConfirmPermission, onApproveAndClose, onApproveDraft, onAcceptScheduleCycle,
  })
  const stored = (task: TaskRecord, section: Pool) => (
    <TaskCard key={task.id} {...cardProps(task)} section={section} surface="focus"
      utilities={section === 'later' && <ReturnToQueue task={task} />} />
  )

  const trackGroups = useMemo(() => {
    const visible = trackScopedTasks.filter((t) => t.archivedAt === undefined && t.userMarks?.ignoredAt === undefined && t.userMarks?.laterAt === undefined)
    const map = new Map<string, TaskRecord[]>()
    for (const t of visible) {
      const key = t.trackName?.trim() || (locale === 'zh' ? '未归入主线' : 'Unassigned Track')
      const arr = map.get(key) ?? []
      arr.push(t)
      map.set(key, arr)
    }
    return [...map.entries()].map(([trackName, items]) => ({ trackName, items }))
  }, [trackScopedTasks, locale])

  const repoGroups = useMemo(() => {
    const visible = trackScopedTasks.filter((t) => t.archivedAt === undefined && t.userMarks?.ignoredAt === undefined && t.userMarks?.laterAt === undefined)
    const map = new Map<string, { key: string; label: string; isActive: boolean; items: TaskRecord[] }>()
    for (const ws of workspaces) {
      const wsPath = ws.rootPath || ws.folderPaths[0]
      const key = wsPath ? pathComparisonKey(wsPath) : ws.id
      const isActive = Boolean(
        wsPath && activeWorkspacePaths.some((ap) => isPathEqualOrInside(wsPath, ap) || isPathEqualOrInside(ap, wsPath)),
      )
      map.set(key, { key, label: ws.name, isActive, items: [] })
    }
    for (const t of visible) {
      const key = t.workspacePath ? pathComparisonKey(t.workspacePath) : t.workspaceId || '__unbound__'
      const existing = map.get(key)
      if (existing) {
        existing.items.push(t)
      } else {
        const badge = formatWorkspaceBadge(t, tr(locale, 'unboundBadge'))
        const isActive = Boolean(
          t.workspacePath &&
            activeWorkspacePaths.some((ap) => isPathEqualOrInside(t.workspacePath!, ap) || isPathEqualOrInside(ap, t.workspacePath!)),
        )
        map.set(key, { key, label: badge.label, isActive, items: [t] })
      }
    }
    return [...map.values()]
      .filter((g) => g.items.length > 0 || g.isActive)
      .sort((a, b) => (a.isActive === b.isActive ? b.items.length - a.items.length : a.isActive ? -1 : 1))
  }, [trackScopedTasks, workspaces, activeWorkspacePaths, locale])

  const canLaunch = pendingLaunchTask && pendingLaunchTask.taskKind !== 'human' &&
    pendingLaunchTask.subPhase !== 'draft' && canRequestDispatch(pendingLaunchTask, sessionDefaultPermission)
  const pendingHasWorkspace = Boolean(pendingLaunchTask?.workspacePath || pendingLaunchTask?.workspaceId)
  const pendingNeedsPerm = pendingLaunchTask
    ? requiresPermissionConfirmation(pendingLaunchTask, sessionDefaultPermission)
    : false

  const hiddenSummaryParts: string[] = []
  if (laterCount > 0) hiddenSummaryParts.push(`${locale === 'zh' ? '远期' : 'Later'} (${laterCount})`)
  if (backlogCount > 0) {
    hiddenSummaryParts.push(
      locale === 'zh' ? `想法池 Backlog (${backlogCount})` : `Backlog (${backlogCount})`,
    )
  }
  if (scheduledFutureCount > 0) {
    hiddenSummaryParts.push(
      locale === 'zh' ? `定时守候 (${scheduledFutureCount})` : `Scheduled (${scheduledFutureCount})`,
    )
  }

  const laneIds = new Set(Object.values(byPhase).flat().map(t => t.id))
  const pool = trackScopedTasks.filter(t => t.phase === 'todo' && t.userMarks?.ignoredAt === undefined &&
    t.archivedAt === undefined && (kanbanGroupBy === 'columns' ? !laneIds.has(t.id) : t.userMarks?.laterAt !== undefined))

  useSelectionScope([
    ...(kanbanGroupBy === 'columns' ? Object.values(byPhase).flat() :
      (kanbanGroupBy === 'tracks' ? trackGroups : repoGroups).flatMap(g => g.items)),
    ...pool,
  ])

  const subbar = (
    <div className="kanban-subbar" data-role="kanban-subbar">
      <div className="kanban-subbar-left">
        {hasMultiRepoSwitch && (
          <div
            className="seg-track"
            data-role="kanban-multirepo-toggle"
            role="group"
            aria-label={locale === 'zh' ? '单仓与多项目切换' : 'Repo scope'}
          >
            <button
              type="button"
              className={`seg-btn seg-btn-compact${effectiveRepoScope === 'single' ? ' active' : ''}`}
              onClick={() => {
                setRepoScope('single')
                if (kanbanGroupBy === 'repos') setKanbanGroupBy('columns')
              }}
            >
              {locale === 'zh' ? `单仓 · ${activeRepoLabel}` : `Repo · ${activeRepoLabel}`}
            </button>
            <button
              type="button"
              className={`seg-btn seg-btn-compact${effectiveRepoScope === 'all' ? ' active' : ''}`}
              onClick={() => setRepoScope('all')}
            >
              {locale === 'zh' ? `多项目总览 (${repoCount}仓)` : `All Repos (${repoCount})`}
            </button>
          </div>
        )}

        <PopoverMenu
          compact
          dataRole="mainline-popover-trigger"
          testId="kanban-mainline-filter"
          ariaLabel={locale === 'zh' ? '按主线课题筛选' : 'Filter by mainline track'}
          value={trackFilter}
          options={trackOptions}
          onChange={setTrackFilter}
        />
      </div>

      <div
        className="seg-track"
        data-role="kanban-mode-switch"
        role="group"
        aria-label={locale === 'zh' ? '看板分组方式' : 'Kanban grouping'}
      >
        <button
          type="button"
          className={`seg-btn seg-btn-compact${kanbanGroupBy === 'columns' ? ' active' : ''}`}
          onClick={() => setKanbanGroupBy('columns')}
        >
          {zh ? '按阶段' : 'By stage'}
        </button>
        <button
          type="button"
          className={`seg-btn seg-btn-compact${kanbanGroupBy === 'tracks' ? ' active' : ''}`}
          onClick={() => setKanbanGroupBy('tracks')}
        >
          {zh ? '按主线' : 'By Track'}
        </button>
        <button
          type="button"
          className={`seg-btn seg-btn-compact${kanbanGroupBy === 'repos' ? ' active' : ''}`}
          onClick={() => {
            setRepoScope('all')
            setKanbanGroupBy('repos')
          }}
        >
          {zh ? '按项目' : 'By Repo'}
        </button>
      </div>
    </div>
  )

  const stack = (items: TaskRecord[], held = false) => (
    <SortableContext items={items.map(t => t.id)} strategy={verticalListSortingStrategy}>
      <div className="task-stack">
        {!items.length && !held && <div className="collection-hint">{tr(locale, 'emptyNone')}</div>}
        {items.map(task => <SortableTaskCard key={task.id} {...cardProps(task)} disabled={held || searching || !!pendingLaunch} />)}
        <LandingSlot items={items} />
      </div>
    </SortableContext>
  )
  const storage = <TaskStorage tasks={pool} renderCard={stored} now={now} locale={locale}
    searching={searching} primaryEmpty={!laneIds.size}
    summary={kanbanGroupBy === 'columns' && hiddenSummaryParts.length > 0 ?
      <span className="group-hint" data-testid="kanban-hidden-summary">{hiddenSummaryParts.join(' · ')}</span> : undefined}
    actions={onSwitchToList && <button type="button" className="collection-reset"
      onClick={() => onSwitchToList(backlogCount === 0 && scheduledFutureCount > 0 ? 'schedule' : 'status')}>
      {zh ? '列表 →' : 'List →'}
    </button>} />

  if (kanbanGroupBy !== 'columns') {
    const tracks = kanbanGroupBy === 'tracks'
    const groups = tracks ? trackGroups.map(g => ({ ...g, key: g.trackName, label: g.trackName, isActive: false })) : repoGroups
    return (
      <div className="flow-board collection-scroll" data-testid="kanban-view">
        {subbar}
        <div className="flow-grid flow-sets">
          {groups.map(({ key, label, isActive, items }) => {
            const done = items.filter(t => t.phase === 'closed').length
            const running = items.filter(t => t.phase === 'active').length
            const waiting = items.filter(t => t.phase === 'needs_you').length
            return <TaskGroup key={key} name="project" icon={tracks ? Layers : FolderGit2}
              title={label} items={items} {...fold(kanbanGroupBy + ':' + key)}
              testId={(tracks ? 'kanban-track-' : 'kanban-repo-') + key}
              hint={isActive && <span className="group-hint">{zh ? '当前仓' : 'Active'}</span>}>
              <div className="flow-summary">
                <span>{zh ? '已完成' : 'Done'} {done}/{items.length}</span>
                {running > 0 && <span>{tr(locale, 'active')} {running}</span>}
                {waiting > 0 && <span>{zh ? '等你处理' : 'Waiting'} {waiting}</span>}
              </div>
              <div className="task-stack">
                {items.map(t => <TaskCard key={t.id} {...cardProps(t)} />)}
              </div>
            </TaskGroup>
          })}
          {!groups.length && <div className="collection-hint">{tr(locale, 'emptyNone')}</div>}
        </div>
        {storage}
      </div>
    )
  }

  return (
    <DndContext sensors={sensors} collisionDetection={laneCollision} onDragEnd={handleDragEnd}>
      <div className="flow-board collection-scroll" data-testid="kanban-view" onPointerUpCapture={captureRelease}
        data-width={layoutTier}>
        {subbar}
        <div className="flow-grid" data-kanban-mode="columns">
          <TaskGroup name="todo" title={zh ? '待开始' : 'To do'} icon={CircleDashed} items={byPhase.todo}
            actions={resetSort('todo')} {...fold('todo')}>
            <DroppableZone id="col:todo" className="flow-drop">{stack(byPhase.todo)}</DroppableZone>
          </TaskGroup>
          <TaskGroup name="active" title={zh ? '执行中' : 'In progress'} icon={Activity}
            items={[...byPhase.active, ...onHold]} actions={resetSort('active')} {...fold('active')}
            hint={<span className="group-hint" data-testid="kanban-concurrency-pill">
              {zh ? '并发' : 'Running'} {active.length}/{maxConcurrentLaunches}
            </span>}>
            {pendingLaunchTask && pendingLaunch && (
              <div className="kanban-launch-strip" data-testid="kanban-launch-strip">
                <div className="kanban-launch-strip-title">
                  {locale === 'zh'
                    ? `将「${pendingLaunchTask.title}」移入执行中？`
                    : `Move "${pendingLaunchTask.title}" to In Progress?`}
                  {!pendingHasWorkspace && (
                    <span className="badge badge-warn" style={{ marginLeft: 6 }}>
                      {tr(locale, 'noWorkspace')}
                    </span>
                  )}
                </div>
                <div className="kanban-launch-strip-actions">
                  {!canLaunch ? (
                    <button type="button" className="btn btn-xs" onClick={() => {
                      onOpenTask(pendingLaunchTask.id)
                      setPendingLaunch(null)
                    }}>
                      {zh ? '查看详情' : 'Open details'}
                    </button>
                  ) : pendingHasWorkspace ? (
                    pendingNeedsPerm ? (
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        disabled={launching}
                        onClick={async () => {
                          setLaunching(true)
                          try {
                            await onConfirmAndDispatch?.(pendingLaunchTask.id)
                          } finally {
                            setLaunching(false)
                            setPendingLaunch(null)
                          }
                        }}
                      >
                        <ShieldAlert size={11} />
                        <span>{locale === 'zh' ? '确认提权并启动 AI' : 'Confirm Permission & Start AI'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        disabled={launching}
                        onClick={async () => {
                          setLaunching(true)
                          try {
                            await onDispatchTask?.(pendingLaunchTask.id)
                          } finally {
                            setLaunching(false)
                            setPendingLaunch(null)
                          }
                        }}
                      >
                        <Play size={11} />
                        <span>{locale === 'zh' ? '启动 AI 会话' : 'Start AI Session'}</span>
                      </button>
                    )
                  ) : (
                    <>
                      <button type="button" className="btn btn-xs btn-primary" disabled>
                        <Play size={11} />
                        <span>{locale === 'zh' ? '启动 AI 会话' : 'Start AI Session'}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => {
                          onOpenTask(pendingLaunchTask.id)
                          setPendingLaunch(null)
                        }}
                      >
                        {locale === 'zh' ? '打开详情绑定' : 'Open Details'}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={launching}
                    onClick={() => {
                      onMovePhase(pendingLaunchTask.id, 'active', pendingLaunch.visibleOrder)
                      setPendingLaunch(null)
                    }}
                  >
                    {locale === 'zh' ? '仅移动（人工执行）' : 'Move Only (Manual)'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    disabled={launching}
                    onClick={() => setPendingLaunch(null)}
                  >
                    {tr(locale, 'cancel')}
                  </button>
                </div>
              </div>
            )}
            <DroppableZone id="col:active" className="flow-drop">{stack(byPhase.active)}</DroppableZone>
            <DroppableZone id="col:on_hold" className="flow-hold" disabled>
              {onHold.length > 0 && stack(onHold, true)}
            </DroppableZone>
          </TaskGroup>
          <TaskGroup name="waiting" title={zh ? '等你处理' : 'Waiting for you'} icon={MessageCircleMore}
            items={byPhase.needs_you} actions={resetSort('needs_you')} {...fold('needs_you')}>
            <DroppableZone id="col:needs_you" className="flow-drop">{stack(byPhase.needs_you)}</DroppableZone>
          </TaskGroup>
          <TaskGroup name="closed" title={zh ? '已完成' : 'Completed'} icon={CircleCheck}
            items={byPhase.closed} hint={<span className="group-hint">{zh ? '近 7 天' : '7 days'}</span>}
            actions={resetSort('closed')} {...fold('closed')}>
            <DroppableZone id="col:closed" className="flow-drop">
              {closedBuckets.length ? closedBuckets.map(({ bucket, tasks: bucketTasks }) => (
                <div key={bucket} className="closed-bucket">
                  {closedBuckets.length > 1 && <div className="sublane-label">{tr(locale, bucket)} ({bucketTasks.length})</div>}
                  {stack(bucketTasks)}
                </div>
              )) : <div className="collection-hint">{tr(locale, 'emptyNone')}</div>}
            </DroppableZone>
            {olderClosedCount > 0 && onSwitchToList && (
              <button type="button" className="collection-reset" onClick={() => onSwitchToList('status')}>
                {zh ? '查看更早 ' + olderClosedCount + ' 条历史记录 →' : 'View ' + olderClosedCount + ' older items →'}
              </button>
            )}
          </TaskGroup>
        </div>
        {storage}
      </div>
    </DndContext>
  )
}
