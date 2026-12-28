/**
 * Antigravity MCP stdio server + inline MCP App UI resource for agy-board.
 * Shares the exact same authoritative SQLite BoardService as the Sidecar UI and Hooks.
 */
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { RequestMeta } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import {
  TASK_PERMISSIONS,
  GATE_MODES,
  RUNNER_MODES,
  activeRoundKind,
  latestReviewState,
  hasOpenExecution,
  nextExecutableStep, blockedByStaleInputs,
  nextStepInstruction,
  TASK_PHASES,
  TASK_PRIORITIES,
  isPathEqualOrInside,
  matchProjectIdForWorkspace,
  pathComparisonKey,
  requiresPermissionConfirmation,
  availableSteps,
  selectedSteps,
  stepOwner,
  type TaskPhase,
  type TaskPriority,
  type TaskRecord,
  type TaskRefKind,
  type TaskSubPhase,
} from '../core/index.ts'
import {
  BoardDatabase,
  BoardService,
  SAFE_CONVERSATION_ID_RE,
  resolveConversationLineage,
  resolveHostPaths,
  type HostPathOverrides,
} from '../host/index.ts'
import { checkDisplayedApproval, checkDisplayedPlan } from '../host/displayed-plan.ts'
import { checkExecutionScope } from '../host/isolation.ts'
import { parsePlanSubmission, planToolInput, rejectedSubmission } from './plan-submission.ts'
import { assertAssignment, checkReadOnlySession, checkTaskAssignment, restrictedSession } from '../host/session-policy.ts'
import { installEpipeGuard, releasePluginCwdLock } from './server-core.ts'
import { renderMcpAppCardHtml } from '../mcp-app/render-card.ts'

export { renderMcpAppCardHtml }
export const MCP_APP_CARD_URI = 'ui://agy-board/card.html'
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app'

function textResult(
  data: Record<string, unknown>,
  structured?: boolean | Record<string, unknown>,
): {
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
} {
  const structuredContent =
    structured === true ? data : structured && typeof structured === 'object' ? structured : undefined
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(structuredContent ? { structuredContent } : {}),
  }
}

const gateFields = {
  gateMode: z.enum(GATE_MODES).optional(),
  verifyCmd: z.string().max(4096).describe('One command for human review. Changing it locks execution until approved again.').optional(),
  expectedRefs: z.array(z.string().min(1)).max(64).describe('Nonempty deliverable files relative to the execution directory.').optional(),
}
const plannedSubgoal = z.object({
  ...gateFields,
  id: z.string().optional(),
  title: z.string().min(1),
  detail: z.string().optional(),
  kind: z.enum(['acceptance', 'implementation', 'review', 'custom']).optional(),
  required: z.boolean().optional(),
  dependencies: z.array(z.string()).optional(),
  assignee: z.enum(['agent', 'human']).optional(),
  reminderTime: z.string().optional(),
  remindCycle: z.enum(['once', 'daily', 'weekdays', 'weekly']).optional(),
  timeSlot: z.string().optional(),
  stepNote: z.string().optional(),
  stepPrompt: z.string().optional(),
  handoffTrigger: z.enum(['manual', 'auto', 'scheduled']).optional(),
  sandboxDir: z.string().optional(),
})

function errResult(err: unknown): { isError: true; content: Array<{ type: 'text'; text: string }> } {
  const message = err instanceof Error ? err.message : String(err)
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, error: message }) }] }
}

const responsibility = {
  confirm: 'Human confirmation only (no AI execution for this step)',
  agent: 'AI execution',
  human: 'Human execution',
} as const

// Presentation only. Preserve the stored assignment, plan receipt and verification rules.
function describeTask(task: TaskRecord) {
  const subgoals = task.subgoals.map(step => ({
    ...step,
    responsibility: responsibility[stepOwner(step, task.taskKind)],
  }))
  return { ...task, subgoals }
}

function summarizeTask(task: TaskRecord): Record<string, unknown> {
  return {
    id: task.id,
    title: task.title,
    phase: task.phase,
    subPhase: task.subPhase,
    status: task.status,
    planReceipt: task.planReceipt,
    priority: task.priority,
    taskKind: task.taskKind ?? 'agent',
    humanSubKind: task.humanSubKind,
    timeSlot: task.timeSlot,
    trackName: task.trackName,
    workspaceId: task.workspaceId,
    workspacePath: task.workspacePath,
    workspaceLabel: task.workspaceLabel,
    blockedReason: task.blockedReason,
    nextAction: task.nextAction,
    dueAt: task.dueAt,
    writeGate: task.writeGate,
    runnerMode: task.runnerMode,
    runScope: task.runScope,
    mode: task.mode,
    model: task.model,
    reasoningEffort: task.reasoningEffort,
    useWorktree: Boolean(task.useWorktree),
    worktreePath: task.worktreePath,
    worktreeBranch: task.worktreeBranch,
    tags: task.tags,
    planRevision: task.planRevision,
    hasUserNotes: Boolean(task.userNotes?.trim()),
    subgoalRollup: task.subgoalRollup,
    refCount: task.refs.length,
    commentCount: task.comments?.length ?? 0,
    conversations: task.conversations.map((c) => ({
      conversationId: c.conversationId,
      role: c.role,
      subgoalId: c.subgoalId,
      title: c.title,
      isIdle: c.isIdle,
    })),
    reminderAt: task.reminderAt,
    updatedAt: task.updatedAt,
  }
}

function getLockedTaskForCallerConversation(service: BoardService, convId: string | undefined, targetTaskId: string): TaskRecord | undefined {
  if (!convId) return undefined
  const candidates = [convId]
  const lineage = resolveConversationLineage(service.paths, convId)
  if (lineage.parentConversationId) candidates.push(lineage.parentConversationId)
  candidates.push(...lineage.ancestors)
  if (lineage.rootConversationId) candidates.push(lineage.rootConversationId)

  const seen = new Set<string>()
  const linkedTasks: TaskRecord[] = []
  for (const cid of candidates) {
    if (!cid || seen.has(cid)) continue
    seen.add(cid)
    for (const t of service.db.findTasksByConversationId(cid)) {
      if (t.archivedAt === undefined && !linkedTasks.some((x) => x.id === t.id)) {
        linkedTasks.push(t)
      }
    }
  }
  if (linkedTasks.length === 0) return undefined
  const directMatch = linkedTasks.find(
    (t) =>
      t.writeGate === 'locked' &&
      t.phase !== 'closed' &&
      (!targetTaskId || t.id === targetTaskId),
  )
  if (directMatch) return directMatch
  if (targetTaskId && linkedTasks.some((t) => t.writeGate === 'locked')) {
    const explicit = service.getTask(targetTaskId)
    if (explicit?.writeGate === 'locked') return explicit
  }
  return undefined
}

const PRIORITY_RANK: Record<TaskPriority, number> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
}

const REDUNDANT_TITLE_PREFIX_RE = /^(?:[\[【](?:reminder|todo|提醒|待办)[\]】]\s*[:：\-–—]?\s*)+/i

interface TitlePrefixCleanResult {
  cleanedTitle: string
  strippedPrefix?: string
  onlyPrefixRemained?: boolean
}

/** Strip redundant [Reminder]/[TODO]/[提醒]/[待办] prefixes while preserving a non-empty fallback. */
function stripRedundantTitlePrefix(rawTitle: string): TitlePrefixCleanResult {
  const trimmed = rawTitle.trim()
  const match = REDUNDANT_TITLE_PREFIX_RE.exec(trimmed)
  if (!match) return { cleanedTitle: trimmed }
  const stripped = trimmed.slice(match[0].length).trim()
  if (!stripped) return { cleanedTitle: trimmed, onlyPrefixRemained: true }
  return { cleanedTitle: stripped, strippedPrefix: match[0].trim() }
}

/** Build title prefix warnings shared across board_create and board_update. */
function collectTitlePrefixWarnings(title: string, cleanResult?: TitlePrefixCleanResult): string[] {
  if (!cleanResult) return []
  if (cleanResult.onlyPrefixRemained) {
    return [
      `title "${title}" contains only a redundant prefix without substantive subject/action: call board_update immediately to replace it with Object/Project + Purpose/Action.`,
    ]
  }
  if (cleanResult.strippedPrefix) {
    return [
      `Stripped redundant title prefix "${cleanResult.strippedPrefix}". Use taskKind/humanSubKind/tags instead of manual [Reminder]/[TODO]/[提醒]/[待办] prefixes.`,
    ]
  }
  return []
}

/** Build non-blocking cold-start quality warnings for MCP-created tasks. */
function collectCreateQualityWarnings(task: TaskRecord, titleResult: TitlePrefixCleanResult): string[] {
  const warnings = collectTitlePrefixWarnings(task.title, titleResult)
  const effectiveDescLen = task.description.replace(/\s+/g, '').length
  if (effectiveDescLen === 0) {
    warnings.push(
      'description is empty: call board_update immediately to add 1–3 sentences (<=200 chars) covering Why (context) -> What (action) -> Done/Next.',
    )
  } else if (effectiveDescLen < 20) {
    warnings.push(
      `description is too brief (${effectiveDescLen} < 20 chars): call board_update immediately to complete Why (context) -> What (action) -> Done/Next so the card is self-explanatory on cold start.`,
    )
  }
  if ((task.taskKind ?? 'agent') === 'human' && !task.nextAction?.trim()) {
    warnings.push(
      'nextAction is missing on this human task: call board_update immediately to add a 1-sentence immediate action summary so the card cover is readable.',
    )
  }
  return warnings
}

export function createBoardMcpServer(
  service: BoardService, callerId: () => string | undefined = () => process.env.ANTIGRAVITY_CONVERSATION_ID?.trim(),
): McpServer {
  // A single stdio server can serve several conversations. Use host request metadata,
  // never model-supplied arguments or a root ID, and keep legacy hosts working.
  function requestCaller(meta: RequestMeta | undefined) {
    const key = 'antigravity.google/conversation_id'
    if (!meta || !Object.hasOwn(meta, key)) return callerId()
    const id = meta[key]
    if (typeof id !== 'string' || !SAFE_CONVERSATION_ID_RE.test(id)) {
      throw new Error('invalid-conversation: Invalid Antigravity conversation ID.')
    }
    return id
  }
  function authorize(tool: string, args: Record<string, unknown>, meta: RequestMeta | undefined) {
    const caller = requestCaller(meta)
    const lineage = caller ? resolveConversationLineage(service.paths, caller) : undefined
    const ids = new Set([caller, lineage?.parentConversationId, ...(lineage?.ancestors ?? []), lineage?.rootConversationId]
      .filter((id): id is string => Boolean(id)))
    for (const id of ids) {
      checkExecutionScope(service.db, id, tool, args)
      checkReadOnlySession(restrictedSession(service.db, id), caller, tool, args)
    }
    return { caller, assignment: checkTaskAssignment(service.db, ids, tool, args) }
  }
  function approveCard(taskId: string, approvalDigest: string | null, planReceipt: string | null) {
    const task = service.getTask(taskId)
    if (!task) throw new Error(`No task with id '${taskId}'.`)
    checkDisplayedApproval(task, approvalDigest)
    checkDisplayedPlan(task, planReceipt)
    if (task.phase === 'todo' && task.subPhase === 'draft') {
      return service.transitionPhase(taskId, 'todo', {
        source: 'ui', subPhase: 'ready', approvalDigest, planReceipt, confirmAccess: true,
      })
    }
    throw new Error('draft-required: Review the current task. Only a draft can be approved here.')
  }

  const server = new McpServer(
    {
      name: 'agy-board',
      version: '0.3.0',
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  )

  server.registerResource(
    'agy-board-card',
    MCP_APP_CARD_URI,
    {
      title: 'Agy Board Status Card',
      description: 'Self-contained HTML task status card for inline MCP App rendering.',
      mimeType: MCP_APP_MIME_TYPE,
      _meta: { ui: { prefersBorder: false } },
    },
    async () => ({
      contents: [
        {
          uri: MCP_APP_CARD_URI,
          mimeType: MCP_APP_MIME_TYPE,
          _meta: { ui: { prefersBorder: false } },
          text: renderMcpAppCardHtml(),
        },
      ],
    }),
  )

  const handoverSchema = z.object({
    workspaceId: z.string().optional(),
    mode: z.string().optional(),
    permission: z.enum(TASK_PERMISSIONS).optional(),
    references: z.array(z.string()).default([]),
  })

  server.registerTool(
    'board_list',
    {
      title: 'List Agy Board Tasks',
      description:
        'Search Agy Board silently by workspace (normalized path or antigravityProjectId), phase, tag, priority or text. Use this to find IDs, including before edits. For inline display, show only the requested task with board_get or selected IDs with board_card.',
      inputSchema: {
        phase: z.enum(TASK_PHASES).optional(),
        workspacePath: z.string().optional(),
        workspaceId: z.string().optional(),
        priority: z.enum(TASK_PRIORITIES).optional(),
        tag: z.string().optional(),
        query: z.string().optional(),
        includeArchived: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
      // Search results are for the model. A single turn can involve several searches.
    },
    async (args) => {
      try {
        const snap = service.getSnapshot({ includeArchived: args.includeArchived ?? false })
        const wsById = new Map(snap.workspaces.map((w) => [w.id, w]))
        const needle = args.query?.trim().toLowerCase() ?? ''
        const wsPathFilter = args.workspacePath?.trim() ?? ''
        const wsPathKey = wsPathFilter ? pathComparisonKey(wsPathFilter) : ''
        const filterProjectIdFromPath = wsPathFilter
          ? matchProjectIdForWorkspace(undefined, wsPathFilter, snap.workspaces)
          : undefined
        const filterProjectIdFromId = args.workspaceId
          ? matchProjectIdForWorkspace(args.workspaceId, undefined, snap.workspaces) ?? args.workspaceId
          : undefined

        const matched = snap.tasks.filter((task) => {
          if (!args.includeArchived && task.archivedAt !== undefined) return false
          if (args.phase && task.phase !== args.phase) return false
          if (args.workspaceId) {
            const taskWs = task.workspaceId ? wsById.get(task.workspaceId) : undefined
            const taskProjId =
              taskWs?.antigravityProjectId ??
              matchProjectIdForWorkspace(task.workspaceId, task.workspacePath, snap.workspaces)
            const matchesId =
              task.workspaceId === args.workspaceId ||
              taskProjId === args.workspaceId ||
              (filterProjectIdFromId !== undefined && taskProjId === filterProjectIdFromId)
            if (!matchesId) return false
          }
          if (wsPathFilter) {
            const taskPath = task.workspacePath ?? ''
            const taskProjId = matchProjectIdForWorkspace(task.workspaceId, task.workspacePath, snap.workspaces)
            const matchesPath =
              Boolean(taskPath) &&
              (isPathEqualOrInside(taskPath, wsPathFilter) ||
                isPathEqualOrInside(wsPathFilter, taskPath) ||
                (wsPathKey !== '' && pathComparisonKey(taskPath).includes(wsPathKey)))
            const matchesProject =
              filterProjectIdFromPath !== undefined &&
              (task.workspaceId === filterProjectIdFromPath || taskProjId === filterProjectIdFromPath)
            if (!matchesPath && !matchesProject) return false
          }
          if (args.priority && task.priority !== args.priority) return false
          if (args.tag && !task.tags.some((t) => t.name === args.tag)) return false
          if (needle) {
            const hay = [
              task.title,
              task.description,
              task.userNotes ?? '',
              task.workspaceLabel ?? '',
              task.workspacePath ?? '',
              task.freeze?.goal ?? '',
              task.freeze?.next ?? '',
              ...task.tags.map((t) => t.name),
            ]
              .join('\n')
              .toLowerCase()
            if (!hay.includes(needle)) return false
          }
          return true
        })
        const limit = args.limit ?? 50
        return textResult(
          {
            ok: true,
            revision: snap.revision,
            counts: snap.counts,
            availableTags: service.getAllowedAgentTags(),
            total: matched.length,
            tasks: matched.slice(0, limit).map(summarizeTask),
          },
          true,
        )
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.registerTool(
    'board_get',
    {
      title: 'Get Agy Board Task',
      description:
        'Show one interactive card for the selected task. Do not repeat it with board_card. Use each subgoal’s responsibility to explain who acts, including human checkpoints. Get full task details including human-exclusive userNotes (read-only for agents; treat as highest-priority override), concise description brief, full execution contract prompt, freeze snapshot, subgoals, TaskSpace refs, comments, linked conversations, executions (with per-round contractSnapshot), and recent events.',
      inputSchema: {
        taskId: z.string().min(1),
      },
      _meta: { ui: { resourceUri: MCP_APP_CARD_URI } },
    },
    async ({ taskId }) => {
      try {
        const task = service.getTask(taskId)
        if (!task) return errResult(new Error(`No task with id '${taskId}'.`))
        return textResult({ ok: true, task: describeTask(task), events: service.listTaskEvents(taskId, 30) }, true)
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.registerTool(
    'board_card',
    {
      title: 'Agy Board Status Card',
      description:
        'Display only the requested taskId or taskIds in chat. Use board_list for lookups. Use each subgoal’s responsibility to explain who acts, including human checkpoints. Set focusInBoard only to open one task in the sidebar. Use overview or workspacePath ONLY if the user explicitly asks to see a board or workspace overview.',
      inputSchema: {
        taskId: z.string().trim().min(1).optional(),
        taskIds: z.array(z.string().trim().min(1)).min(1).max(12).optional(),
        overview: z.boolean().optional(),
        workspacePath: z.string().trim().min(1).optional(),
        focusInBoard: z.boolean().optional(),
      },
      _meta: { ui: { resourceUri: MCP_APP_CARD_URI } },
    },
    async ({ taskId, taskIds, workspacePath, overview, focusInBoard }) => {
      try {
        if (taskId && taskIds) throw new Error('Use either taskId or taskIds.')
        const ids = taskId ? [taskId] : [...new Set(taskIds)]
        if (focusInBoard && ids.length !== 1) throw new Error('Focus requires one task ID.')
        if (ids.length) {
          if (overview) throw new Error('Choose selected tasks or an overview.')
          // Preserve the requested order. A missing ID must never fall back to a board-wide list.
          const selected = ids.map((id) => {
            const task = service.getTask(id)
            if (!task) throw new Error(`No task with id '${id}'.`)
            return task
          })
          if (selected.length > 1) {
            return textResult({ ok: true, scope: 'selection', total: selected.length, tasks: selected.map(summarizeTask) }, true)
          }
          const task = describeTask(selected[0])
          const focusRequest = focusInBoard ? service.requestFocusTask(task.id) : undefined
          return textResult(
            {
              ok: true,
              task,
              ...(focusRequest
                ? { focusRequest, sidecarUri: 'sidecar://agy-board/board/' }
                : {}),
            },
            true,
          )
        }
        if (!overview && !workspacePath) throw new Error('Specify taskId or taskIds. Only use overview=true for an explicit board overview.')
        const snap = service.getSnapshot({ includeArchived: false })
        const filterProjId = workspacePath
          ? matchProjectIdForWorkspace(undefined, workspacePath, snap.workspaces)
          : undefined
        const relevant = snap.tasks.filter((t) => {
          if (t.phase === 'closed') return false
          if (workspacePath) {
            const pMatch =
              Boolean(t.workspacePath) &&
              (isPathEqualOrInside(t.workspacePath!, workspacePath) ||
                isPathEqualOrInside(workspacePath, t.workspacePath!))
            const projMatch =
              filterProjId !== undefined &&
              (t.workspaceId === filterProjId ||
                matchProjectIdForWorkspace(t.workspaceId, t.workspacePath, snap.workspaces) === filterProjId)
            return pMatch || projMatch
          }
          return true
        })
        return textResult(
          {
            ok: true,
            revision: snap.revision,
            scope: workspacePath ? 'workspace' : 'overview',
            total: relevant.length,
            tasks: relevant.slice(0, 12).map(summarizeTask),
          },
          true,
        )
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.tool(
    'board_workspaces',
    'List Antigravity registered workspaces, custom workspaces, and recent conversations per workspace.',
    {
      workspacePath: z.string().optional(),
      query: z.string().optional(),
      limitConversations: z.number().int().min(1).max(500).optional(),
    },
    async ({ workspacePath, query, limitConversations }) => {
      try {
        const workspaces = service.listWorkspaces()
        const conversations = service.listRecentConversations({
          workspacePath,
          query,
          limit: limitConversations ?? 30,
        })
        return textResult({
          ok: true,
          workspaces,
          recentConversations: conversations.conversations,
          hasMoreConversations: conversations.hasMore,
        })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.registerTool(
    'board_create',
    {
      title: 'Create Agy Board Task',
      description:
        'Stage a new task on Agy Board. Agent-created cards wait for human approval in todo/draft or backlog. Enforce cold-start 3-second clarity: `title` (target ~15, <=25 chars) MUST carry Object/Project + Purpose/Action and MUST NOT manually prefix [Reminder] or [TODO] (use taskKind/humanSubKind/tags instead); `description` MUST be a 1–3 sentence human-readable brief (<=200 chars, target 180–200) explicitly covering Why (context) -> What (action) -> Done/Next (never offload core context solely to originSummary or prompt); fill `nextAction` (1-sentence immediate action, especially for human/reminder cards); explicitly pass `taskKind` (agent/human/relay) and `humanSubKind` (schedule/reminder). Put the full execution contract/plan in `prompt` and `subgoals`. Human-exclusive `userNotes` cannot be set via MCP. Keep `tags` minimal (0–1 tag from curated presets: idea, research, dev, reminder, ops, docs — or an existing active board tag); AI cannot auto-create new tags.',
      inputSchema: {
        title: z
          .string()
          .min(1)
          .describe('Scannable title carrying Object/Project + Purpose/Action (target ~15, <=25 chars). Do NOT prefix [Reminder] or [TODO].'),
        description: z
          .string()
          .describe('Concise 1–3 sentence human-readable brief (<=200 chars, target 180–200) covering Why (context) -> What (core action) -> Done/Next. Do NOT dump multi-paragraph plans here or hide core context only in originSummary/prompt.')
          .optional(),
        prompt: z
          .string()
          .describe('Full Agent Execution Contract / implementation plan and first-round instructions (Markdown supported).')
          .optional(),
        phase: z.enum(TASK_PHASES).optional(),
        subPhase: z.enum(['draft', 'ready', 'backlog']).optional(),
        runnerMode: z.enum(RUNNER_MODES).optional(),
        defaultGateMode: z.enum(GATE_MODES).optional(),
        maxSubgoalAttempts: z.number().int().min(1).max(3).optional(),
        priority: z.enum(TASK_PRIORITIES).optional(),
        taskKind: z
          .enum(['agent', 'human', 'relay'])
          .describe("Execution ownership: 'agent' (default AI task), 'human' (personal todo/schedule/reminder), or 'relay' (AI+human baton handoff). Auto-inferred as 'human' when reminderAt or schedule.action='remind' is set.")
          .optional(),
        humanSubKind: z
          .enum(['schedule', 'reminder'])
          .describe("Sub-kind when taskKind='human': 'reminder' or 'schedule'. Defaults to 'reminder' when reminderAt or schedule.action='remind' is provided.")
          .optional(),
        timeSlot: z.string().optional(),
        trackName: z.string().optional(),
        createdBy: z.enum(['user', 'ai']).optional(),
        discoveredFromTaskId: z.string().optional(),
        originSummary: z.string().optional(),
        originConversationId: z.string().optional(),
        parentConversationId: z.string().optional(),
        workspaceId: z.string().optional(),
        workspacePath: z.string().optional(),
        nextAction: z
          .string()
          .describe('1-sentence immediate action summary displayed directly on the card cover (strongly recommended at creation, especially for human/reminder cards).')
          .optional(),
        dueAt: z.number().int().optional(),
        mode: z.string().optional(),
        model: z.string().optional(),
        reasoningEffort: z.string().optional(),
        permission: z.enum(TASK_PERMISSIONS).optional(),
        reuseSession: z.boolean().optional(),
        useWorktree: z.boolean().optional(),
        writeGate: z.enum(['unlocked', 'locked']).optional(),
        reminderAt: z.number().int().optional(),
        handover: handoverSchema.optional(),
        tags: z
          .array(
            z.object({
              name: z.string().min(1),
              promptPrefix: z.string().optional(),
            }),
          )
          .optional(),
        freeze: z
          .union([
            z.string(),
            z.object({
              goal: z.string(),
              progress: z.string(),
              next: z.string(),
            }),
          ])
          .optional(),
        subgoals: z
          .array(
            plannedSubgoal,
          )
          .optional(),
        refs: z
          .array(
            z.object({
              kind: z.enum(['file', 'url', 'artifact', 'command', 'doc']),
              target: z.string().min(1),
              label: z.string().optional(),
            }),
          )
          .optional(),
        schedule: z
          .object({
            enabled: z.boolean(),
            mode: z.enum(['cron', 'once', 'after_completion']).optional(),
            cron: z.string().optional(),
            at: z.number().int().optional(),
            intervalDays: z.number().int().min(1).optional(),
            atHour: z.number().int().min(0).max(23).optional(),
            atMinute: z.number().int().min(0).max(59).optional(),
            action: z.enum(['dispatch', 'remind']).optional(),
            sessionMode: z.enum(['new', 'auto']).optional(),
            misfirePolicy: z.enum(['prompt', 'catch_up_once', 'skip']).optional(),
            overlapPolicy: z.enum(['wait_review', 'allow_replace']).optional(),
            timeZone: z.string().nullable().optional(),
            maxRuns: z.number().int().nullable().optional(),
          })
          .optional(),
      },
      _meta: { ui: { resourceUri: MCP_APP_CARD_URI } },
    },
    async (args, extra) => {
      try {
        const { caller } = authorize('board_create', {}, extra._meta)
        const tagPolicy = args.tags && args.tags.length > 0 ? service.resolveAgentTagPolicy(args.tags) : undefined
        const titleResult = stripRedundantTitlePrefix(args.title)
        const task = service.createTask({
          ...args, title: titleResult.cleanedTitle, originConversationId: args.originConversationId?.trim() || caller,
        }, 'mcp')
        const warnings = collectCreateQualityWarnings(task, titleResult)
        const warningsNotice = warnings.length > 0 ? { warnings } : {}
        const tagNotice =
          tagPolicy && tagPolicy.recommended.length > 0
            ? {
                recommendedTags: tagPolicy.recommended,
                allowedTags: tagPolicy.allowedTags,
                tagPolicyNote:
                  'AI cannot auto-create new tags. Unapproved tags were omitted; suggest them to the user in chat or reuse an existing/curated tag.',
              }
            : {}
        const fullTask = describeTask(task)
        return textResult(
          { ok: true, task: summarizeTask(task), fullTask, ...tagNotice, ...warningsNotice },
          { ok: true, task: fullTask, fullTask, ...tagNotice, ...warningsNotice },
        )
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.tool(
    'board_update',
    'Update task metadata, concise `description` brief (1–3 sentences, <=200 chars, covering Why -> What -> Done/Next), execution contract `prompt`, workspace binding, dueAt, handover, mode, model, reasoningEffort, nextAction, priority, writeGate, tags (curated/existing only; AI cannot auto-create new tags), or freeze snapshot. Human-exclusive `userNotes` is protected and CANNOT be modified via MCP (use `board_comment_add` to append agent progress). Changing an approved AI plan or its execution settings returns it to draft and retires outstanding assignments. Use comments for progress. Permission changes require human confirmation.',
    {
      taskId: z.string().min(1),
      title: z
        .string()
        .describe('Scannable title carrying Object/Project + Purpose/Action (target ~15, <=25 chars). Do NOT prefix [Reminder] or [TODO].')
        .optional(),
      description: z
        .string()
        .describe('Concise 1–3 sentence human-readable brief summary (<=200 chars) covering Why -> What -> Done/Next; keep full plans in `prompt`.')
        .optional(),
      prompt: z
        .string()
        .describe('Full Agent Execution Contract / implementation plan (Markdown supported).')
        .optional(),
      priority: z.enum(TASK_PRIORITIES).optional(),
      taskKind: z
        .enum(['agent', 'human', 'relay'])
        .describe("Execution ownership: 'agent' (AI task), 'human' (personal todo/schedule/reminder), or 'relay' (AI+human baton handoff).")
        .optional(),
      humanSubKind: z
        .enum(['schedule', 'reminder'])
        .nullable()
        .describe("Sub-kind when taskKind='human': 'reminder' or 'schedule' (null to clear).")
        .optional(),
      timeSlot: z.string().nullable().optional(),
      trackName: z.string().nullable().optional(),
      workspaceId: z.string().nullable().optional(),
      workspacePath: z.string().nullable().optional(),
      blockedReason: z.string().nullable().optional(),
      nextAction: z
        .string()
        .nullable()
        .describe('1-sentence immediate action summary displayed directly on the card cover (null to clear).')
        .optional(),
      dueAt: z.number().int().nullable().optional(),
      runnerMode: z.enum(RUNNER_MODES).optional(),
      mode: z.string().nullable().optional(),
      model: z.string().nullable().optional(),
      reasoningEffort: z.string().nullable().optional(),
      writeGate: z.enum(['unlocked', 'locked']).optional(),
      permission: z.enum(TASK_PERMISSIONS).nullable().optional(),
      reuseSession: z.boolean().optional(),
      useWorktree: z.boolean().optional(),
      handover: z.union([z.null(), handoverSchema]).optional(),
      tags: z
        .array(z.object({ name: z.string().min(1), promptPrefix: z.string().optional() }))
        .nullable()
        .optional(),
      freeze: z
        .union([
          z.null(),
          z.string(),
          z.object({ goal: z.string(), progress: z.string(), next: z.string() }),
        ])
        .optional(),
      textReceipts: z.object({
        title: z.string(), description: z.string(), prompt: z.string(), nextAction: z.string(),
      }).partial().optional().describe('For inline edits, pass the matching field versions from the displayed card.'),
    },
    async ({ taskId, textReceipts, ...patch }, extra) => {
      try {
        const { caller, assignment } = authorize('board_update', { taskId, ...patch }, extra._meta)
        if (patch.writeGate === 'unlocked') {
          const lockedTask = getLockedTaskForCallerConversation(service, caller, taskId)
          if (lockedTask) {
            return errResult(
              new Error(
                `agy-board Write Gate is LOCKED on task "${lockedTask.title}" (${lockedTask.id}). Unlocking writeGate from an agent MCP call in a locked conversation is denied.`,
              ),
            )
          }
        }
        const tagPolicy =
          Array.isArray(patch.tags) && patch.tags.length > 0 ? service.resolveAgentTagPolicy(patch.tags) : undefined
        const titleClean =
          typeof patch.title === 'string' && patch.title.trim()
            ? stripRedundantTitlePrefix(patch.title)
            : undefined
        const normalizedPatch = titleClean ? { ...patch, title: titleClean.cleanedTitle } : patch
        const task = service.updateTask(taskId, normalizedPatch, 'mcp', assignment, textReceipts)
        const warnings = collectTitlePrefixWarnings(task.title, titleClean)
        const warningsNotice = warnings.length > 0 ? { warnings } : {}
        const tagNotice =
          tagPolicy && tagPolicy.recommended.length > 0
            ? {
                recommendedTags: tagPolicy.recommended,
                allowedTags: tagPolicy.allowedTags,
                tagPolicyNote:
                  'AI cannot auto-create new tags. Unapproved tags were omitted; suggest them to the user in chat or reuse an existing/curated tag.',
              }
            : {}
        return textResult(
          { ok: true, task: summarizeTask(task), approvalRequired: task.approvedAt === undefined, ...tagNotice, ...warningsNotice },
          { ok: true, task, approvalRequired: task.approvedAt === undefined, ...tagNotice, ...warningsNotice },
        )
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.tool(
    'board_transition',
    'Transition a task across phases (needs_you, active, on_hold, todo, closed) or archive/restore it. Complete required subgoals before closing. Overrides require a human.',
    {
      taskId: z.string().min(1),
      action: z.enum(['phase', 'archive', 'restore']).default('phase'),
      planReceipt: z.string().optional(),
      phase: z.enum(TASK_PHASES).optional(),
      subPhase: z
        .enum([
          'review',
          'blocked',
          'needs_input',
          'permission_pending',
          'reminder_due',
          'human_turn',
          'running',
          'working',
          'paused',
          'waiting',
          'draft',
          'ready',
          'backlog',
          'done',
          'cancelled',
        ])
        .optional(),
      blockedReason: z.string().nullable().optional(),
      nextAction: z.string().nullable().optional(),
      summary: z
        .string()
        .describe(
          'Optional concise 1-sentence factual receipt (target <=40 Chinese chars, max 240 chars): what was done + verification status + unverified risks. Recorded when moving an active task into needs_you (review/needs_input).',
        )
        .optional(),
      force: z.boolean().optional(),
    },
    async (args, extra) => {
      try {
        const { caller, assignment } = authorize('board_transition', args, extra._meta)
        if (args.action === 'archive' || (args.action === 'phase' && args.phase === 'closed')) {
          const lockedTask = getLockedTaskForCallerConversation(service, caller, args.taskId)
          if (lockedTask) {
            return errResult(
              new Error(
                `agy-board Write Gate is LOCKED on task "${lockedTask.title}" (${lockedTask.id}). Closing or archiving from a locked conversation is denied.`,
              ),
            )
          }
        }
        if (args.action === 'archive') {
          return textResult({ ok: true, task: summarizeTask(service.archiveTask(args.taskId, 'mcp', args.planReceipt)) })
        }
        if (args.action === 'restore') {
          return textResult({ ok: true, task: summarizeTask(service.restoreTask(args.taskId, 'mcp', args.planReceipt)) })
        }
        if (!args.phase) return errResult(new Error('phase is required when action=phase.'))
        const current = service.getTask(args.taskId)
        if (
          current?.phase === 'todo' &&
          current.subPhase === 'draft' &&
          !(args.phase === 'todo' && args.subPhase === 'draft')
        ) {
          return errResult(
            new Error(
              'Draft approval is a human gate. Ask the user to approve the draft inside the inline MCP card or Agy Board UI instead of transitioning an AI draft over MCP.',
            ),
          )
        }
        const task = service.transitionPhase(args.taskId, args.phase as TaskPhase, {
          planReceipt: args.planReceipt,
          subPhase: args.subPhase as TaskSubPhase | undefined,
          blockedReason: args.blockedReason,
          nextAction: args.nextAction,
          summary: args.summary,
          force: args.force,
          source: 'mcp',
        }, assignment)
        return textResult({ ok: true, task: summarizeTask(task) }, { ok: true, task })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.tool(
    'board_plan_breakdown',
    'Break down a task (existing taskId or new title+workspace) into structured lightweight subgoals with dependency checks and planRevision tracking. Extending an approved AI plan requires another human review.',
    {
      taskId: z.string().optional(),
      title: z.string().optional(),
      description: z.string().optional(),
      workspaceId: z.string().optional(),
      workspacePath: z.string().optional(),
      replace: z.boolean().optional(),
      subgoals: z
        .array(
          plannedSubgoal,
        )
        .min(1),
    },
    async (args, extra) => {
      try {
        const { assignment } = authorize('board_plan_breakdown', args, extra._meta)
        const task = service.planBreakdown(args, 'mcp', () => {
          if (args.taskId) assertAssignment(service.db, args.taskId, assignment)
        })
        return textResult({
          ok: true, taskId: task.id, subPhase: task.subPhase, approvalRequired: task.approvedAt === undefined,
          planRevision: task.planRevision, subgoals: describeTask(task).subgoals, rollup: task.subgoalRollup,
        })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.registerTool(
    'plan_to_board',
    {
      description: 'Publish one draft. Assigned planner: send just subgoals on the original idea. For a new card also supply title, description, nextAction and workspace.',
      inputSchema: planToolInput,
    },
    async (input, extra) => {
      let caller: string | undefined
      try {
        caller = authorize('plan_to_board', input, extra._meta).caller
        const args = parsePlanSubmission(input, restrictedSession(service.db, caller)?.role === 'planner')
        const tagPolicy = args.tags && args.tags.length > 0 ? service.resolveAgentTagPolicy(args.tags) : undefined
        const task = service.publishPlan(args, caller)
        const tagNotice =
          tagPolicy && tagPolicy.recommended.length > 0
            ? {
                recommendedTags: tagPolicy.recommended,
                allowedTags: tagPolicy.allowedTags,
                tagPolicyNote:
                  'AI cannot auto-create new tags. Unapproved tags were omitted; suggest them to the user in chat or reuse an existing/curated tag.',
              }
            : {}
        return textResult({
          ok: true,
          taskId: task.id,
          planRevision: task.planRevision,
          task: summarizeTask(task),
          subgoals: describeTask(task).subgoals,
          rollup: task.subgoalRollup,
          ...tagNotice,
        })
      } catch (err) {
        const { error, failure } = rejectedSubmission(input, err)
        const budget = caller && service.recordPlannerFailure(caller, failure)
        if (!budget) return errResult(error)
        const stop = Boolean(budget.stopReason)
        const instruction = stop
          ? 'STOP. This planning session is closed. Make no further tool calls. Report the failure and leave the original card for the owner.'
          : 'Correct the indicated fields and submit the complete steps once. Never repeat a rejected submission.'
        // A closed assignment is a final result, not another repair prompt for the host.
        const reply = textResult({ ok: false, stop, instruction, error, ...budget }, true)
        return stop ? reply : { ...reply, isError: true }
      }
    },
  )

  server.tool(
    'board_subgoal_update',
    'Create, update, complete, or skip a lightweight subgoal on a task. Submit progress separately from instruction edits. Changing an approved AI step requires human review. Completing all required subgoals automatically rolls an active task into needs_you/review.',
    {
      taskId: z.string().min(1),
      ...gateFields,
      planReceipt: z.string().optional(),
      subgoalId: z.string().optional(),
      title: z.string().optional(),
      detail: z.string().optional(),
      kind: z.enum(['acceptance', 'implementation', 'review', 'custom']).optional(),
      required: z.boolean().optional(),
      status: z.enum(['open', 'in_progress', 'done', 'skipped']).optional(),
      sortOrder: z.number().int().optional(),
      dependencies: z.array(z.string()).optional(),
      assignee: z.enum(['agent', 'human']).optional(),
      reminderTime: z.string().nullable().optional(),
      remindCycle: z.enum(['once', 'daily', 'weekdays', 'weekly']).nullable().optional(),
      timeSlot: z.string().nullable().optional(),
      stepNote: z.string().nullable().optional(),
      stepPrompt: z.string().nullable().optional(),
      handoffTrigger: z.enum(['manual', 'auto', 'scheduled']).nullable().optional(),
      sandboxDir: z.string().nullable().optional(),
      summary: z
        .string()
        .describe(
          'Optional concise 1-sentence factual receipt (target <=40 Chinese chars, max 240 chars): what was done + verification status + unverified risks. Saved when completing the final required subgoal.',
        )
        .optional(),
    },
    async (args, extra) => {
      try {
        const { assignment } = authorize('board_subgoal_update', args, extra._meta)
        if (!args.subgoalId) {
          if (!args.title) return errResult(new Error('title is required when creating a subgoal without subgoalId.'))
          const task = service.addSubgoal(
            args.taskId,
            {
              title: args.title,
              detail: args.detail,
              kind: args.kind,
              required: args.required,
              dependencies: args.dependencies,
              assignee: args.assignee,
              reminderTime: args.reminderTime ?? undefined,
              remindCycle: args.remindCycle ?? undefined,
              timeSlot: args.timeSlot ?? undefined,
              stepNote: args.stepNote ?? undefined,
              stepPrompt: args.stepPrompt ?? undefined,
              handoffTrigger: args.handoffTrigger ?? undefined,
              sandboxDir: args.sandboxDir ?? undefined,
              gateMode: args.gateMode,
              verifyCmd: args.verifyCmd,
              expectedRefs: args.expectedRefs,
            },
            'mcp', assignment,
          )
          const fullTask = describeTask(task)
          const result = {
            ok: true, subgoals: fullTask.subgoals, rollup: task.subgoalRollup, phase: task.phase,
            subPhase: task.subPhase, approvalRequired: task.approvedAt === undefined,
          }
          return textResult(result, { ...result, task: fullTask })
        }
        const { task } = await service.updateSubgoalAndHandoff(
          args.taskId,
          args.subgoalId,
          {
            title: args.title,
            detail: args.detail,
            kind: args.kind,
            required: args.required,
            status: args.status,
            sortOrder: args.sortOrder,
            dependencies: args.dependencies,
            assignee: args.assignee,
            reminderTime: args.reminderTime,
            remindCycle: args.remindCycle,
            timeSlot: args.timeSlot,
            stepNote: args.stepNote,
            stepPrompt: args.stepPrompt,
            handoffTrigger: args.handoffTrigger,
            sandboxDir: args.sandboxDir,
            gateMode: args.gateMode,
            verifyCmd: args.verifyCmd,
            expectedRefs: args.expectedRefs,
            summary: args.summary,
          },
          'mcp', assignment, args.planReceipt,
        )
        const completed = args.status === 'done' || args.status === 'skipped'
        const active = task.executions.find((e) => !e.endedAt)
        const instruction = completed && task.runnerMode !== 'parallel' ? nextStepInstruction(task, active?.subgoalId) : undefined
        const fullTask = describeTask(task)
        const result = {
          ok: true, phase: task.phase, subPhase: task.subPhase, rollup: task.subgoalRollup, subgoals: selectedSteps(fullTask),
          approvalRequired: task.approvedAt === undefined,
          ...(instruction ? { nextStep: nextExecutableStep(fullTask), instruction } : {}),
          ...(completed && !instruction ? { stop: true } : {}),
        }
        return textResult(result, { ...result, task: fullTask })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.tool(
    'board_review_image',
    'View one submitted PNG for your assigned, pending figure review. Use its zero-based index from the review prompt.',
    { taskId: z.string().min(1), subgoalId: z.string().min(1), index: z.number().int().min(0).max(63) },
    async (args, extra) => {
      try {
        const { caller } = authorize('board_review_image', args, extra._meta)
        const { data, ...info } = service.fetchReviewImage(args.taskId, args.subgoalId, args.index, caller ?? '')
        return { content: [
          { type: 'text' as const, text: JSON.stringify({ ok: true, index: args.index, ...info }) },
          { type: 'image' as const, data: data.toString('base64'), mimeType: 'image/png' },
        ] }
      } catch (err) { return errResult(err) }
    },
  )

  server.tool(
    'board_subgoal_verdict',
    'Only the independent reviewer assigned to this step may submit one verdict. Include actionable issues on rejection.',
    {
      taskId: z.string().min(1), subgoalId: z.string().min(1), pass: z.boolean(),
      summary: z.string().max(600).optional(), issues: z.array(z.string().min(1).max(600)).max(16).optional(),
      visualChecks: z.array(z.object({
        index: z.number().int().min(0).max(63), occlusion: z.string().max(400), typeSize: z.string().max(400),
        units: z.string().max(400), legend: z.string().max(400), consistency: z.string().max(400),
      })).max(64).optional(),
      resolutions: z.array(z.object({
        id: z.string().max(48), resolved: z.boolean(), evidence: z.string().max(400),
      })).max(256).optional(),
    },
    async (args, extra) => {
      try {
        const { caller } = authorize('board_subgoal_verdict', args, extra._meta)
        const task = await service.submitSubgoalVerdict(args.taskId, args.subgoalId, args, caller ?? '')
        const fullTask = describeTask(task)
        const step = fullTask.subgoals.find((s) => s.id === args.subgoalId)
        return textResult({ ok: true, phase: task.phase, subPhase: task.subPhase, step, stop: true }, { ok: true, task: fullTask })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.tool(
    'board_comment_add',
    'Append a markdown progress comment onto an Agy Board task.',
    {
      taskId: z.string().min(1),
      bodyMd: z.string().min(1),
      author: z.string().optional(),
    },
    async (args, extra) => {
      try {
        authorize('board_comment_add', args, extra._meta)
        const res = service.addTaskComment(args.taskId, { author: args.author ?? 'agent', bodyMd: args.bodyMd }, 'mcp')
        return textResult({ ok: true, comment: res.comment, totalComments: res.task.comments?.length ?? 0 })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.tool(
    'board_ref_add',
    'Register a read-only TaskSpace deliverable or context pointer (file, url, artifact, command, doc) on a task/subgoal.',
    {
      taskId: z.string().min(1),
      kind: z.enum(['file', 'url', 'artifact', 'command', 'doc']).default('file'),
      target: z.string().min(1),
      label: z.string().optional(),
      subgoalId: z.string().optional(),
      round: z.number().int().optional(),
    },
    async (args, extra) => {
      try {
        const { assignment } = authorize('board_ref_add', args, extra._meta)
        const res = service.addTaskRef(
          args.taskId,
          {
            kind: args.kind as TaskRefKind,
            target: args.target,
            label: args.label,
            subgoalId: args.subgoalId ?? assignment?.subgoalId,
            round: args.round,
          },
          'mcp', assignment,
        )
        return textResult({ ok: true, ref: res.ref, totalRefs: res.task.refs.length })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.tool(
    'board_dispatch',
    'Launch a new Antigravity conversation or resume/rework an existing one in the task target workspace (respects LaunchAdmissionQueue, git worktree isolation, and human permission confirmation gate).',
    {
      taskId: z.string().min(1),
      subgoalId: z.string().optional(),
      mode: z.enum(['auto', 'new', 'resume', 'rework']).default('auto'),
      conversationId: z.string().optional(),
      reworkInstructions: z.string().optional(),
      extraInstruction: z.string().optional(),
      model: z.string().optional(),
      profile: z.string().optional(),
      reasoningEffort: z.string().optional(),
      useWorktree: z.boolean().optional(),
      planReceipt: z.string().optional(),
    },
    async (args, extra) => {
      try {
        authorize('board_dispatch', args, extra._meta)
        const res = await service.dispatchTask(args.taskId, {
          planReceipt: args.planReceipt,
          subgoalId: args.subgoalId,
          mode: args.mode,
          conversationId: args.conversationId,
          reworkInstructions: args.reworkInstructions,
          extraInstruction: args.extraInstruction,
          model: args.model,
          profile: args.profile,
          reasoningEffort: args.reasoningEffort,
          useWorktree: args.useWorktree,
          source: 'mcp',
        })
        return textResult(
          {
            ok: true,
            action: res.action,
            executionId: res.executionId,
            conversationId: res.conversationId,
            phase: res.task.phase,
            worktreePath: res.task.worktreePath,
            worktreeBranch: res.task.worktreeBranch,
          },
          {
            ok: true,
            task: res.task,
            action: res.action,
            executionId: res.executionId,
            conversationId: res.conversationId,
            phase: res.task.phase,
            worktreePath: res.task.worktreePath,
            worktreeBranch: res.task.worktreeBranch,
          },
        )
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.tool(
    'board_schedule',
    'Set a task one-time reminder (reminderAt) or arm/disarm/clear a zone-aware cron, once, or after_completion schedule.',
    {
      taskId: z.string().min(1),
      reminderAt: z.number().int().nullable().optional(),
      schedule: z
        .object({
          enabled: z.boolean().optional(),
          mode: z.enum(['cron', 'once', 'after_completion']).optional(),
          cron: z.string().optional(),
          at: z.number().int().optional(),
          intervalDays: z.number().int().min(1).optional(),
          atHour: z.number().int().min(0).max(23).nullable().optional(),
          atMinute: z.number().int().min(0).max(59).nullable().optional(),
          action: z.enum(['dispatch', 'remind']).optional(),
          sessionMode: z.enum(['new', 'auto']).optional(),
          misfirePolicy: z.enum(['prompt', 'catch_up_once', 'skip']).optional(),
          overlapPolicy: z.enum(['wait_review', 'allow_replace']).optional(),
          timeZone: z.string().nullable().optional(),
          maxRuns: z.number().int().nullable().optional(),
          clear: z.boolean().optional(),
        })
        .nullable()
        .optional(),
    },
    async (args, extra) => {
      try {
        authorize('board_schedule', args, extra._meta)
        let task: TaskRecord | undefined
        if (args.reminderAt !== undefined) {
          task = service.setTaskReminder(args.taskId, args.reminderAt, 'mcp')
        }
        if (args.schedule !== undefined) {
          task = service.setTaskSchedule(args.taskId, args.schedule, 'mcp')
        }
        if (!task) {
          return errResult(new Error('Provide reminderAt and/or schedule.'))
        }
        return textResult({ ok: true, reminderAt: task.reminderAt, schedule: task.schedule })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.tool(
    'next_ready_task',
    'Pick the highest-priority ready task (plus its unblocked subgoals) filtered optionally by workspace or tag.',
    {
      workspacePath: z.string().optional(),
      workspaceId: z.string().optional(),
      tag: z.string().optional(),
      includeNeedsYou: z.boolean().optional(),
      includeOnHold: z.boolean().optional(),
    },
    async (args) => {
      try {
        const snap = service.getSnapshot({ includeArchived: false })
        const allowedPhases = new Set<TaskPhase>(['todo'])
        if (args.includeNeedsYou === true) allowedPhases.add('needs_you')
        if (args.includeOnHold === true) allowedPhases.add('on_hold')

        const filterProjId = args.workspacePath
          ? matchProjectIdForWorkspace(undefined, args.workspacePath, snap.workspaces)
          : undefined

        const candidates = snap.tasks.filter((t) => {
          if (t.archivedAt !== undefined || !allowedPhases.has(t.phase)) return false
          if (t.runScope || blockedByStaleInputs(t) || t.approvedAt === undefined || t.taskKind === 'human' || hasOpenExecution(t) ||
              t.userMarks?.laterAt !== undefined || t.userMarks?.ignoredAt !== undefined || (t.userMarks?.snoozedUntil ?? 0) > Date.now() ||
              (t.phase === 'todo' && t.subPhase !== 'ready') ||
              ['permission_pending', 'blocked', 'human_turn', 'review', 'reminder_due'].includes(t.subPhase)) return false
          const next = nextExecutableStep(t)
          if (next?.assignee === 'human' || next?.gateMode === 'manual' || (!next && t.subgoalRollup.requiredRemaining > 0)) return false
          if (requiresPermissionConfirmation(t, snap.sessionDefaultPermission)) return false
          if (args.workspaceId && t.workspaceId !== args.workspaceId) return false
          if (args.workspacePath) {
            const pMatch =
              Boolean(t.workspacePath) &&
              (isPathEqualOrInside(t.workspacePath!, args.workspacePath) ||
                isPathEqualOrInside(args.workspacePath, t.workspacePath!))
            const projMatch = filterProjId !== undefined && t.workspaceId === filterProjId
            if (!pMatch && !projMatch) return false
          }
          if (args.tag && !t.tags.some((tg) => tg.name === args.tag)) return false
          return true
        })

        if (candidates.length === 0) {
          return textResult({ ok: true, task: null, nextSubgoals: [], message: 'No ready tasks found.' })
        }

        const phaseOrder: Record<TaskPhase, number> = {
          todo: 0,
          needs_you: 1,
          on_hold: 2,
          active: 3,
          closed: 4,
        }
        candidates.sort((a, b) => {
          if (phaseOrder[a.phase] !== phaseOrder[b.phase]) return phaseOrder[a.phase] - phaseOrder[b.phase]
          if (PRIORITY_RANK[a.priority] !== PRIORITY_RANK[b.priority]) {
            return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
          }
          const aDue = a.dueAt ?? Number.MAX_SAFE_INTEGER
          const bDue = b.dueAt ?? Number.MAX_SAFE_INTEGER
          if (aDue !== bDue) return aDue - bDue
          if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder
          return a.createdAt - b.createdAt
        })

        const best = candidates[0]
        return textResult({
          ok: true,
          task: summarizeTask(best),
          nextSubgoals: availableSteps(describeTask(best)),
          candidatesCount: candidates.length,
        })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  // App-only human-gate tools (visibility: ["app"] — callable ONLY by embedded MCP App card UI, hidden from AI model)
  server.registerTool(
    'board_app_approve_draft',
    {
      title: 'Approve AI Draft (Card UI Only)',
      description: 'Human-triggered action inside MCP App card to approve a todo/draft task to todo/ready.',
      inputSchema: {
        taskId: z.string().min(1),
        approvalDigest: z.string().optional(),
        planReceipt: z.string().optional(),
      },
      _meta: { ui: { resourceUri: MCP_APP_CARD_URI, visibility: ['app'] } },
    },
    async ({ taskId, approvalDigest, planReceipt }, extra) => {
      try {
        authorize('board_app_approve_draft', { taskId }, extra._meta)
        const task = approveCard(taskId, approvalDigest ?? null, planReceipt ?? null)
        return textResult({ ok: true, task: summarizeTask(task) }, { ok: true, task })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.registerTool(
    'board_app_approve_and_dispatch',
    {
      title: 'Approve Draft & Dispatch (Card UI Only)',
      description:
        'Human-triggered action inside MCP App card to confirm permission if needed, approve an AI draft (if pending), and launch an execution session.',
      inputSchema: {
        taskId: z.string().min(1),
        approvalDigest: z.string().optional(),
        planReceipt: z.string().optional(),
        mode: z.enum(['auto', 'new', 'resume', 'rework']).default('auto'),
      },
      _meta: { ui: { resourceUri: MCP_APP_CARD_URI, visibility: ['app'] } },
    },
    async (args, extra) => {
      try {
        authorize('board_app_approve_and_dispatch', args, extra._meta)
        const approved = approveCard(args.taskId, args.approvalDigest ?? null, args.planReceipt ?? null)
        const res = await service.dispatchTask(args.taskId, { mode: args.mode, source: 'ui', planReceipt: approved.planReceipt ?? null })
        return textResult(
          {
            ok: true,
            action: res.action,
            executionId: res.executionId,
            conversationId: res.conversationId,
            phase: res.task.phase,
            task: summarizeTask(res.task),
          },
          {
            ok: true,
            task: res.task,
            action: res.action,
            executionId: res.executionId,
            conversationId: res.conversationId,
            phase: res.task.phase,
          },
        )
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.registerTool(
    'board_app_accept_round',
    {
      title: 'Accept Current Round (Card UI Only)',
      description: 'Complete the displayed round without ending the recurring schedule.',
      inputSchema: { taskId: z.string().min(1), planReceipt: z.string().min(1), scheduleReceipt: z.string().min(1) },
      _meta: { ui: { resourceUri: MCP_APP_CARD_URI, visibility: ['app'] } },
    },
    async (args, extra) => {
      try {
        authorize('board_app_accept_round', args, extra._meta)
        const current = service.getTask(args.taskId)
        if (!current) throw new Error('The task no longer exists.')
        checkDisplayedPlan(current, args.planReceipt)
        if (!activeRoundKind(current) || latestReviewState(current)?.needsInspection) {
          throw new Error('Review the current round in Agy Board before accepting.')
        }
        const task = service.completeScheduleCycle(args.taskId, { planReceipt: args.planReceipt }, 'ui', args.scheduleReceipt)
        return textResult({ ok: true, task: summarizeTask(task) }, { ok: true, task })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.registerTool(
    'board_app_human_step',
    {
      title: 'Confirm Human Step (Card UI Only)',
      description: 'Record the current human handoff without granting the model permission to perform human work.',
      inputSchema: { taskId: z.string().min(1), subgoalId: z.string().min(1), status: z.enum(['open', 'done']), planReceipt: z.string().optional() },
      _meta: { ui: { resourceUri: MCP_APP_CARD_URI, visibility: ['app'] } },
    },
    async (args, extra) => {
      try {
        authorize('board_app_human_step', args, extra._meta)
        const task = service.getTask(args.taskId)
        const step = task?.subgoals.find((s) => s.id === args.subgoalId)
        if (!step || task?.approvedAt === undefined || (step.assignee !== 'human' && step.gateMode !== 'manual')) {
          throw new Error('Select a human step on an approved task.')
        }
        const result = await service.updateSubgoalAndHandoff(
          args.taskId, args.subgoalId, { status: args.status }, 'ui', undefined, args.planReceipt ?? null,
        )
        return textResult({ ok: true, task: summarizeTask(result.task) }, { ok: true, task: result.task })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.registerTool(
    'board_app_confirm_permission',
    {
      title: 'Confirm Elevated Permission (Card UI Only)',
      description: 'Human-triggered action inside MCP App card to confirm elevated execution permission.',
      inputSchema: {
        taskId: z.string().min(1),
        approvalDigest: z.string().optional(),
        planReceipt: z.string().optional(),
      },
      _meta: { ui: { resourceUri: MCP_APP_CARD_URI, visibility: ['app'] } },
    },
    async ({ taskId, approvalDigest, planReceipt }, extra) => {
      try {
        authorize('board_app_confirm_permission', { taskId }, extra._meta)
        const task = service.confirmPermission(taskId, approvalDigest ?? null, planReceipt ?? null)
        return textResult({ ok: true, task: summarizeTask(task) }, { ok: true, task })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  server.registerTool(
    'board_app_save_user_notes',
    {
      title: 'Save Human Notes (Card UI Only)',
      description: 'Human-triggered inline edit inside MCP App card to update protected userNotes.',
      inputSchema: {
        taskId: z.string().min(1),
        userNotes: z.string().max(10000),
        noteReceipt: z.string().optional(),
      },
      _meta: { ui: { resourceUri: MCP_APP_CARD_URI, visibility: ['app'] } },
    },
    async ({ taskId, userNotes, noteReceipt }, extra) => {
      try {
        authorize('board_app_save_user_notes', { taskId }, extra._meta)
        const task = service.updateTask(taskId, { userNotes }, 'ui', undefined, { userNotes: noteReceipt })
        return textResult({ ok: true, task: summarizeTask(task) }, { ok: true, task })
      } catch (err) {
        return errResult(err)
      }
    },
  )

  return server
}

export async function startMcpStdioServer(pathOverrides?: HostPathOverrides): Promise<void> {
  installEpipeGuard()
  const paths = resolveHostPaths(pathOverrides)
  const db = new BoardDatabase(paths.dbPath)
  releasePluginCwdLock(paths.dbPath)
  const service = new BoardService(db, paths)
  const server = createBoardMcpServer(service)
  const transport = new StdioServerTransport()
  await server.connect(transport)
  process.on('exit', () => {
    try {
      db.close()
    } catch {
      // ignore
    }
  })
}

function isMainMcp(): boolean {
  if (!process.argv[1]) return false
  try {
    return (
      pathComparisonKey(realpathSync(resolve(process.argv[1]))) ===
      pathComparisonKey(realpathSync(fileURLToPath(import.meta.url)))
    )
  } catch {
    return process.argv[1].endsWith('mcp.mjs') || process.argv[1].endsWith('mcp.ts')
  }
}

if (isMainMcp()) {
  void startMcpStdioServer()
}
