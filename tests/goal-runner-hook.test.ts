import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { processHookInput } from '../src/entry/hook.ts'
import { startStandaloneServer } from '../src/entry/server-core.ts'
import { HOST_LIMITS } from '../src/host/goal-runner.ts'
import { createRunnerFixture } from './runner-fixture.ts'

type Fixture = ReturnType<typeof createRunnerFixture>

async function compiledStop(fx: Fixture, conversationId: string, terminationReason: string): Promise<string> {
  const child = spawn(process.execPath, [resolve('dist/hook.mjs')], {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    env: {
      ...process.env,
      AGY_BOARD_DB_PATH: fx.paths.dbPath,
      AGY_BOARD_GEMINI_CONFIG_DIR: fx.paths.geminiConfigDir,
      AGY_BOARD_ANTIGRAVITY_DATA_DIR: fx.paths.antigravityDataDir,
    },
  })
  return new Promise((done, reject) => {
    let stdout = ''
    let errors = ''
    child.stdout.on('data', (buf) => { stdout += String(buf) })
    child.stderr.on('data', (buf) => { errors += String(buf) })
    child.on('error', reject)
    child.on('close', (code) => code === 0 ? done(stdout.trim()) : reject(new Error(errors)))
    child.stdin.end(JSON.stringify({ hookEventName: 'Stop', conversationId, terminationReason }))
  })
}

describe('Wave 2 · goal runner, wakeup and recovery', () => {
  let fx: Fixture
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => fx.cleanup())

  it('sends current details only and keeps the same session through MCP and Stop until review', async () => {
    const { service, launches, get, workspace, call, stop } = fx
    const task = service.createTask({ title: 'Progressive instructions', prompt: 'Keep the current API', workspaceId: 'fixture', subgoals: [
      { id: 'a', title: 'First', detail: 'Inspect logs', stepPrompt: 'Find slow requests', expectedRefs: ['log.txt'] },
      { id: 'b', title: 'Second', detail: 'Compare baseline', stepPrompt: 'Write delta', verifyCmd: 'node --version', dependencies: ['a'] },
    ] })
    const { conversationId } = await service.dispatchTask(task.id)
    const session = service.handleHookEvent({ hookEventName: 'SessionStart', conversationId })
    for (const prompt of [launches[0].prompt, JSON.stringify(session)]) {
      expect(prompt).toContain('Inspect logs')
      expect(prompt).toContain('Find slow requests')
      expect(prompt).toContain('log.txt')
      expect(prompt).not.toContain('Compare baseline')
    }
    expect(launches[0].prompt).toContain('Keep the current API')
    expect(stop(conversationId, { fullyIdle: false })).toEqual({ decision: 'allow' })
    expect(stop(conversationId)).toMatchObject({ decision: 'continue', reason: expect.stringContaining('Inspect logs') })
    writeFileSync(join(workspace, 'log.txt'), 'ok')
    fx.asCaller(conversationId)
    const first = await call('board_subgoal_update', { taskId: task.id, subgoalId: 'a', status: 'done' })
    expect(first.nextStep.id).toBe('b')
    for (const needle of ['Compare baseline', 'Write delta', 'node --version']) expect(first.instruction).toContain(needle)
    expect(stop(conversationId)).toMatchObject({ decision: 'continue', reason: expect.stringContaining('Write delta') })
    expect(get(task.id).executions[0].stalledCount).toBe(0)
    const last = await call('board_subgoal_update', { taskId: task.id, subgoalId: 'b', status: 'done', summary: 'Delta checked' })
    expect(last).toMatchObject({ ok: true, phase: 'needs_you', subPhase: 'review', stop: true })
    expect(last.instruction).toBeUndefined()
    expect(stop(conversationId)).toEqual({ decision: 'allow' })
    expect(get(task.id).executions[0].summary).toBe('Delta checked')
    expect(launches).toHaveLength(1)
  })

  it('stops after two empty rounds, resets with progress and ignores repeated writes of identical contents', async () => {
    const { service, get, workspace, stop } = fx
    const task = service.createTask({ title: 'No churn', workspaceId: 'fixture', subgoals: [{ title: 'Produce report' }] })
    const { conversationId } = await service.dispatchTask(task.id)
    const write = (value: string) => {
      const path = join(workspace, 'output.txt')
      writeFileSync(path, value)
      service.handleHookEvent({ hookEventName: 'PostToolUse', conversationId, toolCall: { name: 'write_file', args: { path } } })
    }
    expect(stop(conversationId).decision).toBe('continue')
    expect(stop(conversationId).decision).toBe('continue')
    expect(get(task.id).executions[0].stalledCount).toBe(1)
    write('abc')
    stop(conversationId)
    expect(get(task.id).executions[0].stalledCount).toBe(0)
    write('xyz')
    stop(conversationId)
    expect(get(task.id).executions[0].stalledCount).toBe(0)
    write('xyz')
    expect(stop(conversationId).decision).toBe('continue')
    write('xyz')
    expect(stop(conversationId)).toEqual({ decision: 'allow' })
    expect(get(task.id)).toMatchObject({ subPhase: 'blocked', executions: [{ result: 'failed', stalledCount: 2 }] })
    expect(await service.drainBatons()).toEqual([])
  })

  it.each([...HOST_LIMITS])('limits %s recovery to two clean sessions, with redacted freeze and failed interrupted rounds', async (terminationReason) => {
    const { service, get, launches, stop } = fx
    const task = service.createTask({ title: 'Budget check', workspaceId: 'fixture', subgoals: [
      { title: 'Keep working sk-REDACTME99', detail: 'Check output' },
    ] })
    let { conversationId } = await service.dispatchTask(task.id)
    for (let n = 1; n <= 2; n++) {
      expect(stop(conversationId, { terminationReason })).toEqual({ decision: 'allow' })
      const current = get(task.id)
      expect(current.executions.at(-1)?.result).toBe('failed')
      expect(current.freeze?.next).toContain('[REDACTED]')
      expect(current.freeze?.next).not.toContain('REDACTME99')
      const next = await service.drainBatons()
      expect(next).toHaveLength(1)
      conversationId = next[0]
      expect(launches.at(-1)?.prompt).toContain('Context Freeze Snapshot')
      expect(get(task.id).executions.at(-1)?.continuationCount).toBe(n)
    }
    stop(conversationId, { terminationReason })
    expect(get(task.id).subPhase).toBe('blocked')
    expect(await service.drainBatons()).toEqual([])
    expect(launches).toHaveLength(3)
  })

  it.each(['USER_CANCELED', 'ERROR', 'UNKNOWN_LIMIT'])('does not create a recovery for %s', async (terminationReason) => {
    const { service, get, stop } = fx
    const task = service.createTask({ title: 'No automatic restart', workspaceId: 'fixture', subgoals: [{ title: 'Unfinished' }] })
    const { conversationId } = await service.dispatchTask(task.id)
    expect(stop(conversationId, { terminationReason })).toEqual({ decision: 'allow' })
    expect(get(task.id).freeze).toBeUndefined()
    expect(await service.drainBatons()).toEqual([])
  })

  it('keeps the Stop decision read-only and below 10 ms without loading history or transcripts', async () => {
    const { service, db, root } = fx
    const task = service.createTask({ title: 'Stop budget', workspaceId: 'fixture',
      subgoals: Array.from({ length: 20 }, (_, i) => ({ title: 'Step ' + i, detail: 'Check step ' + i })),
    })
    const { conversationId } = await service.dispatchTask(task.id)
    // History size must not affect the decision. Only capture mutations or removals when they occur.
    const insert = db.db.prepare("INSERT INTO task_refs (id, task_id, kind, target, created_at) VALUES(?,?,'file',?,?)")
    db.inTransaction(() => {
      for (let i = 0; i < 5000; i++) insert.run('r' + i, task.id, 'data/processed/result-' + i + '.csv', i)
    })
    const input = { conversationId, transcriptPath: join(root, 'never-opened.jsonl') }
    const revision = db.getRevision()
    const timings: number[] = []
    db.db.exec('PRAGMA query_only=ON')
    try {
      for (let i = 0; i < 60; i++) {
        const before = performance.now()
        const plan = service.prepareStopHook(input)
        timings.push(performance.now() - before)
        expect(plan.decision.decision).toBe('continue')
      }
    } finally { db.db.exec('PRAGMA query_only=OFF') }
    expect(db.getRevision()).toBe(revision)
    const p95 = timings.sort((a, b) => a - b)[56]
    console.info('Stop SELECT p95 (ms)', p95.toFixed(2))
    expect(p95).toBeLessThan(10)
  })

  it('never initializes or migrates an existing database while deciding Stop', () => {
    const file = join(fx.root, 'uninitialized.db')
    const other = new DatabaseSync(file)
    try {
      const objects = () => other.prepare('SELECT name FROM sqlite_master ORDER BY name').all()
      for (const version of [0, 6]) {
        if (version) other.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY); INSERT INTO schema_migrations VALUES(6)')
        const before = objects()
        const seen: unknown[] = []
        const response = processHookInput(JSON.stringify({ hookEventName: 'Stop', conversationId: 'unrelated' }),
          { ...fx.paths, dbPath: file }, () => seen.push(objects()))
        expect(response).toEqual({ decision: 'allow' })
        expect(seen).toEqual([before])
        expect(objects()).toEqual(before)
      }
    } finally { other.close() }
  })

  it('counts changes in the middle of a report with unchanged length and identical ends', async () => {
    const { service, stop, workspace, get } = fx
    const task = service.createTask({ title: 'Adjust report totals', workspaceId: 'fixture', subgoals: [{ title: 'Compare' }] })
    const { conversationId } = await service.dispatchTask(task.id)
    const path = join(workspace, 'table.csv')
    const report = Buffer.alloc(240_000, 48)
    for (const value of [49, 50, 51]) {
      report[120_000] = value
      writeFileSync(path, report)
      service.handleHookEvent({ hookEventName: 'PostToolUse', conversationId, toolCall: { name: 'edit_file', args: { path } } })
      expect(stop(conversationId).decision).toBe('continue')
      expect(get(task.id).executions[0].stalledCount).toBe(0)
    }
  })

  it('does not count reverted files or temporary references as sustained progress', async () => {
    const { service, stop, workspace, get } = fx
    const task = service.createTask({ title: 'Review artifact set', workspaceId: 'fixture', subgoals: [{ title: 'Check outputs' }] })
    const { conversationId } = await service.dispatchTask(task.id)
    const write = (value: string) => {
      const path = join(workspace, 'artifact.csv')
      writeFileSync(path, value)
      service.handleHookEvent({ hookEventName: 'PostToolUse', conversationId, toolCall: { name: 'write_file', args: { path } } })
    }
    write('baseline')
    expect(stop(conversationId).decision).toBe('continue')
    const { ref } = service.addTaskRef(task.id, { kind: 'file', target: 'temporary.csv' })
    service.removeTaskRef(task.id, ref.id)
    expect(stop(conversationId).decision).toBe('continue')
    expect(get(task.id).executions[0].stalledCount).toBe(1)
    write('temporary')
    write('baseline')
    expect(stop(conversationId).decision).toBe('allow')
    expect(get(task.id).subPhase).toBe('blocked')
  })

  it('counts committed ref edits only for the owning branch and its parent task', async () => {
    const { service, stop, get } = fx
    const task = service.createTask({ title: 'Split outputs', workspaceId: 'fixture', runnerMode: 'parallel',
      subgoals: [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }] })
    const { branches } = await service.dispatchTask(task.id)
    const [one, two] = get(task.id).executions
    expect(branches).toHaveLength(2)
    for (const run of [one, two]) expect(stop(run.conversationId!).decision).toBe('continue')
    const { ref } = service.addTaskRef(task.id, { kind: 'file', target: 'result.csv', subgoalId: one.subgoalId })
    for (const run of [one, two]) expect(stop(run.conversationId!).decision).toBe('continue')
    expect(get(task.id).executions.map((e) => e.stalledCount)).toEqual([0, 1])
    service.removeTaskRef(task.id, ref.id)
    expect(stop(one.conversationId!).decision).toBe('continue')
    expect(get(task.id).executions[0].stalledCount).toBe(0)
  })

  it('wakes the single owner from a compiled hook in another process within 300 ms', async () => {
    const { service, paths, bridge, launches, db } = fx
    const startTimes: number[] = []
    const server = await startStandaloneServer({
      paths, port: 0, schedulerIntervalMs: 15_000,
      boardOptions: { agentBridge: { ...bridge, startConversation: async (req) => {
        startTimes.push(Date.now())
        return bridge.startConversation(req)
      } } },
    })
    try {
      const task = service.createTask({ title: 'Cross-process', workspaceId: 'fixture', subgoals: [{ title: 'Deliver' }] })
      const { conversationId } = await service.dispatchTask(task.id)
      const stale = await fetch(server.url + '/api/internal/wake-baton', {
        method: 'POST', body: JSON.stringify({ ownerId: 'stale-owner' }),
      })
      expect(await stale.json()).toEqual({ ok: false })
      const output = await compiledStop(fx, conversationId, 'MAX_INVOCATIONS')
      expect(JSON.parse(output)).toEqual({ decision: 'allow' })
      for (let i = 0; i < 60 && startTimes.length === 0; i++) await new Promise((done) => setTimeout(done, 10))
      expect(startTimes).toHaveLength(1)
      const row = db.db.prepare('SELECT created_at, state FROM task_baton_queue WHERE task_id=?').get(task.id)!
      expect(row.state).toBe('done')
      const latency = startTimes[0] - Number(row.created_at)
      console.info('Stop to owner launch (ms)', latency)
      expect(latency).toBeLessThan(300)
      await server.scheduler.tick()
      expect(launches).toHaveLength(2)
    } finally { await server.close() }
  })

  it('leaves manual and locked executions alone and prevents a child from settling its parent', async () => {
    for (const options of [{ runnerMode: 'manual' as const }, { writeGate: 'locked' as const }]) {
      const task = fx.service.createTask({ ...options, title: 'Paused', workspaceId: 'fixture', subgoals: [{ title: 'Check' }] })
      const { conversationId } = await fx.service.dispatchTask(task.id)
      fx.stop('conv-child-alone', { parentConversationId: conversationId, terminationReason: 'MAX_INVOCATIONS' })
      expect(fx.get(task.id).phase).toBe('active')
      expect(fx.stop(conversationId)).toEqual({ decision: 'allow' })
      expect(fx.get(task.id).subPhase).toBe('needs_input')
      expect(await fx.service.drainBatons()).toEqual([])
    }
  })
})
