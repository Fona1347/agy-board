import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  MCP_APP_CARD_URI,
  MCP_APP_MIME_TYPE,
  createBoardMcpServer,
  renderMcpAppCardHtml,
} from '../src/entry/mcp.ts'
import { BOARD_MIGRATIONS } from '../src/host/db.ts'
import { startStandaloneServer, type StandaloneServerHandle } from '../src/entry/sidecar.ts'
import {
  BoardDatabase,
  BoardService,
  FOCUS_REQUEST_META_KEY,
  resolveHostPaths,
} from '../src/host/index.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const MCP_BUNDLE = join(REPO_ROOT, 'dist', 'mcp.mjs')

describe('MCP App interactive card, board_create UI attachment, and cross-process board focus', () => {
  let tmpRoot: string
  let dbPath: string
  let geminiConfigDir: string
  let agyDataDir: string
  let wsDir: string
  let serverHandle: StandaloneServerHandle | undefined

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'agy-board-mcp-card-'))
    dbPath = join(tmpRoot, 'board.db')
    geminiConfigDir = join(tmpRoot, 'gemini-config')
    agyDataDir = join(tmpRoot, 'gemini-antigravity')
    wsDir = join(tmpRoot, 'sample-ws')
    mkdirSync(join(geminiConfigDir, 'projects'), { recursive: true })
    mkdirSync(agyDataDir, { recursive: true })
    mkdirSync(wsDir, { recursive: true })

    writeFileSync(
      join(geminiConfigDir, 'projects', 'ws-card.json'),
      JSON.stringify({
        id: 'ws-card',
        name: 'Card Workspace',
        projectResources: { resources: [{ folderUri: `file:///${wsDir.replace(/\\/g, '/')}` }] },
      }),
    )
  })

  afterEach(async () => {
    if (serverHandle) {
      await serverHandle.close()
      serverHandle = undefined
    }
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('attaches ui://agy-board/card.html to board_create with structured task payload and preserves draft human gate', async () => {
    const paths = resolveHostPaths({ dbPath, geminiConfigDir, antigravityDataDir: agyDataDir })
    const db = new BoardDatabase(paths.dbPath)
    const service = new BoardService(db, paths)
    const mcpServer = createBoardMcpServer(service)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-card-client', version: '1.0.0' })

    await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)])

    try {
      const listed = await client.listTools()
      const modelVisible = listed.tools.filter((t) => {
        const vis = (t._meta as { ui?: { visibility?: string[] } } | undefined)?.ui?.visibility
        return !vis || vis.includes('model')
      })
      const appOnly = listed.tools.filter((t) => {
        const vis = (t._meta as { ui?: { visibility?: string[] } } | undefined)?.ui?.visibility
        return Array.isArray(vis) && vis.length === 1 && vis[0] === 'app'
      })
      expect(modelVisible).toHaveLength(17)
      expect(appOnly).toHaveLength(6)

      expect(modelVisible.find(t => t.name === 'board_list')?._meta?.ui).toBeUndefined()
      for (const name of ['board_create', 'board_get', 'board_card']) {
        const def = listed.tools.find((t) => t.name === name)
        expect((def?._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri).toBe(
          MCP_APP_CARD_URI,
        )
      }
      for (const appName of [
        'board_app_approve_draft',
        'board_app_approve_and_dispatch',
        'board_app_confirm_permission',
        'board_app_human_step',
        'board_app_accept_round',
        'board_app_save_user_notes',
      ]) {
        const def = listed.tools.find((t) => t.name === appName)
        expect((def?._meta as { ui?: { resourceUri?: string; visibility?: string[] } } | undefined)?.ui).toEqual({
          resourceUri: MCP_APP_CARD_URI,
          visibility: ['app'],
        })
      }

      const created = await client.callTool({
        name: 'board_create',
        arguments: {
          title: 'Draft Card With Contract',
          description: 'Concise brief shown directly on the card.',
          prompt: '## Execution Contract\n1. Step one\n2. Step two',
          workspaceId: 'ws-card',
          priority: 'high',
          subgoals: [{ id: 'sg-a', title: 'Acceptance check', required: true }],
          refs: [{ kind: 'file', target: 'README.md', label: 'Readme' }],
        },
      })

      expect(created.isError).not.toBe(true)
      const contentJson = JSON.parse((created.content as Array<{ text: string }>)[0].text)
      expect(contentJson.ok).toBe(true)
      expect(contentJson.task.title).toBe('Draft Card With Contract')
      expect(contentJson.fullTask.phase).toBe('todo')
      expect(contentJson.fullTask.subPhase).toBe('draft')

      const structured = created.structuredContent as {
        ok: boolean
        task: {
          id: string
          title: string
          description: string
          prompt: string
          userNotes: string
          phase: string
          subPhase: string
          subgoals: Array<{ id: string; title: string }>
          refs: Array<{ target: string }>
        }
      }
      expect(structured.ok).toBe(true)
      expect(structured.task.description).toBe('Concise brief shown directly on the card.')
      expect(structured.task.prompt).toContain('Execution Contract')
      expect(structured.task.userNotes).toBe('')
      expect(structured.task.phase).toBe('todo')
      expect(structured.task.subPhase).toBe('draft')
      expect(structured.task.subgoals).toHaveLength(1)
      expect(structured.task.refs).toHaveLength(1)

      const taskId = structured.task.id

      // Human gate MUST remain enforced over MCP across ALL target phases (ready, backlog, todo, active, needs_you, closed)
      for (const badArgs of [
        { taskId, action: 'phase', phase: 'todo', subPhase: 'ready' },
        { taskId, action: 'phase', phase: 'todo', subPhase: 'backlog' },
        { taskId, action: 'phase', phase: 'todo' },
        { taskId, action: 'phase', phase: 'active' },
        { taskId, action: 'phase', phase: 'needs_you', subPhase: 'review' },
        { taskId, action: 'phase', phase: 'closed', subPhase: 'done' },
      ]) {
        const denied = await client.callTool({ name: 'board_transition', arguments: badArgs })
        expect(denied.isError).toBe(true)
        const errPayload = JSON.parse((denied.content as Array<{ text: string }>)[0].text)
        expect(errPayload.error).toContain('Draft approval is a human gate')
      }

      // Human-exclusive userNotes written from UI shows up in board_get structuredContent
      service.updateTask(taskId, { userNotes: 'Must keep strict CSP compliance.' }, 'ui')
      const got = await client.callTool({ name: 'board_get', arguments: { taskId } })
      const gotStructured = got.structuredContent as { task: { userNotes: string } }
      expect(gotStructured.task.userNotes).toBe('Must keep strict CSP compliance.')

      // Verify board_update & board_subgoal_update also return fresh structuredContent.task
      const updated = await client.callTool({
        name: 'board_update',
        arguments: { taskId, priority: 'urgent', nextAction: 'Review in board' },
      })
      const updStructured = updated.structuredContent as { task: { priority: string; nextAction: string } }
      expect(updStructured.task.priority).toBe('urgent')
      expect(updStructured.task.nextAction).toBe('Review in board')

      const sgUpdated = await client.callTool({
        name: 'board_subgoal_update',
        arguments: { taskId, subgoalId: 'sg-a', status: 'done' },
      })
      const sgStructured = sgUpdated.structuredContent as { task: { subgoalRollup: { done: number } } }
      expect(sgStructured.task.subgoalRollup.done).toBe(1)

      // Verify that the MCP entrypoint uses the same runner schema.
      const maxMig = db.db
        .prepare('SELECT MAX(version) as v FROM schema_migrations')
        .get() as { v: number }
      expect(maxMig.v).toBe(BOARD_MIGRATIONS.at(-1)!.version)

      // Verify visibility:["app"] direct card actions: userNotes save, approve_draft, approve_and_dispatch, confirm_permission
      const notesRes = await client.callTool({
        name: 'board_app_save_user_notes',
        arguments: {
          taskId, userNotes: 'Direct card note edit.',
          noteReceipt: (sgUpdated.structuredContent as { task: { textReceipts: { userNotes: string } } }).task.textReceipts.userNotes,
        },
      })
      expect(notesRes.isError).not.toBe(true)
      expect((notesRes.structuredContent as { task: { userNotes: string } }).task.userNotes).toBe('Direct card note edit.')

      const approvedRes = await client.callTool({
        name: 'board_app_approve_draft',
        arguments: { taskId, planReceipt: (notesRes.structuredContent as { task: { planReceipt: string } }).task.planReceipt },
      })
      expect(approvedRes.isError).not.toBe(true)
      expect((approvedRes.structuredContent as { task: { subPhase: string } }).task.subPhase).toBe('ready')

      const permDraft = await client.callTool({
        name: 'board_create',
        arguments: {
          title: 'Elevated Card',
          workspaceId: 'ws-card',
          permission: 'danger-full-access',
        },
      })
      const permTask = (permDraft.structuredContent as { task: { id: string; approvalDigest: string; planReceipt: string } }).task
      expect(permTask.approvalDigest).toMatch(/^[0-9a-f]{64}$/)
      const confPermRes = await client.callTool({
        name: 'board_app_confirm_permission',
        arguments: { taskId: permTask.id, approvalDigest: permTask.approvalDigest, planReceipt: permTask.planReceipt },
      })
      expect(confPermRes.isError).not.toBe(true)
      expect((confPermRes.structuredContent as { task: { permissionConfirmedAt?: number } }).task.permissionConfirmedAt).toBeTruthy()
    } finally {
      await client.close()
      await mcpServer.close()
      db.close()
    }
  })

  it('keeps searches silent and renders only the requested IDs, never a fallback overview', async () => {
    const paths = resolveHostPaths({ dbPath, geminiConfigDir, antigravityDataDir: agyDataDir })
    const db = new BoardDatabase(paths.dbPath)
    const service = new BoardService(db, paths)
    const server = createBoardMcpServer(service)
    const [c, s] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'selection', version: '1.0.0' })
    await Promise.all([server.connect(s), client.connect(c)])
    try {
      const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args })
      const ids: string[] = []
      for (let i = 0; i < 13; i++) {
        const made = await call('board_create', { title: (i < 4 ? 'PlotMarker ' : 'Unrelated ') + i, workspaceId: 'ws-card' })
        ids.push((made.structuredContent as { task: { id: string } }).task.id)
      }
      const tools = (await client.listTools()).tools
      const lookup = tools.find(tool => tool.name === 'board_list')!
      expect(lookup._meta?.ui).toBeUndefined()
      expect((await call('board_list', { query: 'plotmarker' })).structuredContent).toMatchObject({ total: 4 })
      expect((await call('board_list', {})).structuredContent).toMatchObject({ total: 13 })
      const one = await call('board_get', { taskId: ids[0] })
      expect(one.structuredContent).toMatchObject({ task: { id: ids[0] } })
      expect(one.structuredContent).not.toHaveProperty('tasks')
      const pair = await call('board_card', { taskIds: [ids[2], ids[0], ids[2]] })
      expect(pair.structuredContent).toMatchObject({
        scope: 'selection', total: 2, tasks: [{ id: ids[2] }, { id: ids[0] }],
      })
      expect(JSON.stringify(pair)).not.toContain('Unrelated')
      expect(pair.structuredContent).not.toHaveProperty('counts')
      const repeated = await call('board_card', { taskIds: [ids[1], ids[1]] })
      expect(repeated.structuredContent).toMatchObject({ task: { id: ids[1] } })
      for (const args of [
        {}, { taskIds: [] }, { taskIds: ids }, { taskIds: [ids[0], 'missing'] }, { taskId: ' ' },
        { taskId: ids[1], taskIds: [ids[0]] }, { taskId: ids[1], overview: true },
        { workspacePath: ' ' }, { taskIds: ids.slice(0, 2), focusInBoard: true },
      ]) {
        const rejected = await call('board_card', args)
        expect(rejected.isError).toBe(true)
        expect(rejected.structuredContent).toBeUndefined()
      }
      const full = await call('board_card', { overview: true })
      expect(full.structuredContent).toMatchObject({ scope: 'overview', total: 13 })
      expect((full.structuredContent as { tasks: unknown[] }).tasks).toHaveLength(12)
    } finally {
      await client.close()
      await server.close()
      db.close()
    }
  })

  it('explains who acts at a manual checkpoint without changing the stored assignment or plan', async () => {
    const paths = resolveHostPaths({ dbPath, geminiConfigDir, antigravityDataDir: agyDataDir })
    const db = new BoardDatabase(paths.dbPath)
    const service = new BoardService(db, paths)
    const server = createBoardMcpServer(service)
    const [c, s] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'step-responsibility', version: '1.0.0' })
    await Promise.all([server.connect(s), client.connect(c)])
    try {
      const created = await client.callTool({
        name: 'board_create',
        arguments: {
          title: 'Check sample totals', taskKind: 'relay', workspaceId: 'ws-card',
          subgoals: [
            { title: 'Confirm scope', assignee: 'agent', gateMode: 'manual' },
            { title: 'Calculate totals', assignee: 'agent', handoffTrigger: 'manual' },
            { title: 'Check printout', assignee: 'human' },
          ],
        },
      })
      const payload = JSON.parse((created.content as Array<{ text: string }>)[0].text)
      const taskId = payload.task.id
      const before = service.getTask(taskId)!
      const labels = [
        { assignee: 'agent', gateMode: 'manual', responsibility: 'Human confirmation only (no AI execution for this step)' },
        { assignee: 'agent', responsibility: 'AI execution' },
        { assignee: 'human', responsibility: 'Human execution' },
      ]
      for (const name of ['board_get', 'board_card']) {
        const result = await client.callTool({ name, arguments: { taskId } })
        const text = JSON.parse((result.content as Array<{ text: string }>)[0].text)
        expect(text.task.subgoals).toMatchObject(labels)
        expect(result.structuredContent).toMatchObject({ task: { id: taskId, subgoals: labels } })
      }
      expect(payload.fullTask.subgoals).toMatchObject(labels)
      expect(before.subgoals[0]).not.toHaveProperty('responsibility')
      const after = service.getTask(taskId)!
      expect(after.subgoals).toEqual(before.subgoals)
      expect(after.planReceipt).toBe(before.planReceipt)
      expect(after.subPhase).toBe('draft')
    } finally {
      await client.close()
      await server.close()
      db.close()
    }
  })

  it('serves bundled @modelcontextprotocol/ext-apps HTML resource from renderMcpAppCardHtml and dist/mcp.mjs', async () => {
    const html = renderMcpAppCardHtml()
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('--color-background-primary')
    expect(html).toContain('ui/initialize')
    expect(html).toContain('board_card')
    expect(Buffer.byteLength(html, 'utf8')).toBeLessThan(2 * 1024 * 1024)

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [MCP_BUNDLE],
      env: {
        ...process.env,
        AGY_BOARD_DB_PATH: dbPath,
        AGY_BOARD_GEMINI_CONFIG_DIR: geminiConfigDir,
        AGY_BOARD_ANTIGRAVITY_DATA_DIR: agyDataDir,
      } as Record<string, string>,
    })
    const client = new Client({ name: 'vitest-card-stdio', version: '1.0.0' })
    await client.connect(transport)

    try {
      const listed = await client.listTools()
      expect(listed.tools.find(t => t.name === 'board_list')!._meta?.ui).toBeUndefined()
      expect(listed.tools.find(t => t.name === 'board_card')!.inputSchema.properties).toHaveProperty('taskIds')
      const createDef = listed.tools.find((t) => t.name === 'board_create')
      expect((createDef?._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri).toBe(
        MCP_APP_CARD_URI,
      )

      const res = await client.readResource({ uri: MCP_APP_CARD_URI })
      expect(res.contents).toHaveLength(1)
      expect(res.contents[0].mimeType).toBe(MCP_APP_MIME_TYPE)
      const text = (res.contents[0] as { text?: string }).text ?? ''
      expect(text).toContain('ui/initialize')
      expect(text).toContain('agy-board-card')
      expect(text).toContain('--color-background-secondary')
    } finally {
      await client.close()
    }
  })

  it('propagates cross-process focus_request from MCP board_card through board_meta to /api/revision and SSE', async () => {
    // 1. Start standalone HTTP server (process/connection A)
    serverHandle = await startStandaloneServer({
      port: 0,
      paths: { dbPath, geminiConfigDir, antigravityDataDir: agyDataDir },
    })

    // 2. Connect compiled stdio MCP server (separate OS process B!) pointing to the SAME SQLite dbPath
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [MCP_BUNDLE],
      env: {
        ...process.env,
        AGY_BOARD_DB_PATH: dbPath,
        AGY_BOARD_GEMINI_CONFIG_DIR: geminiConfigDir,
        AGY_BOARD_ANTIGRAVITY_DATA_DIR: agyDataDir,
      } as Record<string, string>,
    })
    const client = new Client({ name: 'vitest-focus-stdio', version: '1.0.0' })
    await client.connect(transport)

    try {
      const created = await client.callTool({
        name: 'board_create',
        arguments: { title: 'Cross-Process Focus Target', workspaceId: 'ws-card' },
      })
      const taskId = (created.structuredContent as { task: { id: string } }).task.id

      // Open SSE stream before triggering focus
      const sseAbort = new AbortController()
      const sseRes = await fetch(`${serverHandle.url}/api/events`, { signal: sseAbort.signal })
      expect(sseRes.status).toBe(200)
      const reader = sseRes.body!.getReader()
      await reader.read() // initial revision chunk

      // Trigger focus from the separate MCP stdio process!
      const focusRes = await client.callTool({
        name: 'board_card',
        arguments: { taskId, focusInBoard: true },
      })
      expect(focusRes.isError).not.toBe(true)
      const focusPayload = focusRes.structuredContent as {
        ok: boolean
        sidecarUri: string
        focusRequest: { taskId: string; nonce: string; ts: number }
      }
      expect(focusPayload.ok).toBe(true)
      expect(focusPayload.sidecarUri).toBe('sidecar://agy-board/board/')
      expect(focusPayload.focusRequest.taskId).toBe(taskId)
      expect(focusPayload.focusRequest.nonce).toBeTruthy()

      // Verify /api/revision immediately exposes the cross-process board_meta focus signal
      const revRes = await fetch(`${serverHandle.url}/api/revision`)
      expect(revRes.status).toBe(200)
      const revJson = (await revRes.json()) as {
        revision: number
        serverTime: number
        focus: { taskId: string; nonce: string; ts: number } | null
      }
      expect(revJson.focus).toEqual(focusPayload.focusRequest)

      // Verify persisted in board_meta KV
      const row = serverHandle.service.db.db
        .prepare('SELECT value FROM board_meta WHERE key = ?')
        .get(FOCUS_REQUEST_META_KEY) as { value?: string } | undefined
      expect(row?.value).toBeTruthy()
      expect(JSON.parse(row!.value!)).toEqual(focusPayload.focusRequest)

      // Verify Standalone SSE also broadcasts `event: focus` within ~1.5s
      let receivedFocusEvent = false
      const deadline = Date.now() + 3000
      while (!receivedFocusEvent && Date.now() < deadline) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value: undefined }>((r) =>
            setTimeout(() => r({ done: true, value: undefined }), 1800),
          ),
        ])
        if (chunk.done || !chunk.value) break
        const text = Buffer.from(chunk.value).toString('utf8')
        if (text.includes('event: focus') && text.includes(taskId)) {
          receivedFocusEvent = true
        }
      }
      sseAbort.abort()
      expect(receivedFocusEvent).toBe(true)

      // Also verify POST /api/tasks/focus works directly and returns 404 for missing tasks
      const httpFocus = await fetch(`${serverHandle.url}/api/tasks/focus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId }),
      })
      expect(httpFocus.status).toBe(200)
      const httpFocusJson = (await httpFocus.json()) as {
        ok: boolean
        focus: { taskId: string; nonce: string }
      }
      expect(httpFocusJson.ok).toBe(true)
      expect(httpFocusJson.focus.taskId).toBe(taskId)
      expect(httpFocusJson.focus.nonce).not.toBe(focusPayload.focusRequest.nonce)

      const missingFocus = await fetch(`${serverHandle.url}/api/tasks/focus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: 'does-not-exist' }),
      })
      expect(missingFocus.status).toBe(404)
    } finally {
      await client.close()
    }
  })

  it('documents sidecar:// navigation pill and precision focus guidance in skills/agy-board/SKILL.md', () => {
    const skillMd = readFileSync(join(REPO_ROOT, 'skills', 'agy-board', 'SKILL.md'), 'utf8')
    expect(skillMd).toContain('[Agy Board](sidecar://agy-board/board/)')
    expect(skillMd).toContain('focusInBoard')
    expect(skillMd).toContain('?taskId=')
    expect(skillMd).toContain('审校通过 → Ready')
  })

  it('auto-confirms elevated permissions inside board_app_approve_and_dispatch and board_app_approve_draft without confirmation-required errors', async () => {
    const paths = resolveHostPaths({ dbPath, geminiConfigDir, antigravityDataDir: agyDataDir })
    const db = new BoardDatabase(paths.dbPath)
    const launches: Array<{ projectId?: string; prompt: string }> = []
    const service = new BoardService(db, paths, {
      sessionDefaultPermission: 'read-only',
      agentBridge: {
        async startConversation(req) {
          launches.push({ projectId: req.projectId, prompt: req.prompt })
          return { conversationId: `conv-elev-${launches.length}`, raw: {} }
        },
        async sendMessage(req) {
          return { conversationId: req.conversationId, raw: {} }
        },
        async getConversationMetadata(id) {
          return { conversationId: id }
        },
        async jumpToConversation(id) {
          return { ok: true, method: 'cdp', conversationId: id }
        },
      },
    })
    const mcpServer = createBoardMcpServer(service)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-card-elevated-app', version: '1.0.0' })
    await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)])

    try {
      const wsWriteDraft = await client.callTool({
        name: 'board_create',
        arguments: {
          title: 'Workspace Write Draft',
          workspaceId: 'ws-card',
          permission: 'workspace-write',
          prompt: 'Modify codebase cleanly.',
        },
      })
      const wsWriteTask = (wsWriteDraft.structuredContent as { task: { id: string; approvalDigest: string; planReceipt: string } }).task
      expect(wsWriteTask.approvalDigest).toMatch(/^[0-9a-f]{64}$/)

      const approveAndRunRes = await client.callTool({
        name: 'board_app_approve_and_dispatch',
        arguments: { taskId: wsWriteTask.id, approvalDigest: wsWriteTask.approvalDigest, planReceipt: wsWriteTask.planReceipt },
      })
      expect(approveAndRunRes.isError).not.toBe(true)
      const ranTask = (
        approveAndRunRes.structuredContent as {
          task: { phase: string; subPhase: string; permissionConfirmedAt?: number }
        }
      ).task
      expect(ranTask.phase).toBe('active')
      expect(ranTask.subPhase).toBe('running')
      expect(ranTask.permissionConfirmedAt).toBeTruthy()
      expect(launches).toHaveLength(1)

      const fullAccessDraft = await client.callTool({
        name: 'board_create',
        arguments: {
          title: 'Full Access Draft',
          workspaceId: 'ws-card',
          permission: 'danger-full-access',
          prompt: 'Run system checks.',
        },
      })
      const fullTask = (fullAccessDraft.structuredContent as { task: { id: string; approvalDigest: string; planReceipt: string } }).task
      expect(fullTask.approvalDigest).toMatch(/^[0-9a-f]{64}$/)
      const approveFullRes = await client.callTool({
        name: 'board_app_approve_draft',
        arguments: { taskId: fullTask.id, approvalDigest: fullTask.approvalDigest, planReceipt: fullTask.planReceipt },
      })
      expect(approveFullRes.isError).not.toBe(true)
      const fullReady = (
        approveFullRes.structuredContent as {
          task: { phase: string; subPhase: string; permissionConfirmedAt?: number }
        }
      ).task
      expect(fullReady.phase).toBe('todo')
      expect(fullReady.subPhase).toBe('ready')
      expect(fullReady.permissionConfirmedAt).toBeTruthy()
    } finally {
      await client.close()
      await mcpServer.close()
      db.close()
    }
  })

  it('infers taskKind=human & humanSubKind=reminder on reminder creation, strips [Reminder]/[TODO] prefixes, and emits non-blocking warnings', async () => {
    const paths = resolveHostPaths({ dbPath, geminiConfigDir, antigravityDataDir: agyDataDir })
    const db = new BoardDatabase(paths.dbPath)
    const service = new BoardService(db, paths)
    const mcpServer = createBoardMcpServer(service)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-cold-start-client', version: '1.0.0' })

    await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)])

    try {
      // 1. reminderAt without taskKind + [Reminder] prefix + <20 char description + missing nextAction
      const res1 = await client.callTool({
        name: 'board_create',
        arguments: {
          title: '[Reminder] Check XRD Slot',
          description: 'Too brief',
          reminderAt: Date.now() + 3600_000,
        },
      })
      expect(res1.isError).not.toBe(true)
      const json1 = JSON.parse((res1.content as Array<{ text: string }>)[0].text) as {
        ok: boolean
        task: { title: string; taskKind: string; humanSubKind?: string }
        fullTask: { title: string; taskKind: string; humanSubKind?: string }
        warnings?: string[]
      }
      expect(json1.ok).toBe(true)
      expect(json1.task.title).toBe('Check XRD Slot')
      expect(json1.task.taskKind).toBe('human')
      expect(json1.task.humanSubKind).toBe('reminder')
      expect(json1.warnings).toBeDefined()
      expect(json1.warnings!.some((w) => /prefix/i.test(w))).toBe(true)
      expect(json1.warnings!.some((w) => /< 20 chars/i.test(w))).toBe(true)
      expect(json1.warnings!.some((w) => /nextAction/i.test(w))).toBe(true)

      // 2. schedule.action='remind' without taskKind + [todo] prefix + empty description
      const res2 = await client.callTool({
        name: 'board_create',
        arguments: {
          title: '[todo]：Recompute BTO baseline',
          schedule: { enabled: true, mode: 'cron', cron: '0 9 * * *', action: 'remind' },
        },
      })
      const json2 = JSON.parse((res2.content as Array<{ text: string }>)[0].text) as {
        task: { title: string; taskKind: string; humanSubKind?: string }
        warnings?: string[]
      }
      expect(json2.task.title).toBe('Recompute BTO baseline')
      expect(json2.task.taskKind).toBe('human')
      expect(json2.task.humanSubKind).toBe('reminder')
      expect(json2.warnings!.some((w) => /description is empty/i.test(w))).toBe(true)
      expect(json2.warnings!.some((w) => /nextAction/i.test(w))).toBe(true)

      // 3. Explicit taskKind='agent' is preserved even when reminderAt is set
      const res3 = await client.callTool({
        name: 'board_create',
        arguments: {
          title: 'Sync Agent Cron Check',
          description: 'Because nightly telemetry drifted, verify ingestion pipeline and confirm zero failed rows.',
          taskKind: 'agent',
          reminderAt: Date.now() + 7200_000,
        },
      })
      const json3 = JSON.parse((res3.content as Array<{ text: string }>)[0].text) as {
        task: { taskKind: string; humanSubKind?: string }
        warnings?: string[]
      }
      expect(json3.task.taskKind).toBe('agent')
      expect(json3.task.humanSubKind).toBeUndefined()
      expect(json3.warnings).toBeUndefined()

      // 4. Clean human reminder card with >=20 char description + nextAction produces zero warnings
      const res4 = await client.callTool({
        name: 'board_create',
        arguments: {
          title: 'Lab B302 Calibrate Probe',
          description: 'Because thermal drift affected yesterday loops, recalibrate probe in B302 and log baseline before next run.',
          nextAction: 'Open room B302 booking log and run baseline calibration check.',
          reminderAt: Date.now() + 7200_000,
        },
      })
      const json4 = JSON.parse((res4.content as Array<{ text: string }>)[0].text) as {
        task: { taskKind: string; humanSubKind?: string }
        warnings?: string[]
      }
      expect(json4.task.taskKind).toBe('human')
      expect(json4.task.humanSubKind).toBe('reminder')
      expect(json4.warnings).toBeUndefined()

      // 5. Full-width Chinese 【提醒】 / 【待办】 prefixes stripped cleanly
      const res5 = await client.callTool({
        name: 'board_create',
        arguments: {
          title: '【提醒】检查样品台零点',
          description: '因为昨天出现温漂偏差，今天开机前先核对样品台零点并记录基线数值。',
          nextAction: '打开 B302 设备日志并核对零点读数。',
          reminderAt: Date.now() + 3600_000,
        },
      })
      const json5 = JSON.parse((res5.content as Array<{ text: string }>)[0].text) as {
        task: { title: string; taskKind: string; humanSubKind?: string }
        warnings?: string[]
      }
      expect(json5.task.title).toBe('检查样品台零点')
      expect(json5.task.taskKind).toBe('human')
      expect(json5.warnings!.some((w) => /Stripped redundant title prefix/i.test(w))).toBe(true)

      const res6 = await client.callTool({
        name: 'board_create',
        arguments: {
          title: '【待办】：整理 XRD 测试记录',
          description: '整理本周 BTO 薄膜 XRD 测试结果并归档至项目目录，便于后续拟合对比。',
        },
      })
      const json6 = JSON.parse((res6.content as Array<{ text: string }>)[0].text) as {
        task: { title: string }
        warnings?: string[]
      }
      expect(json6.task.title).toBe('整理 XRD 测试记录')
      expect(json6.warnings!.some((w) => /Stripped redundant title prefix/i.test(w))).toBe(true)

      // 6. Pure prefix-only title "[TODO]" preserves fallback string without crashing and emits substantive-title warning
      const res7 = await client.callTool({
        name: 'board_create',
        arguments: {
          title: '[TODO]',
          description: '补充一个完整的对象与目的标题，方便三天后冷启动直接看懂上下文。',
        },
      })
      expect(res7.isError).not.toBe(true)
      const json7 = JSON.parse((res7.content as Array<{ text: string }>)[0].text) as {
        task: { title: string }
        warnings?: string[]
      }
      expect(json7.task.title).toBe('[TODO]')
      expect(json7.warnings!.some((w) => /contains only a redundant prefix/i.test(w))).toBe(true)
    } finally {
      await client.close()
      await mcpServer.close()
      db.close()
    }
  })
})
