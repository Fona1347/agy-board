import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseRunScope, type ExecutionIsolation, type SubgoalRecord, type TaskRecord } from '../core/index.ts'
import type { BoardDatabase } from './db.ts'
import { localToolName, readTools } from './session-policy.ts'
import { DomainError } from './domain-error.ts'
import { withdrawnExecution } from './withdrawn-sessions.ts'
import { ensureTaskWorktree } from './worktree.ts'
import { validateGatePath } from './subgoal-gate-verifier.ts'

const protectedDirectories = new Set(['.git', '.worktrees', '.venv', 'node_modules'])

export function isolationRoot(isolation?: ExecutionIsolation): string | undefined {
  return isolation?.sandboxDir ?? isolation?.worktreePath
}

export function stepIsolation(task: TaskRecord, stepId: string): ExecutionIsolation | undefined {
  return [...task.executions].reverse().find((e) => e.subgoalId === stepId && e.isolation)?.isolation
}

function localRelative(root: string, path: string): string | undefined {
  const part = relative(root, path)
  if (!part || isAbsolute(part) || part === '..' || part.startsWith('..' + sep)) return undefined
  return part
}

/** Check every existing path component, including dangling links and dependency junctions. */
export function insideWritableDirectory(root: string, candidate: string): boolean {
  try {
    const part = localRelative(resolve(root), resolve(candidate))
    if (!part || relative(resolve(root), realpathSync(root)) || lstatSync(root).isSymbolicLink()) return false
    let current = root
    for (const segment of part.split(sep)) {
      if (protectedDirectories.has(segment.toLowerCase()) || segment.includes(':') ||
          (process.platform === 'win32' && /[ .]$/.test(segment))) return false
      current = join(current, segment)
      const stat = lstatSync(current, { throwIfNoEntry: false })
      if (stat?.isSymbolicLink() || (stat?.isFile() && stat.nlink > 1)) return false
    }
    return true
  } catch { return false }
}

export function prepareFolder(root: string, relativePath: string): string {
  const dir = resolve(root, validateGatePath(relativePath))
  if (!insideWritableDirectory(root, dir)) throw new DomainError('unsafe-sandbox', 'Choose an isolated folder inside the project.')
  mkdirSync(dir, { recursive: true })
  if (!insideWritableDirectory(root, dir) || !statSync(dir).isDirectory()) {
    throw new DomainError('unsafe-sandbox', 'The execution directory was redirected.')
  }
  return realpathSync(dir)
}

export async function prepareStepIsolation(task: TaskRecord, step: SubgoalRecord): Promise<ExecutionIsolation> {
  if (!task.workspacePath || !isAbsolute(task.workspacePath)) {
    throw new DomainError('workspace-required', 'Bind a local project folder to isolate this step.')
  }
  const root = realpathSync(task.workspacePath)
  const assignment = { workspacePath: task.workspacePath, runnerMode: task.runnerMode, stepDir: step.sandboxDir }
  if (task.runnerMode !== 'parallel') return { ...assignment, sandboxDir: prepareFolder(root, step.sandboxDir!) }
  const key = 'bc-' + createHash('sha256').update(JSON.stringify([task.id, step.id])).digest('hex').slice(0, 20)
  const tree = await ensureTaskWorktree(root, key)
  if (tree.ok) {
    return {
      ...assignment, worktreePath: tree.worktreePath, worktreeBranch: tree.worktreeBranch, baseBranch: tree.baseBranch,
      ...(step.sandboxDir ? { sandboxDir: prepareFolder(tree.worktreePath, step.sandboxDir) } : {}),
    }
  }
  if (tree.reason !== 'not-git-repo') throw new DomainError('worktree-failed', tree.message)
  const dir = prepareFolder(root, join('runs', key))
  return { ...assignment, sandboxDir: step.sandboxDir ? prepareFolder(dir, step.sandboxDir) : dir }
}

export function isolationInstructions(task: TaskRecord, step: SubgoalRecord | undefined, isolation?: ExecutionIsolation): string {
  const root = isolationRoot(isolation)
  if (!root) return ''
  const upstream = (step?.dependencies ?? []).flatMap((id) => {
    const input = isolationRoot(stepIsolation(task, id))
    return input ? ['Read-only dependency ' + id + ': ' + input] : []
  })
  return [
    'Write files only inside this execution directory: ' + root,
    'Use absolute edit paths under that directory. No shell or dependency edits. The board runs approved verification separately.',
    ...(step ? ['Only submit step ' + step.id + '. Stop after submitting it.'] : []), ...upstream,
  ].join('\n')
}

const shellTools = new Set(['run_command', 'send_command_input', 'run_terminal_command', 'run_shell_command', 'execute_command'])
const fileTools = new Set([
  'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'edit_file', 'write_file',
  'delete_file', 'apply_patch', 'create_file', 'rename_file', 'move_file', 'copy_file', 'write_to_artifact',
])

/** File tools are checked against canonical paths. Arbitrary shell text has no trustworthy path boundary. */
export function checkIsolatedTool(
  root: string, name: string, args: Record<string, unknown>, cwd?: string,
): string | undefined {
  const tool = localToolName(name)
  if (shellTools.has(tool)) return 'Isolated sessions cannot run arbitrary shell commands. Submit the approved verification gate.'
  if (!fileTools.has(tool)) {
    if (readTools.has(tool) || ['ask_question', 'board_subgoal_update', 'board_ref_add', 'board_comment_add'].includes(tool)) return
    return 'Use a read tool, an explicit file edit or the assigned board step.'
  }
  const paths: string[] = []
  for (const [key, value] of Object.entries(args)) {
    if (/^(target_?file|absolute_?path|file_?path|path|file|source|destination|source_?path|destination_?path|new_?path|old_?path)$/i.test(key)) {
      if (typeof value !== 'string' || !value.trim()) return 'Missing an explicit target path for this isolated step.'
      paths.push(value)
    }
  }
  if (tool === 'apply_patch' || !paths.length ||
      (['rename_file', 'move_file', 'copy_file'].includes(tool) && paths.length < 2)) {
    return 'Use a file tool with explicit paths inside the isolated step directory.'
  }
  for (const path of paths) {
    if ((!isAbsolute(path) && (!cwd || !isAbsolute(cwd))) ||
        !insideWritableDirectory(root, isAbsolute(path) ? path : resolve(cwd!, path))) {
      return 'Write denied outside the assigned step directory or through a protected link.'
    }
  }
  return undefined
}

/** Enforced by both the hook and direct MCP calls, including children and archived conversations. */
export function checkExecutionScope(
  db: BoardDatabase, id: string, name: string, args: Record<string, unknown>, cwd?: string,
): void {
  const tool = localToolName(name)
  if (readTools.has(tool)) return
  if (!tool.startsWith('board_app_') && withdrawnExecution(db, id)) {
    throw new DomainError('approval-required', 'The approved task changed. Stop this turn and wait for a new assignment.')
  }
  const run = db.db.prepare(`SELECT e.task_id, e.subgoal_id, e.isolation_json, e.run_scope, e.ended_at, t.archived_at, t.phase, t.approved_at, t.run_scope AS active_scope
    FROM task_executions e JOIN tasks t ON e.task_id=t.id WHERE e.conversation_id=?
    ORDER BY e.started_at DESC, e.rowid DESC LIMIT 1`).get(id)
  if (!run || (!run.isolation_json && !run.run_scope)) return
  if (run.ended_at !== null || run.archived_at !== null || run.phase === 'closed' ||
      run.phase === 'on_hold' || run.approved_at === null || run.run_scope !== run.active_scope) {
    throw new DomainError('inactive-execution', 'This assigned execution is no longer active.')
  }
  if (run.run_scope && tool.startsWith('board_') &&
      !['board_subgoal_update', 'board_ref_add', 'board_comment_add'].includes(tool)) {
    throw new DomainError('outside-run-scope', 'Only work on the selected steps.')
  }
  if (run.isolation_json) {
    const root = isolationRoot(JSON.parse(String(run.isolation_json)) as ExecutionIsolation)
    if (!root) throw new DomainError('inactive-execution', 'Missing execution directory.')
    const reason = checkIsolatedTool(root, name, args, cwd)
    if (reason) throw new DomainError('outside-execution', reason)
  }
  const selection = parseRunScope(run.run_scope)
  if (tool.startsWith('board_') && (args.taskId !== run.task_id ||
      (selection && args.subgoalId && !selection.subgoalIds.includes(String(args.subgoalId))) ||
      (run.subgoal_id && (tool === 'board_subgoal_update' || args.subgoalId) && args.subgoalId !== run.subgoal_id))) {
    throw new DomainError('wrong-step', 'Only the assigned running step may be updated.')
  }
}
