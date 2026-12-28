import { randomUUID } from 'node:crypto'
import {
  hasOpenExecution, hasStaleInputs, inputSteps, isStepComplete, rerunSelection, selectedSteps,
  type RunScope, type RunScopeRequest, type TaskRecord,
} from '../core/index.ts'
import { DomainError } from './domain-error.ts'
import { checkDisplayedApproval, checkDisplayedPlan } from './displayed-plan.ts'
import type { SubgoalGateVerifier } from './subgoal-gate-verifier.ts'

export function assertScopeIdle(verifier: SubgoalGateVerifier, task: TaskRecord): void {
  if (hasOpenExecution(task) || task.subgoals.some((s) => s.status === 'verifying') ||
      verifier.hasLiveClaim(task.id)) {
    throw new DomainError('scope-busy', 'Finish the active run, check or review before changing its range.')
  }
}

export function requireWholePlan(task: TaskRecord): void {
  if (task.runScope) throw new DomainError('scope-active', 'Release the selected range before changing the plan.')
}

export function assertSelectedStep(task: TaskRecord, id: string): void {
  if (task.runScope && (task.runScope.finishedAt !== undefined || !task.runScope.subgoalIds.includes(id))) {
    throw new DomainError('outside-run-scope', 'This step is outside the active selection.')
  }
}

export function createRunScope(task: TaskRecord, request: RunScopeRequest, now: number): RunScope {
  if (task.archivedAt !== undefined || task.taskKind === 'human' || task.phase === 'on_hold' ||
      (task.phase === 'closed' && !(task.subPhase === 'done' && request.rerun === true)) ||
      task.userMarks?.laterAt !== undefined || task.userMarks?.ignoredAt !== undefined || (task.userMarks?.snoozedUntil ?? 0) > now) {
    throw new DomainError('scope-inactive', 'Restore the task and clear any pause, snooze or ignore mark first.')
  }
  if (task.runScope && task.runScope.finishedAt === undefined) requireWholePlan(task)
  if (task.approvedAt === undefined || (task.phase === 'todo' && task.subPhase !== 'ready')) {
    throw new DomainError('draft-not-approved', 'Approve this task before running selected steps.')
  }
  if (request.approvalDigest !== undefined) checkDisplayedApproval(task, request.approvalDigest)
  const { startSubgoalId, endSubgoalId } = request
  const first = task.subgoals.findIndex((s) => s.id === startSubgoalId)
  const last = task.subgoals.findIndex((s) => s.id === endSubgoalId)
  if (first < 0 || last < first) throw new DomainError('invalid-run-scope', 'Select a start and an end in plan order.')
  const selected = task.subgoals.slice(first, last + 1)
  const subgoalIds = selected.map((s) => s.id)
  if (request.expectedStepIds !== undefined && JSON.stringify(subgoalIds) !== JSON.stringify(request.expectedStepIds)) {
    throw new DomainError('scope-changed', 'The selection changed. Check its steps again.')
  }
  if (selected.some((s) => isStepComplete(s) || s.status === 'skipped') && request.rerun !== true) {
    throw new DomainError('rerun-confirmation-required', 'Confirm reopening the completed steps in this selection.')
  }
  if (request.expectedRerun !== undefined && rerunSelection(selected) !== request.expectedRerun) {
    throw new DomainError('scope-changed', 'The selected outputs or input warnings changed. Check the selection again.')
  }
  if (inputSteps(task.subgoals, selected).some((s) => !subgoalIds.includes(s.id) && hasStaleInputs(s))) {
    throw new DomainError('stale-dependency', 'Rerun the earlier steps with changed inputs first.')
  }
  const completed = new Set(task.subgoals.filter(isStepComplete).map((s) => s.id))
  for (const step of selected) {
    for (const dep of step.dependencies) {
      const depIndex = subgoalIds.indexOf(dep)
      if (depIndex < 0 && !completed.has(dep)) {
        throw new DomainError('subgoal-blocked', 'Complete prerequisites outside this range first.')
      }
      if (depIndex > subgoalIds.indexOf(step.id)) {
        throw new DomainError('invalid-run-scope', 'Order selected steps after their prerequisites before running this range.')
      }
    }
    if (!request.rerun && (step.attemptCount ?? 0) >= (task.maxSubgoalAttempts ?? 3)) {
      throw new DomainError('gate-blocked', 'Reopen the failed step before running this range.')
    }
  }
  if (request.planReceipt !== undefined) checkDisplayedPlan(task, request.planReceipt)
  return { id: randomUUID(), startSubgoalId, endSubgoalId, subgoalIds, startedAt: now }
}

export function completedRange(task: TaskRecord): boolean {
  const scope = task.runScope
  if (!scope || scope.finishedAt !== undefined) return false
  const steps = selectedSteps(task)
  return steps.length === scope.subgoalIds.length && steps.every(isStepComplete)
}
