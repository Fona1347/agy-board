import type { ExecutionIsolation, ExecutionRecord, TaskRecord } from './types.ts'
import { hasStaleInputs } from './subgoals.ts'

type BranchRun = ExecutionRecord & {
  isolation: ExecutionIsolation & { worktreePath: string; worktreeBranch: string }
}

/** Rework can reuse a branch. A failed retry or a removed step must not
 * inherit an older success and publish the files that are now in that checkout. */
export function acceptedWorktrees(task: TaskRecord): BranchRun[] {
  if (!task.workspacePath || task.phase !== 'closed' || task.subPhase !== 'done' ||
      task.archivedAt !== undefined || task.approvedAt === undefined || !task.subgoalRollup.allRequiredDone ||
      task.subgoals.some(hasStaleInputs) || task.executions.some(run => run.endedAt === undefined)) return []

  const latest = new Map<string, ExecutionRecord>()
  for (const run of task.executions) {
    const branch = run.isolation?.worktreeBranch
    if (branch) latest.set(branch, run)
  }
  return [...latest.values()].filter((run): run is BranchRun => {
    const tree = run.isolation
    if (run.result !== 'succeeded' || !tree?.worktreePath || !tree.worktreeBranch ||
        tree.mergedAt !== undefined || (tree.workspacePath && tree.workspacePath !== task.workspacePath)) return false
    if (run.subgoalId && !task.subgoals.some(s => s.id === run.subgoalId && s.status === 'done')) return false
    if (tree.runnerMode === 'parallel') return Boolean(run.subgoalId)
    return tree.worktreePath === task.worktreePath && tree.worktreeBranch === task.worktreeBranch
  })
}
