import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOARD_MIGRATIONS } from '../src/host/db.ts'
import { parseSubgoalLines } from '../src/core/subgoals.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { startCompanionHttpServer } from '../src/entry/sidecar.ts'
import { BoardDatabase, BoardService, readHostThemeSnapshot, resolveHostPaths, type AgentBridge } from '../src/host/index.ts'

describe('Wave 1: Migration v6, taskKind/relay, step reminder sync, prep isolation, and 3-surface entrypoints', () => {
  let tmpRoot: string
  let dbPath: string
  let geminiConfigDir: string
  let agyDataDir: string
  let wsDir: string

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'agy-board-w1-'))
    dbPath = join(tmpRoot, 'board.db')
    geminiConfigDir = join(tmpRoot, 'gemini-config')
    agyDataDir = join(tmpRoot, 'gemini-antigravity')
    wsDir = join(tmpRoot, 'sample-ws')
    mkdirSync(join(geminiConfigDir, 'projects'), { recursive: true })
    mkdirSync(agyDataDir, { recursive: true })
    mkdirSync(wsDir, { recursive: true })

    writeFileSync(
      join(geminiConfigDir, 'projects', 'ws-lab.json'),
      JSON.stringify({
        id: 'ws-lab',
        name: 'Lab Repo',
        projectResources: { resources: [{ folderUri: `file:///${wsDir.replace(/\\/g, '/')}` }] },
      }),
    )
  })

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('applies Migration 0006, parses bulk [我]/[可选] subgoal lines, and persists step inspector fields', () => {
    const paths = resolveHostPaths({ dbPath, geminiConfigDir, antigravityDataDir: agyDataDir })
    const db = new BoardDatabase(paths.dbPath)
    const service = new BoardService(db, paths)

    const parsed = parseSubgoalLines('[AI] Extract convergence curve\n- [我] Calibrate probe in B302\n[可选] Export supplementary CSV')
    expect(parsed).toEqual([
      { title: 'Extract convergence curve', assignee: 'agent', required: true },
      { title: 'Calibrate probe in B302', assignee: 'human', required: true },
      { title: 'Export supplementary CSV', assignee: 'agent', required: false },
    ])

    const task = service.createTask(
      {
        title: 'BTO Hydrothermal Relay',
        taskKind: 'relay',
        trackName: 'Ferroelectric Thin Films',
        timeSlot: '14:00–17:00',
        workspaceId: 'ws-lab',
        linesText: '[AI] Compute precursor molar ratio\n[我] Load autoclave in B208\n[AI] Plot P-E hysteresis loops',
      },
      'ui',
    )

    expect(task.taskKind).toBe('relay')
    expect(task.trackName).toBe('Ferroelectric Thin Films')
    expect(task.timeSlot).toBe('14:00–17:00')
    expect(task.subgoals).toHaveLength(3)
    expect(task.subgoals[0].assignee).toBe('agent')
    expect(task.subgoals[1].assignee).toBe('human')
    expect(task.subgoals[2].assignee).toBe('agent')

    const updated = service.updateSubgoal(
      task.id,
      task.subgoals[2].id,
      {
        stepPrompt: 'Read data/0428/*.csv and render dual-column PDF',
        handoffTrigger: 'auto',
        sandboxDir: 'runs/bto-pe',
      },
      'ui',
    )
    expect(updated.subgoals[2].stepPrompt).toBe('Read data/0428/*.csv and render dual-column PDF')
    expect(updated.subgoals[2].handoffTrigger).toBe('auto')
    expect(updated.subgoals[2].sandboxDir).toBe('runs/bto-pe')

    const maxMig = db.db.prepare('SELECT MAX(version) as v FROM schema_migrations').get() as { v: number }
    db.close()
    expect(maxMig.v).toBe(BOARD_MIGRATIONS.at(-1)!.version)
  })

  it('syncs human step reminder/cycle bidirectionally with parent ScheduleRule (action: remind)', () => {
    const paths = resolveHostPaths({ dbPath, geminiConfigDir, antigravityDataDir: agyDataDir })
    const db = new BoardDatabase(paths.dbPath)
    const service = new BoardService(db, paths)

    const task = service.createTask(
      {
        title: 'PFM Temperature Booking',
        taskKind: 'human',
        humanSubKind: 'schedule',
        workspaceId: 'ws-lab',
        subgoals: [{ title: 'Measure #04/#05 hysteresis loops', assignee: 'human', required: true }],
      },
      'ui',
    )
    const sgId = task.subgoals[0].id

    const afterStepEdit = service.updateSubgoal(
      task.id,
      sgId,
      { reminderTime: '19:00', remindCycle: 'weekdays', timeSlot: '19:30–21:00', stepNote: 'Room B302' },
      'ui',
    )
    expect(afterStepEdit.schedule?.enabled).toBe(true)
    expect(afterStepEdit.schedule?.action).toBe('remind')
    expect(afterStepEdit.schedule?.mode).toBe('cron')
    expect(afterStepEdit.schedule?.cron).toBe('0 19 * * 1-5')
    expect(afterStepEdit.reminderAt).toBeDefined()
    expect(afterStepEdit.timeSlot).toBe('19:30–21:00')
    expect(afterStepEdit.subgoals[0].stepNote).toBe('Room B302')

    const afterParentEdit = service.setTaskSchedule(
      task.id,
      { enabled: true, action: 'remind', mode: 'cron', cron: '30 17 * * *', atHour: 17, atMinute: 30 },
      'ui',
    )
    expect(afterParentEdit.subgoals[0].reminderTime).toBe('17:30')
    expect(afterParentEdit.subgoals[0].remindCycle).toBe('daily')

    const cleared = service.updateSubgoal(task.id, sgId, { reminderTime: null }, 'ui')
    expect(cleared.schedule?.enabled).toBe(false)
    expect(cleared.reminderAt).toBeUndefined()
    db.close()
  })

  it('advances relay tasks to needs_you/human_turn and auto-dispatches next agent baton when handoffTrigger=auto', async () => {
    const paths = resolveHostPaths({ dbPath, geminiConfigDir, antigravityDataDir: agyDataDir })
    const db = new BoardDatabase(paths.dbPath)
    const startedPrompts: string[] = []
    const mockBridge: AgentBridge = {
      startConversation: vi.fn(async (opts) => {
        startedPrompts.push(opts.prompt)
        return { conversationId: 'conv-relay-next-1', raw: {} }
      }),
      sendMessage: vi.fn(async () => ({ conversationId: 'conv-relay-next-1', raw: {} })),
      getConversationMetadata: vi.fn(async () => ({})),
      jumpToConversation: vi.fn(async (conversationId: string) => ({ ok: true, conversationId, method: 'cdp' as const, message: 'ok' })),
    }
    const service = new BoardService(db, paths, { agentBridge: mockBridge })

    const task = service.createTask(
      {
        title: '3-Baton Relay',
        taskKind: 'relay',
        workspaceId: 'ws-lab',
        subgoals: [
          { id: 'b1', title: 'Baton 1 AI', assignee: 'agent', required: true },
          { id: 'b2', title: 'Baton 2 Human', assignee: 'human', required: true, reminderTime: '14:00', remindCycle: 'once' },
          { id: 'b3', title: 'Baton 3 AI Auto', assignee: 'agent', required: true, handoffTrigger: 'auto', stepPrompt: 'Plot final chart' },
        ],
      },
      'ui',
    )

    // Complete baton 1 -> stops at needs_you / human_turn for baton 2
    const atHuman = await service.updateSubgoalAndHandoff(task.id, 'b1', { status: 'done' }, 'ui')
    expect(atHuman.task.phase).toBe('needs_you')
    expect(atHuman.task.subPhase).toBe('human_turn')
    expect(atHuman.dispatchedConversationId).toBeUndefined()

    // Complete human baton 2 -> triggers auto-dispatch of baton 3
    const atAutoAi = await service.updateSubgoalAndHandoff(task.id, 'b2', { status: 'done' }, 'ui')
    expect(atAutoAi.dispatchedConversationId).toBe('conv-relay-next-1')
    expect(atAutoAi.task.phase).toBe('active')
    expect(startedPrompts[0]).toContain('Plot final chart')
    db.close()
  })

  it('isolates prep conversations so Stop hook captures summary without altering human task ownership or phase', async () => {
    const paths = resolveHostPaths({ dbPath, geminiConfigDir, antigravityDataDir: agyDataDir })
    const db = new BoardDatabase(paths.dbPath)
    const mockBridge: AgentBridge = {
      startConversation: vi.fn(async () => ({ conversationId: 'conv-prep-99', raw: {} })),
      sendMessage: vi.fn(async () => ({ conversationId: 'conv-prep-99', raw: {} })),
      getConversationMetadata: vi.fn(async () => ({})),
      jumpToConversation: vi.fn(async (conversationId: string) => ({ ok: true, conversationId, method: 'cdp' as const, message: 'ok' })),
    }
    const service = new BoardService(db, paths, { agentBridge: mockBridge })

    const humanTask = service.createTask(
      {
        title: 'Wet Lab Experiment',
        taskKind: 'human',
        humanSubKind: 'schedule',
        workspaceId: 'ws-lab',
        subgoals: [{ title: 'Run synthesis', assignee: 'human', required: true }],
      },
      'ui',
    )

    const prepRes = await service.dispatchPrepConversation(humanTask.id, {
      prompt: 'Calculate Ba(OH)2 and TiO2 molar weights for 20mL.',
    })
    expect(prepRes.conversationId).toBe('conv-prep-99')
    expect(prepRes.task.phase).toBe('todo')
    expect(prepRes.task.taskKind).toBe('human')
    expect(prepRes.task.conversations.some((c) => c.conversationId === 'conv-prep-99' && c.role === 'prep')).toBe(true)

    const transcriptPath = join(tmpRoot, 'prep-transcript.jsonl')
    writeFileSync(
      transcriptPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Use 0.725 g Ba(OH)2·8H2O and 0.160 g TiO2.' }) + '\n',
    )
    service.handleHookEvent({
      hookEventName: 'Stop',
      conversationId: 'conv-prep-99',
      transcriptPath,
      fullyIdle: true,
    })

    const afterStop = service.getTask(humanTask.id)!
    expect(afterStop.phase).toBe('todo')
    expect(afterStop.taskKind).toBe('human')
    expect(afterStop.conversations.find((c) => c.conversationId === 'conv-prep-99')?.summary).toContain('0.725 g')
    db.close()
  })

  it('declares SIDEBAR first and AUX_PANE second in sidecar.json, reads hostThemeSnapshot, and serves companion standalone HTTP', async () => {
    const repoRoot = resolve(import.meta.dirname, '..')
    const sidecarCfg = JSON.parse(readFileSync(join(repoRoot, 'sidecars/board/sidecar.json'), 'utf8')) as {
      ui_config: { views: Array<{ entrypoint: string; path: string }> }
    }
    expect(sidecarCfg.ui_config.views[0].entrypoint).toBe('SIDECAR_UI_ENTRYPOINT_SIDEBAR')
    expect(sidecarCfg.ui_config.views[0].path).toBe('/?surface=sidebar')
    expect(sidecarCfg.ui_config.views[1].entrypoint).toBe('SIDECAR_UI_ENTRYPOINT_AUX_PANE')
    expect(sidecarCfg.ui_config.views[1].path).toBe('/?surface=aux')

    writeFileSync(
      join(geminiConfigDir, 'config.json'),
      JSON.stringify({
        userSettings: {
          themeMode: 'THEME_MODE_DARK',
          darkPreset: 'Tokyo Night',
          customThemeSeedsDark: { background: '#1A1B26', foregroundOverride: '#C0CAF5', primary: '#7AA2F7' },
        },
      }),
    )
    const themeSnap = readHostThemeSnapshot(geminiConfigDir)
    expect(themeSnap.mode).toBe('dark')
    expect(themeSnap.darkPreset).toBe('tokyo-night')
    expect(themeSnap.darkCustom?.accent).toBe('#7AA2F7')

    const paths = resolveHostPaths({ dbPath, geminiConfigDir, antigravityDataDir: agyDataDir })
    const db = new BoardDatabase(paths.dbPath)
    const service = new BoardService(db, paths)
    const companion = await startCompanionHttpServer({
      service,
      publicDir: join(repoRoot, 'sidecars', 'board', 'public'),
      preferredPort: 0,
    })
    try {
      const routes = buildBoardApiRoutes(service, { getStandaloneUrl: () => companion.url })
      const revHandler = routes.find((r) => r.path === '/api/revision')!.handler
      const revRes = revHandler({}) as { hostThemeSnapshot?: { darkPreset?: string }; standaloneUrl?: string }
      expect(revRes.hostThemeSnapshot?.darkPreset).toBe('tokyo-night')
      expect(revRes.standaloneUrl).toBe(companion.url)

      const res = await fetch(`${companion.url}/api/health`)
      expect(res.status).toBe(200)
    } finally {
      await companion.close()
      db.close()
    }
  })
})
