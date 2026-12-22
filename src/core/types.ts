/**
 * Core domain types and state reconciliation for agy-board.
 * Zero Node/DOM/framework dependencies so domain logic is pure and fast to test.
 */

export type TaskPhase = 'needs_you' | 'active' | 'on_hold' | 'todo' | 'closed'

export type TaskSubPhase =
  | 'review'
  | 'blocked'
  | 'needs_input'
  | 'permission_pending'
  | 'reminder_due'
  | 'human_turn'
  | 'running'
  | 'working'
  | 'paused'
  | 'waiting'
  | 'idea'
  | 'verifying'
  | 'draft'
  | 'ready'
  | 'backlog'
  | 'done'
  | 'cancelled'

export type TaskKind = 'agent' | 'human' | 'relay'
export const TASK_KINDS = ['agent', 'human', 'relay'] as const
export type HumanSubKind = 'schedule' | 'reminder'
export const HUMAN_SUB_KINDS = ['schedule', 'reminder'] as const
export type StepAssignee = 'agent' | 'human'
export const STEP_ASSIGNEES = ['agent', 'human'] as const
export type HandoffTrigger = 'manual' | 'auto' | 'scheduled'
export const HANDOFF_TRIGGERS = ['manual', 'auto', 'scheduled'] as const
export type RemindCycle = 'once' | 'daily' | 'weekdays' | 'weekly'
export const REMIND_CYCLES = ['once', 'daily', 'weekdays', 'weekly'] as const

export function isTaskKind(value: unknown): value is TaskKind {
  return typeof value === 'string' && (TASK_KINDS as readonly string[]).includes(value)
}

export function isHumanSubKind(value: unknown): value is HumanSubKind {
  return typeof value === 'string' && (HUMAN_SUB_KINDS as readonly string[]).includes(value)
}

export function isStepAssignee(value: unknown): value is StepAssignee {
  return typeof value === 'string' && (STEP_ASSIGNEES as readonly string[]).includes(value)
}

export function isHandoffTrigger(value: unknown): value is HandoffTrigger {
  return typeof value === 'string' && (HANDOFF_TRIGGERS as readonly string[]).includes(value)
}

export function isRemindCycle(value: unknown): value is RemindCycle {
  return typeof value === 'string' && (REMIND_CYCLES as readonly string[]).includes(value)
}

export interface HostCustomColors {
  bg?: string
  card?: string
  fg?: string
  accent?: string
}

export interface HostThemeSnapshot {
  mode: 'dark' | 'light' | 'system'
  lightPreset?: string
  darkPreset?: string
  lightCustom?: HostCustomColors
  darkCustom?: HostCustomColors
}

export type CanonicalStatus = 'pending' | 'in_progress' | 'done' | 'cancelled'

/**
 * Who authored the task. `ai` covers tasks staged by an agent through MCP/hooks;
 * `user` covers cards created through the board UI or CLI.
 */
export type TaskCreator = 'user' | 'ai'

export type TaskPriority = 'urgent' | 'high' | 'normal' | 'low'

export type WriteGateMode = 'unlocked' | 'locked'

export const TASK_PERMISSIONS = ['read-only', 'workspace-write', 'danger-full-access'] as const
export type TaskPermission = (typeof TASK_PERMISSIONS)[number]

export function isTaskPermission(value: unknown): value is TaskPermission {
  return typeof value === 'string' && (TASK_PERMISSIONS as readonly string[]).includes(value)
}

export const TASK_PHASES = ['needs_you', 'active', 'on_hold', 'todo', 'closed'] as const

export function isTaskPhase(value: unknown): value is TaskPhase {
  return typeof value === 'string' && (TASK_PHASES as readonly string[]).includes(value)
}

export const TASK_PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const

export function isTaskPriority(value: unknown): value is TaskPriority {
  return typeof value === 'string' && (TASK_PRIORITIES as readonly string[]).includes(value)
}

export interface FreezeSnapshot {
  goal: string
  progress: string
  next: string
}

export interface TaskFreeze extends FreezeSnapshot {
  frozenAt: number
  redacted?: boolean
  frozenBy?: string
}

export interface TaskHandoverInput {
  workspaceId?: string
  mode?: string
  permission?: TaskPermission
  references: string[]
}

export interface TaskHandover extends TaskHandoverInput {
  bundledAt: number
}

export interface TaskTag {
  name: string
  promptPrefix?: string
}

export const TASK_TAG_LIMIT = 8
export const AGENT_TAG_LIMIT = 2
export const TAG_NAME_MAX_LENGTH = 32
export const TAG_PROMPT_MAX_LENGTH = 200

/**
 * Small, human-memorable default tag vocabulary.
 * AI/MCP calls may only apply tags from this curated set or tags already
 * present on active board tasks; inventing brand-new tags requires human UI/CLI.
 */
export const CURATED_BOARD_TAGS = ['idea', 'research', 'dev', 'reminder', 'ops', 'docs'] as const
export type CuratedBoardTag = (typeof CURATED_BOARD_TAGS)[number]

export function normalizeTags(value: unknown): TaskTag[] {
  if (!Array.isArray(value)) return []
  const result: TaskTag[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item === 'string') {
      const name = item.trim()
      if (!name || name.length > TAG_NAME_MAX_LENGTH || seen.has(name)) continue
      seen.add(name)
      result.push({ name })
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>
      if (typeof rec.name !== 'string') continue
      const name = rec.name.trim()
      if (!name || name.length > TAG_NAME_MAX_LENGTH || seen.has(name)) continue
      const rawPrefix = typeof rec.promptPrefix === 'string' ? rec.promptPrefix.trim() : ''
      const promptPrefix = rawPrefix ? rawPrefix.slice(0, TAG_PROMPT_MAX_LENGTH) : undefined
      seen.add(name)
      result.push(promptPrefix ? { name, promptPrefix } : { name })
    }
    if (result.length >= TASK_TAG_LIMIT) break
  }
  return result
}

export type ScheduleMode = 'cron' | 'once' | 'after_completion'

export type ScheduleAction = 'dispatch' | 'remind'

export type ScheduleSessionMode = 'new' | 'auto'

export type ScheduleMisfirePolicy = 'prompt' | 'catch_up_once' | 'skip'

export type ScheduleOverlapPolicy = 'wait_review' | 'allow_replace'

export type ScheduleStopReason =
  | 'fired'
  | 'limit'
  | 'no-target'
  | 'missed'
  | 'busy'
  | 'permission'
  | 'launch-failed'
  | 'awaiting-review'
  | 'closed'
  | 'skipped'

export interface ScheduleRule {
  /** Only the outer human reminder is runnable. Restore this series when the baton leaves the person. */
  deferredDispatch?: Omit<ScheduleRule, 'deferredDispatch' | 'deferredReminder'>
  /** The first recurring checklist alarm waits while a later step owns the timer. */
  deferredReminder?: Omit<ScheduleRule, 'deferredDispatch' | 'deferredReminder'>
  /** Optional owner of a synchronized human appointment. */
  reminderStepId?: string
  /** Preserve the exact slot on approval withdrawal, including explicit future dates. */
  suspendedStepAt?: number
  /** For the relative preset, evaluate the appointment start before subtracting the lead time. */
  appointmentCron?: string
  /** A deferred reminder, independent of the next regular slot and run count. */
  snoozedReminderAt?: number
  enabled: boolean
  mode: ScheduleMode
  cron?: string
  at?: number
  timeZone?: string
  nextRunAt?: number
  lastTriggeredAt?: number
  runCount: number
  maxRuns?: number
  endedAt?: number
  endedReason?: ScheduleStopReason
  skippedAt?: number
  skippedReason?: ScheduleStopReason
  action?: ScheduleAction
  sessionMode?: ScheduleSessionMode
  misfirePolicy?: ScheduleMisfirePolicy
  overlapPolicy?: ScheduleOverlapPolicy
  intervalDays?: number
  atHour?: number
  atMinute?: number
  missedSlotAt?: number
  /** Consecutive launch failures; the circuit breaker disables the rule at 3. */
  consecutiveFailures?: number
}

export const RUNNER_MODES = ['goal_continuous', 'manual', 'parallel'] as const
export type RunnerMode = (typeof RUNNER_MODES)[number]
export const GATE_MODES = ['auto', 'review', 'manual'] as const
export type GateMode = (typeof GATE_MODES)[number]

export interface GateSpec {
  gateMode?: GateMode
  verifyCmd?: string
  expectedRefs?: string[]
}

export interface GateReceipt {
  submittedFiles?: import('./research.ts').EvidenceFile[]
  figures?: import('./research.ts').SubmittedFigure[]
  visualChecks?: import('./research.ts').VisualChecks[]
  reviewHint?: string
  passed: boolean
  checkedAt: number
  attempt: number
  summary: string
  exitCode?: number | null
  timedOut?: boolean
  outputTail?: string
  missingRefs?: string[]
  reviewConversationId?: string
  reviewState?: 'pending' | 'awaiting_stop' | 'passed' | 'rejected' | 'needs_human'
  issues?: string[]
  requestedModel?: string
  actualModel?: string
  modelDowngraded?: boolean
}

export type SubgoalKind = 'acceptance' | 'implementation' | 'review' | 'custom'
export type SubgoalStatus = 'open' | 'in_progress' | 'verifying' | 'done' | 'skipped'

export interface SubgoalRecord extends GateSpec {
  research?: import('./research.ts').StepEvidence
  reviewLedger?: import('./research.ts').ReviewLedger
  inputFingerprints?: import('./research.ts').StepInput[]
  staleInputs?: import('./research.ts').StaleInput[]
  attemptCount?: number
  lastGateReceipt?: GateReceipt
  commandApproved?: boolean
  id: string
  taskId: string
  title: string
  detail: string
  kind: SubgoalKind
  required: boolean
  status: SubgoalStatus
  sortOrder: number
  dependencies: string[]
  addedBy: string
  createdAt: number
  closedAt?: number
  assignee?: StepAssignee
  reminderTime?: string
  remindCycle?: RemindCycle
  timeSlot?: string
  stepNote?: string
  stepPrompt?: string
  handoffTrigger?: HandoffTrigger
  sandboxDir?: string
  conversations?: ConversationLink[]
}

export type TaskRefKind = 'file' | 'url' | 'artifact' | 'command' | 'doc'

export interface TaskRefRecord {
  id: string
  taskId: string
  subgoalId?: string
  kind: TaskRefKind
  target: string
  label?: string
  round?: number
  addedBy: string
  createdAt: number
}

export type ConversationRole = 'planner' | 'origin' | 'primary' | 'worker' | 'reviewer' | 'reference' | 'prep'

export interface ConversationReview {
  /** Whole-task review only. A changed execution contract invalidates the opinion. */
  inputDigest?: string
  stale?: boolean
  exit?: 'completed' | 'interrupted'
  humanVerdict?: 'PASS' | 'BLOCKING'
  requestedModel: string
  actualModel?: string
  modelDowngraded?: boolean
  verdict?: 'PASS' | 'CONCERNS' | 'BLOCKING'
  issues?: string[]
  planRevision: number
  round?: number
}

export interface ConversationLink {
  /** Manual labels carry no independent verdict. Older links may predate turn tracking. */
  inspectionState?: 'open' | 'ended' | 'manual'
  review?: ConversationReview
  taskId: string
  subgoalId?: string
  conversationId: string
  role: ConversationRole
  workspaceId?: string
  linkedAt: number
  title?: string
  liveStatus?: string
  isIdle?: boolean
  /** One-line distilled conclusion captured when the session settles. */
  summary?: string
  /** Include this conclusion in the next dispatch handoff capsule. */
  includeInHandoff?: boolean
}

export type ExecutionOutcome = 'succeeded' | 'failed' | 'cancelled'

export interface RunScopeRequest {
  startSubgoalId: string
  endSubgoalId: string
  /** Only a human may explicitly reopen the selected completed steps. */
  rerun?: boolean
  expectedStepIds?: string[]
  expectedRerun?: string
  approvalDigest?: string | null
  planReceipt?: string | null
}

export interface RunScope {
  id: string
  startSubgoalId: string
  endSubgoalId: string
  subgoalIds: string[]
  startedAt: number
  /** A completed range is parked until the human releases it or selects another range. */
  finishedAt?: number
}

export interface ExecutionContractSnapshot {
  /** Reserved until admission. Session hooks use only the execution's live conversationId. */
  resumeConversationId?: string
  inputFingerprints?: import('./research.ts').StepInput[]
  runScope?: RunScope
  planRevision: number
  capturedAt: number
  title: string
  description: string
  userNotes: string
  prompt: string
  nextAction?: string
  subgoalId?: string
  subgoals: Array<{
    id: string
    title: string
    required: boolean
    status: SubgoalStatus
  }>
  refs: Array<{
    kind: TaskRefKind
    target: string
    label?: string
  }>
  handoffConclusions?: Array<{
    conversationId: string
    role: ConversationRole
    summary: string
  }>
  freeze?: FreezeSnapshot
  dispatchedPrompt: string
}

export interface ExecutionIsolation {
  /** The approved task binding and optional per-step folder when this run started. */
  workspacePath?: string
  runnerMode?: RunnerMode
  stepDir?: string
  /** Exact root bound at launch. Never inherit another branch's directory. */
  worktreePath?: string
  worktreeBranch?: string
  baseBranch?: string
  sandboxDir?: string
  mergedAt?: number
  mergedCommit?: string
}

export interface ExecutionRecord {
  /** Direct or child conversations still waiting for an answer on this live turn. */
  pendingQuestions?: string[]
  runScope?: RunScope
  isolation?: ExecutionIsolation
  id: string
  taskId: string
  subgoalId?: string
  conversationId?: string
  workspaceId?: string
  startedAt: number
  endedAt?: number
  result?: ExecutionOutcome
  error?: string
  summary?: string
  initiatedBy?: string
  reworkInstructions?: string
  frozenAt?: number
  planRevision?: number
  requestedModel?: string
  actualModel?: string
  modelDowngraded?: boolean
  continuationCount?: number
  stalledCount?: number
  lastProgressFingerprint?: string
  contractSnapshot?: ExecutionContractSnapshot
}

export interface TaskEventRecord {
  id: string
  taskId: string
  subgoalId?: string
  conversationId?: string
  kind: string
  source: 'ui' | 'mcp' | 'hook' | 'scheduler' | 'cli'
  payload: Record<string, unknown>
  createdAt: number
}

export interface TaskUserMarks {
  taskId: string
  ignoredAt?: number
  ackedAt?: number
  pinnedAt?: number
  snoozedUntil?: number
  /** An explicit decision to put an undated item aside, independent of approval. */
  laterAt?: number
  updatedAt: number
}

export type BatchTaskAction =
  | 'pin'
  | 'unpin'
  | 'move_later'
  | 'return_to_queue'
  | 'set_sub_phase'
  | 'set_priority'
  | 'set_workspace'
  | 'archive'
  | 'unarchive'
  | 'close'
  | 'delete'

export interface TaskCommentRecord {
  id: string
  taskId: string
  author: string
  bodyMd: string
  createdAt: number
}

export interface WorkspaceRecord {
  id: string
  name: string
  rootPath: string
  folderPaths: string[]
  antigravityProjectId?: string
  source: 'antigravity' | 'custom'
  pinned?: boolean
  lastUsedAt?: number
  createdAt: number
}

export interface DiscoveredConversation {
  conversationId: string
  title: string
  preview: string
  projectId: string
  workspacePaths: string[]
  status: string
  isIdle: boolean
  stepCount: number
  lastModifiedAt: number
}

export interface SubgoalRollup {
  total: number
  done: number
  inProgress: number
  open: number
  skipped: number
  requiredTotal: number
  requiredDone: number
  requiredRemaining: number
  allRequiredDone: boolean
  readyForReview: boolean
}

export const TASK_TEXT_FIELDS = ['title', 'description', 'prompt', 'nextAction', 'userNotes'] as const
export type TaskTextField = typeof TASK_TEXT_FIELDS[number]
export type TextReceipts = Partial<Record<TaskTextField, string>>

export interface TaskRecord {
  research?: import('./research.ts').ResearchBrief
  researchBranches?: import('./research.ts').ResearchBranch[]
  runScope?: RunScope
  runnerMode?: RunnerMode
  defaultGateMode?: GateMode
  maxSubgoalAttempts?: number
  parentTaskId?: string
  /** Independent of the visible phase. Only human actions approve a staged task. */
  approvedAt?: number
  approvalDigest?: string
  /** The plan displayed in this snapshot. New approval cycles issue fresh receipts. */
  planReceipt?: string
  /** Per-field versions allow independent edits in two windows. */
  textReceipts?: TextReceipts
  id: string
  title: string
  /** Concise 1-3 sentence brief summary (<=200 chars recommended) covering Why -> What -> Done. */
  description: string
  /** Human-exclusive alignment notes & overrides. Never locked; AI/MCP forbidden from overwriting. */
  userNotes?: string
  /** Full Agent Execution Contract / implementation plan. */
  prompt: string
  phase: TaskPhase
  subPhase: TaskSubPhase
  status: CanonicalStatus
  priority: TaskPriority
  workspaceId?: string
  workspacePath?: string
  workspaceLabel?: string
  blockedReason?: string
  nextAction?: string
  dueAt?: number
  reminderAt?: number
  /** An appointment shown for compatibility, never a second one-time alarm. */
  reminderFromSchedule?: boolean
  /** Opaque receipt for acknowledging only the reminder visible in this snapshot. */
  reminderReceipt?: string
  /** Opaque version of the schedule and the task shown to the user. */
  scheduleReceipt?: string
  remindedAt?: number
  sortOrder: number
  writeGate: WriteGateMode
  mode?: string
  model?: string
  reasoningEffort?: string
  permission?: TaskPermission
  permissionConfirmedAt?: number
  reuseSession: boolean
  /** `ai` when staged by an agent via MCP/hooks, `user` otherwise. */
  createdBy?: TaskCreator
  /** Conversation that spawned the task (may be an untransferred `/btw` id). */
  originConversationId?: string
  /** Free-text provenance note ("while looking into X"). */
  originSummary?: string
  /** Task this card was discovered from. */
  discoveredFromTaskId?: string
  freeze?: TaskFreeze
  handover?: TaskHandover
  tags: TaskTag[]
  schedule?: ScheduleRule
  planRevision: number
  createdAt: number
  updatedAt: number
  completedAt?: number
  archivedAt?: number
  subgoals: SubgoalRecord[]
  subgoalRollup: SubgoalRollup
  refs: TaskRefRecord[]
  conversations: ConversationLink[]
  /** Only the read-only planner still assigned to this exact idea. History stays linked separately. */
  plannerConversationId?: string
  executions: ExecutionRecord[]
  comments?: TaskCommentRecord[]
  userMarks?: TaskUserMarks
  useWorktree?: boolean
  worktreePath?: string
  worktreeBranch?: string
  taskKind?: TaskKind
  humanSubKind?: HumanSubKind
  timeSlot?: string
  trackName?: string
}

export type ConversationTaskMatchKind = 'working' | 'lineage' | 'origin'

export interface ConversationTaskMatch {
  taskId: string
  kind: ConversationTaskMatchKind
  matchedConversationId: string
}

export interface ConversationTaskContext {
  conversationId: string
  lineageIds: string[]
  matches: ConversationTaskMatch[]
}

export interface BoardSnapshot {
  cardOrders?: import('./card-order.ts').CardOrders
  notifications?: import('./notifications.ts').NotificationState
  revision: number
  serverTime: number
  timeZone: string
  themeSelection?: import('./theme-selection.ts').ThemeSelection
  hostTheme?: 'dark' | 'light' | 'system'
  hostThemeSnapshot?: HostThemeSnapshot
  standaloneUrl?: string
  sessionDefaultPermission: TaskPermission
  maxConcurrentLaunches: number
  workspaces: WorkspaceRecord[]
  activeWorkspacePaths: string[]
  activeProjectId?: string
  conversationContext?: ConversationTaskContext
  tasks: TaskRecord[]
  recentConversations: DiscoveredConversation[]
  counts: {
    needs_you: number
    active: number
    on_hold: number
    todo: number
    closed: number
    archived: number
    dueReminders: number
  }
}

export const DEFAULT_SUBPHASE_FOR_PHASE: Record<TaskPhase, TaskSubPhase> = {
  needs_you: 'review',
  active: 'running',
  on_hold: 'paused',
  todo: 'ready',
  closed: 'done',
}

export function reconcilePhaseStatus(
  phase: TaskPhase,
  subPhase?: TaskSubPhase,
): { phase: TaskPhase; subPhase: TaskSubPhase; status: CanonicalStatus } {
  const validSubPhases: Record<TaskPhase, readonly TaskSubPhase[]> = {
    needs_you: ['review', 'blocked', 'needs_input', 'permission_pending', 'reminder_due', 'human_turn'],
    active: ['running', 'working', 'verifying'],
    on_hold: ['paused', 'waiting'],
    todo: ['idea', 'draft', 'ready', 'backlog'],
    closed: ['done', 'cancelled'],
  }
  const resolvedSub =
    subPhase && validSubPhases[phase].includes(subPhase)
      ? subPhase
      : DEFAULT_SUBPHASE_FOR_PHASE[phase]
  let status: CanonicalStatus
  if (phase === 'todo') status = 'pending'
  else if (phase === 'closed') status = resolvedSub === 'cancelled' ? 'cancelled' : 'done'
  else status = 'in_progress'
  return { phase, subPhase: resolvedSub, status }
}

export function askingExecution(task: Partial<Pick<TaskRecord, 'executions'>>): ExecutionRecord | undefined {
  return task.executions?.find((e) => e.endedAt === undefined && e.pendingQuestions?.length)
}

export function hasOpenExecution(task: Pick<TaskRecord, 'executions'>): boolean {
  return task.executions.some((e) => e.endedAt === undefined)
}

/** Scheduled work and timed snoozes already have a way back to the user's attention. */
export function hasPlannedTime(task: TaskRecord, now: number): boolean {
  return task.dueAt !== undefined || task.reminderAt !== undefined || !!task.schedule?.enabled ||
    !!task.schedule?.snoozedReminderAt || !!task.schedule?.suspendedStepAt ||
    !!task.timeSlot?.trim() || (task.userMarks?.snoozedUntil ?? 0) > now ||
    task.subgoals.some(step => (step.status === 'open' || step.status === 'in_progress') &&
      Boolean(step.reminderTime || step.timeSlot?.trim()))
}

export function canMoveToLater(task: TaskRecord, now: number): boolean {
  return task.phase === 'todo' && task.archivedAt === undefined && task.userMarks?.ignoredAt === undefined &&
    task.userMarks?.laterAt === undefined && !hasPlannedTime(task, now) && !task.runScope &&
    !task.plannerConversationId && !hasOpenExecution(task) && !task.subgoals.some(s => s.status === 'verifying')
}

export function isRecurringSchedule(schedule?: Pick<ScheduleRule, 'mode'>): boolean {
  return Boolean(schedule && (schedule.mode === 'cron' || schedule.mode === 'after_completion'))
}

type RoundTask = { taskKind?: TaskKind; phase: string; subPhase?: string; schedule?: ScheduleRule }

/** The first checklist alarm owns the series even while a later step owns the timer. */
export function personalSeries(task: RoundTask) {
  const series = task.schedule?.deferredReminder ?? task.schedule
  if (task.taskKind === 'human' && series?.action === 'remind' && isRecurringSchedule(series) &&
      (task.phase === 'needs_you' || (task.phase === 'todo' && task.subPhase === 'ready'))) return series
}

/** A card can finish a live round only at a personal reminder or a submitted review.
 * An intermediate human baton must return to its worker, never reset the series. */
export function activeRoundKind(task: RoundTask): 'personal' | 'review' | undefined {
  if (task.schedule?.deferredDispatch || task.subPhase === 'permission_pending') return
  if (personalSeries(task)?.enabled) return 'personal'
  if (task.phase === 'needs_you' && task.subPhase === 'review' &&
      task.schedule?.enabled && isRecurringSchedule(task.schedule)) return 'review'
}

/**
 * Task content is never blocking-frozen: each dispatch captures an immutable
 * `ExecutionContractSnapshot` on `task_executions` and increments `planRevision`.
 * Kept exported for backward compatibility; use `hasOpenExecution(task)` when
 * rendering a non-blocking "applies on next dispatch/rework" hint.
 */
export interface BoardFocusRequest {
  taskId: string
  /** Optional target conversationId; when set, only the matching conversation's Aux Pane applies this focus. */
  conversationId?: string
  nonce: string
  ts: number
}

export function isTaskContentFrozen(
  _task?: Pick<TaskRecord, 'executions'> & Partial<Pick<TaskRecord, 'freeze' | 'schedule'>>,
): boolean {
  return false
}
