import type { CardOrderOptions } from '../core/card-order.ts'
import type { ConversationCleanupOptions, ConversationCleanupResult } from '../core/conversation-cleanup.ts'
import type { ResearchLocale, ResearchRequest, ResearchTemplate, TemplateCatalog } from '../core/research.ts'
import type { NotificationPreferences, NotificationState } from '../core/notifications.ts'
import { reviewCommands, reviewPermission } from './command-review.ts'
import type {
  BatchTaskAction,
  GateSpec,
  RunnerMode,
  RunScopeRequest,
  BoardFocusRequest,
  BoardSnapshot,
  ConversationRole,
  DiscoveredConversation,
  HandoffTrigger,
  HostThemeSnapshot,
  HumanSubKind,
  RemindCycle,
  ScheduleAction,
  ScheduleMisfirePolicy,
  ScheduleMode,
  ScheduleOverlapPolicy,
  ScheduleSessionMode,
  StepAssignee,
  SubgoalKind,
  SubgoalStatus,
  TaskEventRecord,
  TaskHandoverInput,
  TaskKind,
  TaskPermission,
  TaskPhase,
  TaskPriority,
  TaskRecord,
  TaskRefKind,
  TaskSubPhase,
  WorkspaceRecord,
  WriteGateMode,
} from '../core/types.ts'

export interface ScheduleMutationPatch {
  enabled?: boolean
  mode?: ScheduleMode
  cron?: string
  at?: number
  intervalDays?: number
  atHour?: number | null
  atMinute?: number | null
  action?: ScheduleAction
  sessionMode?: ScheduleSessionMode
  misfirePolicy?: ScheduleMisfirePolicy
  overlapPolicy?: ScheduleOverlapPolicy
  timeZone?: string | null
  maxRuns?: number | null
  clear?: boolean
  discardDeferredDispatch?: boolean
  discardDeferredReminder?: boolean
}

export interface TaskCommentRecord {
  id: string
  taskId: string
  author: string
  bodyMd: string
  createdAt: number
}

export interface WorktreeDiffFile {
  path: string
  status?: string
  additions?: number
  deletions?: number
}

export interface WorktreeDiffResponse {
  ok?: boolean
  available?: boolean
  exists?: boolean
  worktreePath?: string
  branch?: string
  baseBranch?: string
  status?: string
  stat?: string
  diffStat?: string
  summary?: string
  diff?: string
  patch?: string
  hasChanges?: boolean
  truncated?: boolean
  clean?: boolean
  ahead?: number
  files?: WorktreeDiffFile[]
  message?: string
  error?: string
}

export type ClientTaskRecord = TaskRecord & {
  useWorktree?: boolean
  worktreePath?: string
  worktreeBranch?: string
  comments?: TaskCommentRecord[]
}

export interface TaskDetailResponse {
  revision?: number
  task: ClientTaskRecord
  events: TaskEventRecord[]
  comments?: TaskCommentRecord[]
}

export interface ConversationGovernanceConfig {
  autoRename: boolean
  titlePrefix: string
  autoTag: boolean
  autoGroup: boolean
  conversationGroupId: string
  autoArchiveOnFinish: boolean
}

export type { ConversationCleanupResult } from '../core/conversation-cleanup.ts'

export interface SidecarBridge {
  conversationId?: string
  fetch(url: string, options?: RequestInit): Promise<Response>
  getWorkspaceUris(): Promise<string[]>
  onWorkspaceChange(listener: (uris: string[]) => void): () => void
  ui?: {
    toggleAuxPane?(request?: unknown): void
    toggleConversation?(conversationId: string, options?: { split?: 'right'; [key: string]: unknown }): void
    addArtifactComment?(payload: { uri?: string; comment: string; selection?: string; pageTitle?: string }): void
  }
}

declare global {
  interface Window {
    sidecar?: SidecarBridge
  }
}

export function getSidecar(): SidecarBridge | undefined {
  return typeof window !== 'undefined' ? window.sidecar : undefined
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const sidecar = getSidecar()
  const fetcher = sidecar?.fetch ?? fetch
  const headers = new Headers(init?.headers)
  if (!headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json')
  }
  const res = await fetcher(url, { ...init, headers })
  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  let parseFailed = false
  if (text.trim()) {
    try {
      const val = JSON.parse(text) as unknown
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        parsed = val as Record<string, unknown>
      } else {
        parseFailed = true
      }
    } catch {
      parseFailed = true
    }
  }
  if (!res.ok || parsed.ok === false) {
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      throw new Error(parsed.error.trim())
    }
    if (typeof parsed.reason === 'string' && parsed.reason.trim()) {
      throw new Error(parsed.reason.trim())
    }
    if (res.status === 404 && parseFailed) {
      throw new Error(
        `API ${url} unavailable (404) — Sidecar backend is running an older build. Reload the agy-board plugin or restart Antigravity.`,
      )
    }
    const snippet = parseFailed ? text.trim().slice(0, 160) : ''
    throw new Error(snippet ? `Request failed (${res.status}): ${snippet}` : `Request failed (${res.status})`)
  }
  if (parseFailed) {
    throw new Error(`Invalid JSON response from ${url}`)
  }
  return parsed as T
}

const realBoardApi = {
  getSnapshot(activeWorkspaces: string[] = [], conversationId?: string): Promise<BoardSnapshot> {
    const params = new URLSearchParams()
    if (activeWorkspaces.length > 0) params.set('activeWorkspaces', activeWorkspaces.join('|'))
    if (conversationId?.trim()) params.set('conversationId', conversationId.trim())
    const qs = params.toString()
    return requestJson<BoardSnapshot>(`/api/snapshot${qs ? `?${qs}` : ''}`)
  },
  getRevision(): Promise<{
    revision: number
    serverTime: number
    themeSelection?: BoardSnapshot['themeSelection']
    hostTheme?: 'dark' | 'light' | 'system'
    hostThemeSnapshot?: HostThemeSnapshot
    standaloneUrl?: string
    focus?: BoardFocusRequest | null
  }> {
    return requestJson('/api/revision')
  },
  focusTask(
    taskId: string,
    options?: { conversationId?: string },
  ): Promise<{ ok: true; focus: BoardFocusRequest; revision: number }> {
    return requestJson('/api/tasks/focus', {
      method: 'POST',
      keepalive: true,
      body: JSON.stringify({
        taskId,
        ...(options?.conversationId?.trim() ? { conversationId: options.conversationId.trim() } : {}),
      }),
    })
  },
  getTaskDetail(taskId: string): Promise<TaskDetailResponse> {
    return requestJson(`/api/tasks/get?taskId=${encodeURIComponent(taskId)}`)
  },
  listConversations(
    options: {
      projectId?: string
      workspacePath?: string
      query?: string
      limit?: number
      offset?: number
      includeLive?: boolean
    } = {},
  ): Promise<{ available: boolean; conversations: DiscoveredConversation[]; hasMore?: boolean }> {
    const params = new URLSearchParams()
    if (options.projectId) params.set('projectId', options.projectId)
    if (options.workspacePath) params.set('workspacePath', options.workspacePath)
    if (options.query) params.set('query', options.query)
    if (options.limit !== undefined) params.set('limit', String(options.limit))
    if (options.offset !== undefined) params.set('offset', String(options.offset))
    if (options.includeLive !== undefined) params.set('includeLive', String(options.includeLive))
    const qs = params.toString()
    return requestJson(`/api/conversations${qs ? `?${qs}` : ''}`)
  },
  registerWorkspace(input: { name?: string; rootPath: string; pinned?: boolean }): Promise<{ workspace: WorkspaceRecord }> {
    return requestJson('/api/workspaces/register', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  updateWorkspace(input: { workspaceId: string; name?: string; pinned?: boolean }): Promise<{ workspace: WorkspaceRecord }> {
    return requestJson('/api/workspaces/update', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  deleteWorkspace(workspaceId: string): Promise<{ ok: true }> {
    return requestJson('/api/workspaces/delete', {
      method: 'POST',
      body: JSON.stringify({ workspaceId }),
    })
  },
  researchTemplates(locale: ResearchLocale): Promise<TemplateCatalog> {
    return requestJson('/api/research/templates', { method: 'POST', body: JSON.stringify({ locale }) })
  },
  saveTemplate(template: ResearchTemplate): Promise<{ template: ResearchTemplate }> {
    return requestJson('/api/research/template/save', { method: 'POST', body: JSON.stringify({ template }) })
  },
  changeTemplate(id: string, revision: number, restore: boolean): Promise<{ ok: true }> {
    return requestJson('/api/research/template/change', { method: 'POST', body: JSON.stringify({ id, revision, restore }) })
  },
  saveTaskAsTemplate(taskId: string, locale: ResearchLocale): Promise<{ template: ResearchTemplate }> {
    return requestJson('/api/research/template/reuse', { method: 'POST', body: JSON.stringify({ taskId, locale }) })
  },
  instantiateResearch(input: ResearchRequest): Promise<{ task: TaskRecord; revision: number }> {
    return requestJson('/api/research/instantiate', { method: 'POST', body: JSON.stringify(input) })
  },
  createTask(input: {
    title: string
    description?: string
    userNotes?: string
    prompt?: string
    phase?: TaskPhase
    subPhase?: TaskSubPhase
    priority?: TaskPriority
    workspaceId?: string
    workspacePath?: string
    nextAction?: string
    dueAt?: number
    pin?: boolean
    permission?: TaskPermission
    writeGate?: WriteGateMode
    mode?: string
    model?: string
    reasoningEffort?: string
    useWorktree?: boolean
    reuseSession?: boolean
    taskKind?: TaskKind
    runnerMode?: RunnerMode
    humanSubKind?: HumanSubKind
    timeSlot?: string
    trackName?: string
    linesText?: string
    originSummary?: string
    discoveredFromTaskId?: string
    refs?: Array<{ kind: TaskRefKind; target: string; label?: string }>
    reminderAt?: number
    schedule?: ScheduleMutationPatch & { enabled: boolean }
    handover?: TaskHandoverInput
    tags?: Array<{ name: string; promptPrefix?: string }>
    freeze?: { goal: string; progress: string; next: string } | string
    subgoals?: Array<GateSpec & {
      id?: string
      dependencies?: string[]
      title: string
      detail?: string
      kind?: SubgoalKind
      required?: boolean
      assignee?: StepAssignee
      reminderTime?: string
      remindCycle?: RemindCycle
      timeSlot?: string
      stepNote?: string
      stepPrompt?: string
      handoffTrigger?: HandoffTrigger
      sandboxDir?: string
    }>
  }): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/create', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  updateTask(taskId: string, patch: Record<string, unknown>, textReceipts?: TaskRecord['textReceipts']): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/update', {
      method: 'POST',
      body: JSON.stringify({ taskId, patch, textReceipts }),
    })
  },
  async transitionTask(
    taskId: string,
    phase: TaskPhase,
    options: { subPhase?: TaskSubPhase; blockedReason?: string | null; nextAction?: string | null; force?: boolean } = {},
    displayed?: TaskRecord,
  ): Promise<{ task: TaskRecord }> {
    // A fresh fetch here would silently approve instructions that never appeared on screen.
    const reviewing = phase === 'todo' && (!options.subPhase || options.subPhase === 'ready') ? displayed : undefined
    const planReceipt = displayed?.planReceipt
    const approvalDigest = reviewing ? await reviewCommands(reviewing) : undefined
    return requestJson('/api/tasks/transition', {
      method: 'POST',
      body: JSON.stringify({ taskId, phase, ...options, approvalDigest, planReceipt }),
    })
  },
  reorderTasks(phase: TaskPhase, orderedIds: string[], layout?: CardOrderOptions): Promise<{ ok: true }> {
    return requestJson('/api/tasks/reorder', {
      method: 'POST',
      body: JSON.stringify({ phase, orderedIds, ...layout }),
    })
  },
  async confirmPermission(task: TaskRecord): Promise<{ task: TaskRecord }> {
    const taskId = task.id
    const approvalDigest = await reviewPermission(task)
    return requestJson('/api/tasks/confirm-permission', {
      method: 'POST',
      body: JSON.stringify({ taskId, approvalDigest, planReceipt: task.planReceipt }),
    })
  },
  archiveTask(taskId: string, planReceipt?: string): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/archive', { method: 'POST', body: JSON.stringify({ taskId, planReceipt }) })
  },
  restoreTask(taskId: string, planReceipt?: string): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/restore', { method: 'POST', body: JSON.stringify({ taskId, planReceipt }) })
  },
  deleteTask(taskId: string, planReceipt?: string): Promise<{ ok: true }> {
    return requestJson('/api/tasks/delete', { method: 'POST', body: JSON.stringify({ taskId, planReceipt }) })
  },
  setMarks(
    taskId: string,
    marks: { ack?: boolean; ignore?: boolean; pin?: boolean; snoozeUntil?: number | null },
  ): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/marks', { method: 'POST', body: JSON.stringify({ taskId, ...marks }) })
  },
  batchTasks(input: {
    taskIds: string[]
    action: BatchTaskAction
    subPhase?: 'ready' | 'backlog'
    planReceipts?: Record<string, string | undefined>
    priority?: TaskPriority
    workspaceId?: string | null
    workspacePath?: string | null
    force?: boolean
  }): Promise<{ ok: true; action: BatchTaskAction; affectedIds: string[]; skippedIds: string[]; tasks: TaskRecord[] }> {
    return requestJson('/api/tasks/batch', { method: 'POST', body: JSON.stringify(input) })
  },
  addComment(
    taskId: string,
    input: { bodyMd: string; author?: string },
  ): Promise<{ ok?: boolean; task?: TaskRecord; comment?: TaskCommentRecord; comments?: TaskCommentRecord[] }> {
    return requestJson('/api/tasks/comment/add', {
      method: 'POST',
      body: JSON.stringify({ taskId, ...input }),
    })
  },
  addSubgoal(
    taskId: string,
    input: {
      title: string
      detail?: string
      kind?: SubgoalKind
      required?: boolean
      assignee?: StepAssignee
      reminderTime?: string
      remindCycle?: RemindCycle
      timeSlot?: string
      stepNote?: string
      stepPrompt?: string
      handoffTrigger?: HandoffTrigger
      sandboxDir?: string
    },
  ): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/subgoal/add', {
      method: 'POST',
      body: JSON.stringify({ taskId, ...input }),
    })
  },
  planBreakdown(input: {
    taskId: string
    replace?: boolean
    linesText?: string
    subgoals?: Array<GateSpec & {
      id?: string
      dependencies?: string[]
      title: string
      detail?: string
      kind?: SubgoalKind
      required?: boolean
      assignee?: StepAssignee
      reminderTime?: string
      remindCycle?: RemindCycle
      timeSlot?: string
      stepNote?: string
      stepPrompt?: string
      handoffTrigger?: HandoffTrigger
      sandboxDir?: string
    }>
  }): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/plan-breakdown', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  updateSubgoal(
    taskId: string,
    subgoalId: string,
    patch: GateSpec & {
      title?: string
      detail?: string
      dependencies?: string[]
      required?: boolean
      status?: SubgoalStatus
      sortOrder?: number
      assignee?: StepAssignee
      reminderTime?: string | null
      remindCycle?: RemindCycle | null
      timeSlot?: string | null
      stepNote?: string | null
      stepPrompt?: string | null
      handoffTrigger?: HandoffTrigger | null
      sandboxDir?: string | null
    },
    planReceipt?: string,
  ): Promise<{ task: TaskRecord; dispatchedConversationId?: string }> {
    return requestJson('/api/tasks/subgoal/update', {
      method: 'POST',
      body: JSON.stringify({ taskId, subgoalId, patch, planReceipt }),
    })
  },
  startRunScope(taskId: string, request: RunScopeRequest): Promise<{ task: TaskRecord; revision: number }> {
    return requestJson('/api/tasks/run-scope', { method: 'POST', body: JSON.stringify({ taskId, ...request }) })
  },
  releaseRunScope(taskId: string, scopeId: string): Promise<{ task: TaskRecord; revision: number }> {
    return requestJson('/api/tasks/run-scope/release', { method: 'POST', body: JSON.stringify({ taskId, scopeId }) })
  },
  planIdea(taskId: string, planReceipt?: string): Promise<{ task: TaskRecord; conversationId: string }> {
    return requestJson('/api/tasks/plan-idea', { method: 'POST', body: JSON.stringify({ taskId, planReceipt }) })
  },
  confirmStepReview(taskId: string, subgoalId: string, pass: boolean, summary?: string, planReceipt?: string): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/review/confirm', { method: 'POST', body: JSON.stringify({ taskId, subgoalId, pass, summary, planReceipt }) })
  },
  mergeAcceptedWork(taskId: string, includeChanges: boolean, planReceipt?: string): Promise<{ task: TaskRecord; commit: string; branches: string[] }> {
    return requestJson('/api/tasks/worktree/merge', { method: 'POST', body: JSON.stringify({ taskId, includeChanges, planReceipt }) })
  },
  dispatchPrepConversation(
    taskId: string,
    input: { prompt: string; subgoalId?: string; planReceipt?: string },
  ): Promise<{ ok: true; task: TaskRecord; conversationId: string }> {
    return requestJson('/api/tasks/prep-dispatch', {
      method: 'POST',
      body: JSON.stringify({ taskId, ...input }),
    })
  },
  reorderSubgoals(taskId: string, orderedIds: string[]): Promise<{ ok?: boolean; task?: TaskRecord }> {
    return requestJson('/api/tasks/subgoals/reorder', {
      method: 'POST',
      body: JSON.stringify({ taskId, orderedIds }),
    })
  },
  deleteSubgoal(taskId: string, subgoalId: string): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/subgoal/delete', {
      method: 'POST',
      body: JSON.stringify({ taskId, subgoalId }),
    })
  },
  addRef(
    taskId: string,
    input: { kind: TaskRefKind; target: string; label?: string; subgoalId?: string },
  ): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/ref/add', {
      method: 'POST',
      body: JSON.stringify({ taskId, ...input }),
    })
  },
  removeRef(taskId: string, refId: string): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/ref/remove', {
      method: 'POST',
      body: JSON.stringify({ taskId, refId }),
    })
  },
  async previewRef(
    taskId: string,
    refId: string,
  ): Promise<{
    ok: boolean
    refId?: string
    kind?: string
    target?: string
    resolvedPath?: string
    isUrl?: boolean
    isBinary?: boolean
    language?: string
    sizeBytes?: number
    truncated?: boolean
    content?: string
    message?: string
  }> {
    const sidecar = getSidecar()
    const fetcher = sidecar?.fetch ?? fetch
    const r = await fetcher(
      `/api/tasks/ref/preview?taskId=${encodeURIComponent(taskId)}&refId=${encodeURIComponent(refId)}`,
    )
    const text = await r.text()
    try {
      return JSON.parse(text)
    } catch {
      return { ok: false, message: text || `Preview failed (${r.status})` }
    }
  },
  linkConversation(
    taskId: string,
    input: {
      conversationId: string
      subgoalId?: string
      role?: ConversationRole
      summary?: string
      includeInHandoff?: boolean
    },
  ): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/conversation/link', {
      method: 'POST',
      body: JSON.stringify({ taskId, ...input }),
    })
  },
  updateConversationMeta(
    taskId: string,
    input: {
      conversationId: string
      subgoalId?: string
      summary?: string | null
      includeInHandoff?: boolean
      role?: ConversationRole
    },
  ): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/conversation/meta', {
      method: 'POST',
      body: JSON.stringify({ taskId, ...input }),
    })
  },
  unlinkConversation(taskId: string, conversationId: string, subgoalId = ''): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/conversation/unlink', {
      method: 'POST',
      body: JSON.stringify({ taskId, conversationId, subgoalId }),
    })
  },
  dispatch(
    taskId: string,
    options: {
      planReceipt?: string
      subgoalId?: string
      mode?: 'auto' | 'new' | 'resume' | 'rework'
      conversationId?: string
      reworkInstructions?: string
      extraInstruction?: string
      model?: string
      profile?: string
      useWorktree?: boolean
      reasoningEffort?: string
    } = {},
  ): Promise<{ ok: true; task: TaskRecord; executionId: string; conversationId: string; action: string }> {
    return requestJson('/api/tasks/dispatch', {
      method: 'POST',
      body: JSON.stringify({ taskId, ...options }),
    })
  },
  dispatchAdversarialReview(
    taskId: string,
    options: {
      planReceipt?: string
      model?: string
      reasoningEffort?: string
      extraInstruction?: string
    } = {},
  ): Promise<{ ok: true; task: TaskRecord; conversationId: string }> {
    return requestJson('/api/tasks/review/dispatch', {
      method: 'POST',
      body: JSON.stringify({ taskId, ...options }),
    })
  },
  settle(
    taskId: string,
    outcome: 'succeeded' | 'failed' | 'cancelled',
    summaryOrOpts?: string | { executionId?: string; summary?: string; targetPhase?: TaskPhase; force?: boolean },
  ): Promise<{ task: TaskRecord }> {
    const opts = typeof summaryOrOpts === 'string' ? { summary: summaryOrOpts } : (summaryOrOpts ?? {})
    return requestJson('/api/tasks/settle', {
      method: 'POST',
      body: JSON.stringify({ taskId, outcome, ...opts }),
    })
  },
  respondToReminder(task: TaskRecord, action: 'ack' | 'snooze' | 'cancel-snooze'): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/reminder/respond', {
      method: 'POST',
      body: JSON.stringify({ taskId: task.id, receipt: task.reminderReceipt, action }),
    })
  },
  setReminder(taskId: string, reminderAt: number | null, expectedAt?: number): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/reminder', {
      method: 'POST',
      body: JSON.stringify({ taskId, reminderAt, expectedAt }),
    })
  },
  setSchedule(
    taskId: string,
    patch: ScheduleMutationPatch | null,
    scheduleReceipt?: string,
  ): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/schedule', {
      method: 'POST',
      body: JSON.stringify({ taskId, patch, scheduleReceipt }),
    })
  },
  completeScheduleCycle(
    taskId: string,
    options: { force?: boolean; note?: string; scheduleReceipt?: string } = {},
  ): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/schedule/complete-cycle', {
      method: 'POST',
      body: JSON.stringify({ taskId, ...options }),
    })
  },
  catchUpSchedule(taskId: string, action: 'run' | 'skip', scheduleReceipt?: string): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/schedule/catch-up', {
      method: 'POST',
      body: JSON.stringify({ taskId, action, scheduleReceipt }),
    })
  },
  skipScheduleCycle(taskId: string, scheduleReceipt?: string): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/schedule/skip-cycle', {
      method: 'POST',
      body: JSON.stringify({ taskId, scheduleReceipt }),
    })
  },
  runScheduleNow(taskId: string, scheduleReceipt?: string): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/schedule/run-now', {
      method: 'POST',
      body: JSON.stringify({ taskId, scheduleReceipt }),
    })
  },
  async getWorktreeDiff(taskId: string): Promise<WorktreeDiffResponse> {
    const sidecar = getSidecar()
    const fetcher = sidecar?.fetch ?? fetch
    const r = await fetcher(`/api/tasks/worktree/diff?taskId=${encodeURIComponent(taskId)}`)
    const text = await r.text()
    try {
      const parsed = JSON.parse(text) as WorktreeDiffResponse
      if (!r.ok && parsed.ok === undefined) parsed.ok = false
      return parsed
    } catch {
      return { ok: false, message: text || `Diff request failed (${r.status})` }
    }
  },
  cleanupWorktree(taskId: string, planReceipt?: string): Promise<{ ok: boolean; message?: string; task?: TaskRecord }> {
    return requestJson('/api/tasks/worktree/cleanup', {
      method: 'POST',
      body: JSON.stringify({ taskId, planReceipt }),
    })
  },
  async jumpToConversation(
    conversationId: string,
    options?: { split?: 'right'; taskId?: string },
  ): Promise<{ ok: boolean; message: string }> {
    const targetTaskId = options?.taskId?.trim()
    if (targetTaskId) {
      void realBoardApi.focusTask(targetTaskId, { conversationId }).catch(() => {})
    }
    const sidecar = getSidecar()
    if (typeof window !== 'undefined' && window.parent !== window && sidecar?.ui?.toggleConversation) {
      if (options?.split) {
        sidecar.ui.toggleConversation(conversationId, { split: options.split })
      } else {
        sidecar.ui.toggleConversation(conversationId)
      }
      return {
        ok: true,
        message: options?.split
          ? `Opened ${conversationId.slice(0, 8)} in split (${options.split})`
          : `Switched Antigravity to ${conversationId.slice(0, 8)}`,
      }
    }
    const callerOrigin = typeof window !== 'undefined' ? window.location.origin : undefined
    const res = await requestJson<{ ok: boolean; method: string; reason?: string }>('/api/conversations/jump', {
      method: 'POST',
      body: JSON.stringify({
        conversationId,
        ...(callerOrigin ? { callerOrigin } : {}),
        ...(options?.split ? { options: { split: options.split }, split: options.split } : {}),
      }),
    })
    return {
      ok: res.ok,
      message: res.ok ? `Jumped via CDP to ${conversationId.slice(0, 8)}` : res.reason ?? 'Could not jump via CDP.',
    }
  },
  saveTheme(selection: import('../core/theme-selection.ts').ThemeSelection): Promise<{ ok: true }> {
    return requestJson('/api/preferences/theme', { method: 'POST', keepalive: true, body: JSON.stringify({ selection }) })
  },
  updateNotifications(
    patch: Partial<NotificationPreferences>,
  ): Promise<{ ok: true; notifications: NotificationState; revision: number }> {
    return requestJson('/api/notifications/update', { method: 'POST', body: JSON.stringify(patch) })
  },
  getConversationGovernance(): Promise<{ ok: true; config: ConversationGovernanceConfig }> {
    return requestJson('/api/conversations/governance')
  },
  updateConversationGovernance(
    patch: Partial<ConversationGovernanceConfig>,
  ): Promise<{ ok: true; config: ConversationGovernanceConfig; revision?: number }> {
    return requestJson('/api/conversations/governance/update', {
      method: 'POST',
      body: JSON.stringify(patch),
    })
  },
  cleanupFinishedConversations(
    options: ConversationCleanupOptions = {},
  ): Promise<ConversationCleanupResult> {
    return requestJson('/api/conversations/cleanup-finished', {
      method: 'POST',
      body: JSON.stringify(options),
    })
  },
}

export type BoardApiSandbox = typeof realBoardApi

let activeSandbox: BoardApiSandbox | null = null

export function setBoardApiSandbox(sandbox: BoardApiSandbox | null): void {
  activeSandbox = sandbox
}

export function getBoardApiSandbox(): BoardApiSandbox | null {
  return activeSandbox
}

export const boardApi: BoardApiSandbox = new Proxy(realBoardApi, {
  get(target, prop) {
    if (typeof Reflect.get(target, prop) !== 'function') {
      return Reflect.get(activeSandbox ?? target, prop)
    }
    return (...args: unknown[]) => {
      const source = activeSandbox ?? target
      const fn = Reflect.get(source, prop) as (...a: unknown[]) => unknown
      return fn.apply(source, args)
    }
  },
})
