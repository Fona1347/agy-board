import type { CSSProperties, PointerEventHandler, ReactNode } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  Bot, Check, CheckCircle2, Columns2, ExternalLink, FileText, Flag, GitBranch,
  GripVertical, LockKeyhole, ShieldAlert, Timer,
} from 'lucide-react'
import { CardTools, SelectionBox, TodayButton, useCardRows, useOrganizer, usePicking } from './CardOrganizer.tsx'
import { ease, reducedMotion, useLanding } from './CollectionMotion.tsx'
import { taskFacts, type TaskSection, type TaskSurface } from './task-facts.ts'
import { taskLocked } from '../organization.ts'
import { requiresPermissionConfirmation } from '../../core/handover.ts'
import {
  formatObjectiveReceipt,
  isSystemReviewBoilerplate,
  latestReviewState,
  resolveReviewReceipt,
} from '../../core/review-receipt.ts'
import { nextExecutableStep, researchNeedsCheck } from '../../core/subgoals.ts'
import { modelLabel, pendingQuestionLabel, reviewModelLabel } from '../runner-display.ts'
import { hasOpenExecution, type TaskPermission, type TaskRecord } from '../../core/types.ts'
import { hasPendingPersonalWork, isPersonalRound, needsRangeRelease } from '../cta.ts'
import { formatPriorityLabel, tr, type Locale } from '../i18n.ts'
import { firstLinePreview, formatWorkspaceBadge, latestPrimaryConversation } from '../utils.ts'
import { isRecurringActiveSchedule, ScheduleMicroBadge } from './ScheduleComposer.tsx'
import { formatElapsedTimer } from '../viewFilters.ts'
import { StatusGlyph } from './StatusGlyph.tsx'

export function resolveTaskTintClass(task: TaskRecord, needsPerm: boolean): string {
  if (task.phase === 'needs_you') {
    if (needsPerm || task.subPhase === 'needs_input' || task.subPhase === 'reminder_due') return 'tint-warn'
    if (task.subPhase === 'blocked') return 'tint-danger'
    if (task.subPhase === 'human_turn') return 'tint-human'
    return 'tint-ok'
  }
  if (task.phase === 'active') return 'tint-active'
  if (task.phase === 'on_hold') return 'tint-danger'
  return ''
}

export function resolveNeedsYouBadgeClass(task: TaskRecord, needsPerm: boolean): string {
  if (needsPerm || task.subPhase === 'needs_input' || task.subPhase === 'reminder_due') return 'badge-warn'
  if (task.subPhase === 'blocked') return 'badge-danger'
  if (task.subPhase === 'human_turn') return 'badge-human'
  return 'badge-ok'
}

export interface TaskCardProps {
  task: TaskRecord
  locale: Locale
  sessionDefaultPermission: TaskPermission
  now: number
  compact?: boolean
  minimalKanban?: boolean
  selected?: boolean
  showWorkspaceTag?: boolean
  isCurrentConversation?: boolean
  onOpen: (taskId: string) => void
  onFilterWorkspace?: (workspaceKey: string) => void
  onToggleManualComplete?: (task: TaskRecord) => void
  onJump?: (conversationId: string, options?: { split?: 'right' }) => void
  onJumpTask?: (taskId: string, conversationId: string, options?: { split?: 'right' }) => void
  onConfirmPermission?: (taskId: string) => void
  onApproveAndClose?: (taskId: string) => void
  onApproveDraft?: (task: TaskRecord) => void
  onAcceptScheduleCycle?: (taskId: string) => void
  surface?: TaskSurface
  section?: TaskSection
  handle?: ReactNode
  dragTitle?: PointerEventHandler<HTMLSpanElement>
  timeEdge?: 'before' | 'after'
  utilities?: ReactNode
  onTogglePin?: (id: string, pin: boolean) => void
  ledger?: string
  groupedByStatus?: boolean
  suppressSchedule?: boolean
}

export function TaskCard({
  task, locale, sessionDefaultPermission, now, compact = false, selected = false, showWorkspaceTag = true,
  isCurrentConversation = false, onOpen, onFilterWorkspace, onToggleManualComplete, onJump, onJumpTask,
  onConfirmPermission, onApproveAndClose, onApproveDraft, onAcceptScheduleCycle, onTogglePin,
  surface = 'lane', section, handle, dragTitle, timeEdge, utilities, ledger, groupedByStatus, suppressSchedule,
}: TaskCardProps) {
  const row = useCardRows()
  const organizer = useOrganizer()
  const picking = !!organizer?.selection
  const checked = !!organizer?.selection?.has(task.id)
  const zh = locale === 'zh'
  const focus = surface === 'focus'
  const list = surface === 'list'
  const pool = focus && (section === 'queue' || section === 'dated' || section === 'later')
  const archived = task.archivedAt !== undefined
  const done = task.phase === 'closed'
  const later = task.userMarks?.laterAt !== undefined
  const inbox = task.phase === 'needs_you'
  const locked = taskLocked(task)
  const needsPerm = requiresPermissionConfirmation(task, sessionDefaultPermission)
  const openExecution = hasOpenExecution(task)
  const primaryConv = latestPrimaryConversation(task)
  const rollup = task.subgoalRollup
  const wsBadge = formatWorkspaceBadge(task, tr(locale, 'unboundBadge'))
  const staleInputs = researchNeedsCheck(task)
  const canToggle = onToggleManualComplete && !archived && !later && !locked &&
    !hasPendingPersonalWork(task) && (!staleInputs || done) && !needsPerm && !inbox && task.phase !== 'active'
  const label = done ? (zh ? '重新打开' : 'Reopen') : isPersonalRound(task)
    ? tr(locale, 'completeRound') : zh ? '标记完成' : 'Mark complete'
  const facts = taskFacts(task, surface, section, now, locale, needsPerm)
  const StatusIcon = facts.icon
  const showStatus = facts.label && (!groupedByStatus || facts.overdue || inbox)
  const titleClass = focus ? 'focus-row-title' : list ? 'list-row-title' : 'card-title'
  const title = task.title
  const high = !done && !archived && (task.priority === 'high' || task.priority === 'urgent')
  const showProject = showWorkspaceTag && !wsBadge.isUnbound
  const onTimeline = section === 'today' || section === 'attention'
  const projectInRail = !facts.time && !showStatus && showProject && !onTimeline
  const on = picking ? checked : selected
  const tintClass = resolveTaskTintClass(task, needsPerm)
  const receipt = resolveReviewReceipt(task)
  const review = latestReviewState(task)
  const model = reviewModelLabel(review, locale === 'zh') || modelLabel(task.executions.at(-1), locale === 'zh')
  const fileCount = receipt ? receipt.fileRefCount : task.refs.filter((r) => r.kind === 'file').length
  const activeSubgoal = nextExecutableStep(task)
  const sandboxLabel = task.worktreeBranch || activeSubgoal?.sandboxDir || ''
  const safeBlocked =
    pendingQuestionLabel(task, locale === 'zh') || (task.blockedReason && !isSystemReviewBoilerplate(task.blockedReason) ? task.blockedReason : '')
  const safeNext =
    task.nextAction && !isSystemReviewBoilerplate(task.nextAction) ? task.nextAction : ''
  const safeDesc = firstLinePreview(task.description)
  const preferOpenSession = Boolean(receipt?.hasCodeChanges && primaryConv)
  const canJump = Boolean(onJumpTask || onJump)
  const triggerJump = (conversationId: string, opts?: { split?: 'right' }) => {
    if (onJumpTask) {
      onJumpTask(task.id, conversationId, opts)
    } else if (onJump) {
      if (opts) onJump(conversationId, opts)
      else onJump(conversationId)
    }
  }
  const receiptLineText = receipt
    ? receipt.source === 'objective' ? (safeBlocked || safeNext ||
      (!receipt.subgoalTotal && !receipt.fileRefCount && !receipt.hasWorktree && !task.executions.length && safeDesc) ||
      formatObjectiveReceipt(receipt, locale)) : receipt.summary
    : safeBlocked || safeNext || safeDesc
  const showSummary = !list && !compact && !pool && (inbox || receipt || safeBlocked || task.phase === 'on_hold')
  const telemetry = receipt && (receipt.source !== 'objective' || safeBlocked || safeNext) ? [
    receipt.subgoalTotal ? receipt.subgoalDone + '/' + receipt.subgoalTotal : '',
    receipt.fileRefCount ? receipt.fileRefCount + ' ' + tr(locale, 'fileChangesCount') : '',
    receipt.hasWorktree ? 'WT' : '',
  ].filter(Boolean).join(' · ') : ''
  const isActivePhase = task.phase === 'active'
  const activeExec = isActivePhase ? [...task.executions].reverse().find((e) => e.endedAt === undefined) : undefined
  const elapsedText =
    isActivePhase && !compact
      ? formatElapsedTimer(activeExec?.startedAt ?? task.updatedAt ?? task.createdAt, now)
      : null
  const nextOpenSubgoal =
    isActivePhase && !compact
      ? nextExecutableStep(task)
      : undefined
  const showDraft = !!onApproveDraft && !later && !compact && !archived && task.phase === 'todo' && task.subPhase === 'draft'
  const nextRun = task.schedule?.nextRunAt ?? task.schedule?.at
  const onRail = task.schedule?.enabled && nextRun !== undefined && nextRun === facts.instant &&
    !task.schedule.skippedReason && !task.schedule.missedSlotAt && !task.schedule.endedReason && task.schedule.mode !== 'after_completion'
  const showSchedule = !suppressSchedule && !done && !archived && !onRail &&
    (task.schedule || task.reminderAt !== undefined && task.reminderAt !== facts.instant)
  const extra = !list && !compact && !archived && !later
  const titleHint = [title, safeDesc, dragTitle && !picking && (zh ? '拖动标题排序' : 'Drag title to reorder')].filter(Boolean).join('\n')
  const tone = 'is-' + facts.tone
  const project = showProject && (!onFilterWorkspace ? <span className="task-project" title={task.workspacePath || wsBadge.label}>{wsBadge.label}</span> :
    <button type="button" className="task-project" title={task.workspacePath || wsBadge.label}
      onClick={() => onFilterWorkspace(wsBadge.filterKey)}>{wsBadge.label}</button>
  )
  return (
    <article {...row(task)}
      className={['collection-task', tintClass, selected && !picking && 'is-selected', isCurrentConversation && 'is-current-session'].filter(Boolean).join(' ')}
      data-testid={pool ? 'quiet-pool-row-' + task.id : 'task-card-' + task.id}
      data-surface={surface} data-section={section} data-tone={facts.tone}
      data-now={timeEdge} data-timed={facts.instant !== undefined || undefined} data-done={done || undefined} data-on={on || undefined} data-locked={locked || undefined}
      data-menu={organizer?.openId === task.id || undefined} data-drag-title={!!dragTitle && !picking || undefined}
      aria-current={selected && !picking || undefined}
      tabIndex={0}
      onClick={event => {
        if ((event.target as Element).closest('button,input,select,a,[role="menu"]')) return
        event.currentTarget.focus({ preventScroll: true })
        onOpen(task.id)
      }}
      onKeyDown={event => {
        if (event.target !== event.currentTarget || event.defaultPrevented || event.nativeEvent.isComposing) return
        if (event.key === ' ' || event.key === 'Enter') {
          event.preventDefault()
          if (organizer && (picking || event.key === ' ')) organizer.toggle(task)
          else onOpen(task.id)
        }
      }}>
      {onTimeline && <span className="task-route" aria-hidden="true"><i /></span>}
      {timeEdge && <span className="time-edge" aria-hidden="true" />}
      <div className="task-heading">
        <span className={titleClass} title={titleHint}
          onPointerDown={event => { if (!picking && event.pointerType !== 'touch') dragTitle?.(event) }}>{title}</span>
      </div>
      <div className="task-info">
        <div className="task-mark">
          {(!picking && canToggle) ? (
            <button className="task-check" type="button" aria-label={label} title={label}
              onClick={() => onToggleManualComplete(task)}>
              {done && <Check size={12} strokeWidth={3} />}
            </button>
          ) : !picking ? <StatusGlyph phase={task.phase} subPhase={task.subPhase} size={15} /> : null}
          {picking && locked ? <LockKeyhole size={14} aria-label={zh ? '执行中，暂不可整理' : 'Locked while running'} />
            : <SelectionBox task={task} list={list} />}
        </div>
        <div className="task-facts"
          data-testid={focus && !pool ? 'ddl-tick-' + task.id : undefined}>
          {showStatus && <span className={'task-state ' + tone} data-testid={list ? 'list-status-pill-' + task.id : undefined}>
            {StatusIcon && <StatusIcon size={12} />}{facts.label}
          </span>}
          {facts.time && <span className="task-time" title={facts.instant === undefined ? undefined : new Date(facts.instant).toLocaleString(locale)}>
            {onRail && task.schedule?.mode === 'cron' && '↻ '}{facts.time}
          </span>}
          {!facts.time && !showStatus && onTimeline && <span className="task-untimed">{zh ? '未定时' : 'Untimed'}</span>}
          {projectInRail && project}
        </div>
        <div className="task-caption">
          {facts.deadline && <span className="task-deadline">{facts.deadline}</span>}
          {!projectInRail && project}
          {high && <span className={'task-importance' + (task.priority === 'urgent' ? ' is-danger' : '')} title={tr(locale, 'priority') + ' · ' + formatPriorityLabel(task.priority, locale)}>
            <Flag size={11} />{formatPriorityLabel(task.priority, locale)}
          </span>}
          {staleInputs && <span className="input-warning-pill">{zh ? '输入已变化' : 'Inputs changed'}</span>}
          {isCurrentConversation && <span className="current-session-pill" data-testid={'current-session-pill-' + task.id}>{tr(locale, 'currentSessionBadge')}</span>}
          {showSchedule &&
            <ScheduleMicroBadge task={task} locale={locale} now={now} />}
          {isActivePhase && elapsedText && !list && <span className="task-elapsed" data-testid={'elapsed-' + task.id}><Timer size={11} />{elapsedText}</span>}
          {!list && !compact && !pool && !!rollup.total && !receipt && !nextOpenSubgoal && <span className="task-progress">{rollup.done}/{rollup.total}</span>}
          {list && ledger && <span className="list-row-meta">
            <span className="subtitle-ellipsis" title={ledger}>{ledger}</span>
          </span>}
          {surface === 'lane' && !compact && fileCount > 0 && <span data-testid={'card-file-count-' + task.id}><FileText size={11} />{fileCount} {zh ? '产出' : tr(locale, 'fileChangesCount')}</span>}
        </div>
        {handle}
        <div className="task-tools"><CardTools task={task} /></div>
      </div>
      <div className="task-quick" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} inert={picking}>
        {showDraft && (
          <button type="button" className="quiet-pool-action-btn is-approve" aria-label={tr(locale, 'approveDraft')}
            title={tr(locale, 'approveDraft')} data-testid={(pool ? 'quiet-approve-draft-' : 'card-approve-draft-') + task.id}
            onClick={() => onApproveDraft(task)}>
            <Check size={12} />{zh ? '通过' : 'Approve'}
          </button>
        )}
        {pool && !archived && !later && !compact && <TodayButton task={task} now={now} locale={locale} onToggle={onTogglePin} text={pool} />}
        {utilities}
      </div>
      <div className="task-context">
        {!list && <>
          {model && (isActivePhase || inbox) && <div className="task-model" title={model}>{model}</div>}
          {!compact && !pool && receiptLineText && (
            <div className={`task-summary${focus ? ' focus-row-subtitle' : ''}${showSummary ? '' : ' is-secondary'}`}
              title={receiptLineText}
              data-testid={(receipt || inbox ? focus ? 'focus-receipt-' : 'card-receipt-' : 'card-subtext-') + task.id}>
              {receipt?.source === 'ai' && <span className="receipt-tag"><Bot size={11} />{tr(locale, 'aiReceiptTag')}</span>}
              <span className={'subtitle-ellipsis' + (receipt?.source === 'error' ? ' receipt-err-text' : '')}>{receiptLineText}</span>
              {focus && telemetry && <span className="task-telemetry">{telemetry}</span>}
            </div>
          )}
          {nextOpenSubgoal && <div className="task-next" title={nextOpenSubgoal.title}>
            ↳ {rollup.done}/{rollup.total}: {nextOpenSubgoal.title}
          </div>}
          {sandboxLabel && (isActivePhase || !compact) && <div className="task-branch" title={task.worktreePath || sandboxLabel}>
            <GitBranch size={10} />{sandboxLabel}
          </div>}
        </>}
      </div>
      {extra && (inbox || (isActivePhase && primaryConv && canJump)) && (
        <div className="task-actions" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} inert={picking}>
          {inbox && needsPerm && onConfirmPermission && (
            <button
              type="button"
              className="btn btn-xs btn-primary"
              onClick={() => onConfirmPermission(task.id)}
            >
              <ShieldAlert size={11} />
              <span>{tr(locale, 'confirmPermission')}</span>
            </button>
          )}

          {primaryConv && canJump && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexWrap: 'nowrap' }}>
              <button
                type="button"
                className={`btn btn-xs${preferOpenSession ? ' btn-primary' : ''}`}
                onClick={() => triggerJump(primaryConv.conversationId)}
                title={primaryConv.title || primaryConv.conversationId}
              >
                <ExternalLink size={11} />
                <span>{tr(locale, 'openSession')}</span>
              </button>
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                onClick={() => triggerJump(primaryConv.conversationId, { split: 'right' })}
                aria-label={tr(locale, 'splitRight')}
                title={`${tr(locale, 'splitRight')} · ${locale === 'zh' ? '右侧分屏对照查看此对话' : 'Compare conversation side-by-side'}`}
              >
                <Columns2 size={11} />
              </button>
            </span>
          )}

          {inbox && !staleInputs && !hasPendingPersonalWork(task) && !needsRangeRelease(task) && !needsPerm && !openExecution && !review?.needsInspection && rollup.requiredRemaining === 0 && (
            isRecurringActiveSchedule(task) && (onAcceptScheduleCycle || onApproveAndClose) ? (
              <button
                type="button"
                className="btn btn-xs btn-ok"
                onClick={() => (onAcceptScheduleCycle ?? onApproveAndClose)!(task.id)}
              >
                <CheckCircle2 size={11} />
                <span>{tr(locale, isPersonalRound(task) ? 'completeRound' : 'acceptRound')}</span>
              </button>
            ) : task.subPhase === 'review' && onApproveAndClose ? (
              <button
                type="button"
                className="btn btn-xs btn-ok"
                onClick={() => onApproveAndClose(task.id)}
              >
                <CheckCircle2 size={11} />
                <span>{tr(locale, 'approveAndClose')}</span>
              </button>
            ) : null
          )}
        </div>
      )}
    </article>
  )
}

/** Keep the row's real height in the sortable list, even when the text wraps.
 * Do not let handles, selection boxes or action buttons start a second drag. */
export function SortableTaskCard(props: TaskCardProps & { disabled?: boolean }) {
  const picking = usePicking()
  const focus = props.surface === 'focus'
  const disabled = !!props.disabled || picking || taskLocked(props.task)
  const drag = useSortable({
    id: props.task.id, disabled: { draggable: disabled, droppable: picking }, data: { task: props.task, phase: props.task.phase },
    transition: { duration: reducedMotion() ? 0 : 158, easing: ease },
    animateLayoutChanges: () => false,
  })
  useLanding(drag)
  const style: CSSProperties = {
    transform: CSS.Translate.toString(drag.transform),
    transition: drag.isSorting ? drag.transition : undefined,
  }
  const handle = !disabled && (
    <button type="button" ref={drag.setActivatorNodeRef}
      className={'task-grip' + (focus ? ' focus-drag-handle' : '')}
      {...drag.attributes} {...drag.listeners}
      aria-label={focus ? tr(props.locale, 'reorderFocus') : props.locale === 'zh' ? '拖动卡片' : 'Drag task'}
      title={props.locale === 'zh' ? '拖动排序，或按空格后用方向键移动' : 'Drag or use Space and arrow keys'}
      onClick={e => e.stopPropagation()}>
      <GripVertical size={13} />
    </button>
  )
  return (
    <div ref={drag.setNodeRef} style={style}
      className={`task-sortable${focus ? ' focus-sortable' : ''}${drag.isDragging ? ' is-dragging' : ''}`}
      onPointerDown={disabled || focus ? undefined : e => {
        if (!(e.target as Element).closest('button,input,select,a,[role="menu"]') && e.pointerType !== 'touch') {
          drag.listeners?.onPointerDown?.(e)
        }
      }}>
      <TaskCard {...props} handle={handle} dragTitle={disabled ? undefined : e => {
        e.stopPropagation()
        drag.listeners?.onPointerDown?.(e)
      }} />
    </div>
  )
}
