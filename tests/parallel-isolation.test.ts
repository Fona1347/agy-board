import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acceptedWorktrees } from '../src/core/accepted-work.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { cleanupTaskWorktree, ensureTaskWorktree, mergeAcceptedBranches, type GitExecFn } from '../src/host/worktree.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Wave 4 · physical separation and dependency barriers', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  function git(...args: string[]) {
    return execFileSync('git', ['-C', fx.workspace, ...args], { encoding: 'utf8', windowsHide: true }).trim()
  }

  function initRepo() {
    git('init', '-b', 'main')
    git('config', 'user.name', 'Board Test')
    git('config', 'user.email', 'board@example.invalid')
    writeFileSync(join(fx.workspace, '.gitignore'), '.worktrees/\nnode_modules/\n.venv/\n')
    writeFileSync(join(fx.workspace, 'base.txt'), 'base\n')
    git('add', '.')
    git('commit', '-m', 'Fixture base')
  }

  async function parallel(joinStep = true) {
    const task = fx.service.createTask({
      title: 'Compare results', workspaceId: 'fixture', runnerMode: 'parallel', subgoals: [
        { id: 'left', title: 'Left', expectedRefs: ['left.txt'] },
        { id: 'right', title: 'Right', expectedRefs: ['right.txt'] },
        ...(joinStep ? [{ id: 'sum', title: 'Compare', dependencies: ['left', 'right'], expectedRefs: ['sum.txt'] }] : []),
      ],
    })
    const dispatch = await fx.service.dispatchTask(task.id)
    expect(dispatch.branches).toHaveLength(2)
    expect(fx.launches).toHaveLength(2)
    const running = fx.get(task.id).executions.filter((e) => !e.endedAt)
    expect(running).toHaveLength(2)
    expect(new Set(running.map((e) => e.planRevision)).size).toBe(1)
    const left = running.find((e) => e.subgoalId === 'left')!
    const right = running.find((e) => e.subgoalId === 'right')!
    return { taskId: task.id, left, right }
  }

  function pre(conversationId: string, path: string, child = false) {
    return fx.service.handleHookEvent({
      hookEventName: 'PreToolUse', conversationId: child ? 'child-worker' : conversationId,
      parentConversationId: child ? conversationId : undefined, toolCall: { name: 'write_to_file', args: { TargetFile: path } },
    }).decision
  }

  it('accepts human handoffs only from the app and keeps the next branch gated', async () => {
    const task = fx.service.createTask({ title: 'Review inputs', taskKind: 'relay', workspaceId: 'fixture', subgoals: [
      { id: 'human', title: 'Confirm', assignee: 'human' },
      { id: 'next', title: 'Analyze', dependencies: ['human'] },
    ] })
    const args = { taskId: task.id, subgoalId: 'human', status: 'done', planReceipt: task.planReceipt }
    expect((await fx.call('board_subgoal_update', args)).ok).toBe(false)
    expect((await fx.call('board_app_human_step', { ...args, subgoalId: 'next' })).ok).toBe(false)
    expect((await fx.call('board_app_human_step', args)).ok).toBe(true)
    expect(fx.get(task.id).subgoals.map((s) => s.status)).toEqual(['done', 'open'])
    expect(fx.launches).toHaveLength(0)
  })

  it('requires the displayed command revision on the board and inline approval paths', async () => {
    const routes = buildBoardApiRoutes(fx.service)
    const create = routes.find((route) => route.path === '/api/tasks/create')!.handler
    const ready = routes.find((route) => route.path === '/api/tasks/transition')!.handler
    const { task } = await create({ title: 'Review', workspaceId: 'fixture',
      subgoals: [{ id: 'check', title: 'Check', verifyCmd: 'node --version' }],
    }) as { task: ReturnType<typeof fx.get> }
    expect(task.subPhase).toBe('draft')
    const old = { taskId: task.id, approvalDigest: task.approvalDigest }
    expect(old.approvalDigest).toMatch(/^[a-f0-9]{64}$/)
    const update = fx.service.updateSubgoal(task.id, 'check', { verifyCmd: 'node --help' }, 'mcp')
    expect(update.approvalDigest).not.toBe(old.approvalDigest)
    for (const args of [old, { taskId: task.id }]) {
      expect(() => ready({ ...args, phase: 'todo', subPhase: 'ready' })).toThrow(/approval-changed/)
      for (const tool of ['board_app_approve_draft', 'board_app_approve_and_dispatch']) {
        expect((await fx.call(tool, args)).ok).toBe(false)
      }
    }
    expect(fx.launches).toHaveLength(0)
    expect(fx.get(task.id).approvedAt).toBeUndefined()
    const current = { taskId: task.id, approvalDigest: update.approvalDigest, planReceipt: update.planReceipt }
    expect((await fx.call('board_app_approve_draft', current)).ok).toBe(true)
    expect(fx.get(task.id).subPhase).toBe('ready')
    const withdrawn = fx.service.transitionPhase(task.id, 'todo', { subPhase: 'draft' })
    expect(() => ready({ ...current, phase: 'todo', subPhase: 'ready' })).toThrow(/approval-changed/)
    expect(ready({ ...current, planReceipt: withdrawn.planReceipt, phase: 'todo', subPhase: 'ready' }))
      .toMatchObject({ task: { subPhase: 'ready' } })
  })

  it('rejects a reused conversation ID instead of assigning two active tasks to one conversation', async () => {
    const first = fx.service.createTask({ title: 'First', workspaceId: 'fixture' })
    const second = fx.service.createTask({ title: 'Second', workspaceId: 'fixture' })
    fx.bridge.startConversation = async () => ({ conversationId: 'shared-caller', raw: {} })
    await fx.service.dispatchTask(first.id)
    await expect(fx.service.dispatchTask(second.id)).rejects.toThrow(/session-busy|already assigned/)
    expect(fx.get(second.id).executions.every((e) => e.endedAt && e.result === 'failed')).toBe(true)
    expect(fx.get(first.id).executions.at(-1)?.endedAt).toBeUndefined()
  })

  it('keeps the fence after archival and blocks indirect tools that cannot prove their target', async () => {
    const { taskId, left, right } = await parallel()
    const root = left.isolation!.sandboxDir!
    const path = join(root, 'test.txt')
    expect(fx.service.handleHookEvent({
      hookEventName: 'PreToolUse', conversationId: left.conversationId,
      toolCall: { name: 'mcp_other_write_file', args: { path: join(right.isolation!.sandboxDir!, 'bad.txt') } },
    }).decision).toBe('deny')
    fx.asCaller(left.conversationId)
    expect((await fx.call('board_update', { taskId, nextAction: 'Cross-branch edit' })).ok).toBe(false)
    expect(() => fx.service.archiveTask(taskId)).toThrow(/execution-open/)
    for (const branch of [left, right]) fx.stop(branch.conversationId!, { terminationReason: 'USER_CANCELLED' })
    fx.service.archiveTask(taskId)
    expect(pre(left.conversationId!, path)).toBe('deny')
  })

  it('reads the sibling completion under the same lock that decides to enqueue a join', async () => {
    const task = fx.service.createTask({
      title: 'Race to join', workspaceId: 'fixture', runnerMode: 'parallel',
      subgoals: [{ id: 'a', title: 'First' }, { id: 'b', title: 'Second' },
        { id: 'join', title: 'Join', dependencies: ['a', 'b'] }],
    })
    await fx.service.dispatchTask(task.id)
    const other = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    const sibling = new BoardService(other, fx.paths, { agentBridge: fx.bridge })
    // Reproduce a second process committing immediately before this process acquires the write lock.
    const transaction = fx.db.inTransaction.bind(fx.db)
    fx.db.inTransaction = (fn) => {
      fx.db.inTransaction = transaction
      sibling.updateSubgoal(task.id, 'b', { status: 'done' })
      return transaction(fn)
    }
    try {
      fx.service.updateSubgoal(task.id, 'a', { status: 'done' })
      expect(fx.get(task.id).subgoals.map((s) => s.status)).toEqual(['done', 'done', 'open'])
      expect(await fx.service.drainBatons()).toHaveLength(1)
      expect(await sibling.drainBatons()).toEqual([])
      expect(fx.get(task.id).executions.at(-1)?.subgoalId).toBe('join')
    } finally {
      fx.db.inTransaction = transaction
      other.close()
    }
  })

  it('continues only the exhausted branch without stalling the other worker or losing the join', async () => {
    const { taskId, left, right } = await parallel()
    fx.stop(left.conversationId!, { terminationReason: 'MAX_INVOCATIONS' })
    expect(fx.get(taskId)).toMatchObject({ phase: 'active', subPhase: 'running' })
    expect(fx.stop(right.conversationId!).decision).toBe('continue')
    writeFileSync(join(right.isolation!.sandboxDir!, 'right.txt'), 'ready')
    await fx.service.updateSubgoalAndHandoff(taskId, 'right', { status: 'done' })
    expect(fx.get(taskId).subPhase).not.toBe('blocked')
    expect(await fx.service.drainBatons()).toHaveLength(1)
    const continued = fx.get(taskId).executions.at(-1)!
    expect(continued).toMatchObject({ subgoalId: 'left', continuationCount: 1, isolation: left.isolation })
    writeFileSync(join(continued.isolation!.sandboxDir!, 'left.txt'), 'ready')
    await fx.service.updateSubgoalAndHandoff(taskId, 'left', { status: 'done' })
    expect(await fx.service.drainBatons()).toHaveLength(1)
    expect(fx.get(taskId).executions.at(-1)?.subgoalId).toBe('sum')
  })

  it('parks a manual gate on an agent card and waits for an explicit human confirmation', async () => {
    const task = fx.service.createTask({ title: 'Manual sign-off', workspaceId: 'fixture', subgoals: [
      { id: 'compute', title: 'Compute' },
      { id: 'sign', title: 'Sign', gateMode: 'manual', dependencies: ['compute'] },
    ] })
    const { conversationId } = await fx.service.dispatchTask(task.id)
    await fx.service.updateSubgoalAndHandoff(task.id, 'compute', { status: 'done' }, 'mcp')
    expect(fx.get(task.id)).toMatchObject({ phase: 'needs_you', subPhase: 'human_turn' })
    fx.stop(conversationId)
    expect(fx.get(task.id).subPhase).toBe('human_turn')
    await expect(fx.service.updateSubgoalAndHandoff(task.id, 'sign', { status: 'done' }, 'mcp'))
      .rejects.toThrow(/human-override-required/)
    const { task: signed } = await fx.service.updateSubgoalAndHandoff(task.id, 'sign', { status: 'done' })
    expect(signed.subPhase).toBe('review')
    expect(await fx.service.drainBatons()).toEqual([])
  })

  it('respects the manual runner even when a relay explicitly requests an automatic next turn', async () => {
    const task = fx.service.createTask({ title: 'Manual relay', workspaceId: 'fixture', taskKind: 'relay',
      runnerMode: 'manual', subgoals: [
        { id: 'human', title: 'Confirm', assignee: 'human' },
        { id: 'next', title: 'Check', handoffTrigger: 'auto', dependencies: ['human'] },
      ] })
    await fx.service.updateSubgoalAndHandoff(task.id, 'human', { status: 'done' })
    expect(fx.get(task.id).subPhase).toBe('ready')
    expect(await fx.service.drainBatons()).toEqual([])
    expect(fx.launches).toHaveLength(0)
  })

  it('never accepts output from a previous isolated directory after changing the step folder', async () => {
    const task = fx.service.createTask({ title: 'Check folder', workspaceId: 'fixture', runnerMode: 'parallel',
      subgoals: [{ id: 'output', title: 'Export', expectedRefs: ['output.txt'] }] })
    await fx.service.dispatchTask(task.id)
    const dir = fx.get(task.id).executions.at(-1)!.isolation!.sandboxDir!
    writeFileSync(join(dir, 'output.txt'), 'stale')
    expect(() => fx.service.updateTask(task.id, { runnerMode: 'manual' })).toThrow(/isolation-running/)
    fx.service.updateSubgoal(task.id, 'output', { sandboxDir: 'different' })
    await expect(fx.service.updateSubgoalAndHandoff(task.id, 'output', { status: 'done' }))
      .rejects.toThrow(/gate-failed|gate-outside-workspace/)
    const step = fx.get(task.id).subgoals[0]
    expect(step.status).not.toBe('done')
    expect(step.lastGateReceipt?.passed).toBe(false)
  })

  it('waits for all active workers before accepting a parallel final review', async () => {
    const task = fx.service.createTask({ title: 'Branches', workspaceId: 'fixture', runnerMode: 'parallel', subgoals: [
      { id: 'work', title: 'Calculate' }, { id: 'audit', title: 'Review', gateMode: 'review' },
    ] })
    await fx.service.dispatchTask(task.id, { subgoalId: 'work' })
    await expect(fx.service.updateSubgoalAndHandoff(task.id, 'audit', { status: 'done' }))
      .rejects.toThrow(/execution-open/)
    await expect(fx.service.dispatchTask(task.id, { subgoalId: 'audit' })).rejects.toThrow(/execution-open/)
    expect(fx.get(task.id).subgoals[1].status).toBe('open')
    expect(await fx.service.drainBatons()).toEqual([])
  })

  it('separates non-Git roots, rejects junction escapes and cross-step writes, joins once with both inputs', async () => {
    const { taskId, left, right } = await parallel()
    const a = left.isolation!.sandboxDir!
    const b = right.isolation!.sandboxDir!
    expect(a).not.toBe(b)
    expect(a).toContain(join('runs', 'bc-'))
    expect(pre(left.conversationId!, join(a, 'left.txt'))).toBe('allow')
    expect(pre(left.conversationId!, join(b, 'right.txt'))).toBe('deny')
    expect(pre(left.conversationId!, join(b, 'right.txt'), true)).toBe('deny')
    expect(pre(left.conversationId!, join(fx.workspace, 'root.txt'))).toBe('deny')
    symlinkSync(b, join(a, 'junction'), 'junction')
    expect(pre(left.conversationId!, join(a, 'junction', 'out.txt'))).toBe('deny')
    expect(fx.service.handleHookEvent({
      hookEventName: 'PreToolUse', conversationId: left.conversationId, toolCall: { name: 'run_command', args: {} },
    }).decision).toBe('deny')
    await expect(fx.service.dispatchTask(taskId, { subgoalId: 'left' })).rejects.toThrow(/execution-open/)
    await expect(fx.service.dispatchTask(taskId, { subgoalId: 'sum' })).rejects.toThrow(/subgoal-blocked/)
    fx.asCaller(left.conversationId)
    expect((await fx.call('board_subgoal_update', { taskId, subgoalId: 'right', status: 'done' })).ok).toBe(false)
    writeFileSync(join(a, 'left.txt'), 'a')
    const result = await fx.call('board_subgoal_update', { taskId, subgoalId: 'left', status: 'done' })
    expect(result).toMatchObject({ ok: true, stop: true })
    expect(pre(left.conversationId!, join(a, 'another.txt'))).toBe('deny')
    expect(await fx.service.drainBatons()).toEqual([])
    fx.stop(left.conversationId!)
    expect(fx.get(taskId).executions.find((e) => e.id === right.id)?.endedAt).toBeUndefined()
    fx.asCaller(right.conversationId)
    writeFileSync(join(b, 'right.txt'), 'b')
    expect((await fx.call('board_subgoal_update', { taskId, subgoalId: 'right', status: 'done' })).ok).toBe(true)
    expect(await fx.service.drainBatons()).toHaveLength(1)
    expect(await fx.service.drainBatons()).toEqual([])
    expect(fx.launches[2].prompt).toContain(a)
    expect(fx.launches[2].prompt).toContain(b)
    const downstream = fx.get(taskId).executions.at(-1)!
    expect(downstream.subgoalId).toBe('sum')
    writeFileSync(join(downstream.isolation!.sandboxDir!, 'sum.txt'), 'a+b')
    await fx.service.updateSubgoalAndHandoff(taskId, 'sum', { status: 'done' })
    expect(fx.get(taskId).subPhase).toBe('review')
  })

  it('isolates Git branches with shared dependencies and only merges locally after acceptance', async () => {
    initRepo()
    for (const name of ['node_modules', '.venv']) mkdirSync(join(fx.workspace, name))
    const { taskId, left, right } = await parallel(false)
    expect(left.isolation?.worktreeBranch).not.toBe(right.isolation?.worktreeBranch)
    for (const run of [left, right]) {
      const dir = run.isolation!.worktreePath!
      for (const name of ['node_modules', '.venv']) {
        expect(realpathSync(join(dir, name))).toBe(realpathSync(join(fx.workspace, name)))
        expect(pre(run.conversationId!, join(dir, name, 'target.txt'))).toBe('deny')
      }
      writeFileSync(join(dir, run.subgoalId + '.txt'), run.subgoalId!)
      await fx.service.updateSubgoalAndHandoff(taskId, run.subgoalId!, { status: 'done' })
    }
    expect(fx.get(taskId).subPhase).toBe('review')
    expect(existsSync(join(fx.workspace, 'left.txt'))).toBe(false)
    await expect(fx.service.mergeAcceptedWork(taskId, true)).rejects.toThrow(/acceptance-required/)
    fx.service.transitionPhase(taskId, 'closed', { subPhase: 'done' })
    await expect(fx.service.mergeAcceptedWork(taskId)).rejects.toThrow(/Commit/)
    const merged = await fx.service.mergeAcceptedWork(taskId, true)
    expect(merged.branches).toHaveLength(2)
    expect(git('rev-parse', 'HEAD')).toBe(merged.commit)
    expect(git('status', '--porcelain')).toBe('')
    expect(readFileSync(join(fx.workspace, 'left.txt'), 'utf8').trim()).toBe('left')
    expect(readFileSync(join(fx.workspace, 'right.txt'), 'utf8').trim()).toBe('right')
    expect(merged.task.executions.every((e) => e.isolation?.mergedAt)).toBe(true)
  }, 30_000)

  it('merges only the current accepted steps and rechecks the plan before writing any branch', async () => {
    initRepo()
    const initial = git('rev-parse', 'HEAD')
    const { taskId, left, right } = await parallel(false)
    for (const e of [left, right]) {
      writeFileSync(join(e.isolation!.worktreePath!, e.subgoalId + '.txt'), e.subgoalId!)
      await fx.service.updateSubgoalAndHandoff(taskId, e.subgoalId!, { status: 'done' })
    }
    const first = fx.service.transitionPhase(taskId, 'closed', { subPhase: 'done' })
    const route = buildBoardApiRoutes(fx.service).find(r => r.path === '/api/tasks/worktree/merge')!
    const merge = async (planReceipt?: string) => route.handler({ taskId, includeChanges: true, planReceipt })
    await expect(merge()).rejects.toThrow(/approval-changed/)
    const pending = merge(first.planReceipt)
    fx.service.updateTask(taskId, { userNotes: 'Recheck the left branch' })
    await expect(pending).rejects.toThrow(/approval-changed/)
    await expect(merge(first.planReceipt)).rejects.toThrow(/approval-changed/)
    expect(git('rev-parse', 'HEAD')).toBe(initial)
    expect(git('rev-parse', left.isolation!.worktreeBranch!)).toBe(initial)
    const leftDir = left.isolation!.worktreePath!
    expect(git('-C', leftDir, 'diff', '--cached', '--name-only')).toBe('')
    const changed = fx.get(taskId)
    const failed = { ...left, id: 'failed', result: 'failed' as const, endedAt: Date.now() }
    expect(acceptedWorktrees({ ...changed, executions: [...changed.executions, failed] })
      .map(e => e.subgoalId)).toEqual(['right'])
    fx.service.transitionPhase(taskId, 'todo', { subPhase: 'ready', force: true })
    fx.service.deleteSubgoal(taskId, 'left')
    const renewed = fx.service.transitionPhase(taskId, 'closed', { subPhase: 'done' })
    await expect(merge(changed.planReceipt)).rejects.toThrow(/approval-changed/)
    await merge(renewed.planReceipt)
    const merged = fx.get(taskId)
    expect(merged.executions.filter(e => e.isolation?.mergedAt).map(e => e.subgoalId)).toEqual(['right'])
    expect(existsSync(join(fx.workspace, 'left.txt'))).toBe(false)
    expect(readFileSync(join(fx.workspace, 'right.txt'), 'utf8')).toBe('right')
    expect(acceptedWorktrees(merged)).toEqual([])
    await expect(merge(renewed.planReceipt)).rejects.toThrow(/approval-changed/)
  }, 30_000)

  it('preflights every checkout before staging the first accepted branch', async () => {
    initRepo()
    const initial = git('rev-parse', 'HEAD')
    const { taskId, left, right } = await parallel(false)
    for (const e of [left, right]) {
      writeFileSync(join(e.isolation!.worktreePath!, e.subgoalId + '.txt'), e.subgoalId!)
      await fx.service.updateSubgoalAndHandoff(taskId, e.subgoalId!, { status: 'done' })
    }
    const accepted = fx.service.transitionPhase(taskId, 'closed', { subPhase: 'done' })
    const [first, second] = acceptedWorktrees(accepted)
    git('-C', second.isolation.worktreePath, 'switch', '-q', '-c', 'unrelated')
    await expect(fx.service.mergeAcceptedWork(taskId, true)).rejects.toThrow(/branch changed/)
    expect(git('rev-parse', first.isolation.worktreeBranch)).toBe(initial)
    expect(git('-C', first.isolation.worktreePath, 'diff', '--cached', '--name-only')).toBe('')
    expect(git('rev-parse', 'HEAD')).toBe(initial)
  }, 30_000)

  it('preserves pending files and linked dependencies after failed cleanup and refuses a switched branch', async () => {
    initRepo()
    const deps = join(fx.workspace, 'node_modules')
    mkdirSync(deps)
    const { service, get } = fx
    const { id } = service.createTask({ title: 'Verify files', workspaceId: 'fixture', useWorktree: true })
    const { task } = await service.dispatchTask(id)
    service.settleExecution(id, 'succeeded')
    const dir = task.worktreePath!
    const keep = join(dir, 'pending.txt')
    writeFileSync(keep, 'keep')
    await expect(service.cleanupTaskWorktree(id)).rejects.toThrow(/worktree-cleanup-failed/)
    expect(realpathSync(join(dir, 'node_modules'))).toBe(realpathSync(deps))
    const pending = service.cleanupTaskWorktree(id, true, 'ui', get(id).planReceipt)
    service.updateTask(id, { userNotes: 'Check again' })
    await expect(pending).rejects.toThrow(/approval-changed/)
    git('-C', dir, 'switch', '-q', '-c', 'unrelated')
    await expect(service.cleanupTaskWorktree(id, true)).rejects.toThrow(/worktree-cleanup-failed/)
    expect(readFileSync(keep, 'utf8')).toBe('keep')
    expect(realpathSync(join(dir, 'node_modules'))).toBe(realpathSync(deps))
    expect(get(id).worktreePath).toBe(dir)
  }, 30_000)

  it.each(['list', 'stage', 'remove'])('does not commit or remove an unrelated checkout after a switch during %s', async action => {
    initRepo()
    const before = git('rev-parse', 'HEAD')
    const checkout = await ensureTaskWorktree(fx.workspace, 'report')
    if (!checkout.ok) throw new Error(checkout.message)
    const dir = checkout.worktreePath
    writeFileSync(join(dir, 'pending.txt'), 'keep')
    let switched = false
    const execute: GitExecFn = async (file, args, options) => {
      const stdout = execFileSync(file, args, options)
      if (!switched && args[1] === dir && (
        action === 'list' && args.includes('ls-files') ||
        action === 'stage' && args.includes('--cached') ||
        action === 'remove' && args.includes('rev-parse') && args.at(-1) === 'HEAD'
      )) {
        git('-C', dir, 'switch', '-q', '-c', 'unrelated')
        switched = true
      }
      return { stdout, stderr: '' }
    }
    if (action === 'remove') {
      const result = await cleanupTaskWorktree(fx.workspace, dir, checkout.worktreeBranch, true, execute)
      expect(result.ok).toBe(false)
    } else {
      await expect(mergeAcceptedBranches(fx.workspace, [checkout], true, execute)).rejects.toThrow(/Checkout changed/)
    }
    expect(switched).toBe(true)
    expect(git('-C', dir, 'rev-parse', 'HEAD')).toBe(before)
    expect(readFileSync(join(dir, 'pending.txt'), 'utf8')).toBe('keep')
    if (action === 'list') expect(git('-C', dir, 'diff', '--cached', '--name-only')).toBe('')
    expect(git('rev-parse', 'HEAD')).toBe(before)
  })

  it('leaves the primary checkout unchanged if the branches conflict', async () => {
    initRepo()
    const before = git('rev-parse', 'HEAD')
    const { taskId, left, right } = await parallel(false)
    for (const run of [left, right]) {
      const dir = run.isolation!.worktreePath!
      writeFileSync(join(dir, 'base.txt'), run.subgoalId!)
      writeFileSync(join(dir, run.subgoalId + '.txt'), 'pass')
      await fx.service.updateSubgoalAndHandoff(taskId, run.subgoalId!, { status: 'done' })
    }
    fx.service.transitionPhase(taskId, 'closed', { subPhase: 'done' })
    await expect(fx.service.mergeAcceptedWork(taskId, true)).rejects.toThrow()
    expect(git('rev-parse', 'HEAD')).toBe(before)
    expect(git('status', '--porcelain')).toBe('')
    expect(readFileSync(join(fx.workspace, 'base.txt'), 'utf8').trim()).toBe('base')
    expect(fx.get(taskId).executions.every((e) => !e.isolation?.mergedAt)).toBe(true)
  }, 30_000)
})
