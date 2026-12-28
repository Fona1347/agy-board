import { createHash } from 'node:crypto'
import { TASK_TEXT_FIELDS, inputSteps, selectedSteps, type SubgoalRecord, type TaskRecord, type TextReceipts } from '../core/index.ts'
import { DomainError } from './domain-error.ts'

/** Bind each editable field to its task and value, even within one clock tick.
 * No need to submit the original note or prompt with an edit. */
export function textReceipts(task: TaskRecord): TextReceipts {
  const versions: TextReceipts = {}
  for (const field of TASK_TEXT_FIELDS) {
    versions[field] = createHash('sha256').update(JSON.stringify([task.id, field, task[field] ?? ''])).digest('base64url')
  }
  return versions
}

export function checkDisplayedText(task: TaskRecord, patch: object, receipts: TextReceipts | null): void {
  for (const field of TASK_TEXT_FIELDS) {
    if (!Object.hasOwn(patch, field)) continue
    if (!receipts?.[field] || receipts[field] !== task.textReceipts?.[field]) {
      throw new DomainError('text-changed', 'This text changed. Review the current version before saving.')
    }
  }
}

export function commandHash(task: TaskRecord, sg: SubgoalRecord): string {
  return createHash('sha256').update(JSON.stringify([
    task.id, task.workspaceId, task.workspacePath, Boolean(task.useWorktree), task.runnerMode,
    sg.id, sg.sandboxDir, sg.gateMode, sg.verifyCmd, sg.expectedRefs,
  ])).digest('hex')
}

/** Bind a human click to the exact commands and execution context displayed by the client. */
export function approvalDigest(task: TaskRecord): string | undefined {
  const commands = task.subgoals.filter((s) => s.verifyCmd).map((s) => commandHash(task, s))
  const permission = task.handover?.permission ?? task.permission
  if (!commands.length && !task.handover?.workspaceId && (!permission || permission === 'read-only')) return undefined
  return createHash('sha256').update(JSON.stringify([
    task.id, task.workspaceId, task.workspacePath, task.handover?.workspaceId, permission,
    Boolean(task.useWorktree), task.runnerMode, commands,
  ])).digest('hex')
}

/** A permission confirmation and a decision about the plan have different inputs.
 * Pinning or sorting a draft does not change its instructions. A new approval cycle
 * does, even if all edits and the withdrawal share the same millisecond. */
export function planReceipt(task: TaskRecord, cycle: string): string {
  // Reopening a selected step can reclassify warnings on its downstream consumers.
  // Only warnings in the running selection or its prerequisites affect that launch.
  const scope = task.runScope && task.runScope.finishedAt === undefined
    ? new Set([...task.runScope.subgoalIds, ...inputSteps(task.subgoals, selectedSteps(task)).map(s => s.id)]) : undefined
  return createHash('sha256').update(JSON.stringify([
    task.id, cycle, task.phase, task.subPhase, task.planRevision, task.approvalDigest, task.taskKind,
    task.approvedAt, task.permissionConfirmedAt, task.archivedAt,
    ...(task.userMarks?.laterAt !== undefined ? [task.userMarks.laterAt] : []),
    task.executions.filter(e => e.endedAt === undefined).map(e => [e.id, e.subgoalId, e.conversationId]),
    task.conversations.filter(c => c.role === 'reviewer')
      .map(c => [c.conversationId, c.subgoalId, c.inspectionState, c.summary, c.review]),
    task.title, task.description, task.prompt, task.userNotes, task.nextAction, task.parentTaskId, task.blockedReason,
    task.originConversationId, task.originSummary, task.discoveredFromTaskId, task.tags.map(t => t.promptPrefix).filter(Boolean),
    task.comments?.slice(-5).map(c => [c.author, c.bodyMd]),
    task.executions.filter(e => e.endedAt !== undefined && (e.summary || e.error || e.reworkInstructions))
      .slice(-5).map(e => [e.id, e.result, e.summary, e.error, e.reworkInstructions]),
    task.workspaceId, task.workspacePath, task.useWorktree, task.worktreePath, task.worktreeBranch, task.writeGate,
    task.phase === 'closed' ? task.executions.filter(e => e.isolation?.worktreeBranch)
      .map(e => [e.id, e.subgoalId, e.result, e.isolation]) : undefined,
    task.mode, task.model, task.reasoningEffort, task.permission, task.reuseSession, task.handover,
    task.runnerMode, task.defaultGateMode, task.maxSubgoalAttempts, task.runScope, task.research, task.freeze,
    task.dueAt, task.reminderAt, task.schedule, task.timeSlot, task.humanSubKind,
    task.subgoals.map(s => [s.id, s.title, s.detail, s.kind, s.required, s.status, s.dependencies,
      s.assignee, s.timeSlot, s.reminderTime, s.remindCycle, s.stepPrompt, s.stepNote, s.handoffTrigger,
      s.sandboxDir, s.gateMode, s.expectedRefs, s.verifyCmd, s.attemptCount, s.lastGateReceipt,
      !scope || scope.has(s.id) ? s.staleInputs : undefined, s.reviewLedger]),
    task.refs.map(r => [r.id, r.kind, r.target, r.label, r.subgoalId]),
    ...(task.researchBranches ? [task.researchBranches] : []),
    task.conversations.filter(c => c.includeInHandoff || c.role === 'worker' || c.role === 'primary')
      .map(c => [c.conversationId, c.subgoalId, c.role, c.includeInHandoff && c.summary]),
  ])).digest('hex')
}

/** Starting siblings changes the execution state while their worktrees are prepared.
 * Ignore only those launch effects when a second branch reserves the same revision. */
export function parallelPlanKey(task: TaskRecord, effort?: string): string {
  const running = task.executions.filter(e => e.endedAt === undefined)
  return planReceipt({
    ...task, phase: 'active', subPhase: 'running', blockedReason: undefined, planRevision: 0,
    reasoningEffort: effort?.trim() || task.reasoningEffort,
    executions: task.executions.filter(e => e.endedAt !== undefined),
    conversations: task.conversations.filter(c => !running.some(e => e.conversationId === c.conversationId)),
    subgoals: task.subgoals.map(s => s.status === 'in_progress' && running.some(e => e.subgoalId === s.id)
      ? { ...s, status: 'open' } : s),
  }, 'parallel')
}

export function checkDisplayedPlan(task: TaskRecord, receipt: string | null): void {
  if (!receipt || task.planReceipt !== receipt) {
    throw new DomainError('approval-changed', 'The plan changed. Refresh and review the current instructions.')
  }
}

export function checkDisplayedApproval(task: TaskRecord, digest: string | null): void {
  if ((task.approvalDigest ?? null) !== digest) {
    throw new DomainError('approval-changed', 'Commands, permissions or workspace changed. Refresh the task and review the current settings.')
  }
}
