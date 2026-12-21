import type { latestReviewState } from '../core/review-receipt.ts'
import type { GateReceipt, GateSpec, RunnerMode } from '../core/types.ts'

type DisplayStep = GateSpec & { title: string; sandboxDir?: string; lastGateReceipt?: GateReceipt }
type DisplayModel = Pick<GateReceipt, 'modelDowngraded' | 'requestedModel' | 'actualModel'>

export function runnerLabel(mode: RunnerMode, zh: boolean): string {
  if (mode === 'parallel') return zh ? '并发隔离' : 'Isolated branches'
  if (mode === 'manual') return zh ? '逐步手动' : 'Manual steps'
  return zh ? '⚡ 闭环追击到底' : '⚡ Run continuously'
}

export function gateLabel(step: DisplayStep, zh: boolean): string {
  const receipt = step.lastGateReceipt
  if (receipt?.reviewState === 'awaiting_stop') return zh ? '等待复核结束' : 'Finishing review'
  if (receipt?.reviewState === 'pending') return zh ? '复核中' : 'Reviewing'
  if (receipt?.reviewState === 'needs_human') return zh ? '待人工复核' : 'Check verdict'
  if (receipt?.passed) return zh ? '过关' : 'Passed'
  if (receipt) return zh ? '重修' : 'Rework'
  if (step.gateMode === 'review') return zh ? '独立复核' : 'Review'
  if (step.gateMode === 'manual') return zh ? '人工' : 'Manual'
  if (step.verifyCmd || step.expectedRefs?.length) return zh ? '自动验证' : 'Auto check'
  return ''
}

export function modelLabel(result: DisplayModel | undefined, zh: boolean): string {
  if (!result?.modelDowngraded) return ''
  return zh ? `请求 ${result.requestedModel} → 实跑 ${result.actualModel}` : `Requested ${result.requestedModel} → ran ${result.actualModel}`
}

export function pendingQuestionLabel(task: {
  subPhase?: string; executions?: Array<{ endedAt?: number; pendingQuestions?: string[] }>
}, zh: boolean): string {
  if (task.subPhase !== 'needs_input') return ''
  const n = task.executions?.reduce((sum, e) => sum + (e.endedAt === undefined ? e.pendingQuestions?.length ?? 0 : 0), 0)
  if (!n) return ''
  return zh ? n + ' 个问题待答复' : n === 1 ? '1 question awaiting your answer' : n + ' questions awaiting your answer'
}

export function reviewModelLabel(review: ReturnType<typeof latestReviewState>, zh: boolean): string {
  if (review?.stale) return zh ? '原复核不再适用，请重新发起独立复核' : 'The previous review no longer applies. Request a new review.'
  const model = review?.current ? modelLabel(review.link.review, zh) : ''
  return model ? (zh ? '复核 · ' : 'Review · ') + model : ''
}

type ReviewContext = {
  workspacePath?: string; workspaceId?: string; useWorktree?: boolean; runnerMode?: RunnerMode; subgoals?: DisplayStep[]
  handover?: { workspaceId?: string; permission?: string }; permission?: string
}

/** Inline and board approvals must show the effective target even without a command. */
export function accessDetails(task: ReviewContext, zh: boolean): string {
  const permission = task.handover?.permission ?? task.permission
  const target = task.handover?.workspaceId
  if (!target && (!permission || permission === 'read-only')) return ''
  const folder = task.workspacePath || task.workspaceId || (zh ? '未绑定工作区' : 'No workspace')
  return [
    (zh ? '任务工作区 · ' : 'Task workspace · ') + folder,
    target && (zh ? '会话工作区 · ' : 'Session workspace · ') + target,
    (zh ? '会话权限 · ' : 'Session permission · ') + (permission || (zh ? '会话默认值' : 'Session default')),
    runnerLabel(task.runnerMode ?? 'goal_continuous', zh) + (task.useWorktree ? ' · Worktree' : ''),
  ].filter(Boolean).join('\n')
}

export function commandDetails(task: ReviewContext, zh: boolean): string {
  const lines = task.subgoals?.flatMap((s, i) => s.verifyCmd
    ? [[`${i + 1}. ${s.title}`, s.sandboxDir, s.verifyCmd].filter(Boolean).join('\n')] : [])
  if (!lines?.length) return ''
  const location = task.workspacePath || task.workspaceId || (zh ? '未绑定工作区' : 'No workspace')
  const permission = task.handover?.permission ?? task.permission
  const context = [
    (zh ? '验证工作区 · ' : 'Verification workspace · ') + location,
    task.handover?.workspaceId && (zh ? '会话工作区 · ' : 'Session workspace · ') + task.handover.workspaceId,
    permission && (zh ? '会话权限 · ' : 'Session permission · ') + permission,
    runnerLabel(task.runnerMode ?? 'goal_continuous', zh) + (task.useWorktree ? ' · Worktree' : ''),
  ].filter(Boolean)
  return [context.join('\n'), ...lines].join('\n\n')
}
