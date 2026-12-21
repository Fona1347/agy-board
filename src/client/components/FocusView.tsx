import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ChevronsUp,
  Clock,
  Columns2,
  ExternalLink,
  GripVertical,
  ShieldAlert,
  Star,
} from 'lucide-react'
import { researchNeedsCheck } from '../../core/subgoals.ts'
import { requiresPermissionConfirmation } from '../../core/handover.ts'
import {
  formatObjectiveReceipt,
  isSystemReviewBoilerplate,
  latestReviewState,
  resolveReviewReceipt,
} from '../../core/review-receipt.ts'
import { modelLabel, pendingQuestionLabel, reviewModelLabel } from '../runner-display.ts'
import { hasOpenExecution, isRecurringSchedule, type TaskPermission, type TaskRecord } from '../../core/types.ts'
import { hasPendingPersonalWork, isPersonalRound, needsRangeRelease } from '../cta.ts'
import { formatPhaseSubPhaseLabel, tr, type Locale } from '../i18n.ts'
import {
  firstLinePreview,
  formatCreatedStamp,
  formatRelativeAge,
  formatTimelineTick,
  formatWorkspaceBadge,
  latestPrimaryConversation,
} from '../utils.ts'
import { isRecurringActiveSchedule, ScheduleMicroBadge } from './ScheduleComposer.tsx'
import {
  computeSnoozeTarget,
  formatSnoozeUntilTag,
  isTaskSnoozed,
  partitionFocusTasks,
  type SnoozePreset,
} from '../viewFilters.ts'
import { StatusGlyph } from './StatusGlyph.tsx'
import { resolveNeedsYouBadgeClass, resolveTaskTintClass } from './TaskCard.tsx'

interface FocusViewProps {
  tasks: TaskRecord[]
  locale: Locale
  sessionDefaultPermission: TaskPermission
  now: number
  showWorkspaceTag: boolean
  currentConversationTaskIds?: ReadonlySet<string>
  onOpenTask: (taskId: string) => void
  onFilterWorkspace: (wsKey: string) => void
  onToggleManualComplete: (task: TaskRecord) => void
  onToggleIgnore: (taskId: string, ignore: boolean) => void
  onTogglePin: (taskId: string, pin: boolean) => void
  onSnoozeTask: (taskId: string, snoozeUntil: number | null) => void
  onJump: (conversationId: string, options?: { split?: 'right' }) => void
  onJumpTask?: (taskId: string, conversationId: string, options?: { split?: 'right' }) => void
  onConfirmPermission: (taskId: string) => void
  onApproveAndClose: (taskId: string) => void
  onApproveDraft?: (task: TaskRecord) => void
  onAcceptScheduleCycle?: (taskId: string) => void
  onReorderTodo?: (orderedIds: string[]) => void
}

function resolveTimelineNodeTone(
  task: TaskRecord,
  tickTone: 'overdue' | 'soon' | 'upcoming' | 'none',
): string {
  if (tickTone === 'overdue') return 'is-danger'
  if (tickTone === 'soon') return 'is-warn'
  if (task.phase === 'active') return 'is-active'
  if (task.phase === 'needs_you') {
    if (task.subPhase === 'review') return 'is-ok'
    if (task.subPhase === 'human_turn') return 'is-human'
    if (task.subPhase === 'blocked') return 'is-danger'
    return 'is-warn'
  }
  if (task.phase === 'on_hold') return 'is-danger'
  if (task.taskKind === 'human') return 'is-human'
  if (task.dueAt !== undefined || tickTone !== 'none') return 'is-dated'
  return 'is-undated'
}

function SortableFocusTodoRow({
  id,
  disabled,
  children,
}: {
  id: string
  disabled: boolean
  children: (dragHandle: ReactNode) => ReactNode
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled })
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.65 : undefined,
  }
  const handle = !disabled ? (
    <span
      className="focus-drag-handle"
      title="Drag to reorder"
      onClick={(e) => e.stopPropagation()}
      {...attributes}
      {...listeners}
    >
      <GripVertical size={12} aria-hidden="true" />
    </span>
  ) : null

  return (
    <div ref={setNodeRef} style={style}>
      {children(handle)}
    </div>
  )
}

export function FocusView({
  tasks,
  locale,
  sessionDefaultPermission,
  now,
  showWorkspaceTag,
  currentConversationTaskIds,
  onOpenTask,
  onFilterWorkspace,
  onToggleManualComplete,
  onToggleIgnore,
  onTogglePin,
  onSnoozeTask,
  onJump,
  onJumpTask,
  onConfirmPermission,
  onApproveAndClose,
  onApproveDraft,
  onAcceptScheduleCycle,
  onReorderTodo,
}: FocusViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [focusWidth, setFocusWidth] = useState(0)
  const [openNeedsYou, setOpenNeedsYou] = useState(true)
  const [openActive, setOpenActive] = useState(true)
  const [openTodo, setOpenTodo] = useState(true)
  const [openClosed, setOpenClosed] = useState(false)
  const [openQuietPool, setOpenQuietPool] = useState(false)
  const [openIgnored, setOpenIgnored] = useState(false)
  const [snoozeMenuTaskId, setSnoozeMenuTaskId] = useState<string | null>(null)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const measure = () => {
      const w = el.getBoundingClientRect().width || el.clientWidth
      if (w > 0) setFocusWidth(Math.round(w))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const obs = new ResizeObserver(measure)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  const showTimeline = focusWidth === 0 || focusWidth >= 580
  const todoSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))

  useEffect(() => {
    if (!snoozeMenuTaskId) return
    const closeMenu = () => setSnoozeMenuTaskId(null)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSnoozeMenuTaskId(null)
    }
    window.addEventListener('click', closeMenu)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', closeMenu)
      window.removeEventListener('keydown', onKey)
    }
  }, [snoozeMenuTaskId])

  const { needsYou, inProgress, todayTodos, todayClosed, quietPool, ignored } = partitionFocusTasks(tasks, now)
  const primaryEmpty = needsYou.length === 0 && inProgress.length === 0 && todayTodos.length === 0
  const effectivePoolOpen = openQuietPool || (primaryEmpty && quietPool.length > 0)

  const applySnooze = (taskId: string, preset: SnoozePreset) => {
    setSnoozeMenuTaskId(null)
    onSnoozeTask(taskId, computeSnoozeTarget(preset, now))
  }

  const jumpForTask = (taskId: string, conversationId: string, opts?: { split?: 'right' }) => {
    if (onJumpTask) {
      onJumpTask(taskId, conversationId, opts)
    } else if (opts) {
      onJump(conversationId, opts)
    } else {
      onJump(conversationId)
    }
  }

  const renderTimelineRow = (task: TaskRecord, isElevatedCard: boolean, dragHandle?: ReactNode) => {
    const tick = formatTimelineTick(
      task.dueAt,
      now,
      locale,
      task.phase !== 'closed'
        ? {
            nextRunAt: task.schedule?.enabled ? task.schedule.nextRunAt : undefined,
            reminderAt: task.reminderAt,
            isRecurring: isRecurringSchedule(task.schedule),
          }
        : undefined,
    )
    const wsBadge = formatWorkspaceBadge(task, tr(locale, 'unboundBadge'))
    const receipt = resolveReviewReceipt(task)
    const review = latestReviewState(task)
    const model = reviewModelLabel(review, locale === 'zh') || modelLabel(task.executions.at(-1), locale === 'zh')
    const safeBlocked =
      pendingQuestionLabel(task, locale === 'zh') || (task.blockedReason && !isSystemReviewBoilerplate(task.blockedReason) ? task.blockedReason : '')
    const safeNext =
      task.nextAction && !isSystemReviewBoilerplate(task.nextAction) ? task.nextAction : ''
    const subtitle =
      safeBlocked ||
      safeNext ||
      firstLinePreview(task.description) ||
      (task.subgoalRollup.total > 0 ? `${task.subgoalRollup.done}/${task.subgoalRollup.total}` : '')
    const telemetryParts: string[] = []
    if (receipt) {
      if (receipt.subgoalTotal > 0) telemetryParts.push(`${receipt.subgoalDone}/${receipt.subgoalTotal}`)
      if (receipt.fileRefCount > 0) {
        telemetryParts.push(`${receipt.fileRefCount} ${tr(locale, 'fileChangesCount')}`)
      }
      if (receipt.hasWorktree) telemetryParts.push('WT')
    }
    const telemetryText = telemetryParts.join(' · ')
    const receiptFallbackText = receipt
      ? (receipt.source === 'objective'
          ? (safeBlocked || safeNext || formatObjectiveReceipt(receipt, locale))
          : receipt.summary)
      : ''
    const needsPerm = requiresPermissionConfirmation(task, sessionDefaultPermission)
    const openExecution = hasOpenExecution(task)
    const primaryConv = latestPrimaryConversation(task)
    const preferOpenSession = Boolean(receipt?.hasCodeChanges && primaryConv)
    const staleInputs = researchNeedsCheck(task)
    const canToggle = !hasPendingPersonalWork(task) && !staleInputs && !needsPerm && !openExecution && task.phase !== 'active' && task.phase !== 'needs_you'
    const statusLabel = formatPhaseSubPhaseLabel(task.phase, task.subPhase, locale)
    const tintClass = isElevatedCard ? resolveTaskTintClass(task, needsPerm) : ''
    const isInbox = task.phase === 'needs_you'
    const isActiveWithConv = task.phase === 'active' && Boolean(primaryConv)
    const isPinned = Boolean(task.userMarks?.pinnedAt)
    const canSnooze = task.phase === 'needs_you' || task.phase === 'todo'
    const snoozeOpen = snoozeMenuTaskId === task.id
    const ageText = formatRelativeAge(task.updatedAt || task.createdAt, now, locale)
    const createdStamp = task.dueAt === undefined ? formatCreatedStamp(task.createdAt, now, locale) : null
    const isCurrentChat = Boolean(currentConversationTaskIds?.has(task.id))
    const nodeToneClass = resolveTimelineNodeTone(task, tick.tone)
    const isHumanTick = task.taskKind === 'human' || task.subPhase === 'human_turn'
    const inlineTickText = !showTimeline ? (task.timeSlot || (tick.tone !== 'none' ? tick.primary : '')) : ''
    const hasInboxActions = Boolean(
      needsPerm ||
        primaryConv ||
        (!needsPerm && !openExecution && task.subgoalRollup.requiredRemaining === 0),
    )
    const showReceiptTelemetry = Boolean(
      telemetryText && (receipt?.source !== 'objective' || Boolean(safeBlocked || safeNext)),
    )

    return (
      <div key={task.id} className="focus-timeline-row" data-testid={`focus-row-${task.id}`}>
        {showTimeline && (
          <div
            className="ddl-rail"
            data-testid={`ddl-tick-${task.id}`}
            title={createdStamp ? `${locale === 'zh' ? '加入于' : 'Added'} ${createdStamp.full}` : undefined}
          >
            <div className={`ddl-tick-text tone-${tick.tone}${isHumanTick ? ' is-human-tick' : ''}`}>
              <div className="ddl-tick-primary tabular-nums">{tick.primary}</div>
              {tick.secondary && <div className="ddl-tick-secondary tabular-nums">{tick.secondary}</div>}
            </div>
            <span className={`ddl-node ${nodeToneClass}`} />
          </div>
        )}

        <div
          className={`${isElevatedCard ? `focus-row-card${tintClass ? ` ${tintClass}` : ''}` : 'focus-row-plain is-scheduled'}${isCurrentChat ? ' is-current-session' : ''}`}
          onClick={() => onOpenTask(task.id)}
          data-testid={`task-card-${task.id}`}
        >
          <div className="focus-row-main">
            <div className="focus-row-content">
              {dragHandle}
              {isInbox ? (
                <span style={{ marginTop: 2, flexShrink: 0 }}>
                  <StatusGlyph phase={task.phase} subPhase={task.subPhase} size={15} />
                </span>
              ) : (
                <button
                  type="button"
                  className="status-icon-btn"
                  disabled={!canToggle}
                  aria-label={tr(locale, isPersonalRound(task) ? 'completeRound' : 'approvePass')}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (canToggle) onToggleManualComplete(task)
                  }}
                  style={{ marginTop: 2 }}
                >
                  <StatusGlyph phase={task.phase} subPhase={task.subPhase} size={15} />
                </button>
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="focus-row-title-line">
                  <span className="focus-row-title">{task.title}</span>
                  {staleInputs && <span className="input-warning-pill">{locale === 'zh' ? '输入已变化' : 'Inputs changed'}</span>}
                  {isCurrentChat && (
                    <span className="current-session-pill" data-testid={`current-session-pill-${task.id}`}>
                      {tr(locale, 'currentSessionBadge')}
                    </span>
                  )}
                  {isInbox && (
                    <span className={`badge ${resolveNeedsYouBadgeClass(task, needsPerm)}`}>
                      {statusLabel}
                    </span>
                  )}
                  {task.phase === 'on_hold' && (
                    <span className="badge badge-danger">{tr(locale, 'blockedPill')}</span>
                  )}
                </div>
                {model && <div className="focus-row-subtitle text-warn" title={model}>{model}</div>}
                {receipt ? (
                  <div data-testid={`focus-receipt-${task.id}`}>
                    <div
                      className="focus-row-subtitle is-receipt"
                      title={receiptFallbackText || telemetryText}
                    >
                      {receipt.source === 'ai' && (
                        <>
                          <Bot size={11} className="receipt-bot-icon" aria-hidden="true" />
                          <span className="receipt-tag">{tr(locale, 'aiReceiptTag')}</span>
                        </>
                      )}
                      <span className={`receipt-line-text${receipt.source === 'error' ? ' receipt-err-text' : ''}`}>
                        {receiptFallbackText}
                      </span>
                    </div>
                    {(inlineTickText ||
                      task.schedule ||
                      task.reminderAt !== undefined ||
                      (showWorkspaceTag && !wsBadge.isUnbound) ||
                      showReceiptTelemetry) && (
                      <div className="focus-row-subtitle">
                        {inlineTickText && (
                          <span className="tabular-nums focus-inline-tick" style={{ color: 'var(--fg-muted)' }}>
                            {inlineTickText}
                          </span>
                        )}
                        <ScheduleMicroBadge task={task} locale={locale} now={now} />
                        {showWorkspaceTag && !wsBadge.isUnbound && (
                          <button
                            type="button"
                            className="ws-micro-tag"
                            title={task.workspacePath || wsBadge.label}
                            onClick={(e) => {
                              e.stopPropagation()
                              onFilterWorkspace(wsBadge.filterKey)
                            }}
                          >
                            {wsBadge.label}
                          </button>
                        )}
                        {showReceiptTelemetry && (
                          <span className="receipt-telemetry tabular-nums">{telemetryText}</span>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  (subtitle ||
                    inlineTickText ||
                    (showWorkspaceTag && !wsBadge.isUnbound) ||
                    task.schedule) && (
                    <div className="focus-row-subtitle">
                      {inlineTickText && (
                        <span className="tabular-nums focus-inline-tick" style={{ color: 'var(--fg-muted)' }}>
                          {inlineTickText}
                        </span>
                      )}
                      <ScheduleMicroBadge task={task} locale={locale} now={now} />
                      {showWorkspaceTag && !wsBadge.isUnbound && (
                        <button
                          type="button"
                          className="ws-micro-tag"
                          title={task.workspacePath || wsBadge.label}
                          onClick={(e) => {
                            e.stopPropagation()
                            onFilterWorkspace(wsBadge.filterKey)
                          }}
                        >
                          {wsBadge.label}
                        </button>
                      )}
                      {subtitle && (
                        <span className="subtitle-ellipsis" title={subtitle}>
                          {subtitle}
                        </span>
                      )}
                    </div>
                  )
                )}
              </div>
            </div>

            <div className="focus-row-aside" onClick={(e) => e.stopPropagation()}>
              {canSnooze && (
                <div className="snooze-menu-wrap">
                  <button
                    type="button"
                    className={`focus-ignore-btn focus-snooze-trigger${snoozeOpen ? ' is-open' : ''}`}
                    aria-expanded={snoozeOpen}
                    aria-label={tr(locale, 'snooze')}
                    onClick={() => setSnoozeMenuTaskId((cur) => (cur === task.id ? null : task.id))}
                  >
                    <Clock size={11} />
                    <span>{tr(locale, 'snooze')} ▾</span>
                  </button>
                  {snoozeOpen && (
                    <div className="snooze-menu" role="menu" data-testid={`snooze-menu-${task.id}`}>
                      <button type="button" className="snooze-menu-item" role="menuitem" onClick={() => applySnooze(task.id, '2h')}>
                        {tr(locale, 'snooze2h')}
                      </button>
                      <button type="button" className="snooze-menu-item" role="menuitem" onClick={() => applySnooze(task.id, 'tonight')}>
                        {tr(locale, 'snoozeTonight')}
                      </button>
                      <button type="button" className="snooze-menu-item" role="menuitem" onClick={() => applySnooze(task.id, 'tomorrow')}>
                        {tr(locale, 'snoozeTomorrow')}
                      </button>
                      <button type="button" className="snooze-menu-item" role="menuitem" onClick={() => applySnooze(task.id, 'nextMonday')}>
                        {tr(locale, 'snoozeNextMonday')}
                      </button>
                      <div className="snooze-menu-sep" />
                      <button
                        type="button"
                        className="snooze-menu-item is-danger"
                        role="menuitem"
                        onClick={() => {
                          setSnoozeMenuTaskId(null)
                          onToggleIgnore(task.id, true)
                        }}
                      >
                        {tr(locale, 'ignoreTask')}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {!canSnooze && (
                <button
                  type="button"
                  className="focus-ignore-btn"
                  onClick={() => onToggleIgnore(task.id, true)}
                >
                  {tr(locale, 'ignoreTask')}
                </button>
              )}

              {isInbox && !hasInboxActions && <span className="card-age">{ageText}</span>}

              {task.priority === 'urgent' && (
                <span className="prio-chip is-urgent" title={locale === 'zh' ? '紧急' : 'Urgent'}>
                  <ChevronsUp size={13} aria-hidden="true" />
                </span>
              )}
              {task.priority === 'high' && (
                <span className="prio-chip" title={locale === 'zh' ? '高优先级' : 'High priority'}>
                  <ChevronUp size={13} aria-hidden="true" />
                </span>
              )}
              <button
                type="button"
                className={`focus-pin-btn${isPinned ? ' is-pinned' : ''}`}
                aria-label={isPinned ? (locale === 'zh' ? '取消星标' : 'Unstar') : (locale === 'zh' ? '星标置顶' : 'Star')}
                title={isPinned ? tr(locale, 'unpinFromFocus') : tr(locale, 'pinToFocus')}
                onClick={() => onTogglePin(task.id, !isPinned)}
              >
                <Star size={12} fill={isPinned ? 'currentColor' : 'none'} />
              </button>
            </div>
          </div>

          {isInbox && hasInboxActions && (
            <div className="inbox-actions-row" onClick={(e) => e.stopPropagation()}>
              <div className="inbox-actions-btns">
                {needsPerm && (
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    onClick={() => onConfirmPermission(task.id)}
                  >
                    <ShieldAlert size={11} />
                    <span>{tr(locale, 'confirmPermission')}</span>
                  </button>
                )}
                {primaryConv && (
                  <>
                    <button
                      type="button"
                      className={`btn btn-xs${preferOpenSession ? ' btn-primary' : ''}`}
                      onClick={() => jumpForTask(task.id, primaryConv.conversationId)}
                      title={primaryConv.title || primaryConv.conversationId}
                    >
                      <ExternalLink size={11} />
                      <span>{tr(locale, 'openSession')}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      onClick={() => jumpForTask(task.id, primaryConv.conversationId, { split: 'right' })}
                      aria-label={tr(locale, 'splitRight')}
                      title={`${tr(locale, 'splitRight')} · ${locale === 'zh' ? '右侧分屏对照查看此对话' : 'Compare conversation side-by-side'}`}
                    >
                      <Columns2 size={11} />
                    </button>
                  </>
                )}
                {!staleInputs && !hasPendingPersonalWork(task) && !needsRangeRelease(task) && !needsPerm && !openExecution && !review?.needsInspection && task.subgoalRollup.requiredRemaining === 0 && (
                  isRecurringActiveSchedule(task) ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-ok"
                      onClick={() => (onAcceptScheduleCycle ?? onApproveAndClose)(task.id)}
                    >
                      <CheckCircle2 size={11} />
                      <span>{tr(locale, isPersonalRound(task) ? 'completeRound' : 'acceptRound')}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-xs btn-ok"
                      onClick={() => onApproveAndClose(task.id)}
                    >
                      <CheckCircle2 size={11} />
                      <span>{tr(locale, 'approveAndClose')}</span>
                    </button>
                  )
                )}
              </div>
              <span className="card-age">{ageText}</span>
            </div>
          )}

          {isActiveWithConv && primaryConv && (
            <div className="inbox-actions-row" onClick={(e) => e.stopPropagation()}>
              <div className="inbox-actions-btns">
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => jumpForTask(task.id, primaryConv.conversationId)}
                  title={primaryConv.title || primaryConv.conversationId}
                >
                  <ExternalLink size={11} />
                  <span>{tr(locale, 'openSession')}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={() => jumpForTask(task.id, primaryConv.conversationId, { split: 'right' })}
                  aria-label={tr(locale, 'splitRight')}
                  title={`${tr(locale, 'splitRight')} · ${locale === 'zh' ? '右侧分屏对照查看此对话' : 'Compare conversation side-by-side'}`}
                >
                  <Columns2 size={11} />
                  <span>{tr(locale, 'splitRight')}</span>
                </button>
              </div>
              <span className="card-age">{ageText}</span>
            </div>
          )}
        </div>
      </div>
    )
  }

  const handleTodoDragEnd = (event: DragEndEvent) => {
    if (!onReorderTodo) return
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIdx = todayTodos.findIndex((t) => t.id === String(active.id))
    const newIdx = todayTodos.findIndex((t) => t.id === String(over.id))
    if (oldIdx < 0 || newIdx < 0) return
    const next = [...todayTodos]
    const [moved] = next.splice(oldIdx, 1)
    next.splice(newIdx, 0, moved)
    onReorderTodo(next.map((t) => t.id))
  }

  return (
    <div
      ref={containerRef}
      className="focus-container"
      data-focus-timeline={showTimeline ? 'visible' : 'hidden'}
      data-testid="focus-view"
    >
      {/* Zone 1: Needs Attention Spotlight */}
      {needsYou.length > 0 && (
        <section className="focus-group focus-zone is-spotlight">
          <button
            type="button"
            className="focus-group-toggle is-zone-title"
            onClick={() => setOpenNeedsYou((v) => !v)}
          >
            {openNeedsYou ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>{tr(locale, 'pendingHandle')}</span>
            <span className="kanban-count-pill is-warn tabular-nums">{needsYou.length}</span>
          </button>
          {openNeedsYou && (
            <div className="focus-timeline-list">
              {needsYou.map((t) => renderTimelineRow(t, true))}
            </div>
          )}
        </section>
      )}

      {/* Zone 2: Active / Paused Execution */}
      {inProgress.length > 0 && (
        <section className="focus-group focus-zone is-exec">
          <button
            type="button"
            className="focus-group-toggle is-zone-title"
            onClick={() => setOpenActive((v) => !v)}
          >
            {openActive ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>{tr(locale, 'activeAndHold')}</span>
            <span className="kanban-count-pill is-active tabular-nums">{inProgress.length}</span>
          </button>
          {openActive && (
            <div className="focus-timeline-list">
              {inProgress.map((t) => renderTimelineRow(t, true))}
            </div>
          )}
        </section>
      )}

      {/* Zone 3: Today's Focus (48h DDL / Urgent / Pinned / Today Schedule) */}
      <section className="focus-group focus-zone is-schedule">
        <button
          type="button"
          className="focus-group-toggle is-zone-title"
          onClick={() => setOpenTodo((v) => !v)}
        >
          {openTodo ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span>{tr(locale, 'todayFocus')}</span>
          <span className="kanban-count-pill tabular-nums">{todayTodos.length}</span>
        </button>
        {openTodo && (
          todayTodos.length === 0 ? (
            <div className="empty-hint">{tr(locale, 'emptyNone')}</div>
          ) : (
            <DndContext sensors={todoSensors} collisionDetection={closestCenter} onDragEnd={handleTodoDragEnd}>
              <SortableContext items={todayTodos.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                {showTimeline ? (
                  <div className="focus-timeline-list is-today-paper" data-testid="focus-today-list">
                    {todayTodos.map((t) => (
                      <SortableFocusTodoRow
                        key={t.id}
                        id={t.id}
                        disabled={!onReorderTodo || todayTodos.length < 2}
                      >
                        {(dragHandle) => renderTimelineRow(t, false, dragHandle)}
                      </SortableFocusTodoRow>
                    ))}
                  </div>
                ) : (
                  <div className="focus-recessed-bay" data-testid="focus-today-bay">
                    <div className="focus-timeline-list">
                      {todayTodos.map((t) => (
                        <SortableFocusTodoRow
                          key={t.id}
                          id={t.id}
                          disabled={!onReorderTodo || todayTodos.length < 2}
                        >
                          {(dragHandle) => renderTimelineRow(t, false, dragHandle)}
                        </SortableFocusTodoRow>
                      ))}
                    </div>
                  </div>
                )}
              </SortableContext>
            </DndContext>
          )
        )}
      </section>

      {/* Zone 4: Completed Today (Default Collapsed) */}
      {todayClosed.length > 0 && (
        <section className="focus-group focus-zone is-closed">
          <button
            type="button"
            className="focus-group-toggle is-zone-title"
            onClick={() => setOpenClosed((v) => !v)}
          >
            {openClosed ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>{tr(locale, 'completedToday')}</span>
            <span className="kanban-count-pill tabular-nums">{todayClosed.length}</span>
          </button>
          {openClosed && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {todayClosed.map((task) => {
                const wsBadge = formatWorkspaceBadge(task, tr(locale, 'unboundBadge'))
                return (
                  <div
                    key={task.id}
                    className="focus-row-plain"
                    style={{ paddingLeft: 18 }}
                    onClick={() => onOpenTask(task.id)}
                    data-testid={`task-card-${task.id}`}
                  >
                    <div className="focus-row-main">
                      <div className="focus-row-content">
                        <button
                          type="button"
                          className="status-icon-btn"
                          aria-label={tr(locale, 'restore')}
                          onClick={(e) => {
                            e.stopPropagation()
                            onToggleManualComplete(task)
                          }}
                          style={{ marginTop: 2 }}
                        >
                          <StatusGlyph phase="closed" size={15} />
                        </button>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="focus-row-title-line">
                            <span className="focus-row-title">{task.title}</span>
                            {showWorkspaceTag && !wsBadge.isUnbound && (
                              <span className="ws-micro-tag">{wsBadge.label}</span>
                            )}
                          </div>
                          {task.subgoalRollup.total > 0 && (
                            <div className="focus-row-subtitle">
                              {task.subgoalRollup.done}/{task.subgoalRollup.total}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="focus-row-aside">
                        <button
                          type="button"
                          className="focus-ignore-btn"
                          onClick={(e) => {
                            e.stopPropagation()
                            onToggleIgnore(task.id, true)
                          }}
                        >
                          {tr(locale, 'ignoreTask')}
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}

      {/* Bottom Quiet Pool Drawer (Later / Backlog / Undated / Snoozed) */}
      {quietPool.length > 0 && (
        <div className="quiet-pool-box" data-testid="quiet-pool-box">
          <button
            type="button"
            className="ignored-box-head"
            onClick={() => setOpenQuietPool((v) => !v)}
          >
            <span className="row-wrap">
              {effectivePoolOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span>
                {tr(locale, 'quietPoolTitle')} <span className="tabular-nums">{quietPool.length}</span>{' '}
                {tr(locale, 'ignoredUnit')}
              </span>
            </span>
          </button>
          {effectivePoolOpen && (
            <div className="quiet-pool-body">
              {primaryEmpty && (
                <div className="quiet-pool-empty-hint">{tr(locale, 'quietPoolEmptyHint')}</div>
              )}
              {quietPool.map((task) => {
                const snoozed = isTaskSnoozed(task, now)
                const wsBadge = formatWorkspaceBadge(task, '')
                const tick = task.dueAt !== undefined ? formatTimelineTick(task.dueAt, now, locale) : null
                const createdStamp = formatCreatedStamp(task.createdAt, now, locale)
                return (
                  <div
                    key={task.id}
                    className="quiet-pool-row"
                    onClick={() => onOpenTask(task.id)}
                    data-testid={`quiet-pool-row-${task.id}`}
                  >
                    <div className="quiet-pool-row-main">
                      <StatusGlyph phase={task.phase} subPhase={task.subPhase} size={13} />
                      <span className="quiet-pool-row-title" title={task.title}>
                        {task.title}
                      </span>
                      {task.phase === 'todo' && task.subPhase === 'idea' && <span className="badge">💡</span>}
                      {task.phase === 'todo' && task.subPhase === 'draft' && (
                        <span className="badge badge-warn quiet-pool-draft-pill">{tr(locale, 'draftBadge')}</span>
                      )}
                    </div>
                    <div className="quiet-pool-meta">
                      {wsBadge.label && (
                        <span className="quiet-pool-ws" title={task.workspacePath || wsBadge.label}>
                          {wsBadge.label}
                        </span>
                      )}
                      {snoozed && task.userMarks?.snoozedUntil ? (
                        <span className="quiet-pool-time is-snoozed tabular-nums">
                          {formatSnoozeUntilTag(task.userMarks.snoozedUntil, locale)}
                        </span>
                      ) : tick ? (
                        <span
                          className={`quiet-pool-time tabular-nums${tick.tone === 'overdue' ? ' is-overdue' : ''}`}
                        >
                          {tick.primary}
                          {tick.secondary ? ` ${tick.secondary}` : ''}
                        </span>
                      ) : (
                        <span
                          className="quiet-pool-time tabular-nums"
                          title={createdStamp.full}
                          data-testid={`created-stamp-${task.id}`}
                        >
                          {createdStamp.label}
                        </span>
                      )}
                    </div>
                    <div className="quiet-pool-actions" onClick={(e) => e.stopPropagation()}>
                      {task.phase === 'todo' && task.subPhase === 'draft' && onApproveDraft && (
                        <button
                          type="button"
                          className="quiet-pool-action-btn is-approve"
                          data-testid={`quiet-approve-draft-${task.id}`}
                          title={`${tr(locale, 'approveDraft')} (A)`}
                          onClick={() => onApproveDraft(task)}
                        >
                          <Check size={11} />
                          <span>{locale === 'zh' ? '通过' : 'Approve'}</span>
                        </button>
                      )}
                      {snoozed ? (
                        <button
                          type="button"
                          className="quiet-pool-action-btn is-primary-slot"
                          onClick={() => onSnoozeTask(task.id, null)}
                        >
                          {tr(locale, 'unsnooze')}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="quiet-pool-action-btn is-primary-slot"
                          title={tr(locale, 'pinToFocus')}
                          onClick={() => onTogglePin(task.id, true)}
                        >
                          <Star size={11} />
                          <span>{locale === 'zh' ? '置顶' : 'Pin'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Ignored Box (Bottom Disclosure) */}
      {ignored.length > 0 && (
        <div className="ignored-box" data-testid="ignored-box">
          <button
            type="button"
            className="ignored-box-head"
            onClick={() => setOpenIgnored((v) => !v)}
          >
            <span>
              {tr(locale, 'ignoredSection')} {ignored.length} {tr(locale, 'ignoredUnit')}
            </span>
            {openIgnored ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
          {openIgnored &&
            ignored.map((task) => (
              <div key={task.id} className="ignored-row">
                <span
                  style={{
                    cursor: 'pointer',
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  onClick={() => onOpenTask(task.id)}
                >
                  {task.title}
                </span>
                <div className="row-wrap">
                  <span style={{ fontSize: 11 }}>
                    {formatRelativeAge(task.updatedAt || task.createdAt, now, locale)}
                  </span>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={() => onToggleIgnore(task.id, false)}
                  >
                    {tr(locale, 'recover')}
                  </button>
                </div>
              </div>
            ))}
        </div>
      )}
    </div>
  )
}
