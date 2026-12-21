/**
 * Lightweight subgoal rollup, dependency cycle validation, and close-gating.
 */
import type { RunScope, StepAssignee, SubgoalRecord, SubgoalRollup, TaskKind, TaskRecord } from './types.ts'

/** Who acts on the step. A manual gate requires confirmation even on an AI-assigned step. */
export function stepOwner(step: Pick<SubgoalRecord, 'assignee' | 'gateMode'>, kind: TaskKind = 'agent') {
  const assignee = step.assignee ?? (kind === 'human' ? 'human' : 'agent')
  return assignee === 'agent' && step.gateMode === 'manual' ? 'confirm' : assignee
}

/** Requirements remain the source of truth. A step prompt can add instructions
 * without making a second, independently editable copy of the requirements. */
export function stepRequirements(step: { detail?: string; stepPrompt?: string }, alreadyShown?: string): string[] {
  const text = [step.detail?.trim(), step.stepPrompt?.trim()]
  return [...new Set(text.filter((line): line is string => !!line && line !== alreadyShown))]
}

export interface ParsedSubgoalLine {
  title: string
  assignee: StepAssignee
  required: boolean
}

export function parseSubgoalLines(
  rawText: string,
  defaultAssignee: StepAssignee = 'agent',
): ParsedSubgoalLine[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)、])\s*/, '').trim())
    .filter(Boolean)
  const out: ParsedSubgoalLine[] = []
  for (const rawLine of lines) {
    let text = rawLine
    let assignee: StepAssignee = defaultAssignee
    let required = true
    for (let pass = 0; pass < 2; pass++) {
      if (/^\[(我|人工|human)\]/i.test(text)) {
        assignee = 'human'
        text = text.replace(/^\[(我|人工|human)\]\s*/i, '').trim()
      } else if (/^\[(AI|agent)\]/i.test(text)) {
        assignee = 'agent'
        text = text.replace(/^\[(AI|agent)\]\s*/i, '').trim()
      } else if (/^\[(可选|optional)\]/i.test(text)) {
        required = false
        text = text.replace(/^\[(可选|optional)\]\s*/i, '').trim()
      } else if (/^\[(必达|required)\]/i.test(text)) {
        required = true
        text = text.replace(/^\[(必达|required)\]\s*/i, '').trim()
      }
    }
    if (!text) continue
    out.push({ title: text, assignee, required })
  }
  return out
}

export function computeSubgoalRollup(subgoals: readonly SubgoalRecord[]): SubgoalRollup {
  let done = 0
  let inProgress = 0
  let open = 0
  let skipped = 0
  let requiredTotal = 0
  let requiredDone = 0

  for (const sg of subgoals) {
    if (sg.status === 'done') done += 1
    else if (sg.status === 'in_progress' || sg.status === 'verifying') inProgress += 1
    else if (sg.status === 'skipped') skipped += 1
    else open += 1

    if (sg.required) {
      requiredTotal += 1
      if (sg.status === 'done') requiredDone += 1
    }
  }

  const requiredRemaining = Math.max(0, requiredTotal - requiredDone)
  const allRequiredDone = requiredRemaining === 0
  const readyForReview = requiredTotal > 0 && requiredRemaining === 0

  return {
    total: subgoals.length,
    done,
    inProgress,
    open,
    skipped,
    requiredTotal,
    requiredDone,
    requiredRemaining,
    allRequiredDone,
    readyForReview,
  }
}

export function canCloseTaskWithSubgoals(
  subgoals: readonly SubgoalRecord[],
  force = false,
): { allowed: true } | { allowed: false; reason: string; remainingRequiredIds: string[] } {
  if (force) return { allowed: true }
  const incompleteRequired = subgoals.filter((sg) => sg.required && sg.status !== 'done')
  if (incompleteRequired.length === 0) return { allowed: true }
  return {
    allowed: false,
    reason: `Cannot close task while ${incompleteRequired.length} required subgoal(s) remain incomplete.`,
    remainingRequiredIds: incompleteRequired.map((sg) => sg.id),
  }
}

export function checkSubgoalDependencies(
  subgoals: ReadonlyArray<{ id: string; dependencies: readonly string[] }>,
): { ok: true } | { ok: false; error: string } {
  const byId = new Map(subgoals.map((s) => [s.id, s]))
  for (const sg of subgoals) {
    for (const dep of sg.dependencies) {
      if (dep === sg.id) {
        return { ok: false, error: `Subgoal '${sg.id}' cannot depend on itself.` }
      }
      if (!byId.has(dep)) {
        return { ok: false, error: `Subgoal '${sg.id}' references unknown dependency '${dep}'.` }
      }
    }
  }

  // DFS cycle detection
  const visiting = new Set<string>()
  const visited = new Set<string>()
  function dfs(id: string): boolean {
    if (visiting.has(id)) return true
    if (visited.has(id)) return false
    visiting.add(id)
    const node = byId.get(id)
    if (node) {
      for (const dep of node.dependencies) {
        if (dfs(dep)) return true
      }
    }
    visiting.delete(id)
    visited.add(id)
    return false
  }

  for (const sg of subgoals) {
    if (dfs(sg.id)) {
      return { ok: false, error: `Subgoal dependency cycle detected involving '${sg.id}'.` }
    }
  }
  return { ok: true }
}

// Inline cards carry only the fields needed for scheduling. Share the same order and scope rules.
type OrderedStep = Pick<SubgoalRecord, 'id' | 'status' | 'required' | 'dependencies' | 'sortOrder'>

export function unblockedSubgoals<S extends OrderedStep>(subgoals: readonly S[]): S[] {
  const doneIds = new Set(subgoals.filter((sg) => sg.status === 'done' || (!sg.required && sg.status === 'skipped')).map((sg) => sg.id))
  return subgoals.filter(
    (sg) =>
      (sg.status === 'open' || sg.status === 'in_progress') &&
      sg.dependencies.every((depId) => doneIds.has(depId)),
  ).sort((a, b) => a.sortOrder - b.sortOrder)
}

type StepPlan<S extends OrderedStep = SubgoalRecord> = {
  subgoals: S[]
  runScope?: Pick<RunScope, 'finishedAt' | 'subgoalIds' | 'endSubgoalId'>
  runnerMode?: TaskRecord['runnerMode']
}

/** A damaged boundary must never be interpreted as approval to run the whole task. */
export function parseRunScope(raw: unknown): RunScope | undefined {
  if (raw == null) return undefined
  try {
    const value = JSON.parse(String(raw)) as RunScope
    if (typeof value.id === 'string' && value.id && Array.isArray(value.subgoalIds) &&
        value.subgoalIds.length && value.subgoalIds.every((id) => typeof id === 'string' && id) &&
        new Set(value.subgoalIds).size === value.subgoalIds.length &&
        value.subgoalIds[0] === value.startSubgoalId && value.subgoalIds.at(-1) === value.endSubgoalId &&
        Number.isFinite(value.startedAt) && (value.finishedAt === undefined || Number.isFinite(value.finishedAt))) return value
  } catch { /* park for explicit human release */ }
  return { id: '', startSubgoalId: '', endSubgoalId: '', subgoalIds: [], startedAt: 0, finishedAt: 0 }
}

export function isStepComplete(sg: Pick<SubgoalRecord, 'status' | 'required'>): boolean {
  return sg.status === 'done' || (!sg.required && sg.status === 'skipped')
}

export function selectedSteps<S extends OrderedStep>(task: StepPlan<S>): S[] {
  if (!task.runScope) return task.subgoals
  const byId = new Map(task.subgoals.map((s) => [s.id, s]))
  return task.runScope.subgoalIds.flatMap((id) => byId.get(id) ?? [])
}

/** Evaluate dependencies against the full graph, then restrict the runnable set.
 * In a parallel range the explicit end is a barrier, even for independent steps. */
export function availableSteps<S extends OrderedStep>(task: StepPlan<S>): S[] {
  const scope = task.runScope
  const ready = unblockedSubgoals(task.subgoals)
  if (!scope) return ready
  const selected = selectedSteps(task)
  if (scope.finishedAt !== undefined || selected.length !== scope.subgoalIds.length) return []
  const pending = selected.filter((sg) => !isStepComplete(sg))
  if (task.runnerMode !== 'parallel' || pending.length < 2) return ready.filter((sg) => sg.id === pending[0]?.id)
  return ready.filter((sg) => scope.subgoalIds.includes(sg.id) && sg.id !== scope.endSubgoalId)
}

export function runBoundary(scope: RunScope): string {
  return 'Selected steps only: ' + scope.subgoalIds.join(' → ') + '. Stop after ' + scope.endSubgoalId +
    '. Do not start, change or submit any step outside this selection.'
}

export function hasStaleInputs(step: SubgoalRecord): boolean {
  return step.status === 'done' && Boolean(step.staleInputs?.length)
}

export function researchNeedsCheck(task: Pick<TaskRecord, 'subgoals' | 'researchBranches'>): boolean {
  return task.subgoals.some(hasStaleInputs) || Boolean(task.researchBranches?.some((b) => b.stale))
}

/** Include indirect prerequisites, even when a human checkpoint sits between two AI steps. */
export function inputSteps(steps: SubgoalRecord[], selected: SubgoalRecord[]): SubgoalRecord[] {
  const byId = new Map(steps.map((s) => [s.id, s]))
  const seen = new Set<string>()
  function visit(step: SubgoalRecord) {
    for (const id of step.dependencies) {
      const source = byId.get(id)
      if (source && !seen.has(id)) {
        seen.add(id)
        visit(source)
      }
    }
  }
  selected.forEach(visit)
  return steps.filter((s) => seen.has(s.id))
}

/** An unrelated stale branch must not prevent a human from rerunning a separate range. */
export function blockedByStaleInputs(task: StepPlan): boolean {
  if (!task.subgoals.some(hasStaleInputs)) return false
  if (!task.runScope) return true
  const steps = selectedSteps(task)
  return steps.some(hasStaleInputs) || inputSteps(task.subgoals, steps).some(hasStaleInputs)
}

/** Bind a rerun click to the steps, files and warnings the owner actually saw. */
export function rerunSelection(steps: SubgoalRecord[]): string {
  return JSON.stringify(steps.map((s) => [s.id, s.title, s.status, s.assignee, s.sandboxDir, s.expectedRefs, s.staleInputs]))
}

/** Automatic entry points also respect the user's quiet and review states. */
export function allowsAutomaticWork(task: TaskRecord, now: number): boolean {
  return !blockedByStaleInputs(task) && task.runScope?.finishedAt === undefined && task.approvedAt !== undefined && task.archivedAt === undefined &&
    task.taskKind !== 'human' && task.userMarks?.laterAt === undefined && task.userMarks?.ignoredAt === undefined &&
    (task.userMarks?.snoozedUntil ?? 0) <= now &&
    (task.phase === 'active' || (task.phase === 'todo' && task.subPhase === 'ready'))
}

export function nextExecutableStep<S extends OrderedStep>(task: StepPlan<S>): S | undefined {
  const ready = availableSteps(task)
  return ready.find((sg) => sg.status === 'in_progress') ?? ready[0]
}
