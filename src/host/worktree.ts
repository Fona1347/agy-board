/**
 * Safe Git worktree isolation helpers for task execution.
 * Creates/reuses `.worktrees/agy-board-<taskId>` inside a git repo without shell interpolation.
 */
import { execFile } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, realpathSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { normalizeFsPath, type ExecutionIsolation } from '../core/index.ts'

export type GitExecFn = (
  file: string,
  args: readonly string[],
  options: { encoding: 'utf8'; windowsHide: boolean; maxBuffer: number; timeout: number },
) => Promise<{ stdout: string; stderr: string }>

function defaultGitExec(
  file: string,
  args: readonly string[],
  options: { encoding: 'utf8'; windowsHide: boolean; maxBuffer: number; timeout: number },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(file, [...args], options, (err, stdout, stderr) => {
      if (err) {
        const msg = stderr?.trim() || err.message
        rejectPromise(new Error(msg))
        return
      }
      resolvePromise({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

export interface WorktreeEnsureResult {
  ok: true
  baseBranch?: string
  repoRoot: string
  worktreePath: string
  worktreeBranch: string
  reused: boolean
}

export interface WorktreeErrorResult {
  ok: false
  reason: 'invalid-path' | 'not-git-repo' | 'git-failed' | 'unsafe-path'
  message: string
}

export interface WorktreeDiffResult {
  ok: true
  worktreePath: string
  branch: string
  status: string
  diff: string
  hasChanges: boolean
  truncated: boolean
}

export interface WorktreeCleanupResult {
  ok: true
  removedPath: string
  branchDeleted: boolean
}

const MAX_DIFF_CHARS = 256 * 1024

function sanitizeTaskSegment(taskId: string): string {
  return taskId.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64) || 'task'
}

async function runGit(args: readonly string[], execImpl: GitExecFn): Promise<string> {
  const { stdout } = await execImpl('git', args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
    timeout: 15_000,
  })
  return stdout
}

const DEPENDENCY_DIRS = ['node_modules', '.venv'] as const

function setDependencyLinks(repo: string, tree: string, remove = false): void {
  for (const name of DEPENDENCY_DIRS) {
    const src = join(repo, name)
    const dst = join(tree, name)
    if (!existsSync(src) || !statSync(src).isDirectory()) continue
    const existing = lstatSync(dst, { throwIfNoEntry: false })
    if (remove) {
      if (existing?.isSymbolicLink() && realpathSync(dst) === realpathSync(src)) unlinkSync(dst)
    } else if (!existing) {
      symlinkSync(src, dst, process.platform === 'win32' ? 'junction' : 'dir')
    }
  }
}

/** A matching folder name alone cannot establish ownership after a branch switch
 * or a checkout replacement. Resolve both Git directories before touching files. */
async function ownsCheckout(repo: string, dir: string, branch: string, execImpl: GitExecFn): Promise<boolean> {
  if (!/^agy-board\/[\w.-]+$/.test(branch) || lstatSync(dir).isSymbolicLink() ||
      realpathSync(dir) !== join(realpathSync(repo), '.worktrees', 'agy-board-' + branch.slice('agy-board/'.length))) return false
  const git = async (root: string, ...args: string[]) => (await runGit(['-C', root, ...args], execImpl)).trim()
  const [top, common] = (await git(dir, 'rev-parse', '--show-toplevel', '--git-common-dir')).split(/\r?\n/)
  return !!top && !!common && realpathSync(top) === realpathSync(dir) &&
    realpathSync(resolve(dir, common)) === realpathSync(resolve(repo, await git(repo, 'rev-parse', '--git-common-dir'))) &&
    (await git(dir, 'symbolic-ref', '--quiet', 'HEAD')) === 'refs/heads/' + branch
}

export async function ensureTaskWorktree(
  workspacePath: string,
  taskId: string,
  execImpl: GitExecFn = defaultGitExec,
): Promise<WorktreeEnsureResult | WorktreeErrorResult> {
  const trimmed = workspacePath?.trim()
  if (!trimmed) {
    return { ok: false, reason: 'invalid-path', message: 'Workspace path is required for git worktree isolation.' }
  }
  const absWorkspace = resolve(trimmed)
  try {
    if (!existsSync(absWorkspace) || !statSync(absWorkspace).isDirectory()) {
      return { ok: false, reason: 'invalid-path', message: `Workspace directory does not exist: ${absWorkspace}` }
    }
  } catch {
    return { ok: false, reason: 'invalid-path', message: `Workspace directory is inaccessible: ${absWorkspace}` }
  }

  let repoRoot: string
  try {
    repoRoot = normalizeFsPath((await runGit(['-C', absWorkspace, 'rev-parse', '--show-toplevel'], execImpl)).trim())
  } catch (err) {
    // A broken checkout or a missing Git executable must not silently turn a repo into a runs/ sandbox.
    let insideRepo = false
    for (let dir = absWorkspace; ; dir = dirname(dir)) {
      if (existsSync(join(dir, '.git'))) { insideRepo = true; break }
      if (dirname(dir) === dir) break
    }
    return {
      ok: false,
      reason: insideRepo ? 'git-failed' : 'not-git-repo',
      message: err instanceof Error ? err.message : 'Not a git repository.',
    }
  }
  if (!repoRoot) {
    return { ok: false, reason: 'not-git-repo', message: 'Could not resolve git repository root.' }
  }

  const safeId = sanitizeTaskSegment(taskId)
  const worktreesRoot = join(repoRoot, '.worktrees')
  const worktreeDir = normalizeFsPath(join(worktreesRoot, `agy-board-${safeId}`))
  const branchName = `agy-board/${safeId}`
  const baseBranch = (await runGit(['-C', repoRoot, 'symbolic-ref', '--quiet', '--short', 'HEAD'], execImpl).catch(() => '')).trim()
  if (lstatSync(worktreesRoot, { throwIfNoEntry: false })?.isSymbolicLink() ||
      lstatSync(worktreeDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    return { ok: false, reason: 'unsafe-path', message: 'Refusing to follow a redirected worktree directory.' }
  }

  if (existsSync(worktreeDir)) {
    try {
      if (!await ownsCheckout(repoRoot, worktreeDir, branchName, execImpl)) {
        return { ok: false, reason: 'unsafe-path', message: 'Existing directory is not the expected task branch.' }
      }
      setDependencyLinks(repoRoot, worktreeDir)
      return {
        ok: true, repoRoot, baseBranch, worktreePath: worktreeDir, worktreeBranch: branchName, reused: true,
      }
    } catch {
      return {
        ok: false,
        reason: 'git-failed',
        message: `Existing path at ${worktreeDir} is not a valid git worktree.`,
      }
    }
  }

  mkdirSync(worktreesRoot, { recursive: true })
  let branchExists = false
  try {
    await runGit(['-C', repoRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], execImpl)
    branchExists = true
  } catch {
    branchExists = false
  }

  try {
    if (branchExists) {
      await runGit(['-C', repoRoot, 'worktree', 'add', worktreeDir, branchName], execImpl)
    } else {
      await runGit(['-C', repoRoot, 'worktree', 'add', '-b', branchName, worktreeDir], execImpl)
    }
    if (existsSync(worktreeDir)) setDependencyLinks(repoRoot, worktreeDir)
    return {
      ok: true,
      repoRoot,
      baseBranch,
      worktreePath: worktreeDir,
      worktreeBranch: branchName,
      reused: false,
    }
  } catch (err) {
    return {
      ok: false,
      reason: 'git-failed',
      message: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function getTaskWorktreeDiff(
  worktreePath: string,
  execImpl: GitExecFn = defaultGitExec,
): Promise<WorktreeDiffResult | WorktreeErrorResult> {
  const absWorktree = resolve(worktreePath)
  if (!existsSync(absWorktree)) {
    return { ok: false, reason: 'invalid-path', message: `Worktree does not exist: ${absWorktree}` }
  }
  try {
    const inside = (await runGit(['-C', absWorktree, 'rev-parse', '--is-inside-work-tree'], execImpl)).trim()
    if (inside !== 'true') {
      return { ok: false, reason: 'not-git-repo', message: `Not a git worktree: ${absWorktree}` }
    }
    const branch = (await runGit(['-C', absWorktree, 'rev-parse', '--abbrev-ref', 'HEAD'], execImpl).catch(() => '')).trim()
    const status = (await runGit(['-C', absWorktree, 'status', '--porcelain=v1', '--', '.', ':!node_modules', ':!.venv'], execImpl)).trimEnd()
    const unstaged = await runGit(['-C', absWorktree, 'diff'], execImpl)
    const staged = await runGit(['-C', absWorktree, 'diff', '--cached'], execImpl)
    let combined = [staged ? `# Staged\n${staged}` : '', unstaged ? `# Unstaged\n${unstaged}` : '']
      .filter(Boolean)
      .join('\n')
    const truncated = combined.length > MAX_DIFF_CHARS
    if (truncated) combined = combined.slice(0, MAX_DIFF_CHARS)
    return {
      ok: true,
      worktreePath: normalizeFsPath(absWorktree),
      branch,
      status,
      diff: combined,
      hasChanges: Boolean(status.trim() || combined.trim()),
      truncated,
    }
  } catch (err) {
    return {
      ok: false,
      reason: 'git-failed',
      message: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function cleanupTaskWorktree(
  workspacePath: string | undefined,
  worktreePath: string,
  branch?: string,
  force = false,
  execImpl: GitExecFn = defaultGitExec,
  assertCurrent?: () => void,
): Promise<WorktreeCleanupResult | WorktreeErrorResult> {
  const absWorktree = resolve(worktreePath)
  const dirName = basename(absWorktree)
  if (!dirName.startsWith('agy-board-')) {
    return { ok: false, reason: 'unsafe-path', message: `Refusing to remove non-agy-board path: ${absWorktree}` }
  }
  const parentRepo = workspacePath?.trim() ? resolve(workspacePath.trim()) : resolve(absWorktree, '..', '..')
  let repoRoot: string
  try {
    repoRoot = normalizeFsPath((await runGit(['-C', parentRepo, 'rev-parse', '--show-toplevel'], execImpl)).trim())
  } catch (err) {
    return {
      ok: false,
      reason: 'not-git-repo',
      message: err instanceof Error ? err.message : 'Not a git repository.',
    }
  }
  const allowedRoot = join(repoRoot, '.worktrees')
  const expected = 'agy-board/' + dirName.slice('agy-board-'.length)
  if (dirname(absWorktree) !== resolve(allowedRoot) || (branch && branch !== expected)) {
    return { ok: false, reason: 'unsafe-path', message: 'The checkout does not match the recorded task branch.' }
  }
  // A missing checkout is no longer evidence of branch ownership. Do not prune unrelated worktrees.
  if (!existsSync(absWorktree)) return { ok: true, removedPath: normalizeFsPath(absWorktree), branchDeleted: false }

  let head: string
  try {
    if (!await ownsCheckout(repoRoot, absWorktree, expected, execImpl)) {
      return { ok: false, reason: 'unsafe-path', message: 'Worktree or checked-out branch changed.' }
    }
    head = (await runGit(['-C', absWorktree, 'rev-parse', 'HEAD'], execImpl)).trim()
    if (!force && (await runGit(['-C', absWorktree, 'status', '--porcelain=v1', ...snapshotPaths], execImpl)).trim()) {
      return { ok: false, reason: 'git-failed', message: 'Save the pending changes before removing the worktree.' }
    }
  } catch (err) {
    return { ok: false, reason: 'unsafe-path', message: err instanceof Error ? err.message : String(err) }
  }
  if (!await ownsCheckout(repoRoot, absWorktree, expected, execImpl).catch(() => false)) {
    return { ok: false, reason: 'unsafe-path', message: 'Checkout changed during cleanup.' }
  }
  assertCurrent?.()
  try {
    setDependencyLinks(repoRoot, absWorktree, true)
    const removeArgs = ['-C', repoRoot, 'worktree', 'remove']
    if (force) removeArgs.push('--force')
    removeArgs.push(absWorktree)
    await runGit(removeArgs, execImpl)
  } catch (err) {
    // A locked or dirty worktree must remain usable after Git refuses removal.
    if (existsSync(absWorktree) && await ownsCheckout(repoRoot, absWorktree, expected, execImpl).catch(() => false)) {
      setDependencyLinks(repoRoot, absWorktree)
    }
    return { ok: false, reason: 'git-failed', message: err instanceof Error ? err.message : String(err) }
  }

  let branchDeleted = false
  if (branch && branch.startsWith('agy-board/')) {
    try {
      if ((await runGit(['-C', repoRoot, 'rev-parse', 'refs/heads/' + branch], execImpl)).trim() === head) {
        assertCurrent?.()
        await runGit(['-C', repoRoot, 'branch', force ? '-D' : '-d', branch], execImpl)
        branchDeleted = true
      }
    } catch {
      branchDeleted = false
    }
  }

  return {
    ok: true,
    removedPath: normalizeFsPath(absWorktree),
    branchDeleted,
  }
}

const snapshotPaths = ['--', '.', ':!node_modules', ':!.venv', ':!.worktrees']

/** User-triggered only. Build all merge trees first so conflicts leave the main checkout untouched. */
export async function mergeAcceptedBranches(
  workspace: string, accepted: ExecutionIsolation[], includeChanges: boolean, execImpl: GitExecFn = defaultGitExec,
  assertCurrent?: () => void,
): Promise<{ commit: string; branches: string[] }> {
  const git = async (root: string, ...args: string[]) => (await runGit(['-C', root, ...args], execImpl)).trim()
  const repo = realpathSync(await git(workspace, 'rev-parse', '--show-toplevel'))
  const base = await git(repo, 'symbolic-ref', '--quiet', '--short', 'HEAD')
  const initial = await git(repo, 'rev-parse', 'HEAD')
  const cleanMain = async () => {
    if (await git(repo, 'status', '--porcelain=v1', '--', '.', ':!.worktrees')) {
      throw new Error('Save local changes on the main checkout before merging.')
    }
  }
  await cleanMain()
  const branches: string[] = []
  const checkouts: Array<{ dir: string; branch: string }> = []
  // Preflight the entire selection before staging even the first branch.
  for (const isolation of accepted) {
    const { worktreePath: dir, worktreeBranch: branch } = isolation
    if (!dir || !branch || isolation.mergedAt !== undefined || isolation.baseBranch !== base ||
        !await ownsCheckout(repo, dir, branch, execImpl)) {
      throw new Error('Checkout or base branch changed since dispatch. Review the current worktree first.')
    }
    checkouts.push({ dir, branch })
  }
  let tip = initial
  const heads = new Map<string, string>()
  for (const { dir, branch } of checkouts) {
    // Preflight can be several Git operations old by the time a branch reaches the front.
    const beforeWrite = async () => {
      if (!await ownsCheckout(repo, dir, branch, execImpl)) {
        throw new Error('Checkout changed before the accepted files could be committed.')
      }
      assertCurrent?.()
    }
    if (await git(dir, 'status', '--porcelain=v1', ...snapshotPaths)) {
      if (!includeChanges) throw new Error('Commit the accepted changes first or choose to include them explicitly.')
      // Git for Windows treats an explicit ignored junction as an error even in a negative add pathspec.
      // Enumerate only real changes, preserving whitespace, deletion records and literal pathspec characters.
      const changes = await runGit(['-C', dir, 'ls-files', '-z', '--modified', '--deleted', '--others',
        '--exclude-standard', ...snapshotPaths], execImpl)
      const files = [...new Set(changes.split('\0').filter(Boolean))]
      for (let i = 0; i < files.length;) {
        let length = 0
        const batch: string[] = []
        do {
          length += files[i].length + 3
          batch.push(files[i++])
        } while (i < files.length && length + files[i].length < 16_000)
        await beforeWrite()
        await git(dir, '--literal-pathspecs', 'add', '-A', '--', ...batch)
      }
      if (await git(dir, 'diff', '--cached', '--name-only', '--', 'node_modules', '.venv', '.worktrees')) {
        throw new Error('Remove staged dependency or worktree links before merging.')
      }
      await beforeWrite()
      await git(dir, 'commit', '-m', 'Record accepted task changes')
    }
    const head = await git(dir, 'rev-parse', 'HEAD')
    if (head !== await git(repo, 'rev-parse', 'refs/heads/' + branch)) throw new Error('The task branch no longer matches its checkout.')
    branches.push(branch)
    heads.set(branch, head)
    if (tip === head) continue
    const common = await git(repo, 'merge-base', tip, head)
    if (common === head) continue
    if (common === tip) tip = head
    else {
      const tree = await git(repo, 'merge-tree', '--write-tree', tip, head)
      if (!/^[0-9a-f]{40,64}$/.test(tree)) throw new Error('Resolve the worktree conflicts before merging.')
      assertCurrent?.()
      tip = await git(repo, 'commit-tree', tree, '-p', tip, '-p', head, '-m', 'Merge accepted ' + branch)
    }
  }
  if (!branches.length) throw new Error('There are no unmerged task branches.')
  for (const { dir, branch } of checkouts) {
    if (await git(dir, 'symbolic-ref', '--quiet', 'HEAD') !== 'refs/heads/' + branch ||
        await git(dir, 'rev-parse', 'HEAD') !== heads.get(branch) ||
        await git(dir, 'status', '--porcelain=v1', ...snapshotPaths)) {
      throw new Error('A task branch changed during the merge. Review it again.')
    }
  }
  await cleanMain()
  if (await git(repo, 'rev-parse', 'HEAD') !== initial || await git(repo, 'symbolic-ref', '--quiet', '--short', 'HEAD') !== base) {
    throw new Error('The main checkout changed during review. Retry from the current revision.')
  }
  assertCurrent?.()
  if (tip !== initial) await git(repo, 'merge', '--ff-only', tip)
  return { commit: tip, branches }
}
