import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { SubgoalRecord, TaskRecord } from '../core/types.ts'
import { DomainError } from './domain-error.ts'

export function validateGatePath(value: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024 ||
      /[\0\r\n:]/.test(value) || /^[\\/]/.test(value.trim()) ||
      value.trim().split(/[\\/]/).includes('..')) {
    throw new DomainError('invalid-gate-path', 'Use a relative path inside the execution workspace.')
  }
  return value.trim()
}

export function containedRealPath(root: string, child: string): string {
  const path = realpathSync(resolve(root, validateGatePath(child)))
  const diff = relative(root, path)
  if (isAbsolute(diff) || diff === '..' || diff.startsWith('..' + sep)) {
    throw new DomainError('gate-outside-workspace', 'Expected files and verification must stay inside the execution workspace.')
  }
  return path
}

export function executionDirectory(task: TaskRecord, sg: SubgoalRecord): string {
  const latest = [...task.executions].reverse().find((e) => e.subgoalId === sg.id || !e.subgoalId)
  const scoped = latest?.isolation
  if (scoped?.workspacePath && (task.workspacePath !== scoped.workspacePath || task.runnerMode !== scoped.runnerMode ||
      (latest?.subgoalId && scoped.stepDir !== sg.sandboxDir))) {
    throw new DomainError('gate-outside-workspace', 'Start a new execution in the approved directory before verification.')
  }
  const branch = scoped?.sandboxDir || scoped?.worktreePath
  const base = branch || task.worktreePath || task.workspacePath
  if (!base || !isAbsolute(base) || (task.useWorktree && !task.worktreePath && !branch) ||
      (task.runnerMode === 'parallel' && !branch)) {
    throw new DomainError('gate-workspace-required', 'Bind a workspace and prepare the execution directory before verification.')
  }
  const root = realpathSync(base)
  if (branch && task.workspacePath) {
    const approvedRoot = scoped?.worktreePath ? resolve(scoped.worktreePath, '..') : realpathSync(task.workspacePath)
    const rel = relative(approvedRoot, root)
    if (relative(resolve(base), root) || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) {
      throw new DomainError('gate-outside-workspace', 'The assigned directory was redirected.')
    }
  }
  const cwd = sg.sandboxDir && !scoped?.sandboxDir ? containedRealPath(root, sg.sandboxDir) : root
  if (!statSync(cwd).isDirectory()) throw new DomainError('gate-workspace-required', 'The execution directory is missing.')
  return cwd
}
