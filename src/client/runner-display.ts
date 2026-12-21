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

export function commandDetails(task: {
  workspacePath?: string; workspaceId?: string; useWorktree?: boolean; runnerMode?: RunnerMode; subgoals?: DisplayStep[]
}, zh: boolean): string {
  const lines = task.subgoals?.flatMap((s, i) => s.verifyCmd
    ? [[`${i + 1}. ${s.title}`, s.sandboxDir, s.verifyCmd].filter(Boolean).join('\n')] : [])
  if (!lines?.length) return ''
  return [task.workspacePath || task.workspaceId || (zh ? '未绑定工作区' : 'No workspace'),
    runnerLabel(task.runnerMode ?? 'goal_continuous', zh) + (task.useWorktree ? ' · Worktree' : ''), ...lines].join('\n\n')
}
