import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createBoardMcpServer } from '../src/entry/mcp.ts'
import { BoardDatabase, BoardService, resolveHostPaths, type AgentBridge } from '../src/host/index.ts'

/** All board, project, transcript and user settings stay under an isolated temporary root. */
export function createRunnerFixture(options: { gateTimeoutMs?: number; defaultModel?: string; now?: () => number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'board-runner-'))
  const workspace = join(root, 'workspace')
  const paths = resolveHostPaths({
    dbPath: join(root, 'board.db'), geminiConfigDir: join(root, 'config'),
    antigravityDataDir: join(root, 'data'), devToolsActivePortFile: join(root, 'no-port'),
  })
  mkdirSync(workspace)
  mkdirSync(join(paths.geminiConfigDir, 'projects'), { recursive: true })
  mkdirSync(paths.antigravityDataDir, { recursive: true })
  writeFileSync(join(paths.geminiConfigDir, 'projects', 'fixture.json'), JSON.stringify({
    id: 'fixture', name: 'Test project', projectResources: { resources: [{ folderUri: pathToFileURL(workspace).href }] },
  }))
  const launches: Array<Parameters<AgentBridge['startConversation']>[0]> = []
  const bridge: AgentBridge = {
    async startConversation(req) {
      launches.push(req)
      return { conversationId: 'conv-fixture-' + launches.length, raw: {} }
    },
    async sendMessage(req) {
      launches.push({ prompt: req.message })
      return { conversationId: req.conversationId, raw: {} }
    },
    async getConversationMetadata() { return {} },
    async jumpToConversation(conversationId) { return { ok: true, method: 'cdp', conversationId } },
  }
  const db = new BoardDatabase(paths.dbPath)
  const service = new BoardService(db, paths, { agentBridge: bridge, ...options })
  const get = (id: string) => service.getTask(id)!
  const stop = (conversationId: string, extra: Record<string, unknown> = {}) =>
    service.handleHookEvent({ hookEventName: 'Stop', conversationId, terminationReason: 'NO_TOOL_CALL', ...extra })
  let conversationId: string | undefined
  const server = createBoardMcpServer(service, () => conversationId)
  const asCaller = (id?: string) => { conversationId = id }
  const client = new Client({ name: 'board-runner-test', version: '1.0' })
  let connected = false
  async function tool(name: string, args: Record<string, unknown> = {}, meta?: Record<string, unknown>) {
    if (!connected) {
      const [c, s] = InMemoryTransport.createLinkedPair()
      await server.connect(s)
      await client.connect(c)
      connected = true
    }
    return client.callTool({ name, arguments: args, _meta: meta })
  }
  async function call(name: string, args: Record<string, unknown> = {}, meta?: Record<string, unknown>) {
    const response = await tool(name, args, meta)
    return JSON.parse((response.content as Array<{ text: string }>)[0].text)
  }
  async function cleanup() {
    await client.close()
    await server.close()
    db.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
  return { root, workspace, paths, db, service, bridge, launches, get, stop, call, tool, asCaller, cleanup }
}
