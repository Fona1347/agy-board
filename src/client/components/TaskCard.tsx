import type { CSSProperties } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronUp,
  ChevronsUp,
  Clock,
  Columns2,
  ExternalLink,
  FileText,
  GitBranch,
  ShieldAlert,
  Timer,
} from 'lucide-react'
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
import { formatPhaseSubPhaseLabel, tr, type Locale } from '../i18n.ts'
import {
  firstLinePreview,
  formatCreatedStamp,
  formatRelativeAge,
  formatShortDue,
  formatWorkspaceBadge,
  latestPrimaryConversation,
} from '../utils.ts'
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

function formatReminderClock(epoch: number): string {
  const d = new Date(epoch)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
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
  interactiveWrapper?: boolean
  isCurrentConversation?: boolean
  onOpen: (taskId: string) => void
  onFilterWorkspace: (workspaceKey: string) => void
  onToggleManualComplete?: (task: TaskRecord) => void
  onJump?: (conversationId: string, options?: { split?: 'right' }) => void
  onJumpTask?: (taskId: string, conversationId: string, options?: { split?: 'right' }) => void
  onConfirmPermission?: (taskId: string) => void
  onApproveAndClose?: (taskId: string) => void
  onApproveDraft?: (task: TaskRecord) => void
  onAcceptScheduleCycle?: (taskId: string) => void
}

export function TaskCard({
  task,
  locale,
  sessionDefaultPermission,
  now,
  compact = false,
  minimalKanban: _minimalKanban = false,
  selected = false,
  showWorkspaceTag = true,
  interactiveWrapper = true,
  isCurrentConversation = false,
  onOpen,
  onFilterWorkspace,
  onToggleManualComplete,
  onJump,
  onJumpTask,
  onConfirmPermission,
  onApproveAndClose,
  onApproveDraft,
  onAcceptScheduleCycle,
}: TaskCardProps) {
  const taskKind = task.taskKind ?? 'agent'
  const needsPerm = requiresPermissionConfirmation(task, sessionDefaultPermission)
  const openExecution = hasOpenExecution(task)
  const primaryConv = latestPrimaryConversation(task)
  const rollup = task.subgoalRollup
  const wsBadge = formatWorkspaceBadge(task, tr(locale, 'unboundBadge'))
  const isIgnored = Boolean(task.userMarks?.ignoredAt)
  const dueInfo =
    task.dueAt !== undefined && task.phase !== 'closed' ? formatShortDue(task.dueAt, now, locale) : null
  const ageText = formatRelativeAge(task.updatedAt || task.createdAt, now, locale)

  const staleInputs = researchNeedsCheck(task)
  const canManualToggle = Boolean(
    !hasPendingPersonalWork(task) && (!staleInputs || task.phase === 'closed') && onToggleManualComplete && !needsPerm && !openExecution && task.phase !== 'active',
  )

  const handleToggleCircle = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (canManualToggle && onToggleManualComplete) {
      onToggleManualComplete(task)
    }
  }

  const interactiveProps = interactiveWrapper
    ? {
        tabIndex: 0,
        'aria-label': task.title,
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
            onOpen(task.id)
          }
        },
      }
    : {}

  const tintClass = resolveTaskTintClass(task, needsPerm)
  const receipt = resolveReviewReceipt(task)
  const review = latestReviewState(task)
  const model = reviewModelLabel(review, locale === 'zh') || modelLabel(task.executions.at(-1), locale === 'zh')
  const fileCount = receipt ? receipt.fileRefCount : task.refs.filter((r) => r.kind === 'file').length
  const activeSubgoal = nextExecutableStep(task)
  const sandboxLabel = task.worktreeBranch || activeSubgoal?.sandboxDir || ''
  const reminderClock = task.reminderAt !== undefined && task.phase !== 'closed' ? formatReminderClock(task.reminderAt) : ''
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

  // Hóng InboxCard: ONLY needs_you cards expose compact action buttons
  if (task.phase === 'needs_you' && !compact) {
    const statusLabel = formatPhaseSubPhaseLabel(task.phase, task.subPhase, locale)
    const receiptLineText = receipt
      ? (receipt.source === 'objective'
          ? (safeBlocked || safeNext || formatObjectiveReceipt(receipt, locale))
          : receipt.summary)
      : (safeBlocked || safeNext || safeDesc)

    return (
      <div
        className={`task-card is-inbox${tintClass ? ` ${tintClass}` : ''}${isIgnored ? ' is-ignored' : ''}${isCurrentConversation ? ' is-current-session' : ''}${selected ? ' is-selected' : ''}`}
        onClick={() => onOpen(task.id)}
        {...interactiveProps}
        data-testid={`task-card-${task.id}`}
      >
        <div className="card-main-row">
          <div className="card-title-group">
            <span style={{ marginTop: 2 }}>
              <StatusGlyph phase={task.phase} subPhase={task.subPhase} size={15} />
            </span>
            <div className="card-title">{staleInputs && <span className="input-warning-pill">{locale === 'zh' ? '输入已变化' : 'Inputs changed'}</span>} {task.title}</div>
          </div>
          <div className="card-right-tags">
            {isCurrentConversation && (
              <span className="current-session-pill" data-testid={`current-session-pill-${task.id}`}>
                {tr(locale, 'currentSessionBadge')}
              </span>
            )}
            <span className={`badge ${resolveNeedsYouBadgeClass(task, needsPerm)}`}>{statusLabel}</span>
          </div>
        </div>

        {model && <div className="truncate text-warn" title={model}>{model}</div>}
        {(rollup.total > 0 || fileCount > 0 || sandboxLabel || task.timeSlot || reminderClock || dueInfo || task.schedule || (showWorkspaceTag && !wsBadge.isUnbound)) && (
          <div className="card-footer-left">
            {rollup.total > 0 && (
              <span className="mini-progress-wrap">
                <span className="mini-progress-track">
                  <span
                    className="mini-progress-fill"
                    style={{ width: `${Math.round((rollup.done / rollup.total) * 100)}%` }}
                  />
                </span>
                <span>
                  {rollup.done}/{rollup.total}
                </span>
              </span>
            )}
            {fileCount > 0 && (
              <span className="receipt-obj-chip tabular-nums" data-testid={`card-file-count-${task.id}`}>
                <FileText size={10} aria-hidden="true" />
                <span>{fileCount} {locale === 'zh' ? '产出' : tr(locale, 'fileChangesCount')}</span>
              </span>
            )}
            {sandboxLabel && (
              <span className="badge card-worktree-badge" title={task.worktreePath || sandboxLabel}>
                <GitBranch size={10} aria-hidden="true" />
                <span>{sandboxLabel}</span>
              </span>
            )}
            {task.timeSlot && (
              <span className="badge tabular-nums">
                <Clock size={10} aria-hidden="true" />
                <span>{task.timeSlot}</span>
              </span>
            )}
            {dueInfo && (
              <span className={dueInfo.isOverdue ? 'text-danger' : 'text-warn'} style={{ fontSize: 11 }}>
                {dueInfo.text}
              </span>
            )}
            <ScheduleMicroBadge task={task} locale={locale} now={now} />
            {showWorkspaceTag && !wsBadge.isUnbound && (
              <button
                type="button"
                className="ws-micro-tag"
                title={task.workspacePath || wsBadge.label}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  onFilterWorkspace(wsBadge.filterKey)
                }}
              >
                {wsBadge.label}
              </button>
            )}
          </div>
        )}

        {receiptLineText && (
          <div
            className={`card-subtext${receipt ? ' is-receipt' : ''}`}
            title={receiptLineText}
            data-testid={`card-receipt-${task.id}`}
          >
            {receipt?.source === 'ai' && (
              <>
                <Bot size={11} className="receipt-bot-icon" aria-hidden="true" />
                <span className="receipt-tag">{tr(locale, 'aiReceiptTag')}</span>
              </>
            )}
            <span className={`receipt-line-text${receipt?.source === 'error' ? ' receipt-err-text' : ''}`}>
              {receiptLineText}
            </span>
          </div>
        )}

        <div
          className="inbox-actions-row"
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="inbox-actions-btns">
            {needsPerm && onConfirmPermission && (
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

            {!staleInputs && !hasPendingPersonalWork(task) && !needsRangeRelease(task) && !needsPerm && !openExecution && !review?.needsInspection && rollup.requiredRemaining === 0 && (
              isRecurringActiveSchedule(task) && (onAcceptScheduleCycle || onApproveAndClose) ? (
                <button
                  type="button"
                  className="btn btn-xs btn-ok"
                  onClick={() => (onAcceptScheduleCycle ?? onApproveAndClose)!(task.id)}
                >
                  <CheckCircle2 size={11} />
                  <span>{tr(locale, isPersonalRound(task) ? 'completeRound' : 'acceptRound')}</span>
                </button>
              ) : onApproveAndClose ? (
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

          <span className="card-age">{ageText}</span>
        </div>
      </div>
    )
  }

  // Restrained Card: Zero action buttons on todo/on_hold/closed; active adds subtle telemetry & optional jump
  const pct = rollup.total > 0 ? Math.round((rollup.done / rollup.total) * 100) : 0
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

  return (
    <div
      className={`task-card${tintClass ? ` ${tintClass}` : ''}${isIgnored ? ' is-ignored' : ''}${isCurrentConversation ? ' is-current-session' : ''}${selected ? ' is-selected' : ''}`}
      onClick={() => onOpen(task.id)}
      {...interactiveProps}
      data-testid={`task-card-${task.id}`}
    >
      <div className="card-main-row">
        <div className="card-title-group">
          <button
            type="button"
            className="status-icon-btn"
            disabled={!canManualToggle}
            aria-label={task.phase === 'closed' ? tr(locale, 'restore') : tr(locale, isPersonalRound(task) ? 'completeRound' : 'approvePass')}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={handleToggleCircle}
            style={{ marginTop: 1 }}
          >
            <StatusGlyph phase={task.phase} subPhase={task.subPhase} size={15} />
          </button>
          <div className="card-title">{staleInputs && <span className="input-warning-pill">{locale === 'zh' ? '输入已变化' : 'Inputs changed'}</span>} {task.title}</div>
        </div>

        <div className="card-right-tags">
          {isCurrentConversation && (
            <span className="current-session-pill" data-testid={`current-session-pill-${task.id}`}>
              {tr(locale, 'currentSessionBadge')}
            </span>
          )}
          {elapsedText && (
            <span className="badge badge-active card-elapsed-pill tabular-nums" data-testid={`elapsed-${task.id}`}>
              <Timer size={10} aria-hidden="true" />
              <span>{elapsedText}</span>
            </span>
          )}
          {!elapsedText && task.phase === 'todo' && task.subPhase === 'idea' && (
            <span className="badge">{locale === 'zh' ? '💡 想法' : '💡 Idea'}</span>
          )}
          {!elapsedText && task.phase === 'todo' && task.subPhase === 'draft' && (
            <span className="badge badge-warn" title={tr(locale, 'draftBadge')}>
              {tr(locale, 'draftBadge')}
            </span>
          )}
          {!elapsedText && task.phase === 'on_hold' && <span className="badge badge-danger">{tr(locale, 'blockedPill')}</span>}
          {!elapsedText && task.priority === 'urgent' && (
            <span className="prio-chip is-urgent" title={locale === 'zh' ? '紧急' : 'Urgent'}>
              <ChevronsUp size={13} aria-hidden="true" />
            </span>
          )}
          {!elapsedText && task.priority === 'high' && (
            <span className="prio-chip" title={locale === 'zh' ? '高优先级' : 'High priority'}>
              <ChevronUp size={13} aria-hidden="true" />
            </span>
          )}
        </div>
      </div>

      {model && <div className="truncate text-warn" title={model}>{model}</div>}
      {!compact && receipt ? (
        (() => {
          const receiptDisplayText =
            receipt.summary || safeBlocked || safeNext || formatObjectiveReceipt(receipt, locale) || safeDesc
          return (
            <div
              className="card-subtext is-receipt"
              title={receiptDisplayText}
              data-testid={`card-receipt-${task.id}`}
            >
              {receipt.source === 'ai' && (
                <>
                  <Bot size={11} className="receipt-bot-icon" aria-hidden="true" />
                  <span className="receipt-tag">{tr(locale, 'aiReceiptTag')}</span>
                </>
              )}
              <span className={`receipt-line-text${receipt.source === 'error' ? ' receipt-err-text' : ''}`}>
                {receiptDisplayText}
              </span>
            </div>
          )
        })()
      ) : (
        !compact && (safeBlocked || safeNext || safeDesc) && (
          <div
            className="card-subtext"
            title={safeBlocked || safeNext || safeDesc}
            data-testid={`card-subtext-${task.id}`}
          >
            {safeBlocked || safeNext || safeDesc}
          </div>
        )
      )}

      {nextOpenSubgoal && (
        <div className="card-subtext card-next-subgoal" title={nextOpenSubgoal.title}>
          ↳ {rollup.done}/{rollup.total}: {nextOpenSubgoal.title}
        </div>
      )}

      <div className="card-footer-row">
        <div className="card-footer-left">
          {rollup.total > 0 && (
            <span className="mini-progress-wrap">
              <span className="mini-progress-track">
                <span className="mini-progress-fill" style={{ width: `${pct}%` }} />
              </span>
              <span>
                {rollup.done}/{rollup.total}
              </span>
            </span>
          )}
          {!compact && fileCount > 0 && (
            <span className="receipt-obj-chip tabular-nums" data-testid={`card-file-count-${task.id}`}>
              <FileText size={10} aria-hidden="true" />
              <span>{fileCount} {locale === 'zh' ? '产出' : tr(locale, 'fileChangesCount')}</span>
            </span>
          )}
          {sandboxLabel && (isActivePhase || !compact) && (
            <span className="badge card-worktree-badge" title={task.worktreePath || sandboxLabel}>
              <GitBranch size={10} aria-hidden="true" />
              <span>{sandboxLabel}</span>
            </span>
          )}
          {dueInfo ? (
            <span
              className={dueInfo.isOverdue ? 'text-danger' : dueInfo.isSoon ? 'text-warn' : 'text-muted'}
              style={{ fontSize: 11 }}
            >
              {dueInfo.text}
            </span>
          ) : reminderClock &&
            taskKind === 'human' &&
            !(!task.schedule && task.reminderAt !== undefined && (task.remindedAt === undefined || task.remindedAt < task.reminderAt)) ? (
            <span className="text-muted tabular-nums" style={{ fontSize: 11 }}>
              <Clock size={10} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3 }} />
              {reminderClock}
            </span>
          ) : (
            task.phase !== 'closed' && (() => {
              const createdStamp = formatCreatedStamp(task.createdAt, now, locale)
              return (
                <span
                  className={createdStamp.isStale ? 'text-warn' : 'text-muted'}
                  style={{ fontSize: 11 }}
                  title={createdStamp.full}
                  data-testid={`created-stamp-${task.id}`}
                >
                  {createdStamp.label}
                </span>
              )
            })()
          )}
          <ScheduleMicroBadge task={task} locale={locale} now={now} />
          {showWorkspaceTag && !wsBadge.isUnbound && (
            <button
              type="button"
              className="ws-micro-tag"
              title={task.workspacePath || wsBadge.label}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                onFilterWorkspace(wsBadge.filterKey)
              }}
            >
              {wsBadge.label}
            </button>
          )}
        </div>
        <div className="row-wrap" style={{ gap: 4, flexShrink: 0 }}>
          {task.phase === 'todo' && task.subPhase === 'draft' && !compact && onApproveDraft && (
            <button
              type="button"
              className="btn btn-xs btn-ok"
              data-testid={`card-approve-draft-${task.id}`}
              title={`${tr(locale, 'approveDraft')} (A)`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                onApproveDraft(task)
              }}
            >
              <Check size={10} />
              <span>{locale === 'zh' ? '通过' : 'Approve'}</span>
            </button>
          )}
          {isActivePhase && !compact && primaryConv && canJump && (
            <button
              type="button"
              className="btn btn-xs btn-ghost card-active-jump-btn"
              title={tr(locale, 'openSession')}
              aria-label={tr(locale, 'openSession')}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                triggerJump(primaryConv.conversationId)
              }}
            >
              ↗
            </button>
          )}
          <span className="card-age">{ageText}</span>
        </div>
      </div>
    </div>
  )
}

export function SortableTaskCard(props: TaskCardProps) {
  const dragDisabled = hasOpenExecution(props.task)
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.task.id,
    disabled: dragDisabled,
    data: { task: props.task, phase: props.task.phase },
  })
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  }
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={isDragging ? 'is-dragging' : undefined}
      {...attributes}
      role={undefined}
      aria-label={props.task.title}
      {...listeners}
    >
      <TaskCard {...props} interactiveWrapper={false} />
    </div>
  )
}
