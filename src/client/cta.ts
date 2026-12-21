/**
 * Single Primary CTA resolver (`resolveTaskCta`) implementing the v0.1.1
 * "One Solid CTA per Screen" guardrail across `agent`, `human`, and `relay` tasks.
 */
import { requiresPermissionConfirmation } from '../core/handover.ts'
import { nextExecutableStep, researchNeedsCheck } from '../core/subgoals.ts'
import { latestReviewState, resolveReviewReceipt } from '../core/review-receipt.ts'
import type { TaskPermission, TaskRecord } from '../core/types.ts'

export type TaskCtaAction =
  | 'completed'
  | 'plan_idea'
  | 'inspect_gate'
  | 'inspect_scope'
  | 'inspect_inputs'
  | 'approve_draft'
  | 'confirm_permission'
  | 'complete_human'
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
    | 'runnerMode'
    | 'permission'
    | 'handover'
    | 'permissionConfirmedAt'
    | 'worktreePath'
    | 'refs'
    | 'subgoals'
    | 'subgoalRollup'
    | 'planRevision'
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
    const linked = task.conversations.some((c) => c.role === 'planner')
    return { action: 'plan_idea', labelZh: linked ? '查看规划会话' : '只读拆计划',
      labelEn: linked ? 'Open planner' : 'Plan read-only', icon: linked ? 'chat' : 'play', disabled: false }
  }

  if (task.subgoals.some((s) => s.status === 'verifying')) {
    const held = task.subgoals.some((s) => s.lastGateReceipt?.reviewState === 'needs_human')
    return {
      action: 'inspect_gate', labelZh: held ? '人工复核' : '查看复核', labelEn: held ? 'Check verdict' : 'View review',
      icon: 'shield', disabled: false,
    }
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

  if (task.researchBranches) {
    const ready = task.researchBranches.length > 0 && task.researchBranches.every((b) => b.subPhase === 'done')
    return { action: 'complete_human', labelZh: ready ? '验收主线' : '等待支线验收',
      labelEn: ready ? 'Accept main task' : 'Waiting for branches', icon: 'check', disabled: !ready }
  }
  if (kind === 'human') {
    return {
      action: 'complete_human',
      labelZh: '我已完成此事',
      labelEn: 'Mark Done',
      icon: 'check',
      disabled: false,
    }
  }

  if (task.runScope?.finishedAt !== undefined && task.subPhase !== 'review') {
    return { action: 'inspect_scope', labelZh: '检查本次选步', labelEn: 'Inspect selection', icon: 'check', disabled: false }
  }
  if (task.phase !== 'active' && nextExecutableStep(task)?.gateMode === 'manual') {
    return { action: 'complete_human_baton', labelZh: '确认本步完成', labelEn: 'Confirm step', icon: 'check', disabled: false }
  }

  const receipt = resolveReviewReceipt(task)
  const hasCodeChanges = Boolean(receipt?.hasCodeChanges)
  const latest = latestReviewState(task)
  const reviewerHasPass = latest?.passed ?? Boolean(options.reviewerPassed)
  if (task.phase === 'needs_you' && task.subPhase === 'review' && latest?.current && !latest.passed) {
    return {
      action: 'verify_session', labelZh: '查看复核意见', labelEn: 'Inspect review',
      icon: 'chat', kbd: 'D', disabled: false, earnedVerifyPending: true,
    }
  }
  const needsCodeVerify =
    task.phase === 'needs_you' &&
    task.subPhase === 'review' &&
    hasCodeChanges &&
    !options.sessionViewed &&
    !reviewerHasPass

  if (kind === 'relay') {
    const nextOpen = nextExecutableStep(task)

    if (
      (task.phase === 'needs_you' && task.subPhase === 'human_turn') ||
      (nextOpen && (nextOpen.assignee ?? 'agent') === 'human' && task.phase !== 'active')
    ) {
      return {
        action: 'complete_human_baton',
        labelZh: task.runScope && task.runScope.endSubgoalId === nextOpen?.id ? '完成本步并停下' : '完成本棒，交 AI',
        labelEn: task.runScope && task.runScope.endSubgoalId === nextOpen?.id ? 'Finish and stop' : 'Finish Baton → AI',
        icon: 'check',
        disabled: false,
      }
    }

    if (nextOpen && (nextOpen.assignee ?? 'agent') === 'agent' && task.phase !== 'active' && task.phase !== 'needs_you') {
      return {
        action: 'dispatch_next_baton',
        labelZh: '启动下一棒 Agent',
        labelEn: 'Start Next AI',
        kbd: 'D',
        icon: 'play',
        disabled: false,
      }
    }

    if (task.phase === 'needs_you' && task.subPhase === 'review') {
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
        kbd: 'A',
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
      labelZh: '启动下一棒 Agent',
      labelEn: 'Start Next AI',
      kbd: 'D',
      icon: 'play',
      disabled: false,
    }
  }

  // Pure Agent task
  if (task.phase === 'needs_you' && task.subPhase === 'review') {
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
      kbd: 'A',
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
