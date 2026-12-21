import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { ChevronDown, ChevronRight, FolderGit2, Layers, Play, RotateCcw, ShieldAlert } from 'lucide-react'
import { applyCardOrder, type CardOrders } from '../../core/card-order.ts'
import { CardPointerSensor, useCardDrop } from '../card-drop.ts'
import { requiresPermissionConfirmation } from '../../core/handover.ts'
import type { TaskPermission, TaskPhase, TaskRecord, WorkspaceRecord } from '../../core/types.ts'
import { isPathEqualOrInside, pathComparisonKey } from '../../core/workspace.ts'
import { tr, type Locale } from '../i18n.ts'
import { bucketClosedTasks, formatWorkspaceBadge, pathBasename } from '../utils.ts'
import { filterKanbanTasks } from '../viewFilters.ts'
import type { ListGroupBy } from './ListView.tsx'
import { PopoverMenu } from './PopoverMenu.tsx'
import { StatusGlyph } from './StatusGlyph.tsx'
import { SortableTaskCard, TaskCard } from './TaskCard.tsx'

export type BoardLayoutTier = 'narrow' | 'medium' | 'wide'
export type KanbanGroupBy = 'columns' | 'tracks' | 'repos'

interface KanbanViewProps {
  tasks: TaskRecord[]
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
  onReorderPhase: (phase: TaskPhase, orderedIds: string[], reset?: boolean) => void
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

export function KanbanView({
  tasks,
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
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [collapseClosed, setCollapseClosed] = useState(true)
  const [pendingLaunch, setPendingLaunch] = useState<{ taskId: string; visibleOrder?: string[] } | null>(null)
  const [launching, setLaunching] = useState(false)
  const [tickSec, setTickSec] = useState(0)
  const [repoScope, setRepoScope] = useState<'single' | 'all'>('single')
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

  const byPhase: Record<TaskPhase, TaskRecord[]> = {
    needs_you: applyCardOrder(needsYou, cardOrders?.needs_you),
    active: applyCardOrder(active, cardOrders?.active),
    on_hold: onHold,
    todo: applyCardOrder(readyTodos, cardOrders?.todo),
    closed: applyCardOrder(recentClosed, cardOrders?.closed),
  }
  const closedBuckets = bucketClosedTasks(byPhase.closed, now)
  const resetSort = (phase: TaskPhase) => {
    const order = cardOrders?.[phase]
    if (!order?.length || !byPhase[phase].some(t => order.includes(t.id))) return null
    return (
      <button type="button" title={tr(locale, 'resetManualOrder')} aria-label={tr(locale, 'resetManualOrder')}
        className="order-reset" onClick={() => onReorderPhase(phase, byPhase[phase].map(t => t.id), true)}>
        <RotateCcw size={14} />
      </button>
    )
  }

  const draggingTask = draggingId ? tasks.find((t) => t.id === draggingId) : undefined
  const pendingLaunchTask = pendingLaunch ? tasks.find((t) => t.id === pendingLaunch.taskId) : undefined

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

  const handleDragStart = (event: DragStartEvent) => {
    setDraggingId(String(event.active.id))
  }

  const handleDragEnd = (event: DragEndEvent) => {
    setDraggingId(null)
    const { active: dragActive, over } = event
    if (!over) return
    const activeId = String(dragActive.id)
    const overId = String(over.id)
    const activeTask = tasks.find((t) => t.id === activeId)
    if (!activeTask) return

    const targetPhase = resolveDropPhase(overId)
    if (!targetPhase || targetPhase === 'on_hold') return

    if (activeTask.phase === targetPhase) {
      // Completion dates define separate groups. Dragging must not change a completion date.
      const list = targetPhase === 'closed'
        ? closedBuckets.find(b => b.tasks.some(t => t.id === activeId))?.tasks ?? []
        : byPhase[targetPhase]
      const next = reorder(list, event)
      if (next) onReorderPhase(targetPhase, next)
      return
    }

    const targetIdx = byPhase[targetPhase].findIndex((t) => t.id === overId)
    const visibleOrder = targetIdx >= 0 ? byPhase[targetPhase].map(t => t.id) : undefined
    visibleOrder?.splice(targetIdx, 0, activeId)

    if (activeTask.phase === 'todo' && targetPhase === 'active') {
      setPendingLaunch({ taskId: activeTask.id, visibleOrder })
      return
    }

    onMovePhase(activeTask.id, targetPhase, visibleOrder)
  }

  const showCardWorkspaceTag = showWorkspaceTag && effectiveRepoScope !== 'single' && kanbanGroupBy !== 'repos'

  const renderCardItem = (task: TaskRecord, compact = false) => (
    <TaskCard
      key={task.id}
      task={task}
      locale={locale}
      sessionDefaultPermission={sessionDefaultPermission}
      now={task.phase === 'active' ? effectiveNow : now}
      compact={compact}
      minimalKanban
      selected={selectedTaskId === task.id}
      showWorkspaceTag={showCardWorkspaceTag}
      isCurrentConversation={Boolean(currentConversationTaskIds?.has(task.id))}
      onOpen={onOpenTask}
      onFilterWorkspace={onFilterWorkspace}
      onToggleManualComplete={onToggleManualComplete}
      onJump={onJump}
      onJumpTask={onJumpTask}
      onConfirmPermission={onConfirmPermission}
      onApproveAndClose={onApproveAndClose}
      onApproveDraft={onApproveDraft}
      onAcceptScheduleCycle={onAcceptScheduleCycle}
    />
  )

  const renderSortable = (task: TaskRecord, compact = false) => (
    <SortableTaskCard
      key={task.id}
      task={task}
      locale={locale}
      sessionDefaultPermission={sessionDefaultPermission}
      now={task.phase === 'active' ? effectiveNow : now}
      compact={compact}
      minimalKanban
      selected={selectedTaskId === task.id}
      showWorkspaceTag={showCardWorkspaceTag}
      isCurrentConversation={Boolean(currentConversationTaskIds?.has(task.id))}
      onOpen={onOpenTask}
      onFilterWorkspace={onFilterWorkspace}
      onToggleManualComplete={onToggleManualComplete}
      onJump={onJump}
      onJumpTask={onJumpTask}
      onConfirmPermission={onConfirmPermission}
      onApproveAndClose={onApproveAndClose}
      onApproveDraft={onApproveDraft}
      onAcceptScheduleCycle={onAcceptScheduleCycle}
    />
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
    return [...map.entries()].map(([trackName, items]) => {
      const doneCount = items.filter((t) => t.phase === 'closed').length
      const activeCount = items.filter((t) => t.phase === 'active').length
      const needsCount = items.filter((t) => t.phase === 'needs_you').length
      return { trackName, items, doneCount, activeCount, needsCount }
    })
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
          {locale === 'zh' ? '四阶段 1→4' : '4-Stage'}
        </button>
        <button
          type="button"
          className={`seg-btn seg-btn-compact${kanbanGroupBy === 'tracks' ? ' active' : ''}`}
          onClick={() => setKanbanGroupBy('tracks')}
        >
          {locale === 'zh' ? '按主线聚拢' : 'By Track'}
        </button>
        <button
          type="button"
          className={`seg-btn seg-btn-compact${kanbanGroupBy === 'repos' ? ' active' : ''}`}
          onClick={() => {
            setRepoScope('all')
            setKanbanGroupBy('repos')
          }}
        >
          {locale === 'zh' ? '按项目仓库' : 'By Repo'}
        </button>
      </div>
    </div>
  )

  if (kanbanGroupBy === 'tracks') {
    return (
      <div className="kanban-board" data-testid="kanban-view">
        {subbar}
        {trackGroups.length === 0 ? (
          <div className="kanban-empty-lane">{tr(locale, 'emptyNone')}</div>
        ) : (
          <div className={layoutTier === 'narrow' ? 'kanban-lane-stack' : 'kanban-group-grid'}>
            {trackGroups.map((grp) => {
              const pct = grp.items.length > 0 ? Math.round((grp.doneCount / grp.items.length) * 100) : 0
              return (
                <section key={grp.trackName} className="kanban-lane-panel" data-testid={`kanban-track-${grp.trackName}`}>
                  <div className="kanban-section-head">
                    <span className="kanban-section-title">
                      <Layers size={13} aria-hidden="true" />
                      <span>{grp.trackName}</span>
                      <span className="kanban-count-pill tabular-nums">{grp.items.length}</span>
                    </span>
                    <div className="row-wrap" style={{ gap: 6 }}>
                      {grp.activeCount > 0 && (
                        <span className="kanban-count-pill is-active tabular-nums">
                          {grp.activeCount} {locale === 'zh' ? '运行' : 'run'}
                        </span>
                      )}
                      {grp.needsCount > 0 && (
                        <span className="kanban-count-pill is-warn tabular-nums">
                          {grp.needsCount} {locale === 'zh' ? '待审' : 'attn'}
                        </span>
                      )}
                      <span className="mini-progress-wrap">
                        <span className="mini-progress-track">
                          <span className="mini-progress-fill" style={{ width: `${pct}%` }} />
                        </span>
                        <span>{grp.doneCount}/{grp.items.length}</span>
                      </span>
                    </div>
                  </div>
                  <div className="kanban-lane-stack">
                    {grp.items.map((t) => renderCardItem(t, t.phase === 'closed'))}
                  </div>
                </section>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  if (kanbanGroupBy === 'repos') {
    return (
      <div className="kanban-board" data-testid="kanban-view">
        {subbar}
        {repoGroups.length === 0 ? (
          <div className="kanban-empty-lane">{tr(locale, 'emptyNone')}</div>
        ) : (
          <div className={layoutTier === 'narrow' ? 'kanban-lane-stack' : 'kanban-group-grid'}>
            {repoGroups.map((grp) => {
              const activeCount = grp.items.filter((t) => t.phase === 'active').length
              const needsCount = grp.items.filter((t) => t.phase === 'needs_you').length
              return (
                <section key={grp.key} className="kanban-lane-panel" data-testid={`kanban-repo-${grp.key}`}>
                  <div className="kanban-section-head">
                    <span className="kanban-section-title">
                      <FolderGit2 size={13} aria-hidden="true" />
                      <span>{grp.label}</span>
                      {grp.isActive && (
                        <span className="current-session-pill">{locale === 'zh' ? '当前仓' : 'Active'}</span>
                      )}
                      <span className="kanban-count-pill tabular-nums">{grp.items.length}</span>
                    </span>
                    <div className="row-wrap" style={{ gap: 6 }}>
                      {activeCount > 0 && (
                        <span className="kanban-count-pill is-active tabular-nums">
                          {activeCount} {locale === 'zh' ? '运行' : 'run'}
                        </span>
                      )}
                      {needsCount > 0 && (
                        <span className="kanban-count-pill is-warn tabular-nums">
                          {needsCount} {locale === 'zh' ? '待审' : 'attn'}
                        </span>
                      )}
                    </div>
                  </div>
                  {grp.items.length === 0 ? (
                    <div className="kanban-empty-lane is-compact">{tr(locale, 'emptyNone')}</div>
                  ) : (
                    <div className="kanban-lane-stack">
                      {grp.items.map((t) => renderCardItem(t, t.phase === 'closed'))}
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      <div className="kanban-board" data-testid="kanban-view" onPointerUpCapture={captureRelease}>
        {subbar}
        {/* Forward 4-Stage Columns: 1. Ready/Draft -> 2. Concurrent Active (+On Hold) -> 3. Needs Review/Baton -> 4. Closed 7d */}
        <div
          className={`kanban-stage-grid${collapseClosed ? ' is-col4-collapsed' : ''}`}
          data-kanban-mode="columns"
        >
          {/* Stage 1: Todo / Draft */}
          <section className="kanban-lane-panel">
            <div className="kanban-section-head">
              <span className="kanban-section-title">
                <span className="kanban-stage-num">1</span>
                <span className="truncate">
                  {byPhase.todo.some((t) => t.subPhase === 'draft')
                    ? locale === 'zh'
                      ? '待启动 / 草稿'
                      : 'Ready & Drafts'
                    : locale === 'zh'
                      ? '待启动 Ready'
                      : 'Ready to Start'}
                </span>
                <span className="kanban-count-pill tabular-nums">{byPhase.todo.length}</span>
              </span>
              {resetSort('todo')}
            </div>

            {hiddenSummaryParts.length > 0 && (
              <div className="kanban-hidden-summary" data-testid="kanban-hidden-summary">
                <span>{hiddenSummaryParts.join(' · ')}</span>
                {onSwitchToList && (
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={() =>
                      onSwitchToList(backlogCount === 0 && scheduledFutureCount > 0 ? 'schedule' : 'status')
                    }
                  >
                    {locale === 'zh' ? '列表 →' : 'List →'}
                  </button>
                )}
              </div>
            )}

            <DroppableZone id="col:todo" className="kanban-drop-box is-borderless">
              <SortableContext items={byPhase.todo.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                {byPhase.todo.length === 0 ? (
                  <div className="kanban-empty-lane is-compact">{tr(locale, 'emptyNone')}</div>
                ) : (
                  <div className="kanban-lane-stack">
                    {byPhase.todo.map((t) => renderSortable(t))}
                  </div>
                )}
              </SortableContext>
            </DroppableZone>
          </section>

          {/* Stage 2: Concurrent Running (+ On Hold sub-lane) */}
          <section className="kanban-lane-panel">
            <div className="kanban-section-head">
              <span className="kanban-section-title">
                <span className="kanban-stage-num">2</span>
                <span>{locale === 'zh' ? '并发运行中' : tr(locale, 'active')}</span>
                {resetSort('active')}
              </span>
              <span
                className="kanban-count-pill is-active kanban-concurrency-pill tabular-nums"
                data-testid="kanban-concurrency-pill"
              >
                {locale === 'zh'
                  ? `并发 ${byPhase.active.length}/${maxConcurrentLaunches}`
                  : `Running ${byPhase.active.length}/${maxConcurrentLaunches}`}
              </span>
            </div>

            {pendingLaunchTask && pendingLaunch && (
              <div className="kanban-launch-strip" data-testid="kanban-launch-strip">
                <div className="kanban-launch-strip-title">
                  {locale === 'zh'
                    ? `将「${pendingLaunchTask.title}」移入在做：`
                    : `Move "${pendingLaunchTask.title}" to In Progress:`}
                  {!pendingHasWorkspace && (
                    <span className="badge badge-warn" style={{ marginLeft: 6 }}>
                      {tr(locale, 'noWorkspace')}
                    </span>
                  )}
                </div>
                <div className="kanban-launch-strip-actions">
                  {pendingHasWorkspace ? (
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
                    {locale === 'zh' ? '仅移至在做 (人工)' : 'Move Only (Manual)'}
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

            <DroppableZone
              id="col:active"
              className={`kanban-drop-box ${byPhase.active.length === 0 ? 'is-empty' : 'is-borderless'}`}
            >
              <SortableContext items={byPhase.active.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                {byPhase.active.length === 0 ? (
                  <div className="kanban-empty-lane is-compact">{tr(locale, 'emptyNone')}</div>
                ) : (
                  <div className="kanban-lane-stack">
                    {byPhase.active.map((t) => renderSortable(t))}
                  </div>
                )}
              </SortableContext>
            </DroppableZone>

            <div className="kanban-hold-sub">
              <div className="kanban-section-head">
                <span className="kanban-section-title" style={{ fontSize: 12 }}>
                  <StatusGlyph phase="on_hold" size={12} />
                  <span>{tr(locale, 'onHold')}</span>
                  <span className="kanban-count-pill is-danger tabular-nums">{byPhase.on_hold.length}</span>
                </span>
                <span className="kanban-section-hint">{tr(locale, 'onHoldSystemManaged')}</span>
              </div>
              <DroppableZone
                id="col:on_hold"
                className={`kanban-drop-box lane-on-hold ${byPhase.on_hold.length === 0 ? 'is-empty' : 'is-borderless'}`}
                disabled
              >
                <SortableContext items={byPhase.on_hold.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                  {byPhase.on_hold.length === 0 ? (
                    <div className="kanban-empty-lane is-compact">{tr(locale, 'emptyNone')}</div>
                  ) : (
                    <div className="kanban-lane-stack">
                      {byPhase.on_hold.map((t) => renderSortable(t))}
                    </div>
                  )}
                </SortableContext>
              </DroppableZone>
            </div>
          </section>

          {/* Stage 3: Needs Attention / Human Relay Baton */}
          <section className="kanban-lane-panel">
            <div className="kanban-section-head">
              <span className="kanban-section-title">
                <span className="kanban-stage-num">3</span>
                <span>{locale === 'zh' ? '待验收 / 轮到你' : tr(locale, 'needsYou')}</span>
                <span className="kanban-count-pill is-warn tabular-nums">{byPhase.needs_you.length}</span>
              </span>
              {resetSort('needs_you')}
            </div>
            <DroppableZone id="col:needs_you" className="kanban-drop-box is-borderless">
              <SortableContext items={byPhase.needs_you.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                {byPhase.needs_you.length === 0 ? (
                  <div className="kanban-empty-lane is-compact">{tr(locale, 'emptyNone')}</div>
                ) : (
                  <div className="kanban-lane-stack">
                    {byPhase.needs_you.map((t) => renderSortable(t))}
                  </div>
                )}
              </SortableContext>
            </DroppableZone>
          </section>

          {/* Stage 4: Recent 7d Completed */}
          <section className={`kanban-lane-panel kanban-stage-col4${collapseClosed ? ' is-collapsed' : ''}`}>
            <DroppableZone id="col:closed" className="kanban-drop-box is-borderless">
              <div className="kanban-section-head">
                <button
                  type="button"
                  className="focus-group-toggle"
                  aria-label={collapseClosed ? 'Expand archive' : 'Collapse archive'}
                  onClick={() => setCollapseClosed((c) => !c)}
                >
                  <span className="kanban-stage-num">4</span>
                  {collapseClosed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  <span>{tr(locale, 'recent7dClosed')}</span>
                  <span className="kanban-count-pill tabular-nums">{byPhase.closed.length}</span>
                </button>
                {!collapseClosed && resetSort('closed')}
                {!collapseClosed && olderClosedCount > 0 && onSwitchToList && (
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost kanban-older-link"
                    onClick={() => onSwitchToList('status')}
                  >
                    {locale === 'zh'
                      ? `查看更早 ${olderClosedCount} 条历史记录 →`
                      : `View ${olderClosedCount} older items →`}
                  </button>
                )}
              </div>
              {!collapseClosed && (
                <SortableContext items={byPhase.closed.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                  <div className="kanban-closed-body">
                    {byPhase.closed.length === 0 ? (
                      <div className="kanban-empty-lane is-compact">{tr(locale, 'emptyNone')}</div>
                    ) : (
                      closedBuckets.map(({ bucket, tasks: bucketTasks }) => (
                        <div key={bucket} className="closed-bucket">
                          <div className="sublane-label">
                            {tr(locale, bucket)} ({bucketTasks.length})
                          </div>
                          <div className="kanban-lane-stack">
                            {bucketTasks.map((t) => renderSortable(t, true))}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </SortableContext>
              )}
            </DroppableZone>
          </section>
        </div>
      </div>

      <DragOverlay style={{ pointerEvents: 'none' }}>
        {draggingTask ? (
          <TaskCard
            task={draggingTask}
            locale={locale}
            sessionDefaultPermission={sessionDefaultPermission}
            now={draggingTask.phase === 'active' ? effectiveNow : now}
            showWorkspaceTag={showWorkspaceTag}
            onOpen={() => {}}
            onFilterWorkspace={() => {}}
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  )
}
