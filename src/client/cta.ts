/**
 * Single Primary CTA resolver (`resolveTaskCta`) implementing the v0.1.1
 * "One Solid CTA per Screen" guardrail across `agent`, `human`, and `relay` tasks.
 */
import { requiresPermissionConfirmation } from '../core/handover.ts'
import { availableSteps, nextExecutableStep, researchNeedsCheck, selectedSteps } from '../core/subgoals.ts'
import { allBranchesAccepted } from '../core/research.ts'
import { latestReviewState, resolveReviewReceipt } from '../core/review-receipt.ts'
import {
  activeRoundKind, askingExecution, hasOpenExecution, isRecurringSchedule, personalSeries, type TaskPermission, type TaskRecord,
} from '../core/types.ts'

export function needsRangeRelease(task: Pick<TaskRecord, 'schedule' | 'runScope'>): boolean {
  return Boolean(task.runScope && task.schedule?.enabled && isRecurringSchedule(task.schedule))
}

type PersonalSchedule = Pick<TaskRecord, 'taskKind' | 'phase' | 'subPhase' | 'schedule'>

export function isPersonalRound(task: PersonalSchedule): boolean {
  return activeRoundKind(task) === 'personal'
}

export function hasPendingPersonalWork(task: PersonalSchedule & Pick<TaskRecord, 'subgoalRollup' | 'researchBranches'>): boolean {
  if (task.phase !== 'closed' && task.researchBranches && !allBranchesAccepted(task.researchBranches)) return true
  const series = personalSeries(task)
  return !!series && (series.enabled || series.endedReason === 'limit') && task.subgoalRollup.requiredRemaining > 0
}

export type TaskCtaAction =
  | 'completed'
  | 'plan_idea'
  | 'inspect_gate'
  | 'resume_steps'
  | 'inspect_scope'
  | 'inspect_inputs'
  | 'approve_draft'
  | 'move_ready'
  | 'confirm_permission'
  | 'complete_human'
  | 'accept_round'
  | 'complete_human_baton'
  | 'dispatch_next_baton'
  | 'verify_session'
  | 'approve_review'
  | 'open_session'
  | 'dispatch'

export type TaskCtaIcon = 'check' | 'play' | 'chat' | 'shield'

export interface TaskCtaDescriptor {
  action: TaskCtaAction
  labelZh: string
  labelEn: string
  kbd?: 'A' | 'D'
  icon: TaskCtaIcon
  disabled: boolean
  /** True when code changes exist and human hasn't inspected session or adversarial review yet. */
  earnedVerifyPending?: boolean
}

export interface ResolveTaskCtaOptions {
  sessionDefaultPermission?: TaskPermission
  sessionViewed?: boolean
  reviewerPassed?: boolean
}

/** Only a dispatchable step or a draft awaiting approval gets a dispatch dialog.
 * D on a session button is handled by that button, never by this confirmation path. */
export function canRequestDispatch(task: TaskRecord, sessionDefaultPermission: TaskPermission): boolean {
  if (task.archivedAt !== undefined || task.userMarks?.laterAt !== undefined || task.phase === 'closed' || task.phase === 'active' ||
      task.runScope?.finishedAt !== undefined || hasOpenExecution(task)) return false
  const { action } = resolveTaskCta(task, { sessionDefaultPermission })
  if (action === 'approve_draft') return true
  if (task.taskKind === 'human' || task.researchBranches || researchNeedsCheck(task)) return false
  if (action === 'confirm_permission' && task.subPhase !== 'permission_pending' && task.subPhase !== 'ready') return false
  if (action !== 'dispatch' && action !== 'dispatch_next_baton' && action !== 'confirm_permission') return false
  const next = nextExecutableStep(task)
  return next?.assignee !== 'human' && next?.gateMode !== 'manual'
}

export function exhaustedGate(task: Pick<TaskRecord, 'subgoals' | 'runScope' | 'runnerMode' | 'maxSubgoalAttempts'>) {
  return selectedSteps(task).find((step) => step.status !== 'done' && (step.attemptCount ?? 0) >= (task.maxSubgoalAttempts ?? 3))
}

export function resolveTaskCta(
  task: Pick<
    TaskRecord,
    | 'id'
    | 'title'
    | 'phase'
    | 'subPhase'
    | 'taskKind'
    | 'researchBranches'
    | 'runScope'
    | 'schedule'
    | 'runnerMode'
    | 'maxSubgoalAttempts'
    | 'permission'
    | 'handover'
    | 'permissionConfirmedAt'
    | 'worktreePath'
    | 'refs'
    | 'subgoals'
    | 'subgoalRollup'
    | 'planRevision'
    | 'plannerConversationId'
    | 'executions'
    | 'conversations'
    | 'blockedReason'
    | 'nextAction'
  >,
  options: ResolveTaskCtaOptions = {},
): TaskCtaDescriptor {
  const kind = task.taskKind ?? 'agent'

  if (researchNeedsCheck(task) && task.subPhase !== 'cancelled' && task.subPhase !== 'draft' &&
      task.subPhase !== 'permission_pending' && !task.subgoals.some((s) => s.status === 'verifying') &&
      (task.phase === 'closed' || !requiresPermissionConfirmation(task, options.sessionDefaultPermission ?? 'read-only'))) {
    return { action: 'inspect_inputs', labelZh: '查看数据变化', labelEn: 'Check inputs', icon: 'shield', disabled: false }
  }
  if (task.phase === 'closed') {
    return {
      action: 'completed',
      labelZh: '已完成',
      labelEn: 'Completed',
      icon: 'check',
      disabled: true,
    }
  }

  if (task.phase === 'todo' && task.subPhase === 'idea') {
    const linked = task.plannerConversationId
    return { action: 'plan_idea', labelZh: linked ? '查看规划会话' : '只读拆计划',
      labelEn: linked ? 'Open planner' : 'Plan read-only', icon: linked ? 'chat' : 'play', disabled: false }
  }

  if (task.phase === 'needs_you' && task.subPhase === 'needs_input' && askingExecution(task)) {
    return { action: 'open_session', labelZh: '去会话答复', labelEn: 'Answer in chat',
      icon: 'chat', kbd: 'D', disabled: false }
  }

  const verifying = task.subgoals.some((s) => s.status === 'verifying')
  if (task.phase === 'on_hold') {
    const next = nextExecutableStep(task)
    if (verifying || next?.assignee === 'human' || next?.gateMode === 'manual') {
      return {
        action: 'resume_steps', labelZh: verifying ? '恢复人工复核' : '恢复当前步骤',
        labelEn: verifying ? 'Resume review' : 'Resume step', icon: 'play', disabled: false,
      }
    }
  }
  if (verifying) {
    const held = task.subgoals.some((s) => s.lastGateReceipt?.reviewState === 'needs_human')
    return {
      action: 'inspect_gate', labelZh: held ? '人工复核' : '查看复核', labelEn: held ? 'Check verdict' : 'View review',
      icon: 'shield', disabled: false,
    }
  }

  if (task.phase === 'todo' && task.subPhase === 'backlog') {
    return { action: 'move_ready', labelZh: '审校并移入 Ready', labelEn: 'Review for Ready', icon: 'check', disabled: false }
  }

  if (task.phase === 'todo' && task.subPhase === 'draft') {
    return {
      action: 'approve_draft',
      labelZh: '审校通过',
      labelEn: 'Approve',
      kbd: 'A',
      icon: 'check',
      disabled: false,
    }
  }

  if (
    task.subPhase === 'permission_pending' ||
    requiresPermissionConfirmation(task, options.sessionDefaultPermission ?? 'read-only')
  ) {
    return {
      action: 'confirm_permission',
      labelZh: '确认提权并继续',
      labelEn: 'Confirm Permission',
      icon: 'shield',
      disabled: false,
    }
  }

  if (task.phase === 'needs_you' && !verifying && exhaustedGate(task)) {
    return { action: 'inspect_gate', labelZh: '检查未过关步骤', labelEn: 'Inspect failed step', icon: 'shield', disabled: false }
  }

  if (task.researchBranches && !allBranchesAccepted(task.researchBranches)) {
    return { action: 'complete_human', labelZh: '等待支线验收', labelEn: 'Waiting for branches', icon: 'check', disabled: true }
  }
  const latest = latestReviewState(task)
  if ((task.subPhase === 'review' || task.researchBranches) && latest?.needsInspection) {
    return {
      action: 'verify_session', labelZh: '查看复核意见', labelEn: 'Inspect review',
      icon: 'chat', kbd: 'D', disabled: false,
    }
  }
  if (task.researchBranches && !isPersonalRound(task)) {
    return { action: 'complete_human', labelZh: '验收主线', labelEn: 'Accept main task', icon: 'check', disabled: false }
  }
  if (hasPendingPersonalWork(task)) {
    const next = availableSteps(task).find(s => s.assignee === 'human')
    return { action: 'complete_human_baton', labelZh: '完成当前步骤', labelEn: 'Complete step',
      icon: 'check', disabled: !next }
  }
  if (isPersonalRound(task)) {
    return { action: 'accept_round', labelZh: '完成本轮', labelEn: 'Complete round',
      icon: 'check', disabled: hasOpenExecution(task) }
  }
  if (kind === 'human') {
    return {
      action: 'complete_human',
      labelZh: '标记为已完成',
      labelEn: 'Mark Done',
      icon: 'check',
      disabled: false,
    }
  }

  if ((task.runScope?.finishedAt !== undefined && task.subPhase !== 'review') ||
      (task.subPhase === 'review' && needsRangeRelease(task))) {
    return { action: 'inspect_scope', labelZh: '检查本次选步', labelEn: 'Inspect selection', icon: 'check', disabled: false }
  }
  const nextStep = nextExecutableStep(task)
  if (task.phase !== 'active' && (nextStep?.gateMode === 'manual' || (kind === 'agent' && nextStep?.assignee === 'human'))) {
    return { action: 'complete_human_baton', labelZh: '确认本步完成', labelEn: 'Confirm step', icon: 'check', disabled: false }
  }

  const receipt = resolveReviewReceipt(task)
  const hasCodeChanges = Boolean(receipt?.hasCodeChanges)
  const readyForReview = task.phase === 'needs_you' && task.subPhase === 'review' &&
    task.subgoalRollup.requiredRemaining === 0
  const reviewerHasPass = latest?.passed ?? Boolean(options.reviewerPassed)
  const needsCodeVerify =
    readyForReview &&
    hasCodeChanges &&
    !options.sessionViewed &&
    !reviewerHasPass

  if (kind === 'relay') {
    const nextOpen = nextStep

    if (
      (task.phase === 'needs_you' && task.subPhase === 'human_turn') ||
      (nextOpen && (nextOpen.assignee ?? 'agent') === 'human' && task.phase !== 'active')
    ) {
      return {
        action: 'complete_human_baton',
        labelZh: task.runScope && task.runScope.endSubgoalId === nextOpen?.id ? '完成本步并停下' : '确认本步完成',
        labelEn: task.runScope && task.runScope.endSubgoalId === nextOpen?.id ? 'Finish and stop' : 'Confirm step',
        icon: 'check',
        disabled: false,
      }
    }

    if (nextOpen && (nextOpen.assignee ?? 'agent') === 'agent' && task.phase !== 'active' && task.phase !== 'needs_you') {
      return {
        action: 'dispatch_next_baton',
        labelZh: '让 AI 执行下一步',
        labelEn: 'Start Next AI',
        kbd: 'D',
        icon: 'play',
        disabled: false,
      }
    }

    if (readyForReview) {
      if (needsCodeVerify) {
        return {
          action: 'verify_session',
          labelZh: '打开会话核验',
          labelEn: 'Verify Session',
          kbd: 'D',
          icon: 'chat',
          disabled: false,
          earnedVerifyPending: true,
        }
      }
      return {
        action: 'approve_review',
        labelZh: '验收通过',
        labelEn: 'Approve',
        icon: 'check',
        disabled: false,
      }
    }

    if (task.phase === 'active') {
      return {
        action: 'open_session',
        labelZh: '打开当前棒会话',
        labelEn: 'Open Baton Chat',
        kbd: 'D',
        icon: 'chat',
        disabled: false,
      }
    }

    return {
      action: 'dispatch_next_baton',
      labelZh: '让 AI 执行下一步',
      labelEn: 'Start Next AI',
      kbd: 'D',
      icon: 'play',
      disabled: false,
    }
  }

  // Pure Agent task
  if (readyForReview) {
    if (needsCodeVerify) {
      return {
        action: 'verify_session',
        labelZh: '打开会话核验',
        labelEn: 'Verify Session',
        kbd: 'D',
        icon: 'chat',
        disabled: false,
        earnedVerifyPending: true,
      }
    }
    return {
      action: 'approve_review',
      labelZh: '验收通过',
      labelEn: 'Approve',
      icon: 'check',
      disabled: false,
    }
  }

  if (task.phase === 'active') {
    return {
      action: 'open_session',
      labelZh: '打开运行会话',
      labelEn: 'Open Session',
      kbd: 'D',
      icon: 'chat',
      disabled: false,
    }
  }

  return {
    action: 'dispatch',
    labelZh: '派发到 Agent',
    labelEn: 'Dispatch Agent',
    kbd: 'D',
    icon: 'play',
    disabled: false,
  }
}
