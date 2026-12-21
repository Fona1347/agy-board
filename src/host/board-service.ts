/**
 * Authoritative Host Board Service shared across Sidecar HTTP API, MCP server, Hooks, and CLI.
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { mergeCardOrder, type CardOrderOptions, type CardOrders } from '../core/card-order.ts'
import { executionBrief } from '../core/planning-context.ts'
import {
  nextExecutableStep,
  nextStepInstruction,
  availableSteps, blockedByStaleInputs, hasStaleInputs, inputSteps,
  selectedSteps,
  type RunScopeRequest,
  GATE_MODES,
  RUNNER_MODES,
  buildAdversarialReviewPrompt,
  buildDispatchPrompt,
  buildReworkPrompt,
  canCloseTaskWithSubgoals,
  checkSubgoalDependencies,
  computeSubgoalRollup,
  DEFAULT_SESSION_PERMISSION,
  fileUriToPath,
  handoverOf,
  hasOpenExecution,
  canMoveToLater,
  askingExecution,
  isPathEqualOrInside,
  isRecurringSchedule,
  isRemindCycle,
  isStepAssignee,
  isStepComplete,
  isHandoffTrigger,
  isHumanSubKind,
  isSystemReviewBoilerplate,
  isTaskKind,
  isTaskPermission,
  isTaskPhase,
  isTaskPriority,
  isValidCron,
  isValidTimeZone,
  matchProjectIdForWorkspace,
  matchTasksForConversation,
  matchWorkspaceForPath,
  nextAfterCompletionAtMs,
  nextRunAtMs,
  normalizeFsPath,
  AGENT_TAG_LIMIT,
  CURATED_BOARD_TAGS,
  normalizeTags,
  parseFreezeRequest,
  parseSubgoalLines,
  partsInZone,
  pathComparisonKey,
  reconcilePhaseStatus,
  requiresPermissionConfirmation,
  resolveHostTimeZone,
  reusableSessionId,
  reviewConclusion,
  sanitizeExecutionSummary,
  sanitizeFreezeSnapshot,
  sanitizeHandover,
  cleanScheduleTransient,
  scheduleAfterAcceptance,
  scheduleAfterTrigger,
  scheduleProgressForEdit,
  BEFORE_SLOT,
  nextRuleAtMs,
  type BatchTaskAction,
  type BoardFocusRequest,
  type BoardSnapshot,
  type CanonicalStatus,
  type ConversationRole,
  type ConversationReview,
  type ConversationTaskContext,
  type DiscoveredConversation,
  type ExecutionContractSnapshot,
  type ExecutionOutcome,
  type ExecutionIsolation,
  type FreezeSnapshot,
  type GateMode,
  type GateSpec,
  type RunnerMode,
  type SubgoalRecord,
  type HandoffTrigger,
  type HumanSubKind,
  type RemindCycle,
  type ScheduleAction,
  type ScheduleMisfirePolicy,
  type ScheduleMode,
  type ScheduleOverlapPolicy,
  type ScheduleRule,
  type ScheduleSessionMode,
  type StepAssignee,
  type SubgoalKind,
  type SubgoalStatus,
  type TaskCommentRecord,
  type TaskCreator,
  type TaskEventRecord,
  type TaskFreeze,
  type TaskHandoverInput,
  type TaskKind,
  type TaskPermission,
  type TaskPhase,
  type TaskPriority,
  type TaskRecord,
  type TaskRefKind,
  type TaskRefRecord,
  type TaskSubPhase,
  type TaskTag,
  type WorkspaceRecord,
  type WriteGateMode,
} from '../core/index.ts'
import {
  DefaultAgentBridge,
  SAFE_CONVERSATION_ID_RE,
  fetchPaginatedConversationsFromBridge,
  type AgentBridge,
  type UpdateConversationAnnotations,
} from './agent-bridge.ts'
import type { BoardDatabase } from './db.ts'
import { compileResearchTask } from '../core/research-plan.ts'
import { researchHandoff, type ResearchLocale, type ResearchTemplate, type TemplateCatalog } from '../core/research.ts'
import {
  changeResearchTemplate, checkResearchGroup, listResearchTemplates, reuseResearchTask, saveResearchTemplate, updateResearchPlan, validateResearchRequest,
} from './research.ts'
import { captureInputs, checkSubmission, inputUpdates, ScheduledInputHashes, tracksInputs, type InputReadCache } from './research-evidence.ts'
import { readReviewImage } from './research-review.ts'
import { decideReview, holdInterruptedReview, recordReviewModel, recordWholeReviewExit, reviewInstructions, storeReviewDecision, submittedReview, type ReviewDecision, type VerdictInput } from './review-gate.ts'
import { assertScopeIdle, assertSelectedStep, completedRange, createRunScope, requireWholePlan } from './run-scope.ts'
import { advanceDueRule, assertScheduleClaim, checkDisplayedSchedule, deferScheduledDispatch, type ScheduleClaim } from './schedule-claim.ts'
import { claimNotifications, notificationState, saveNotifications } from './notifications.ts'
import { appointmentChanged, appointmentOwner, checkStepReminder, deferredDispatch, keepPersonalSeries, nextHumanTurn, stepReminderRule, validStepReminder } from './step-reminder.ts'
import { reconcileDueReminder, REMINDER_JOINS } from './reminder-state.ts'
import { checkExecutionScope, checkIsolatedTool, isolationInstructions, isolationRoot, prepareFolder, prepareStepIsolation, stepIsolation } from './isolation.ts'
import { cancelPreparation, finishInspection, prepareLinkChange, retireTaskInspections } from './inspection-links.ts'
import { cancelPlanner, claimPlanner, MAX_PLANNER_SUBMISSIONS, plannerDigest, type PlannerFailure } from './planner-assignment.ts'
import { compilePlan, plannerPrompt, type PlanInput } from './plan-compiler.ts'
import { assertAssignment, checkReadOnlySession, checkTaskAssignment, restrictedSession, type TaskAssignment } from './session-policy.ts'
import { bindWithdrawnTurn, discardUnlaunchedTurn, releaseWithdrawnTurn, retireInspector, withdrawExecutions, withdrawnExecution } from './withdrawn-sessions.ts'
import { cancelReviewLaunch, claimCardLaunch, claimReviewLaunch, requireCleanInspector } from './review-launch.ts'
import { assertConversationFree, cancelUnconfirmedLaunches, releaseUnstartedStep, requireConfirmedLaunch } from './pending-launch.ts'
import { changeReference } from './reference-progress.ts'
import { cleanModelName, modelChanged, observedModel, planStop, type StopPlan } from './goal-runner.ts'
import { requestBatonWake } from './baton-wake.ts'
import { BATON_RECOVERY_MS, cancelBatons, claimBaton, deferParallelLaunch, enqueueBaton, failBaton, reserveBaton, type Baton } from './baton-queue.ts'
import { acceptedWorktrees } from '../core/accepted-work.ts'
import { checkDisplayedApproval, checkDisplayedPlan, checkDisplayedText, parallelPlanKey } from './displayed-plan.ts'
import { approveGates, discardOpenReviews, normalizeGate, revokeGates, storeGate, SubgoalGateVerifier, validateGatePath, type GateClaim } from './subgoal-gate-verifier.ts'
import { DomainError } from './domain-error.ts'
export { DomainError } from './domain-error.ts'
import { LaunchAdmissionQueue } from './launch-admission.ts'
import { readHostThemeMode, readHostThemeSnapshot, type HostPaths } from './paths.ts'
import { previewTaskRef, resolveAllowedRefPath, type RefPreviewError, type RefPreviewResult } from './refs-guard.ts'
import {
  deleteCustomWorkspace as deleteWorkspaceHelper,
  findConversationsByIds,
  listMergedWorkspaces,
  readRecentConversations,
  resolveConversationLineage,
  updateCustomWorkspace as updateWorkspaceHelper,
  type ReadRecentConversationsOptions,
  type ReadRecentConversationsResult,
} from './workspaces.ts'
import {
  cleanupTaskWorktree as cleanupWorktreeHelper,
  ensureTaskWorktree,
  getTaskWorktreeDiff as getWorktreeDiffHelper,
  mergeAcceptedBranches,
  type WorktreeDiffResult,
  type WorktreeErrorResult,
} from './worktree.ts'

export type MutationSource = 'ui' | 'mcp' | 'hook' | 'scheduler' | 'cli'

export interface ScheduleInputSpec {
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

export interface RunnerSettings {
  runnerMode?: RunnerMode
  defaultGateMode?: GateMode
  maxSubgoalAttempts?: number
}

function runnerSettings(input: RunnerSettings, task?: TaskRecord): Required<RunnerSettings> {
  const runnerMode = input.runnerMode ?? task?.runnerMode ?? 'goal_continuous'
  const defaultGateMode = input.defaultGateMode ?? task?.defaultGateMode ?? 'auto'
  const maxSubgoalAttempts = input.maxSubgoalAttempts ?? task?.maxSubgoalAttempts ?? 3
  if (!RUNNER_MODES.includes(runnerMode) || !GATE_MODES.includes(defaultGateMode) ||
      !Number.isInteger(maxSubgoalAttempts) || maxSubgoalAttempts < 1 || maxSubgoalAttempts > 3) {
    throw new DomainError('invalid-runner-settings', 'Choose a supported runner, gate and between one and three attempts.')
  }
  return { runnerMode, defaultGateMode, maxSubgoalAttempts }
}

function requireInQueue(task: TaskRecord): void {
  if (task.userMarks?.laterAt !== undefined) {
    throw new DomainError('task-later', 'Move this task out of Later before planning, scheduling or running it.')
  }
}

function humanSource(source: MutationSource): boolean {
  return source === 'ui' || source === 'cli'
}

/** The worker or reviewer is still using this result, even through an intermediate step. */
function assertPrerequisiteIdle(task: TaskRecord, stepId: string): void {
  const active = task.executions.filter(e => e.endedAt === undefined)
  const consumers = task.subgoals.filter(s => s.status === 'verifying' ||
    active.some(e => e.subgoalId ? e.subgoalId === s.id : !isStepComplete(s)))
  if (consumers.length && inputSteps(task.subgoals, consumers).some(s => s.id === stepId)) {
    throw new DomainError('step-in-use', 'A running step or review depends on this result. Wait for it to finish before changing it.')
  }
}

/** Recheck under the dispatch lock as well as before allocating a branch. */
function executionConflict(task: TaskRecord, step?: SubgoalRecord): boolean {
  const exclusive = task.runnerMode !== 'parallel' || !step || step.gateMode === 'review'
  return task.executions.some((e) => e.endedAt === undefined && (
    exclusive || !e.subgoalId || e.subgoalId === step?.id ||
    task.subgoals.some((s) => s.id === e.subgoalId && s.gateMode === 'review')
  ))
}

export interface CreateTaskInput extends RunnerSettings {
  parentTaskId?: string
  title: string
  description?: string
  /** Human-exclusive alignment notes (forbidden for MCP/hook sources). */
  userNotes?: string
  prompt?: string
  phase?: TaskPhase
  subPhase?: TaskSubPhase
  priority?: TaskPriority
  workspaceId?: string
  workspacePath?: string
  workspaceLabel?: string
  nextAction?: string
  dueAt?: number
  reminderAt?: number
  pin?: boolean
  writeGate?: WriteGateMode
  mode?: string
  model?: string
  reasoningEffort?: string
  permission?: TaskPermission
  reuseSession?: boolean
  useWorktree?: boolean
  taskKind?: TaskKind
  humanSubKind?: HumanSubKind
  timeSlot?: string
  trackName?: string
  freeze?: FreezeSnapshot | string
  handover?: TaskHandoverInput
  tags?: Array<TaskTag | string>
  linesText?: string
  subgoals?: Array<GateSpec & {
    id?: string
    title: string
    detail?: string
    kind?: SubgoalKind
    required?: boolean
    dependencies?: string[]
    assignee?: StepAssignee
    reminderTime?: string
    remindCycle?: RemindCycle
    timeSlot?: string
    stepNote?: string
    stepPrompt?: string
    handoffTrigger?: HandoffTrigger
    sandboxDir?: string
  }>
  refs?: Array<{
    kind: TaskRefKind
    target: string
    label?: string
  }>
  schedule?: ScheduleInputSpec & { enabled: boolean }
  /** Agent sources always create AI drafts. */
  createdBy?: TaskCreator
  /** Conversation that spawned the task. `/btw` ids are validated before binding. */
  originConversationId?: string
  /** Mainline parent when the origin is an untransferred `/btw` side chat. */
  parentConversationId?: string
  /** One-line note on what the agent was investigating when it staged the card. */
  originSummary?: string
  /** Task this card was discovered from. */
  discoveredFromTaskId?: string
}

export interface UpdateTaskPatch extends RunnerSettings {
  title?: string
  description?: string
  /** Human-exclusive alignment notes (forbidden for MCP/hook sources). */
  userNotes?: string
  prompt?: string
  priority?: TaskPriority
  workspaceId?: string | null
  workspacePath?: string | null
  workspaceLabel?: string | null
  blockedReason?: string | null
  nextAction?: string | null
  dueAt?: number | null
  reminderAt?: number | null
  writeGate?: WriteGateMode
  mode?: string | null
  model?: string | null
  reasoningEffort?: string | null
  permission?: TaskPermission | null
  reuseSession?: boolean
  useWorktree?: boolean
  taskKind?: TaskKind
  humanSubKind?: HumanSubKind | null
  timeSlot?: string | null
  trackName?: string | null
  freeze?: FreezeSnapshot | string | null
  handover?: TaskHandoverInput | null
  tags?: Array<TaskTag | string> | null
}

interface SubgoalWriteContext {
  claim?: GateClaim
  accepted?: ReviewDecision
  assignment?: TaskAssignment
  planReceipt?: string | null
}

export interface SubgoalPatch extends GateSpec {
  title?: string
  detail?: string
  kind?: SubgoalKind
  required?: boolean
  status?: SubgoalStatus
  sortOrder?: number
  dependencies?: string[]
  summary?: string
  assignee?: StepAssignee
  reminderTime?: string | null
  remindCycle?: RemindCycle | null
  timeSlot?: string | null
  stepNote?: string | null
  stepPrompt?: string | null
  handoffTrigger?: HandoffTrigger | null
  sandboxDir?: string | null
}

/** Progress and step notes do not change the instructions or the order of work. */
function changesStepInstructions(step: SubgoalRecord, patch: SubgoalPatch): boolean {
  return (patch.title !== undefined && patch.title.trim() !== step.title) ||
    (patch.detail !== undefined && patch.detail.trim() !== step.detail) ||
    (patch.stepPrompt !== undefined && (patch.stepPrompt?.trim() || undefined) !== step.stepPrompt) ||
    (patch.handoffTrigger !== undefined && (patch.handoffTrigger ?? undefined) !== step.handoffTrigger) ||
    (patch.kind !== undefined && patch.kind !== step.kind) ||
    (patch.required !== undefined && patch.required !== step.required) ||
    (patch.sortOrder !== undefined && patch.sortOrder !== step.sortOrder)
}

export interface DispatchResult {
  task: TaskRecord
  executionId: string
  conversationId: string
  action: 'new' | 'resume' | 'rework'
  branches?: { executionId: string; conversationId: string; subgoalId: string }[]
}

export interface DispatchOptions {
  /** Supplied by actions on a particular card. Automated launches bind the snapshot on admission. */
  planReceipt?: string | null
  scheduleClaim?: ScheduleClaim
  expectedScopeId?: string
  subgoalId?: string
  mode?: 'auto' | 'new' | 'resume' | 'rework'
  conversationId?: string
  reworkInstructions?: string
  extraInstruction?: string
  model?: string
  profile?: string
  reasoningEffort?: string
  useWorktree?: boolean
  runGroupId?: string
  initiatedBy?: string
  source?: MutationSource
}

type ReviewOptions = Pick<DispatchOptions, 'model' | 'reasoningEffort' | 'extraInstruction' | 'source' | 'subgoalId' | 'planReceipt'>

type PlanBreakdownInput = Pick<Partial<CreateTaskInput>,
  'title' | 'description' | 'workspacePath' | 'workspaceId' | 'linesText' | 'subgoals'> & {
  taskId?: string
  replace?: boolean
}

export interface BatchTasksInput {
  taskIds: string[]
  action: BatchTaskAction
  subPhase?: 'ready' | 'backlog'
  planReceipts?: Record<string, string | undefined>
  priority?: TaskPriority
  workspaceId?: string | null
  workspacePath?: string | null
  force?: boolean
}

export interface BatchTasksResult {
  action: BatchTaskAction
  affectedIds: string[]
  skippedIds: string[]
  tasks: TaskRecord[]
}

export interface BoardServiceOptions {
  defaultModel?: string
  gateTimeoutMs?: number
  sessionDefaultPermission?: TaskPermission
  maxConcurrentLaunches?: number
  agentBridge?: AgentBridge
  now?: () => number
  onChanged?: (revision: number) => void
  onFocusRequested?: (focus: BoardFocusRequest) => void
}

export const BOARD_CONVERSATION_TAG = 'agy-board'
export const DEFAULT_CONVERSATION_TITLE_PREFIX = '[Board]'
export const DEFAULT_CONVERSATION_GROUP_ID = 'agy-board'
const CONVERSATION_GOVERNANCE_META_KEY = 'conversation_governance'
export const FOCUS_REQUEST_META_KEY = 'focus_request'

export interface ConversationGovernanceConfig {
  autoRename: boolean
  titlePrefix: string
  autoTag: boolean
  autoGroup: boolean
  conversationGroupId: string
  autoArchiveOnFinish: boolean
}

export const DEFAULT_CONVERSATION_GOVERNANCE: Readonly<ConversationGovernanceConfig> = {
  autoRename: true,
  titlePrefix: DEFAULT_CONVERSATION_TITLE_PREFIX,
  autoTag: true,
  autoGroup: true,
  conversationGroupId: DEFAULT_CONVERSATION_GROUP_ID,
  autoArchiveOnFinish: true,
}

export interface ConversationCleanupResult {
  ok: true
  available: boolean
  dryRun: boolean
  scannedTasks: number
  candidateCount: number
  archivedIds: string[]
  skippedIds: string[]
  failedIds: string[]
  errors: Array<{ conversationId: string; error: string }>
}

export function formatGovernedConversationTitle(
  taskTitle: string,
  subgoalTitle?: string,
  prefix = DEFAULT_CONVERSATION_TITLE_PREFIX,
): string {
  const base = subgoalTitle?.trim()
    ? `${taskTitle.trim()} · ${subgoalTitle.trim()}`
    : taskTitle.trim()
  const cleanPrefix = prefix.trim()
  if (!cleanPrefix) return base
  if (base.startsWith(cleanPrefix)) return base
  return `${cleanPrefix} ${base}`
}

export function buildGovernedConversationTags(task: Pick<TaskRecord, 'tags'>): string[] {
  const seen = new Set<string>([BOARD_CONVERSATION_TAG])
  for (const tag of task.tags) {
    const clean = tag.name.trim()
    if (clean) seen.add(clean)
  }
  return [...seen]
}

export function buildDispatchGovernanceAnnotations(
  task: Pick<TaskRecord, 'title' | 'tags'>,
  subgoal: { title: string } | undefined,
  config: ConversationGovernanceConfig,
): UpdateConversationAnnotations {
  const annotations: UpdateConversationAnnotations = {}
  if (config.autoRename) {
    annotations.title = formatGovernedConversationTitle(task.title, subgoal?.title, config.titlePrefix)
  }
  if (config.autoTag) {
    annotations.tags = buildGovernedConversationTags(task)
  }
  if (config.autoGroup) {
    const groupId = config.conversationGroupId.trim()
    if (groupId) {
      annotations.conversationGroupId = groupId
    }
  }
  return annotations
}

function parseFreezeInput(value: FreezeSnapshot | string, frozenBy?: string, now = Date.now()): TaskFreeze {
  if (typeof value === 'string') {
    const parsed = parseFreezeRequest(value)
    if (!parsed.ok) throw new DomainError(parsed.error.code, parsed.error.message)
    return {
      ...parsed.snapshot,
      frozenAt: now,
      ...(parsed.warnings.includes('redacted') ? { redacted: true } : {}),
      ...(frozenBy ? { frozenBy } : {}),
    }
  }
  const sanitized = sanitizeFreezeSnapshot(value)
  if (!sanitized.ok) throw new DomainError(sanitized.error.code, sanitized.error.message)
  return {
    ...sanitized.snapshot,
    frozenAt: now,
    ...(sanitized.redacted ? { redacted: true } : {}),
    ...(frozenBy ? { frozenBy } : {}),
  }
}

export class BoardService {
  private readonly verifier: SubgoalGateVerifier
  private readonly scheduledInputHashes = new ScheduledInputHashes()
  private readonly defaultModel?: string
  readonly db: BoardDatabase
  readonly paths: HostPaths
  readonly agentBridge: AgentBridge
  readonly admissionQueue: LaunchAdmissionQueue
  readonly sessionDefaultPermission: TaskPermission
  private maxConcurrentLaunches: number
  private readonly nowFn: () => number
  private readonly onChanged?: (revision: number) => void
  private readonly onFocusRequested?: (focus: BoardFocusRequest) => void
  private readonly pendingGovernance = new Set<Promise<void>>()

  constructor(db: BoardDatabase, paths: HostPaths, options: BoardServiceOptions = {}) {
    this.db = db
    this.paths = paths
    this.sessionDefaultPermission = options.sessionDefaultPermission ?? DEFAULT_SESSION_PERMISSION
    this.maxConcurrentLaunches = Math.min(Math.max(options.maxConcurrentLaunches ?? 3, 1), 8)
    this.agentBridge = options.agentBridge ?? new DefaultAgentBridge(paths)
    this.nowFn = options.now ?? (() => Date.now())
    this.verifier = new SubgoalGateVerifier(db, { now: this.nowFn, timeoutMs: options.gateTimeoutMs })
    this.defaultModel = options.defaultModel?.trim() || process.env.AGY_BOARD_DEFAULT_MODEL?.trim() || undefined
    this.onFocusRequested = options.onFocusRequested
    this.onChanged = options.onChanged
    this.admissionQueue = new LaunchAdmissionQueue(() => this.maxConcurrentLaunches)
  }

  private now(): number {
    return this.nowFn()
  }

  private notifyRevision(): number {
    const rev = this.db.bumpRevision()
    this.onChanged?.(rev)
    return rev
  }

  private taskSpaceDir(): string | undefined {
    const dbPath = this.db.dbPath
    if (!dbPath || dbPath === ':memory:') return undefined
    return join(dirname(dbPath), 'taskspace')
  }

  private taskSpaceFilePath(taskId: string): string | undefined {
    const dir = this.taskSpaceDir()
    if (!dir || !/^[A-Za-z0-9._-]+$/.test(taskId)) return undefined
    return join(dir, `${taskId}.md`)
  }

  syncTaskSpaceProjection(taskId: string): void {
    const filePath = this.taskSpaceFilePath(taskId)
    if (!filePath) return
    try {
      const task = this.db.getTask(taskId)
      if (task?.research && !task.research.group && task.parentTaskId) this.syncTaskSpaceProjection(task.parentTaskId)
      if (!task || task.archivedAt !== undefined || (task.phase !== 'active' && task.phase !== 'needs_you')) {
        if (existsSync(filePath)) rmSync(filePath, { force: true })
        return
      }
      mkdirSync(dirname(filePath), { recursive: true })
      const lines: string[] = [
        '<!-- READ-ONLY TASKSPACE PROJECTION — Managed by agy-board; direct edits are blocked by Write Gate. -->',
        `# ${task.title}`,
        '',
        `- **Task ID**: \`${task.id}\``,
        `- **Phase**: \`${task.phase}\` / \`${task.subPhase}\` (status: \`${task.status}\`)`,
        `- **Priority**: \`${task.priority}\``,
        `- **Write Gate**: \`${task.writeGate}\``,
      ]
      if (task.workspaceLabel || task.workspacePath) {
        lines.push(`- **Workspace**: ${task.workspaceLabel ?? ''} ${task.workspacePath ? `(\`${task.workspacePath}\`)` : ''}`.trim())
      }
      if (task.worktreePath) {
        lines.push(`- **Worktree**: \`${task.worktreePath}\`${task.worktreeBranch ? ` (branch \`${task.worktreeBranch}\`)` : ''}`)
      }
      if (task.dueAt !== undefined) {
        lines.push(`- **Due**: ${new Date(task.dueAt).toISOString()}`)
      }
      if (task.blockedReason) {
        lines.push(`- **Blocked / Status Note**: ${task.blockedReason}`)
      }
      if (task.nextAction) {
        lines.push(`- **Next Action**: ${task.nextAction}`)
      }
      if (task.research) {
        lines.push('', researchHandoff(task))
        for (const step of task.subgoals.filter(hasStaleInputs)) {
          lines.push('- Changed inputs · ' + step.title + ' · ' + step.staleInputs!.map((f) => f.path).join(', '))
        }
        for (const branch of task.researchBranches ?? []) {
          lines.push('', '### ' + branch.title + ' (' + branch.subPhase + ')', 'Task ID ' + branch.id)
          if (branch.stale) lines.push('Changed inputs · review this branch before accepting.')
          for (const ref of branch.refs) lines.push('- ' + ref.target)
        }
        writeFileSync(filePath, lines.join('\n') + '\n', 'utf8')
        return
      }
      if (task.userNotes?.trim()) {
        lines.push('', '## Human Notes (Owner Only · Highest Priority)', '', task.userNotes.trim())
      }
      if (task.description.trim()) {
        lines.push('', '## Description', '', task.description.trim())
      }
      if (task.prompt.trim()) {
        lines.push('', '## Execution Contract / Prompt', '', task.prompt.trim())
      }
      if (task.freeze) {
        lines.push(
          '',
          '## Freeze Snapshot',
          '',
          `- **Goal**: ${task.freeze.goal}`,
          `- **Progress**: ${task.freeze.progress}`,
          `- **Next**: ${task.freeze.next}`,
        )
      }
      if (task.subgoals.length > 0) {
        lines.push('', '## Subgoals', '')
        for (const sg of task.subgoals) {
          const mark =
            sg.status === 'done'
              ? 'x'
              : sg.status === 'in_progress'
                ? '~'
                : sg.status === 'skipped'
                  ? '-'
                  : ' '
          lines.push(`- [${mark}] \`${sg.id}\` ${sg.title}${sg.required ? ' *(required)*' : ''}`)
        }
      }
      if (task.refs.length > 0 || (task.handover?.references?.length ?? 0) > 0) {
        lines.push('', '## TaskSpace References (Read-Only)', '')
        for (const ref of task.refs) {
          lines.push(`- [${ref.kind}] \`${ref.target}\`${ref.label ? ` — ${ref.label}` : ''}`)
        }
        for (const href of task.handover?.references ?? []) {
          if (!task.refs.some((r) => r.target === href)) {
            lines.push(`- [handover] \`${href}\``)
          }
        }
      }
      if (task.comments && task.comments.length > 0) {
        lines.push('', '## Comments', '')
        for (const c of task.comments.slice(-20)) {
          lines.push(`- **${c.author}** (${new Date(c.createdAt).toISOString()}): ${c.bodyMd}`)
        }
      }
      if (task.executions.length > 0) {
        lines.push('', '## Executions', '')
        for (const ex of task.executions.slice(-5)) {
          const statusLabel = ex.endedAt ? (ex.result ?? 'settled') : 'running'
          const detail = ex.summary || ex.error || ''
          lines.push(
            `- \`${ex.id.slice(0, 8)}\` [${statusLabel}]${ex.conversationId ? ` conv=\`${ex.conversationId}\`` : ''}${detail ? ` — ${detail}` : ''}`,
          )
        }
      }
      lines.push('')
      writeFileSync(filePath, lines.join('\n'), 'utf8')
    } catch {
      // Never fail primary DB operations if projection directory is read-only
    }
  }

  private appendEvent(
    taskId: string,
    kind: string,
    source: MutationSource,
    payload: Record<string, unknown> = {},
    opts: { subgoalId?: string; conversationId?: string; createdAt?: number } = {},
  ): void {
    this.db.db
      .prepare(
        `INSERT INTO task_events (id, task_id, subgoal_id, conversation_id, kind, source, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        taskId,
        opts.subgoalId ?? null,
        opts.conversationId ?? null,
        kind,
        source,
        JSON.stringify(payload),
        opts.createdAt ?? this.now(),
      )
  }

  listWorkspaces(): WorkspaceRecord[] {
    return listMergedWorkspaces(this.db, this.paths)
  }

  registerCustomWorkspace(input: { name?: string; rootPath: string; pinned?: boolean }): WorkspaceRecord {
    const normalized = normalizeFsPath(input.rootPath)
    if (!normalized) throw new DomainError('invalid-workspace', 'Workspace rootPath must not be empty.')
    const workspaces = this.listWorkspaces()
    const matchedProject = matchProjectIdForWorkspace(undefined, normalized, workspaces)
    const now = this.now()
    const existing = workspaces.find((w) => normalizeFsPath(w.rootPath).toLowerCase() === normalized.toLowerCase())
    const record: WorkspaceRecord = existing
      ? {
          ...existing,
          name: input.name?.trim() || existing.name,
          pinned: input.pinned ?? existing.pinned,
          lastUsedAt: now,
          antigravityProjectId: existing.antigravityProjectId ?? matchedProject,
        }
      : {
          id: `ws-${randomUUID().slice(0, 8)}`,
          name: input.name?.trim() || normalized.split(/[\\/]/).filter(Boolean).pop() || normalized,
          rootPath: normalized,
          folderPaths: [normalized],
          antigravityProjectId: matchedProject,
          source: 'custom',
          pinned: Boolean(input.pinned),
          lastUsedAt: now,
          createdAt: now,
        }
    this.db.inTransaction(() => {
      this.db.upsertWorkspace(record)
      this.notifyRevision()
    })
    return record
  }

  updateCustomWorkspace(
    workspaceId: string,
    patch: { name?: string; rootPath?: string; pinned?: boolean },
  ): WorkspaceRecord {
    let result!: WorkspaceRecord
    this.db.inTransaction(() => {
      const updated = updateWorkspaceHelper(this.db, this.paths, workspaceId, patch, this.now())
      if ('errorCode' in updated) {
        throw new DomainError(updated.errorCode, updated.message)
      }
      result = updated
      this.notifyRevision()
    })
    return result
  }

  deleteCustomWorkspace(workspaceId: string): void {
    this.db.inTransaction(() => {
      const res = deleteWorkspaceHelper(this.db, this.paths, workspaceId)
      if (!res.ok) {
        throw new DomainError(res.errorCode, res.message)
      }
      this.notifyRevision()
    })
  }

  listRecentConversations(options: ReadRecentConversationsOptions = {}): ReadRecentConversationsResult {
    return readRecentConversations(this.paths, options)
  }

  async queryConversations(
    options: ReadRecentConversationsOptions & { includeLive?: boolean } = {},
  ): Promise<ReadRecentConversationsResult> {
    const local = readRecentConversations(this.paths, options)
    if ((!options.includeLive && local.available) || typeof this.agentBridge.listConversations !== 'function') {
      return local
    }
    try {
      const limit = Math.min(Math.max(Math.floor(options.limit ?? 200), 1), 5000)
      const offset = Math.max(Math.floor(options.offset ?? 0), 0)
      const live = await fetchPaginatedConversationsFromBridge(this.agentBridge, {
        projectId: options.projectId,
        workspacePath: options.workspacePath,
        query: options.query,
        limit: limit + offset,
        offset: 0,
      })
      if (live.conversations.length === 0) return local

      // When merging local + live pages, combine un-offset slices then apply offset/limit cleanly.
      const localFull =
        offset > 0
          ? readRecentConversations(this.paths, { ...options, offset: 0, limit: limit + offset })
          : local
      const mergedById = new Map<string, DiscoveredConversation>()
      for (const conv of localFull.conversations) {
        mergedById.set(conv.conversationId, conv)
      }
      for (const conv of live.conversations) {
        if (!mergedById.has(conv.conversationId)) {
          mergedById.set(conv.conversationId, conv)
        }
      }
      const sorted = [...mergedById.values()].sort((a, b) => b.lastModifiedAt - a.lastModifiedAt)
      const sliced = sorted.slice(offset, offset + limit)
      const hasMore = sorted.length > offset + limit || localFull.hasMore || live.hasMore
      return {
        available: local.available || live.conversations.length > 0,
        conversations: sliced,
        hasMore,
      }
    } catch {
      return local
    }
  }

  getSnapshot(
    options: { includeArchived?: boolean; activeWorkspacePaths?: string[]; conversationId?: string } = {},
  ): BoardSnapshot {
    this.flushHookEffects()
    const now = this.now()
    const { workspaces, revision, rawTasks, notifications, cardOrders } = this.db.readSnapshot(() => ({
      cardOrders: this.readCardOrders(),
      workspaces: this.listWorkspaces(),
      revision: this.db.getRevision(),
      rawTasks: this.db.listTasks({ includeArchived: options.includeArchived ?? true }),
      notifications: notificationState(this.db),
    }))
    const activeWorkspacePaths = (options.activeWorkspacePaths ?? []).map(normalizeFsPath).filter(Boolean)
    let activeMatch = undefined
    for (const ap of activeWorkspacePaths) {
      activeMatch = matchWorkspaceForPath(ap, workspaces)
      if (activeMatch) break
    }
    const convDiscovery = readRecentConversations(this.paths, { limit: 200 })
    const convById = new Map(convDiscovery.conversations.map((c) => [c.conversationId, c]))
    const snapshotConversations = [...convDiscovery.conversations]
    if (activeWorkspacePaths.length > 0 || activeMatch) {
      const wsConvDiscovery = readRecentConversations(this.paths, {
        projectId: activeMatch?.antigravityProjectId ?? activeMatch?.id,
        workspacePath: activeWorkspacePaths[0],
        limit: 100,
      })
      for (const c of wsConvDiscovery.conversations) {
        if (!convById.has(c.conversationId)) {
          convById.set(c.conversationId, c)
          snapshotConversations.push(c)
        }
      }
      snapshotConversations.sort((a, b) => b.lastModifiedAt - a.lastModifiedAt)
    }

    const missingConvIds = new Set<string>()
    for (const t of rawTasks) {
      for (const link of t.conversations) {
        if (!convById.has(link.conversationId)) missingConvIds.add(link.conversationId)
      }
    }
    if (missingConvIds.size > 0) {
      const direct = findConversationsByIds(this.paths, [...missingConvIds])
      for (const [id, conv] of direct.map) convById.set(id, conv)
    }

    const tasks = rawTasks.map((task) => ({
      ...task,
      conversations: task.conversations.map((link) => {
        const live = convById.get(link.conversationId)
        return live
          ? {
              ...link,
              title: live.title,
              liveStatus: live.status,
              isIdle: live.isIdle,
            }
          : link
      }),
    }))

    const counts = {
      needs_you: 0,
      active: 0,
      on_hold: 0,
      todo: 0,
      closed: 0,
      archived: 0,
      dueReminders: 0,
    }
    for (const task of tasks) {
      if (task.archivedAt !== undefined) {
        counts.archived += 1
        continue
      }
      counts[task.phase] += 1
      if (
        task.phase !== 'closed' &&
        task.userMarks?.ignoredAt === undefined &&
        !task.reminderFromSchedule && task.reminderAt !== undefined &&
        task.reminderAt <= now &&
        (task.remindedAt === undefined || task.remindedAt < task.reminderAt)
      ) {
        counts.dueReminders += 1
      }
    }

    const rawConvId = options.conversationId?.trim() || ''
    let conversationContext: ConversationTaskContext | undefined
    if (rawConvId) {
      const lineage = resolveConversationLineage(this.paths, rawConvId)
      const ancestorIds: string[] = []
      if (lineage.parentConversationId) ancestorIds.push(lineage.parentConversationId)
      ancestorIds.push(...lineage.ancestors)
      if (lineage.rootConversationId) ancestorIds.push(lineage.rootConversationId)
      const lineageIds = [...new Set([rawConvId, ...ancestorIds.filter(Boolean)])]
      conversationContext = {
        conversationId: rawConvId,
        lineageIds,
        matches: matchTasksForConversation(tasks, rawConvId, ancestorIds),
      }
    }

    return {
      revision,
      notifications,
      cardOrders,
      serverTime: now,
      timeZone: resolveHostTimeZone(),
      hostTheme: readHostThemeMode(this.paths.geminiConfigDir),
      hostThemeSnapshot: readHostThemeSnapshot(this.paths.geminiConfigDir),
      sessionDefaultPermission: this.sessionDefaultPermission,
      maxConcurrentLaunches: this.maxConcurrentLaunches,
      workspaces,
      activeWorkspacePaths,
      activeProjectId: activeMatch?.antigravityProjectId ?? activeMatch?.id,
      ...(conversationContext ? { conversationContext } : {}),
      tasks,
      recentConversations: snapshotConversations,
      counts,
    }
  }

  getTask(taskId: string): TaskRecord | undefined {
    this.flushHookEffects()
    const task = this.db.getTask(taskId)
    return task && this.withLiveConversations(task)
  }

  getTaskDetail(taskId: string): { task: TaskRecord; events: TaskEventRecord[]; revision: number } {
    this.flushHookEffects()
    const { task, events, revision } = this.db.readSnapshot(() => ({
      task: this.taskForCardAction(taskId),
      events: this.db.listTaskEvents(taskId, 80),
      revision: this.db.getRevision(),
    }))
    return { task: this.withLiveConversations(task), events, revision }
  }

  private withLiveConversations(task: TaskRecord): TaskRecord {
    const linkedIds = task.conversations.map((c) => c.conversationId)
    const direct = findConversationsByIds(this.paths, linkedIds)
    return {
      ...task,
      conversations: task.conversations.map((link) => {
        const live = direct.map.get(link.conversationId)
        return live ? { ...link, title: live.title, liveStatus: live.status, isIdle: live.isIdle } : link
      }),
    }
  }

  listTaskEvents(taskId: string, limit = 100): TaskEventRecord[] {
    return this.db.listTaskEvents(taskId, limit)
  }

  private resolveWorkspaceBinding(
    input: { workspaceId?: string; workspacePath?: string; workspaceLabel?: string },
    workspaces: readonly WorkspaceRecord[],
  ): { workspaceId?: string; workspacePath?: string; workspaceLabel?: string } {
    let workspaceId = input.workspaceId?.trim() || undefined
    let workspacePath = input.workspacePath ? normalizeFsPath(input.workspacePath) : undefined
    let workspaceLabel = input.workspaceLabel?.trim() || undefined

    const deriveLabelForWorkspace = (ws: WorkspaceRecord, chosenPath?: string): string => {
      if (!chosenPath) return ws.name
      if (ws.rootPath && pathComparisonKey(chosenPath) === pathComparisonKey(ws.rootPath)) {
        return ws.name
      }
      const leaf = chosenPath.split(/[\\/]/).filter(Boolean).pop()
      return leaf || ws.name
    }

    if (workspaceId) {
      const ws = workspaces.find((w) => w.id === workspaceId || w.antigravityProjectId === workspaceId)
      if (ws) {
        const folder = workspacePath
        if (folder && ![ws.rootPath, ...ws.folderPaths].some((root) => root && isPathEqualOrInside(folder, root))) {
          const owner = matchWorkspaceForPath(folder, workspaces)
          if (owner && owner.id !== ws.id) {
            throw new DomainError('workspace-mismatch', 'The selected folder belongs to another workspace.')
          }
        }
        workspaceId = ws.id
        workspacePath = workspacePath ?? (ws.rootPath || undefined)
        workspaceLabel = workspaceLabel ?? deriveLabelForWorkspace(ws, workspacePath)
      }
    } else if (workspacePath) {
      const matched = matchWorkspaceForPath(workspacePath, workspaces)
      if (matched) {
        workspaceId = matched.id
        workspaceLabel = workspaceLabel ?? deriveLabelForWorkspace(matched, workspacePath)
      } else {
        workspaceLabel = workspaceLabel ?? (workspacePath.split(/[\\/]/).filter(Boolean).pop() || workspacePath)
      }
    }
    return { workspaceId, workspacePath, workspaceLabel }
  }

  private buildScheduleRule(
    spec: ScheduleInputSpec,
    now: number,
    taskPhase: TaskPhase = 'todo',
    current?: ScheduleRule,
  ): ScheduleRule {
    const mode: ScheduleMode = spec.mode ?? current?.mode ?? 'cron'
    const enabled = spec.enabled ?? current?.enabled ?? false
    const zone =
      spec.timeZone === null
        ? resolveHostTimeZone()
        : spec.timeZone?.trim() || current?.timeZone || resolveHostTimeZone()
    if (!isValidTimeZone(zone)) {
      throw new DomainError('invalid-timezone', `Unsupported IANA time zone: ${zone}`)
    }

    const action: ScheduleAction = spec.action ?? current?.action ?? 'dispatch'
    const sessionMode: ScheduleSessionMode =
      spec.sessionMode ?? current?.sessionMode ?? (mode === 'once' ? 'auto' : 'new')
    const misfirePolicy: ScheduleMisfirePolicy = spec.misfirePolicy ?? current?.misfirePolicy ?? 'prompt'
    const overlapPolicy: ScheduleOverlapPolicy = spec.overlapPolicy ?? current?.overlapPolicy ?? 'wait_review'

    const maxRuns =
      spec.maxRuns === null
        ? undefined
        : spec.maxRuns !== undefined
          ? spec.maxRuns > 0
            ? Math.trunc(spec.maxRuns)
            : undefined
          : current?.maxRuns

    const { replaced, runCount } = scheduleProgressForEdit(current, { mode, action, enabled, at: spec.at })
    const isEditingDefinition =
      spec.mode !== undefined ||
      spec.cron !== undefined ||
      spec.at !== undefined ||
      spec.intervalDays !== undefined ||
      spec.atHour !== undefined ||
      spec.atMinute !== undefined
    const keepTransientState = !enabled && !isEditingDefinition

    const baseFields: Partial<ScheduleRule> = {
      action,
      sessionMode,
      misfirePolicy,
      overlapPolicy,
      ...(!replaced && current?.lastTriggeredAt !== undefined ? { lastTriggeredAt: current.lastTriggeredAt } : {}),
      ...(keepTransientState && current?.endedAt !== undefined ? { endedAt: current.endedAt } : {}),
      ...(keepTransientState && current?.endedReason !== undefined ? { endedReason: current.endedReason } : {}),
      ...(keepTransientState && current?.skippedAt !== undefined ? { skippedAt: current.skippedAt } : {}),
      ...(keepTransientState && current?.skippedReason !== undefined ? { skippedReason: current.skippedReason } : {}),
      ...(keepTransientState && current?.missedSlotAt !== undefined ? { missedSlotAt: current.missedSlotAt } : {}),
    }

    if (mode === 'once') {
      const at = spec.at ?? current?.at
      if (typeof at !== 'number' || !Number.isFinite(at)) {
        throw new DomainError('invalid-schedule', 'One-shot schedule requires numeric `at` epoch milliseconds.')
      }
      if (enabled && at <= now) {
        throw new DomainError('invalid-schedule', 'One-shot schedule `at` must be in the future.')
      }
      return {
        ...baseFields,
        enabled,
        mode: 'once',
        at: Math.trunc(at),
        timeZone: zone,
        nextRunAt: enabled ? Math.trunc(at) : undefined,
        runCount,
      }
    }

    if (mode === 'after_completion') {
      const rawDays = spec.intervalDays ?? current?.intervalDays
      if (typeof rawDays !== 'number' || !Number.isFinite(rawDays) || Math.trunc(rawDays) < 1) {
        throw new DomainError('invalid-schedule', 'After-completion schedule requires `intervalDays` >= 1.')
      }
      const intervalDays = Math.trunc(rawDays)
      const atHour =
        spec.atHour === null
          ? undefined
          : spec.atHour !== undefined
            ? Math.trunc(spec.atHour)
            : current?.atHour
      const atMinute =
        spec.atMinute === null
          ? undefined
          : spec.atMinute !== undefined
            ? Math.trunc(spec.atMinute)
            : current?.atMinute
      if (atHour !== undefined && (!Number.isInteger(atHour) || atHour < 0 || atHour > 23)) {
        throw new DomainError('invalid-schedule', 'Schedule `atHour` must be an integer between 0 and 23.')
      }
      if (atMinute !== undefined && (!Number.isInteger(atMinute) || atMinute < 0 || atMinute > 59)) {
        throw new DomainError('invalid-schedule', 'Schedule `atMinute` must be an integer between 0 and 59.')
      }
      const waitingForCurrentRound = taskPhase === 'needs_you' || taskPhase === 'active'
      const nextRunAt =
        enabled && !waitingForCurrentRound
          ? nextAfterCompletionAtMs(now, intervalDays, zone, atHour, atMinute)
          : undefined
      return {
        ...baseFields,
        enabled,
        mode: 'after_completion',
        intervalDays,
        ...(atHour !== undefined ? { atHour } : {}),
        ...(atMinute !== undefined ? { atMinute } : {}),
        timeZone: zone,
        nextRunAt,
        runCount,
        ...(maxRuns !== undefined ? { maxRuns } : {}),
      }
    }

    const cron = (spec.cron ?? current?.cron ?? '').trim()
    if (!isValidCron(cron)) {
      throw new DomainError('invalid-cron', `Invalid 5-field cron expression: ${cron}`)
    }
    const nextRun = enabled ? nextRunAtMs(cron, now, zone) : undefined
    if (enabled && nextRun === undefined) {
      throw new DomainError('unreachable-cron', `Cron expression '${cron}' has no reachable run instant.`)
    }
    return {
      ...baseFields,
      enabled,
      mode: 'cron',
      cron,
      timeZone: zone,
      nextRunAt: nextRun,
      runCount,
      ...(maxRuns !== undefined ? { maxRuns } : {}),
    }
  }

  /**
   * Resolve where an agent-staged card came from. Antigravity's untransferred
   * `/btw` side chats never reach `conversation_summaries.db`, so binding their
   * transient id would produce a dead jump link. Persist the provenance id but
   * only create a navigable `origin` link when the id (or its mainline parent)
   * is actually known.
   */
  private resolveOriginConversation(
    input: CreateTaskInput,
    source: MutationSource,
  ): { persistedId?: string; bindableId?: string } {
    const explicit = input.originConversationId?.trim() ?? ''
    const fromEnv = source === 'mcp' ? (process.env.ANTIGRAVITY_CONVERSATION_ID ?? '').trim() : ''
    const candidate = explicit || fromEnv
    const parentHint = input.parentConversationId?.trim() ?? ''
    if (!candidate && !parentHint) return {}

    const lookup = findConversationsByIds(this.paths, [candidate, parentHint].filter(Boolean))
    const known = (id: string) => Boolean(id) && lookup.map.has(id)

    if (candidate && known(candidate)) return { persistedId: candidate, bindableId: candidate }
    if (parentHint && known(parentHint)) return { persistedId: candidate || parentHint, bindableId: parentHint }

    if (candidate) {
      const parent = resolveConversationLineage(this.paths, candidate).parentConversationId
      if (parent && known(parent)) return { persistedId: candidate, bindableId: parent }
    }
    if (parentHint) {
      const parent = resolveConversationLineage(this.paths, parentHint).parentConversationId
      if (parent && known(parent)) return { persistedId: candidate || parentHint, bindableId: parent }
    }

    // Discovery unavailable (e.g. no Antigravity store on this host): best effort.
    if (!lookup.available) {
      const bind = candidate || parentHint
      return { persistedId: bind, bindableId: bind }
    }
    // Ephemeral /btw: keep provenance, skip the dead link.
    return { persistedId: candidate || parentHint }
  }

  /**
   * Returns the canonical set of tags an AI/MCP caller is allowed to reuse:
   * the small curated default vocabulary plus any tag already present on
   * active (non-closed, non-archived, non-ignored) tasks.
   */
  getAllowedAgentTags(): string[] {
    const canonical = new Map<string, string>()
    for (const preset of CURATED_BOARD_TAGS) {
      canonical.set(preset.toLowerCase(), preset)
    }
    const openTasks = this.db.listTasks({ includeArchived: false })
    for (const task of openTasks) {
      if (task.phase === 'closed' || task.userMarks?.ignoredAt !== undefined || task.userMarks?.laterAt !== undefined) continue
      for (const tag of task.tags) {
        const clean = tag.name.trim()
        if (!clean) continue
        const key = clean.toLowerCase()
        if (!canonical.has(key)) {
          canonical.set(key, clean)
        }
      }
    }
    return [...canonical.values()]
  }

  /**
   * Enforces the "reuse-only, never auto-create" tag gate for AI/MCP calls.
   * Unapproved tag names are NOT persisted; they are returned as `recommended`
   * so the agent can suggest them to the human in chat instead.
   */
  resolveAgentTagPolicy(rawTags: unknown): {
    applied: TaskTag[]
    recommended: string[]
    allowedTags: string[]
  } {
    const allowedTags = this.getAllowedAgentTags()
    const canonicalByLower = new Map<string, string>()
    for (const name of allowedTags) {
      canonicalByLower.set(name.toLowerCase(), name)
    }
    const normalized = normalizeTags(rawTags)
    const applied: TaskTag[] = []
    const appliedKeys = new Set<string>()
    const recommended: string[] = []
    const recommendedKeys = new Set<string>()

    for (const tag of normalized) {
      const key = tag.name.toLowerCase()
      const matched = canonicalByLower.get(key)
      if (matched) {
        if (!appliedKeys.has(key) && applied.length < AGENT_TAG_LIMIT) {
          appliedKeys.add(key)
          applied.push(tag.promptPrefix ? { name: matched, promptPrefix: tag.promptPrefix } : { name: matched })
        }
      } else if (!recommendedKeys.has(key)) {
        recommendedKeys.add(key)
        recommended.push(tag.name)
      }
    }
    return { applied, recommended, allowedTags }
  }

  getResearchTemplates(locale: ResearchLocale): TemplateCatalog {
    return listResearchTemplates(this.db, locale)
  }

  saveTemplate(input: unknown): ResearchTemplate {
    return this.db.inTransaction(() => {
      const template = saveResearchTemplate(this.db, input)
      this.notifyRevision()
      return template
    })
  }

  changeTemplate(input: unknown): void {
    this.db.inTransaction(() => {
      changeResearchTemplate(this.db, input)
      this.notifyRevision()
    })
  }

  saveTaskAsTemplate(taskId: string, locale: ResearchLocale): ResearchTemplate {
    return this.db.inTransaction(() => {
      const template = reuseResearchTask(this.db, taskId, locale)
      this.notifyRevision()
      return template
    })
  }

  /** All branches are ordinary cards. Do not project or emit partial groups. */
  instantiateResearch(raw: unknown): TaskRecord {
    const input = validateResearchRequest(raw)
    const workspaces = this.listWorkspaces()
    const ids = this.db.inTransaction(() => {
      const insert = (workspaceId?: string, parentTaskId?: string) => {
        const workspace = workspaces.find((w) => w.id === workspaceId)
        if (workspaceId && !workspace) throw new DomainError('workspace-not-found', 'Choose an available workspace for each branch.')
        const plan = compileResearchTask(input, randomUUID(), workspaceId)
        const title = parentTaskId ? plan.title + ' · ' + workspace!.name : plan.title
        const id = this.insertTask({ ...plan, parentTaskId, title }, 'ui', true)
        this.db.db.prepare('UPDATE tasks SET research_brief_json=? WHERE id=?').run(JSON.stringify(plan.research), id)
        const save = this.db.db.prepare('UPDATE task_subgoals SET research_json=? WHERE task_id=? AND id=?')
        for (const step of plan.subgoals) save.run(JSON.stringify(step.research), id, step.id)
        return id
      }
      const parent = input.group ? insert() : undefined
      const children = input.workspaceIds.map((ws) => insert(ws, parent))
      this.notifyRevision()
      return parent ? [parent, ...children] : children
    })
    for (const id of ids) this.syncTaskSpaceProjection(id)
    return this.getTask(ids[0])!
  }

  createTask(input: CreateTaskInput, source: MutationSource = 'ui'): TaskRecord {
    const id = this.insertTask(input, source, false)
    this.syncTaskSpaceProjection(id)
    return this.getTask(id)!
  }

  private insertTask(input: CreateTaskInput, source: MutationSource, withinTransaction: boolean): string {
    const title = input.title?.trim() ?? ''
    if (!title) throw new DomainError('title-required', 'Task title must not be blank.')
    if (input.userNotes !== undefined && (source === 'mcp' || source === 'hook')) {
      throw new DomainError(
        'user-notes-human-only',
        'Human notes (userNotes) are exclusively controlled by the human user and cannot be set by agent MCP/hook calls.',
      )
    }
    const now = this.now()
    const id = randomUUID()
    const workspaces = this.listWorkspaces()
    const ws = this.resolveWorkspaceBinding(input, workspaces)

    const priority: TaskPriority = isTaskPriority(input.priority) ? input.priority : 'normal'
    const staged = !humanSource(source) || input.createdBy === 'ai'
    const initialPhase: TaskPhase = !staged && isTaskPhase(input.phase) ? input.phase : 'todo'
    const initialSubPhase = staged ? (input.subPhase === 'backlog' ? 'backlog' : 'draft') : input.subPhase
    const reconciled = reconcilePhaseStatus(initialPhase, initialSubPhase)
    const tags = staged ? this.resolveAgentTagPolicy(input.tags ?? []).applied : normalizeTags(input.tags ?? [])
    const writeGate: WriteGateMode = input.writeGate === 'locked' ? 'locked' : 'unlocked'
    const createdBy: TaskCreator = staged ? 'ai' : 'user'
    const runner = runnerSettings(input)
    if (input.parentTaskId && !this.db.getTask(input.parentTaskId)) {
      throw new DomainError('parent-task-not-found', 'Choose an existing parent task.')
    }

    if (input.discoveredFromTaskId?.trim()) {
      const parentTask = this.db.getTask(input.discoveredFromTaskId.trim())
      if (!parentTask) {
        throw new DomainError(
          'discovered-from-not-found',
          `discoveredFromTaskId '${input.discoveredFromTaskId}' does not match an existing task.`,
        )
      }
    }

    const origin = this.resolveOriginConversation(input, source)

    let freeze: TaskFreeze | undefined
    if (input.freeze !== undefined) {
      freeze = parseFreezeInput(input.freeze, source, now)
    }

    let handover = undefined
    if (input.handover !== undefined) {
      const sanitized = sanitizeHandover(input.handover)
      if (!sanitized) throw new DomainError('invalid-handover', 'Handover bundle failed validation.')
      handover = handoverOf(sanitized, now)
    }

    const permission = input.permission !== undefined ? (isTaskPermission(input.permission) ? input.permission : undefined) : undefined
    if (input.permission !== undefined && permission === undefined) {
      throw new DomainError('invalid-permission', `Unsupported permission '${String(input.permission)}'.`)
    }

    const isRemindCreation =
      Number.isFinite(input.reminderAt) ||
      (Boolean(input.schedule) && !input.schedule?.clear && input.schedule?.action === 'remind')
    const taskKind: TaskKind = isTaskKind(input.taskKind)
      ? input.taskKind
      : isRemindCreation
        ? 'human'
        : 'agent'
    const humanSubKind: HumanSubKind | undefined = isHumanSubKind(input.humanSubKind)
      ? input.humanSubKind
      : taskKind === 'human'
        ? isRemindCreation
          ? 'reminder'
          : 'schedule'
        : undefined
    const timeSlot = input.timeSlot?.trim() || undefined
    const trackName = input.trackName?.trim() || undefined

    const rawSubgoals =
      input.subgoals && input.subgoals.length > 0
        ? input.subgoals
        : input.linesText?.trim()
          ? parseSubgoalLines(input.linesText, taskKind === 'human' ? 'human' : 'agent')
          : []

    const preparedSubgoals: Array<{
      id: string
      title: string
      detail: string
      kind: SubgoalKind
      required: boolean
      sortOrder: number
      dependencies: string[]
      assignee: StepAssignee
      reminderTime?: string
      remindCycle?: RemindCycle
      timeSlot?: string
      stepNote?: string
      stepPrompt?: string
      handoffTrigger?: HandoffTrigger
      sandboxDir?: string
    }> = rawSubgoals.map((sg, idx) => {
      const sgTitle = sg.title?.trim() ?? ''
      if (!sgTitle) throw new DomainError('invalid-subgoal', 'Subgoal title must not be blank.')
      const rawSg: Record<string, unknown> = { ...sg }
      const assignee: StepAssignee = isStepAssignee(rawSg.assignee)
        ? rawSg.assignee
        : taskKind === 'human'
          ? 'human'
          : 'agent'
      const reminderTime = typeof rawSg.reminderTime === 'string' && rawSg.reminderTime.trim() ? rawSg.reminderTime.trim() : undefined
      const remindCycle = isRemindCycle(rawSg.remindCycle) ? rawSg.remindCycle : reminderTime ? 'once' : undefined
      const sgSlot = typeof rawSg.timeSlot === 'string' && rawSg.timeSlot.trim() ? rawSg.timeSlot.trim() : undefined
      if (assignee === 'human') checkStepReminder(reminderTime, sgSlot)
      const stepNote = typeof rawSg.stepNote === 'string' && rawSg.stepNote.trim() ? rawSg.stepNote.trim() : undefined
      const stepPrompt = typeof rawSg.stepPrompt === 'string' && rawSg.stepPrompt.trim() ? rawSg.stepPrompt.trim() : undefined
      const handoffTrigger = isHandoffTrigger(rawSg.handoffTrigger) ? rawSg.handoffTrigger : undefined
      const sandboxDir = typeof rawSg.sandboxDir === 'string' && rawSg.sandboxDir.trim() ? rawSg.sandboxDir.trim() : undefined
      return {
        id: (typeof rawSg.id === 'string' ? rawSg.id.trim() : '') || randomUUID(),
        title: sgTitle,
        detail: typeof rawSg.detail === 'string' ? rawSg.detail.trim() : '',
        kind: (typeof rawSg.kind === 'string' ? rawSg.kind : 'custom') as SubgoalKind,
        required: rawSg.required !== false,
        sortOrder: idx,
        dependencies: Array.isArray(rawSg.dependencies) ? (rawSg.dependencies as string[]) : [],
        assignee,
        reminderTime,
        remindCycle,
        timeSlot: sgSlot,
        stepNote,
        stepPrompt,
        handoffTrigger,
        sandboxDir,
      }
    })
    if (preparedSubgoals.length > 0) {
      const depCheck = checkSubgoalDependencies(preparedSubgoals)
      if (!depCheck.ok) throw new DomainError('invalid-subgoal-deps', depCheck.error)
    }

    const schedule = input.schedule && !input.schedule.clear
      ? this.buildScheduleRule(input.schedule, now, reconciled.phase)
      : undefined
    const reminderAt = Number.isFinite(input.reminderAt) ? input.reminderAt : undefined

    const write = () => {
      this.db.db
        .prepare(
          `INSERT INTO tasks (
            id, title, description, user_notes, prompt, phase, sub_phase, status, priority,
            workspace_id, workspace_path, workspace_label, blocked_reason, next_action,
            due_at, reminder_at, sort_order, write_gate, mode, model, reasoning_effort,
            permission, permission_confirmed_at, reuse_session, use_worktree, freeze_json, handover_json,
            tags_json, schedule_json, plan_revision, created_at, updated_at, completed_at,
            created_by, origin_conversation_id, origin_summary, discovered_from_task_id,
            task_kind, human_sub_kind, time_slot, track_name
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          title,
          input.description?.trim() ?? '',
          input.userNotes?.trim() ?? '',
          input.prompt?.trim() ?? '',
          reconciled.phase,
          reconciled.subPhase,
          reconciled.status,
          priority,
          ws.workspaceId ?? null,
          ws.workspacePath ?? null,
          ws.workspaceLabel ?? null,
          null,
          input.nextAction?.trim() || null,
          typeof input.dueAt === 'number' ? input.dueAt : null,
          reminderAt ?? null,
          0,
          writeGate,
          input.mode?.trim() || null,
          input.model?.trim() || null,
          input.reasoningEffort?.trim() || null,
          permission ?? null,
          null,
          input.reuseSession === true ? 1 : 0,
          input.useWorktree === true ? 1 : 0,
          freeze ? JSON.stringify(freeze) : null,
          handover ? JSON.stringify(handover) : null,
          JSON.stringify(tags),
          schedule ? JSON.stringify(schedule) : null,
          preparedSubgoals.length > 0 ? 1 : 0,
          now,
          now,
          reconciled.phase === 'closed' ? now : null,
          createdBy,
          origin.persistedId ?? null,
          input.originSummary?.trim() || null,
          input.discoveredFromTaskId?.trim() || null,
          taskKind,
          humanSubKind ?? null,
          timeSlot ?? null,
          trackName ?? null,
        )

      this.db.db.prepare(
        'UPDATE tasks SET runner_mode=?, default_gate_mode=?, max_subgoal_attempts=?, parent_task_id=? WHERE id=?',
      ).run(runner.runnerMode, runner.defaultGateMode, runner.maxSubgoalAttempts, input.parentTaskId || null, id)

      for (const sg of preparedSubgoals) {
        if (sg.sandboxDir) validateGatePath(sg.sandboxDir)
        this.db.db
          .prepare(
            `INSERT INTO task_subgoals (
              id, task_id, title, detail, kind, required, status, sort_order, dependencies_json, added_by, created_at,
              assignee, reminder_time, remind_cycle, time_slot, step_note, step_prompt, handoff_trigger, sandbox_dir
             ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            sg.id,
            id,
            sg.title,
            sg.detail,
            sg.kind,
            sg.required ? 1 : 0,
            sg.sortOrder,
            JSON.stringify(sg.dependencies),
            source,
            now,
            sg.assignee,
            sg.reminderTime ?? null,
            sg.remindCycle ?? null,
            sg.timeSlot ?? null,
            sg.stepNote ?? null,
            sg.stepPrompt ?? null,
            sg.handoffTrigger ?? null,
            sg.sandboxDir ?? null,
          )
        storeGate(this.db, id, sg.id, normalizeGate(
          rawSubgoals[sg.sortOrder] as GateSpec, sg.kind, sg.sortOrder === preparedSubgoals.length - 1, runner.defaultGateMode,
        ))
      }
      const approve = !staged && !['idea', 'draft', 'backlog'].includes(reconciled.subPhase)
      if (approve) approveGates(this.db, id, now)

      for (const ref of input.refs ?? []) {
        const target = ref.target?.trim()
        if (!target) continue
        this.db.db
          .prepare(
            `INSERT OR IGNORE INTO task_refs (id, task_id, kind, target, label, added_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(randomUUID(), id, ref.kind, target, ref.label?.trim() || null, source, now)
      }

      if (origin.bindableId) {
        this.db.db
          .prepare(
            `INSERT INTO task_conversations (task_id, subgoal_id, conversation_id, role, workspace_id, linked_at, summary, include_in_handoff)
             VALUES (?, '', ?, 'origin', ?, ?, ?, 1)
             ON CONFLICT(task_id, subgoal_id, conversation_id) DO UPDATE SET
               role = 'origin',
               linked_at = excluded.linked_at`,
          )
          .run(id, origin.bindableId, ws.workspaceId ?? null, now, input.originSummary?.trim() || null)
      }

      if (input.pin) {
        this.db.db
          .prepare(
            `INSERT INTO task_user_marks (task_id, pinned_at, updated_at)
             VALUES (?, ?, ?)
             ON CONFLICT(task_id) DO UPDATE SET pinned_at = excluded.pinned_at, updated_at = excluded.updated_at`,
          )
          .run(id, now, now)
      }

      this.appendEvent(
        id,
        'task_created',
        source,
        {
          title,
          phase: reconciled.phase,
          subPhase: reconciled.subPhase,
          pin: Boolean(input.pin),
          workspacePath: ws.workspacePath,
          createdBy,
          ...(input.discoveredFromTaskId?.trim() ? { discoveredFromTaskId: input.discoveredFromTaskId.trim() } : {}),
          ...(origin.persistedId ? { originConversationId: origin.persistedId, originBindable: Boolean(origin.bindableId) } : {}),
        },
        { createdAt: now },
      )
      if (approve && preparedSubgoals.some(step => step.assignee === 'human')) this.syncAppointment(id, now, source)
      if (!withinTransaction) this.notifyRevision()
    }
    if (withinTransaction) write()
    else this.db.inTransaction(write)
    return id
  }

  updateTask(
    taskId: string, patch: UpdateTaskPatch, source: MutationSource = 'ui', assignment?: TaskAssignment,
    displayedText?: TaskRecord['textReceipts'] | null,
  ): TaskRecord {
    this.flushHookEffects()
    const workspaces = patch.workspaceId !== undefined || patch.workspacePath !== undefined || patch.workspaceLabel !== undefined
      ? this.listWorkspaces() : []
    const tags = patch.tags == null ? patch.tags : source === 'mcp'
      ? this.resolveAgentTagPolicy(patch.tags).applied : normalizeTags(patch.tags)

    // Merge with the latest row under the write lock. Even an edit to a title used to
    // replay stale notes, permissions and workspace bindings from another window.
    this.db.inTransaction(() => {
      assertAssignment(this.db, taskId, assignment)
      const task = this.db.getTask(taskId)
      if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
      if (displayedText !== undefined) checkDisplayedText(task, patch, displayedText)
      this.applyTaskPatch(task, patch, source, workspaces, tags)
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  /** Between a worker's Stop and the next launch the task may look idle but its target is still in use. */
  private hasPendingAssignment(task: TaskRecord): boolean {
    return hasOpenExecution(task) || task.subgoals.some((step) => step.status === 'verifying') ||
      this.verifier.hasLiveClaim(task.id) || !!this.db.db.prepare(
        "SELECT 1 FROM task_baton_queue WHERE task_id=? AND state IN ('pending','claimed')",
      ).get(task.id)
  }

  private applyTaskPatch(
    task: TaskRecord, patch: UpdateTaskPatch, source: MutationSource, workspaces: WorkspaceRecord[], tags?: TaskTag[] | null,
  ): void {
    const taskId = task.id
    const now = this.now()
    if (patch.dueAt != null || patch.reminderAt != null || patch.timeSlot) requireInQueue(task)

    // Human-exclusive notes are never locked for humans, and strictly protected from AI/MCP overwrites.
    if (patch.userNotes !== undefined && (source === 'mcp' || source === 'hook')) {
      throw new DomainError(
        'user-notes-human-only',
        'Human notes (userNotes) are exclusively controlled by the human user and cannot be overwritten by AI/MCP calls; use board_comment_add instead.',
      )
    }

    const nextTitle = patch.title !== undefined ? patch.title.trim() : task.title
    if (!nextTitle) throw new DomainError('title-required', 'Task title must not be blank.')

    const nextDescription = patch.description !== undefined ? patch.description.trim() : task.description
    const nextUserNotes = patch.userNotes !== undefined ? patch.userNotes.trim() : (task.userNotes ?? '')
    const nextPrompt = patch.prompt !== undefined ? patch.prompt.trim() : task.prompt
    const nextPriority = patch.priority !== undefined ? (isTaskPriority(patch.priority) ? patch.priority : task.priority) : task.priority

    let wsId = task.workspaceId
    let wsPath = task.workspacePath
    let wsLabel = task.workspaceLabel
    if (patch.workspaceId !== undefined || patch.workspacePath !== undefined || patch.workspaceLabel !== undefined) {
      if (patch.workspaceId === null && patch.workspacePath === null) {
        wsId = undefined
        wsPath = undefined
        wsLabel = undefined
      } else {
        // Changing just one half of a binding must not inherit an unrelated project or folder.
        const newFolder = patch.workspacePath != null &&
          pathComparisonKey(patch.workspacePath) !== pathComparisonKey(task.workspacePath ?? '')
        const newProject = patch.workspaceId != null && patch.workspaceId !== task.workspaceId
        const resolved = this.resolveWorkspaceBinding(
          {
            workspaceId: patch.workspaceId === null ? undefined : (patch.workspaceId ?? (newFolder ? undefined : task.workspaceId)),
            workspacePath: patch.workspacePath === null ? undefined : (patch.workspacePath ?? (newProject ? undefined : task.workspacePath)),
            workspaceLabel: patch.workspaceLabel === null ? undefined : patch.workspaceLabel,
          },
          workspaces,
        )
        wsId = resolved.workspaceId
        wsPath = resolved.workspacePath
        wsLabel = resolved.workspaceLabel
      }
    }

    const nextBlockedReason = patch.blockedReason === null ? undefined : (patch.blockedReason ?? task.blockedReason)
    const nextAction = patch.nextAction === null ? undefined : (patch.nextAction !== undefined ? patch.nextAction.trim() || undefined : task.nextAction)
    const nextDueAt = patch.dueAt === null ? undefined : (patch.dueAt ?? task.dueAt)
    const nextReminderAt = patch.reminderAt === undefined ? (task.reminderFromSchedule ? undefined : task.reminderAt) : patch.reminderAt
    const resetRemindedAt = patch.reminderAt !== undefined ? undefined : task.remindedAt
    const nextWriteGate = patch.writeGate ?? task.writeGate

    const nextMode = patch.mode === null ? undefined : (patch.mode !== undefined ? patch.mode.trim() || undefined : task.mode)
    const nextModel = patch.model === null ? undefined : (patch.model !== undefined ? patch.model.trim() || undefined : task.model)
    const nextEffort = patch.reasoningEffort === null ? undefined : (patch.reasoningEffort !== undefined ? patch.reasoningEffort.trim() || undefined : task.reasoningEffort)
    const nextReuse = patch.reuseSession ?? task.reuseSession
    const nextUseWorktree = patch.useWorktree ?? Boolean(task.useWorktree)
    const runner = runnerSettings(patch, task)
    let nextPermission = task.permission
    let permissionChanged = false
    if (patch.permission === null) {
      permissionChanged = task.permission !== undefined
      nextPermission = undefined
    } else if (patch.permission !== undefined) {
      if (!isTaskPermission(patch.permission)) {
        throw new DomainError('invalid-permission', `Unsupported permission '${String(patch.permission)}'.`)
      }
      permissionChanged = patch.permission !== task.permission
      nextPermission = patch.permission
    }

    let nextHandover = task.handover
    let handoverChanged = false
    if (patch.handover === null) {
      handoverChanged = task.handover !== undefined
      nextHandover = undefined
    } else if (patch.handover !== undefined) {
      const sanitized = sanitizeHandover(patch.handover)
      if (!sanitized) throw new DomainError('invalid-handover', 'Handover bundle failed validation.')
      nextHandover = handoverOf(sanitized, now)
      handoverChanged = true
    }

    const workspaceChanged = task.workspaceId !== wsId || task.workspacePath !== wsPath || nextUseWorktree !== Boolean(task.useWorktree)
    const bindingChanged = workspaceChanged || task.handover?.workspaceId !== nextHandover?.workspaceId
    const nextConfirmedAt = permissionChanged || handoverChanged || bindingChanged ? undefined : task.permissionConfirmedAt
    const effectiveChanged = (task.handover?.permission ?? task.permission) !== (nextHandover?.permission ?? nextPermission)
    const confirmationLost = nextConfirmedAt === undefined && task.permissionConfirmedAt !== undefined &&
      requiresPermissionConfirmation({ handover: nextHandover, permission: nextPermission }, this.sessionDefaultPermission)
    const runnerChanged = runner.runnerMode !== task.runnerMode || runner.defaultGateMode !== task.defaultGateMode ||
      runner.maxSubgoalAttempts !== task.maxSubgoalAttempts
    const executionChanged = bindingChanged || runnerChanged || effectiveChanged || confirmationLost
    const kindChanged = patch.taskKind !== undefined && patch.taskKind !== task.taskKind
    if (executionChanged || kindChanged) requireWholePlan(task)
    if (task.research && kindChanged) {
      throw new DomainError('research-kind', 'Keep the main task human-owned and its branches in relay mode.')
    }
    if ((executionChanged || kindChanged) && task.executions.some((e) => e.endedAt === undefined && e.isolation)) {
      throw new DomainError('isolation-running', 'Stop the isolated run before changing its workspace or mode.')
    }
    if (workspaceChanged && task.worktreePath) {
      throw new DomainError('worktree-bound', 'Clean up the existing worktree before changing the execution workspace.')
    }
    const hasPendingWork = (executionChanged || kindChanged) && this.hasPendingAssignment(task)
    if (kindChanged && hasPendingWork) {
      throw new DomainError('execution-open', 'Finish the current work before changing its owner.')
    }

    let nextFreeze = task.freeze
    if (patch.freeze === null) {
      nextFreeze = undefined
    } else if (patch.freeze !== undefined) {
      nextFreeze = parseFreezeInput(patch.freeze, source, now)
    }

    const nextTags = tags === null ? [] : tags ?? task.tags
    // Preserve ordinary collaboration. Only the tag prefixes are instructions.
    const prefixes = (items: TaskTag[]) => JSON.stringify(items.map(t => t.promptPrefix).filter(Boolean))
    const revisedByAgent = source === 'mcp' && (task.taskKind !== 'human' || kindChanged) && (
      executionChanged || kindChanged || nextTitle !== task.title || nextDescription !== task.description ||
      nextPrompt !== task.prompt || nextAction !== task.nextAction || nextWriteGate !== task.writeGate ||
      nextMode !== task.mode || nextHandover?.mode !== task.handover?.mode || nextModel !== task.model ||
      nextEffort !== task.reasoningEffort || nextReuse !== task.reuseSession ||
      (tags !== undefined && prefixes(nextTags) !== prefixes(task.tags))
    )
    const nextTaskKind: TaskKind =
      patch.taskKind !== undefined && isTaskKind(patch.taskKind) ? patch.taskKind : (task.taskKind ?? 'agent')
    const nextHumanSubKind: HumanSubKind | undefined =
      patch.humanSubKind === null
        ? undefined
        : patch.humanSubKind !== undefined && isHumanSubKind(patch.humanSubKind)
          ? patch.humanSubKind
          : nextTaskKind === 'human'
            ? (task.humanSubKind ?? 'schedule')
            : undefined
    const nextTimeSlot =
      patch.timeSlot === null
        ? undefined
        : patch.timeSlot !== undefined
          ? patch.timeSlot.trim() || undefined
          : task.timeSlot
    const nextTrackName =
      patch.trackName === null
        ? undefined
        : patch.trackName !== undefined
          ? patch.trackName.trim() || undefined
          : task.trackName

    this.db.db
      .prepare(
        `UPDATE tasks SET
          title = ?, description = ?, user_notes = ?, prompt = ?, priority = ?,
          workspace_id = ?, workspace_path = ?, workspace_label = ?,
          blocked_reason = ?, next_action = ?, due_at = ?, reminder_at = ?, reminded_at = ?,
          write_gate = ?, mode = ?, model = ?, reasoning_effort = ?,
          permission = ?, permission_confirmed_at = ?, reuse_session = ?, use_worktree = ?,
          freeze_json = ?, handover_json = ?, tags_json = ?,
          task_kind = ?, human_sub_kind = ?, time_slot = ?, track_name = ?,
          updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextTitle,
        nextDescription,
        nextUserNotes,
        nextPrompt,
        nextPriority,
        wsId ?? null,
        wsPath ?? null,
        wsLabel ?? null,
        nextBlockedReason ?? null,
        nextAction ?? null,
        nextDueAt ?? null,
        nextReminderAt ?? null,
        resetRemindedAt ?? null,
        nextWriteGate,
        nextMode ?? null,
        nextModel ?? null,
        nextEffort ?? null,
        nextPermission ?? null,
        nextConfirmedAt ?? null,
        nextReuse ? 1 : 0,
        nextUseWorktree ? 1 : 0,
        nextFreeze ? JSON.stringify(nextFreeze) : null,
        nextHandover ? JSON.stringify(nextHandover) : null,
        JSON.stringify(nextTags),
        nextTaskKind,
        nextHumanSubKind ?? null,
        nextTimeSlot ?? null,
        nextTrackName ?? null,
        now,
        taskId,
      )

    if (runnerChanged) this.db.db.prepare(
      'UPDATE tasks SET runner_mode=?, default_gate_mode=?, max_subgoal_attempts=? WHERE id=?',
    ).run(runner.runnerMode, runner.defaultGateMode, runner.maxSubgoalAttempts, taskId)
    const invalidatedSettings = executionChanged && (hasPendingWork || task.research ||
      task.subgoals.some(sg => sg.verifyCmd) || ((bindingChanged || runnerChanged) && !humanSource(source)))
    if (task.approvedAt !== undefined && (revisedByAgent || invalidatedSettings)) {
      revokeGates(this.db, taskId, now, task.phase !== 'closed')
    }
    this.appendEvent(taskId, 'task_updated', source, { fields: Object.keys(patch) }, { createdAt: now })
    if (patch.reminderAt !== undefined) reconcileDueReminder(this.db, taskId)
    this.notifyRevision()
  }

  /** HTTP and app-only card actions pass the settings the human actually saw. */
  confirmPermission(taskId: string, displayed?: string | null, plan?: string | null): TaskRecord {
    this.flushHookEffects()
    const now = this.now()
    const confirmed = this.db.inTransaction(() => {
      const task = this.db.getTask(taskId)
      if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
      if (task.archivedAt !== undefined || task.phase === 'closed') {
        throw new DomainError('task-closed', 'Reopen this task before granting permission.')
      }
      if (displayed !== undefined) checkDisplayedApproval(task, displayed)
      if (plan !== undefined) checkDisplayedPlan(task, plan)
      this.recordPermission(task, now)
      this.notifyRevision()
      return this.db.getTask(taskId)!
    })
    this.syncTaskSpaceProjection(taskId)
    return this.withLiveConversations(confirmed)
  }

  private recordPermission(task: TaskRecord, now: number): void {
    const taskId = task.id
    const nextSubPhase =
      task.phase === 'needs_you' && task.subPhase === 'permission_pending' ? 'ready' : task.subPhase
    const nextPhase =
      task.phase === 'needs_you' && task.subPhase === 'permission_pending' ? 'todo' : task.phase
    const reconciled = reconcilePhaseStatus(nextPhase, nextSubPhase)
    this.db.db
      .prepare(
        `UPDATE tasks SET permission_confirmed_at = ?, phase = ?, sub_phase = ?, status = ?, blocked_reason = CASE WHEN sub_phase = 'permission_pending' THEN NULL ELSE blocked_reason END, updated_at = ? WHERE id = ?`,
      )
      .run(now, reconciled.phase, reconciled.subPhase, reconciled.status, now, taskId)
    this.appendEvent(taskId, 'permission_confirmed', 'ui', { permission: task.handover?.permission ?? task.permission }, { createdAt: now })
  }

  private clearSnoozeForTask(taskId: string, now: number): void {
    this.db.db
      .prepare('UPDATE task_user_marks SET snoozed_until = NULL, updated_at = ? WHERE task_id = ? AND snoozed_until IS NOT NULL')
      .run(now, taskId)
  }

  private syncExecutionSummaryToConversation(
    taskId: string,
    conversationId: string | undefined,
    subgoalId: string | undefined,
    summary: string | undefined,
    includeInHandoff = false,
  ): void {
    const clean = summary?.trim()
    if (!conversationId || !clean) return
    this.db.updateConversationLinkMeta(taskId, conversationId, subgoalId ?? '', {
      summary: clean,
      ...(includeInHandoff ? { includeInHandoff: true } : {}),
    })
  }

  transitionPhase(
    taskId: string,
    targetPhase: TaskPhase,
    options: {
      subPhase?: TaskSubPhase
      blockedReason?: string | null
      nextAction?: string | null
      summary?: string
      force?: boolean
      approvalDigest?: string | null
      planReceipt?: string | null
      /** Only the app-only approval button combines a grant and a plan decision. */
      confirmAccess?: boolean
      source?: MutationSource
      sortOrder?: number
    } = {},
    assignment?: TaskAssignment,
  ): TaskRecord {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    if (task.archivedAt !== undefined) throw new DomainError('task-archived', 'Restore archived task before changing phase.')
    requireInQueue(task)

    const source = options.source ?? 'ui'
    const now = this.now()
    const reconciled = reconcilePhaseStatus(targetPhase, options.subPhase)
    if (task.subPhase === 'idea' && reconciled.subPhase === 'ready') {
      throw new DomainError('plan-required', 'Review a draft before approving this idea.')
    }

    if (
      !humanSource(source) && source !== 'scheduler' &&
      task.approvedAt === undefined &&
      !(reconciled.phase === 'todo' && reconciled.subPhase === task.subPhase)
    ) {
      throw new DomainError(
        'draft-approval-required',
        'Draft approval is a human gate. Ask the user to approve the draft inside the inline MCP card or Agy Board UI instead of transitioning an AI draft over MCP.',
      )
    }

    if (!humanSource(source) && options.force) {
      throw new DomainError('human-override-required', 'Only a human may bypass incomplete steps.')
    }
    if (reconciled.phase === 'closed' && reconciled.subPhase !== 'cancelled') {
      checkResearchGroup(task, Boolean(options.force))
      const gate = canCloseTaskWithSubgoals(task.subgoals, Boolean(options.force))
      if (!gate.allowed) {
        throw new DomainError('required-subgoals-open', gate.reason)
      }
    }

    const isSettlingToNeedsYou =
      reconciled.phase === 'needs_you' &&
      (reconciled.subPhase === 'needs_input' ||
        (reconciled.subPhase === 'review' &&
          (task.subgoals.length === 0 || task.subgoalRollup.requiredRemaining === 0 || Boolean(options.force))))

    if (
      hasOpenExecution(task) &&
      source !== 'hook' &&
      !options.force &&
      reconciled.phase !== 'active' &&
      !isSettlingToNeedsYou
    ) {
      throw new DomainError('execution-open', 'Cannot move task away from active while an execution is still running (settle or force first).')
    }

    const blockedReason =
      options.blockedReason !== undefined
        ? options.blockedReason
        : reconciled.phase === 'needs_you' && reconciled.subPhase === 'review'
          ? null
          : reconciled.phase === 'needs_you' || reconciled.phase === 'on_hold'
            ? task.blockedReason ?? null
            : null

    const completedAt = reconciled.phase === 'closed' ? (task.completedAt ?? now) : null
    const rawCleanSummary = sanitizeExecutionSummary(options.summary, 240)
    const cleanSummary = rawCleanSummary && !isSystemReviewBoilerplate(rawCleanSummary) ? rawCleanSummary : undefined

    const changed = this.db.inTransaction(() => {
      assertAssignment(this.db, taskId, assignment)
      if (isSettlingToNeedsYou) {
        const open = this.db.db.prepare('SELECT id FROM task_executions WHERE task_id=? AND ended_at IS NULL LIMIT 2').all(taskId)
        if (open.length > 1) throw new DomainError('execution-ambiguous', 'Settle a specific running step before changing phase.')
        const previous = task.executions.filter((e) => e.endedAt === undefined)
        if (open.length !== previous.length || open[0]?.id !== previous[0]?.id) {
          throw new DomainError('execution-changed', 'The active worker changed before settlement.')
        }
      }
      const live = this.db.getTask(taskId)
      if (!live || live.archivedAt !== undefined || live.planReceipt !== task.planReceipt) {
        throw new DomainError('approval-changed', 'The task changed. Review the current plan before changing its phase.')
      }
      if (options.planReceipt !== undefined) checkDisplayedPlan(live, options.planReceipt)
      if (source === 'mcp' && options.nextAction != null && live.approvedAt !== undefined &&
          live.taskKind !== 'human' && !hasOpenExecution(live) && live.nextAction !== options.nextAction) {
        throw new DomainError('draft-approval-required', 'Change the next action using board_update and request a fresh review.')
      }
      if (reconciled.subPhase === 'ready' && humanSource(source)) {
        if (live.approvedAt === undefined && options.nextAction !== undefined &&
            (options.nextAction ?? undefined) !== live.nextAction) {
          throw new DomainError('approval-changed', 'The task changed while approving. Review the current draft.')
        }
        if (options.confirmAccess && requiresPermissionConfirmation(live, this.sessionDefaultPermission)) {
          checkDisplayedApproval(live, options.approvalDigest ?? null)
          this.recordPermission(live, now)
        }
      }
      if (options.force && (reconciled.phase === 'on_hold' || reconciled.phase === 'closed' ||
          reconciled.phase === 'todo' || isSettlingToNeedsYou)) {
        cancelUnconfirmedLaunches(this.db, this.db.getTask(taskId)!, now)
      } else if (isSettlingToNeedsYou || (reconciled.phase === 'closed' && reconciled.subPhase !== 'cancelled')) {
        requireConfirmedLaunch(this.db.getTask(taskId)!)
      }
      if (reconciled.phase === 'on_hold' || reconciled.phase === 'closed' ||
          (task.subPhase === 'verifying' && reconciled.subPhase !== 'verifying')) {
        this.suspendPendingWork(taskId, now, source, reconciled.phase)
      }
      if ((reconciled.phase === 'on_hold' || (reconciled.phase === 'todo' && reconciled.subPhase === 'ready')) && options.force) {
        // End board ownership now. A later ordinary Stop is not a successful execution.
        this.db.db.prepare("UPDATE task_executions SET ended_at=?, result='cancelled' WHERE task_id=? AND ended_at IS NULL")
          .run(now, taskId)
      }
      this.db.db
        .prepare(
          `UPDATE tasks SET
            phase = ?, sub_phase = ?, status = ?,
            blocked_reason = ?,
            next_action = COALESCE(?, next_action),
            sort_order = COALESCE(?, sort_order),
            completed_at = ?,
            updated_at = ?
           WHERE id = ?`,
        )
        .run(
          reconciled.phase,
          reconciled.subPhase,
          reconciled.status,
          blockedReason,
          options.nextAction === undefined ? null : options.nextAction,
          options.sortOrder ?? null,
          completedAt,
          now,
          taskId,
        )

      if (reconciled.phase === 'needs_you') {
        this.clearSnoozeForTask(taskId, now)
      }

      if (reconciled.phase === 'todo') {
        if (reconciled.subPhase === 'ready' && humanSource(source)) {
          approveGates(this.db, taskId, now, options.approvalDigest)
        } else if (reconciled.subPhase !== 'ready') revokeGates(this.db, taskId, now)
      }

      if (isSettlingToNeedsYou && hasOpenExecution(task)) {
        const openExecs = task.executions.filter((e) => e.endedAt === undefined)
        this.db.db
          .prepare(
            `UPDATE task_executions
             SET ended_at = ?, result = COALESCE(result, 'succeeded'),
                 summary = CASE WHEN ? IS NOT NULL THEN ? ELSE summary END
             WHERE task_id = ? AND ended_at IS NULL`,
          )
          .run(now, cleanSummary ?? null, cleanSummary ?? null, taskId)
        if (cleanSummary) {
          for (const ex of openExecs) {
            this.syncExecutionSummaryToConversation(taskId, ex.conversationId, ex.subgoalId, cleanSummary, true)
          }
        }
      }

      // Closing a recurring task is the explicit "finish and stop repeating"
      // path; acceptance rounds use completeScheduleCycle instead.
      if (reconciled.phase === 'closed') {
        const settleResult: ExecutionOutcome = reconciled.subPhase === 'cancelled' ? 'cancelled' : 'succeeded'
        this.db.db
          .prepare(
            `UPDATE task_executions
             SET ended_at = ?, result = COALESCE(result, ?), summary = COALESCE(?, summary, ?)
             WHERE task_id = ? AND ended_at IS NULL`,
          )
          .run(now, settleResult, cleanSummary ?? null, `Task closed (${reconciled.subPhase})`, taskId)
        this.stopScheduleOnClose(taskId, task.schedule, now)
      }

      this.appendEvent(
        taskId,
        'phase_changed',
        source,
        {
          from: task.phase,
          to: reconciled.phase,
          subPhase: reconciled.subPhase,
          reason: blockedReason,
          ...(cleanSummary ? { summary: cleanSummary } : {}),
        },
        { createdAt: now },
      )
      if (reconciled.subPhase === 'ready' && humanSource(source)) this.syncAppointment(taskId, now, source, task)
      this.notifyRevision()
      // Compound actions must keep the exact result of this write, even if another client edits immediately.
      return this.db.getTask(taskId)!
    })

    this.syncTaskSpaceProjection(taskId)
    const updated = this.withLiveConversations(changed)
    if (reconciled.phase === 'closed') {
      this.scheduleArchiveConversationsForTasks([updated])
    }
    return updated
  }

  private readCardOrders(): CardOrders {
    const orders: CardOrders = {}
    const rows = this.db.db.prepare("SELECT key, value FROM board_meta WHERE key GLOB 'card-order:*'").all()
    for (const row of rows) {
      const lane = String(row.key).slice('card-order:'.length)
      if (lane !== 'focus' && !isTaskPhase(lane)) continue
      try {
        const ids: unknown = JSON.parse(String(row.value))
        if (Array.isArray(ids)) orders[lane] = [...new Set(ids.filter((id): id is string => typeof id === 'string'))]
      } catch { /* A broken layout preference must not hide tasks. */ }
    }
    return orders
  }

  reorderPhaseTasks(phase: TaskPhase, orderedTaskIds: string[], layout?: CardOrderOptions): void {
    if (layout) {
      if (!isTaskPhase(phase) || (layout.view === 'focus' && phase !== 'todo')) {
        throw new DomainError('invalid-phase', 'Invalid card order group.')
      }
      const lane = layout.view === 'focus' ? 'focus' : phase
      this.db.inTransaction(() => {
        const rows = this.db.db.prepare('SELECT id FROM tasks WHERE phase = ? AND archived_at IS NULL').all(phase)
        const valid = new Set(rows.map(row => String(row.id)))
        if (orderedTaskIds.some(id => !valid.has(id))) {
          throw new DomainError('order-changed', 'A card has moved. Refresh before reordering.')
        }
        const previous = (this.readCardOrders()[lane] ?? []).filter(id => valid.has(id))
        const next = mergeCardOrder(previous, orderedTaskIds, layout.reset)
        const key = 'card-order:' + lane
        if (next.length === 0) this.db.db.prepare('DELETE FROM board_meta WHERE key = ?').run(key)
        else this.db.db.prepare('INSERT OR REPLACE INTO board_meta (key, value) VALUES (?, ?)').run(key, JSON.stringify(next))
        this.notifyRevision()
      })
      return
    }
    // Legacy clients explicitly reorder the task records themselves.
    const now = this.now()
    this.db.inTransaction(() => {
      const stmt = this.db.db.prepare('UPDATE tasks SET sort_order = ?, updated_at = ? WHERE id = ? AND phase = ?')
      orderedTaskIds.forEach((id, index) => {
        stmt.run(index, now, id, phase)
      })
      this.notifyRevision()
    })
  }

  /** Retire work inside the same write transaction, before changing the task phase.
   * A rapid resume must not revive a previously queued job or a delayed verification. */
  private suspendPendingWork(taskId: string, now: number, source: MutationSource, target: TaskPhase | 'archive'): void {
    if (target === 'archive' && this.db.db.prepare('SELECT 1 FROM task_executions WHERE task_id=? AND ended_at IS NULL').get(taskId)) {
      throw new DomainError('execution-open', 'Cannot archive task with an active running execution.')
    }
    cancelBatons(this.db, taskId, now)
    cancelPlanner(this.db, taskId)
    cancelPreparation(this.db, taskId)
    cancelReviewLaunch(this.db, taskId)
    this.db.db.prepare('UPDATE task_subgoals SET gate_lease=NULL, gate_started_at=NULL WHERE task_id=? AND gate_lease IS NOT NULL')
      .run(taskId)
    const checking = this.db.db.prepare(`SELECT id, json_extract(last_gate_receipt_json,'$.reviewState') AS state,
        json_extract(last_gate_receipt_json,'$.reviewConversationId') AS reviewer
      FROM task_subgoals WHERE task_id=? AND status='verifying'`).all(taskId)
    for (const step of checking) {
      if (step.state === 'awaiting_stop') {
        this.holdUnconfirmedReview(taskId, String(step.id), String(step.reviewer), now, source)
      } else if (step.state === 'pending') {
        // No verdict was submitted. Release this attempt without erasing earlier issues.
        this.db.db.prepare(`UPDATE task_subgoals SET status='open', attempt_count=MAX(0,attempt_count-1),
          last_gate_receipt_json=NULL, input_fingerprints_json=NULL WHERE task_id=? AND id=?`).run(taskId, step.id)
        this.appendEvent(taskId, 'review_interrupted', source, target === 'archive' ? { archived: true } : { target },
          { subgoalId: String(step.id), createdAt: now })
      }
    }
    if (target === 'archive') {
      this.db.db.prepare(`UPDATE tasks SET phase='needs_you', sub_phase='needs_input', status='in_progress',
        blocked_reason=NULL, updated_at=? WHERE id=? AND phase='active' AND sub_phase='verifying'`).run(now, taskId)
    }
  }

  /** Require a live card. Mutations recheck the displayed plan under their own write lock. */
  private taskForCardAction(taskId: string, planReceipt?: string | null): TaskRecord {
    const current = this.db.getTask(taskId)
    if (!current) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    if (planReceipt !== undefined) checkDisplayedPlan(current, planReceipt)
    return current
  }

  archiveTask(taskId: string, source: MutationSource = 'ui', planReceipt?: string | null): TaskRecord {
    this.flushHookEffects()
    const now = this.now()
    const archived = this.db.inTransaction(() => {
      this.taskForCardAction(taskId, planReceipt)
      this.suspendPendingWork(taskId, now, source, 'archive')
      this.db.db.prepare('UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ?').run(now, now, taskId)
      this.appendEvent(taskId, 'task_archived', source, {}, { createdAt: now })
      this.notifyRevision()
      return this.db.getTask(taskId)!
    })
    this.syncTaskSpaceProjection(taskId)
    const updated = this.withLiveConversations(archived)
    this.scheduleArchiveConversationsForTasks([updated])
    return updated
  }

  restoreTask(taskId: string, source: MutationSource = 'ui', planReceipt?: string | null): TaskRecord {
    this.flushHookEffects()
    const now = this.now()
    const restored = this.db.inTransaction(() => {
      this.taskForCardAction(taskId, planReceipt)
      this.db.db.prepare('UPDATE tasks SET archived_at = NULL, updated_at = ? WHERE id = ?').run(now, taskId)
      this.appendEvent(taskId, 'task_restored', source, {}, { createdAt: now })
      this.notifyRevision()
      return this.db.getTask(taskId)!
    })
    this.syncTaskSpaceProjection(taskId)
    return this.withLiveConversations(restored)
  }

  deleteTask(taskId: string, planReceipt?: string | null): void {
    this.flushHookEffects()
    const parent = this.db.inTransaction(() => {
      const current = this.taskForCardAction(taskId, planReceipt)
      if (hasOpenExecution(current)) throw new DomainError('execution-open', 'Cannot delete task while an execution is running.')
      retireTaskInspections(this.db, taskId)
      this.db.db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId)
      this.notifyRevision()
      return current.research && current.parentTaskId
    })
    this.syncTaskSpaceProjection(taskId)
    if (parent) this.syncTaskSpaceProjection(parent)
  }

  setUserMarks(
    taskId: string,
    marks: { ack?: boolean; ignore?: boolean; pin?: boolean; snoozeUntil?: number | null },
    source: MutationSource = 'ui',
  ): TaskRecord {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    const now = this.now()
    if (marks.pin || marks.snoozeUntil != null || marks.ignore) requireInQueue(task)
    const ackedAt = marks.ack === undefined ? (task.userMarks?.ackedAt ?? null) : (marks.ack ? now : null)
    const ignoredAt = marks.ignore === undefined ? (task.userMarks?.ignoredAt ?? null) : (marks.ignore ? now : null)
    const pinnedAt = marks.pin === undefined ? (task.userMarks?.pinnedAt ?? null) : (marks.pin ? now : null)
    let snoozedUntil: number | null
    if (marks.snoozeUntil === undefined) {
      snoozedUntil = task.userMarks?.snoozedUntil ?? null
    } else if (marks.snoozeUntil === null) {
      snoozedUntil = null
    } else if (typeof marks.snoozeUntil === 'number' && Number.isFinite(marks.snoozeUntil)) {
      snoozedUntil = Math.trunc(marks.snoozeUntil)
    } else {
      throw new DomainError('invalid-snooze', 'snoozeUntil must be a finite epoch millisecond timestamp or null.')
    }
    this.db.inTransaction(() => {
      this.db.db
        .prepare(
          `INSERT INTO task_user_marks (task_id, ignored_at, acked_at, pinned_at, snoozed_until, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(task_id) DO UPDATE SET
             ignored_at = excluded.ignored_at,
             acked_at = excluded.acked_at,
             pinned_at = excluded.pinned_at,
             snoozed_until = excluded.snoozed_until,
             updated_at = excluded.updated_at`,
        )
        .run(taskId, ignoredAt, ackedAt, pinnedAt, snoozedUntil, now)
      this.appendEvent(
        taskId,
        'task_marks_updated',
        source,
        {
          ...(marks.ack !== undefined ? { ack: marks.ack } : {}),
          ...(marks.ignore !== undefined ? { ignore: marks.ignore } : {}),
          ...(marks.pin !== undefined ? { pin: marks.pin } : {}),
          ...(marks.snoozeUntil !== undefined ? { snoozeUntil: snoozedUntil } : {}),
        },
        { createdAt: now },
      )
      this.notifyRevision()
    })
    return this.getTask(taskId)!
  }

  batchTasks(input: BatchTasksInput, source: MutationSource = 'ui'): BatchTasksResult {
    const validActions = new Set<BatchTaskAction>([
      'pin',
      'unpin',
      'move_later',
      'return_to_queue',
      'set_sub_phase',
      'set_priority',
      'set_workspace',
      'archive',
      'unarchive',
      'close',
      'delete',
    ])
    if (!validActions.has(input.action)) {
      throw new DomainError('invalid-batch-action', `Unsupported batch action '${String(input.action)}'.`)
    }
    const uniqueIds = [...new Set((input.taskIds ?? []).map((id) => String(id).trim()).filter(Boolean))]
    if (uniqueIds.length === 0) {
      return { action: input.action, affectedIds: [], skippedIds: [], tasks: [] }
    }

    if (input.action === 'set_sub_phase' && input.subPhase !== 'ready' && input.subPhase !== 'backlog') {
      throw new DomainError('invalid-sub-phase', "Batch set_sub_phase requires subPhase 'ready' or 'backlog'.")
    }
    if (input.action === 'set_priority' && !isTaskPriority(input.priority)) {
      throw new DomainError('invalid-priority', `Unsupported priority '${String(input.priority)}'.`)
    }

    let resolvedWs: { workspaceId?: string; workspacePath?: string; workspaceLabel?: string } | undefined
    if (input.action === 'set_workspace') {
      if (input.workspaceId === null && input.workspacePath === null) {
        resolvedWs = {}
      } else {
        const workspaces = this.listWorkspaces()
        resolvedWs = this.resolveWorkspaceBinding(
          {
            workspaceId: input.workspaceId ?? undefined,
            workspacePath: input.workspacePath ?? undefined,
          },
          workspaces,
        )
      }
    }

    const now = this.now()
    const affectedIds: string[] = []
    const skippedIds: string[] = []
    const removedFrom = new Set<string>()

    this.db.inTransaction(() => {
      // Ready can skip individual cards. Other plan changes must validate the whole
      // selection before the first write, including the original deletion confirmation.
      const guarded = input.planReceipts !== undefined &&
        !(input.action === 'set_sub_phase' && input.subPhase === 'ready') &&
        input.action !== 'pin' && input.action !== 'unpin' && input.action !== 'set_priority'
      const loaded = uniqueIds.map(id => this.taskForCardAction(id, guarded ? input.planReceipts?.[id] ?? null : undefined))

      if (input.action === 'move_later' || input.action === 'return_to_queue') {
        if (!humanSource(source)) throw new DomainError('human-override-required', 'Only a person can decide to set a task aside.')
        for (const task of loaded) {
          if (input.action === 'move_later'
            ? !canMoveToLater(task, now) || this.hasPendingAssignment(task)
            : task.archivedAt !== undefined || task.userMarks?.laterAt === undefined) {
            throw new DomainError('later-unavailable', 'Check the selected tasks. Only idle, undated todos can move to Later.')
          }
        }
      }
      if (input.action === 'pin' || input.action === 'set_sub_phase' || input.action === 'close') {
        for (const task of loaded) requireInQueue(task)
      }

      // Guard destructive / phase-changing actions atomically before mutating any row
      if (input.action === 'archive' || input.action === 'delete' || input.action === 'close') {
        for (const task of loaded) {
          if (hasOpenExecution(task)) {
            throw new DomainError(
              'execution-open',
              `Cannot ${input.action} task '${task.title}' while an execution is still running.`,
            )
          }
          if (input.action === 'close') {
            checkResearchGroup(task, Boolean(input.force))
            const gate = canCloseTaskWithSubgoals(task.subgoals, Boolean(input.force))
            if (!gate.allowed) {
              throw new DomainError('required-subgoals-open', gate.reason)
            }
          }
        }
      }

      for (const task of loaded) {
        switch (input.action) {
          case 'move_later':
          case 'return_to_queue': {
            const later = input.action === 'move_later'
            this.db.db.prepare(
              `INSERT INTO task_user_marks (task_id, later_at, updated_at) VALUES (?, ?, ?)
               ON CONFLICT(task_id) DO UPDATE SET later_at = excluded.later_at, pinned_at = NULL, updated_at = excluded.updated_at`,
            ).run(task.id, later ? now : null, now)
            this.appendEvent(task.id, 'task_marks_updated', source, { later, pin: false }, { createdAt: now })
            affectedIds.push(task.id)
            break
          }
          case 'pin': {
            this.db.db
              .prepare(
                `INSERT INTO task_user_marks (task_id, pinned_at, updated_at)
                 VALUES (?, ?, ?)
                 ON CONFLICT(task_id) DO UPDATE SET pinned_at = excluded.pinned_at, updated_at = excluded.updated_at`,
              )
              .run(task.id, now, now)
            this.appendEvent(task.id, 'task_marks_updated', source, { pin: true, batch: true }, { createdAt: now })
            affectedIds.push(task.id)
            break
          }
          case 'unpin': {
            this.db.db
              .prepare(
                `INSERT INTO task_user_marks (task_id, pinned_at, updated_at)
                 VALUES (?, NULL, ?)
                 ON CONFLICT(task_id) DO UPDATE SET pinned_at = NULL, updated_at = excluded.updated_at`,
              )
              .run(task.id, now)
            this.appendEvent(task.id, 'task_marks_updated', source, { pin: false, batch: true }, { createdAt: now })
            affectedIds.push(task.id)
            break
          }
          case 'set_sub_phase': {
            if (task.archivedAt !== undefined || task.phase !== 'todo') {
              skippedIds.push(task.id)
              break
            }
            const rec = reconcilePhaseStatus('todo', input.subPhase)
            // Only a matching selection can approve a draft. Commands, elevated
            // permissions and workspace handoffs always require individual review.
            if (!humanSource(source) || task.subPhase === 'idea' ||
                (rec.subPhase === 'ready' && (task.approvedAt !== undefined || task.approvalDigest || !task.planReceipt ||
                  task.planReceipt !== input.planReceipts?.[task.id]))) {
              skippedIds.push(task.id)
              break
            }
            if (rec.subPhase === 'ready') approveGates(this.db, task.id, now)
            else revokeGates(this.db, task.id, now)
            this.db.db
              .prepare('UPDATE tasks SET sub_phase = ?, status = ?, updated_at = ? WHERE id = ?')
              .run(rec.subPhase, rec.status, now, task.id)
            this.appendEvent(task.id, 'phase_changed', source, { from: task.phase, to: 'todo', subPhase: rec.subPhase, batch: true }, { createdAt: now })
            if (rec.subPhase === 'ready') this.syncAppointment(task.id, now, source, task)
            affectedIds.push(task.id)
            break
          }
          case 'set_priority': {
            this.db.db
              .prepare('UPDATE tasks SET priority = ?, updated_at = ? WHERE id = ?')
              .run(input.priority!, now, task.id)
            this.appendEvent(task.id, 'task_updated', source, { fields: ['priority'], priority: input.priority, batch: true }, { createdAt: now })
            affectedIds.push(task.id)
            break
          }
          case 'set_workspace': {
            if (task.runScope || task.research || task.worktreePath || task.handover?.workspaceId ||
                task.subgoals.some((sg) => sg.verifyCmd) || this.hasPendingAssignment(task)) {
              skippedIds.push(task.id)
              break
            }
            this.db.db
              .prepare(`UPDATE tasks SET workspace_id=?, workspace_path=?, workspace_label=?,
                permission_confirmed_at=?, updated_at=? WHERE id=?`)
              .run(resolvedWs?.workspaceId ?? null, resolvedWs?.workspacePath ?? null, resolvedWs?.workspaceLabel ?? null,
                resolvedWs?.workspaceId === task.workspaceId && resolvedWs?.workspacePath === task.workspacePath
                  ? task.permissionConfirmedAt ?? null : null, now, task.id)
            this.appendEvent(task.id, 'task_updated', source, { fields: ['workspaceId', 'workspacePath'], batch: true }, { createdAt: now })
            affectedIds.push(task.id)
            break
          }
          case 'archive': {
            if (task.archivedAt !== undefined) {
              skippedIds.push(task.id)
              break
            }
            this.suspendPendingWork(task.id, now, source, 'archive')
            this.db.db.prepare('UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ?').run(now, now, task.id)
            this.appendEvent(task.id, 'task_archived', source, { batch: true }, { createdAt: now })
            affectedIds.push(task.id)
            break
          }
          case 'unarchive': {
            if (task.archivedAt === undefined) {
              skippedIds.push(task.id)
              break
            }
            this.db.db.prepare('UPDATE tasks SET archived_at = NULL, updated_at = ? WHERE id = ?').run(now, task.id)
            this.appendEvent(task.id, 'task_restored', source, { batch: true }, { createdAt: now })
            affectedIds.push(task.id)
            break
          }
          case 'close': {
            if (task.archivedAt !== undefined || task.phase === 'closed') {
              skippedIds.push(task.id)
              break
            }
            this.suspendPendingWork(task.id, now, source, 'closed')
            const rec = reconcilePhaseStatus('closed', 'done')
            const completedAt = task.completedAt ?? now
            this.db.db
              .prepare(
                'UPDATE tasks SET phase = ?, sub_phase = ?, status = ?, blocked_reason = NULL, completed_at = ?, updated_at = ? WHERE id = ?',
              )
              .run(rec.phase, rec.subPhase, rec.status, completedAt, now, task.id)
            this.stopScheduleOnClose(task.id, task.schedule, now)
            this.appendEvent(task.id, 'phase_changed', source, { from: task.phase, to: 'closed', subPhase: 'done', batch: true }, { createdAt: now })
            affectedIds.push(task.id)
            break
          }
          case 'delete': {
            if (task.research && task.parentTaskId) removedFrom.add(task.parentTaskId)
            retireTaskInspections(this.db, task.id)
            this.db.db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id)
            affectedIds.push(task.id)
            break
          }
        }
      }

      if (affectedIds.length > 0) {
        this.notifyRevision()
      }
    })

    for (const id of affectedIds) {
      this.syncTaskSpaceProjection(id)
    }
    for (const parent of removedFrom) this.syncTaskSpaceProjection(parent)

    const tasks =
      input.action === 'delete'
        ? []
        : affectedIds.map((id) => this.getTask(id)).filter((t): t is TaskRecord => Boolean(t))

    if ((input.action === 'close' || input.action === 'archive') && tasks.length > 0) {
      this.scheduleArchiveConversationsForTasks(tasks)
    }

    return { action: input.action, affectedIds, skippedIds, tasks }
  }

  // --- Subgoals & Plan Breakdown ---
  /** Re-read inside the plan write transaction, after dependencies and scope are saved.
   * Editing a future baton must not move the current alarm or a pending worker. */
  private syncAppointment(
    taskId: string, now: number, source: MutationSource, before?: TaskRecord, scheduled?: { step: SubgoalRecord; at: number },
  ): void {
    const task = this.db.getTask(taskId)!
    const step = appointmentOwner(task)
    const current = task.schedule
    const linked = current?.reminderStepId
    if (task.approvedAt === undefined && linked) {
      const pending = task.subgoals.find(s => s.id === linked)
      if (!pending || pending.assignee !== 'human' || appointmentChanged(pending, before?.subgoals.find(s => s.id === linked))) {
        this.db.db.prepare('UPDATE tasks SET schedule_json=? WHERE id=?').run(JSON.stringify(current.deferredDispatch) ?? null, taskId)
      }
      return
    }
    const previous = before && appointmentOwner(before)
    // Editing a future appointment between rounds does not start the next dispatch.
    if (step && step.id === previous?.id && task.taskKind !== 'human' && current && current.action !== 'remind' &&
        before?.subPhase === 'ready' && task.subPhase === 'ready' && before.schedule?.action !== 'remind') return
    const oldStep = before?.subgoals.find(s => s.id === step?.id)
    const changed = step && (previous?.id !== step.id || appointmentChanged(step, oldStep))
    const turn = scheduled?.step ?? step
    if (turn && task.taskKind !== 'human' && task.subPhase === 'ready' && !hasOpenExecution(task)) {
      const rec = reconcilePhaseStatus('needs_you', 'human_turn')
      this.db.db.prepare('UPDATE tasks SET phase=?, sub_phase=?, status=?, blocked_reason=NULL WHERE id=?')
        .run(rec.phase, rec.subPhase, rec.status, taskId)
      this.clearSnoozeForTask(taskId, now)
      this.appendEvent(taskId, 'phase_changed', source,
        { from: task.phase, to: rec.phase, subPhase: rec.subPhase }, { subgoalId: turn.id, createdAt: now })
    }

    const mirrored = previous?.timeSlot && task.timeSlot === previous.timeSlot
    if ((step?.timeSlot && (changed || oldStep?.timeSlot !== step.timeSlot)) ||
        (mirrored && previous.timeSlot !== step?.timeSlot)) {
      this.db.db.prepare('UPDATE tasks SET time_slot=? WHERE id=?').run(step?.timeSlot ?? null, taskId)
    }

    let rule: ScheduleRule | undefined
    if (!before && current?.enabled && current.action === 'remind' && step) {
      // Explicit parent dates (possibly weeks away) outrank a generated next occurrence.
      rule = this.linkScheduleToStep(task, { ...current })
    } else if (current && step && linked === step.id && before && before.approvedAt === undefined) {
      if (current.suspendedStepAt === undefined) return
      rule = { ...current, enabled: true, nextRunAt: current.suspendedStepAt, suspendedStepAt: undefined }
    } else if (step?.reminderTime && (changed || (linked && linked !== step.id)) && validStepReminder(step)) {
      // An unrelated edit must not rearm a paused, snoozed or delivered occurrence.
      rule = stepReminderRule(step, now, current, scheduled?.at)
      if (current && linked === step.id && !current.enabled && !current.endedAt &&
          oldStep?.reminderTime === BEFORE_SLOT && step.reminderTime === BEFORE_SLOT) {
        rule = { ...rule, enabled: false, nextRunAt: undefined }
      }
    } else if (current && linked && (!step?.reminderTime || linked !== step.id)) {
      const retired = task.subgoals.find(s => s.id === linked)
      // Only an actual next appointment replaces a personal series. A checklist
      // item without its own alarm must not disarm the next round.
      const keepSeries = task.taskKind === 'human' && isRecurringSchedule(current) &&
        retired?.assignee === 'human' && isStepComplete(retired) && !step?.reminderTime
      const alreadyDone = before?.subgoals.some(s => s.id === linked && isStepComplete(s))
      const paused = !current.enabled && !current.lastTriggeredAt && !current.missedSlotAt && !current.suspendedStepAt
      if (!current.snoozedReminderAt && (keepSeries ? alreadyDone : paused && step?.id === linked)) return
      rule = { ...current, snoozedReminderAt: undefined,
        ...(keepSeries ? {} : { enabled: false, reminderStepId: undefined, suspendedStepAt: undefined, nextRunAt: undefined, missedSlotAt: undefined }) }
    }
    rule = keepPersonalSeries(task, before, step, rule, now)
    if (!rule) return
    if (rule.reminderStepId && task.taskKind !== 'human') {
      const deferred = deferredDispatch(current)
      if (deferred) rule.deferredDispatch = deferred
    } else if (current?.deferredDispatch) {
      rule = current.deferredDispatch
    }
    // Coalesce the turn and an already-due alarm in a single notification poll.
    const deliverNow = scheduled && rule.action === 'remind' && rule.nextRunAt !== undefined && rule.nextRunAt <= now
    if (deliverNow) rule = scheduleAfterTrigger(rule, now)
    this.db.db.prepare('UPDATE tasks SET schedule_json=? WHERE id=?').run(JSON.stringify(rule), taskId)
    this.appendEvent(taskId, 'schedule_updated', source, { schedule: rule }, { subgoalId: rule.reminderStepId, createdAt: now })
    if (deliverNow) this.appendEvent(taskId, 'schedule_reminder_due', source, {}, { createdAt: now })
    reconcileDueReminder(this.db, taskId)
  }

  private linkScheduleToStep(task: TaskRecord, rule: ScheduleRule): ScheduleRule {
    const target = appointmentOwner(task)
    if (!target || rule.action !== 'remind' || !rule.enabled) return rule
    const time = rule.nextRunAt !== undefined
      ? partsInZone(rule.timeZone ?? resolveHostTimeZone(), rule.nextRunAt)
      : { hour: rule.atHour, minute: rule.atMinute }
    if (time.hour !== undefined && time.minute !== undefined) {
      const clock = String(time.hour).padStart(2, '0') + ':' + String(time.minute).padStart(2, '0')
      rule.reminderStepId = target.id
      this.db.db.prepare('UPDATE task_subgoals SET reminder_time=?, remind_cycle=? WHERE id=? AND task_id=?')
        .run(clock, this.inferCycleFromRule(rule), target.id, task.id)
    }
    return rule
  }

  private inferCycleFromRule(rule: ScheduleRule): RemindCycle {
    if (rule.mode === 'once') return 'once'
    const parts = (rule.cron ?? '').trim().split(/\s+/)
    const dow = parts[4] ?? '*'
    if (dow === '1-5') return 'weekdays'
    if (dow !== '*') return 'weekly'
    return 'daily'
  }

  private startAuxiliary(taskId: string, role: 'planner' | 'review' | 'prep', start: () => Promise<string>): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      this.admissionQueue.enqueue({
        groupId: taskId + ':' + role,
        start: async () => {
          try { resolve(await start()) } catch (error) { reject(error) }
        },
        abandon: () => reject(new DomainError('launch-abandoned', 'The pending ' + role + ' launch was abandoned.')),
      })
    })
  }

  async dispatchPlanner(taskId: string, planReceipt?: string | null): Promise<{ task: TaskRecord; conversationId: string }> {
    this.flushHookEffects()
    const request = claimPlanner(this.db, taskId, this.now(), planReceipt)
    const { task } = request
    if (request.conversationId !== undefined) return { task, conversationId: request.conversationId }
    const changed = () => new DomainError('plan-changed', 'The idea changed before planning started. Check the latest card.')
    try {
      const conversationId = await this.startAuxiliary(taskId, 'planner', async () => {
        const projectId = matchProjectIdForWorkspace(task.workspaceId, task.workspacePath, this.listWorkspaces())
        if (!this.db.inTransaction(() => request.current())) throw changed()
        const reply = await this.agentBridge.startConversation({
          title: 'Plan · ' + task.title, prompt: plannerPrompt(task), projectId, model: task.model || this.defaultModel,
        })
        const attached = this.db.inTransaction(() => {
          requireCleanInspector(this.db, reply.conversationId, 'planner')
          if (!request.current()) {
            retireInspector(this.db, reply.conversationId)
            return false
          }
          request.attach(reply.conversationId)
          this.db.db.prepare(
            "INSERT INTO task_conversations(task_id, subgoal_id, conversation_id, role, workspace_id, linked_at, inspection_state) VALUES (?, '', ?, 'planner', ?, ?, 'open')",
          ).run(taskId, reply.conversationId, task.workspaceId ?? null, this.now())
          this.appendEvent(taskId, 'planner_dispatched', 'ui', { conversationId: reply.conversationId }, { conversationId: reply.conversationId })
          this.notifyRevision()
          return true
        })
        if (!attached) throw changed()
        return reply.conversationId
      })
      return { task: this.getTask(taskId)!, conversationId }
    } finally {
      request.release()
    }
  }

  /** Count only the active planner's rejected submissions, including malformed tool arguments.
   * The ledger and release share one write lock with the assignment check across MCP processes. */
  recordPlannerFailure(caller: string, failure: PlannerFailure) {
    const session = restrictedSession(this.db, caller)
    if (session?.role !== 'planner') return
    const { taskId } = session
    return this.db.inTransaction(() => {
      if (this.db.getTask(taskId)?.plannerConversationId !== caller) {
        return { stopReason: 'inactive', remaining: 0 }
      }
      const previous = this.db.db.prepare(`SELECT json_extract(payload_json,'$.fingerprint') AS fingerprint
        FROM task_events WHERE task_id=? AND conversation_id=? AND kind='planner_rejected' LIMIT ?`)
        .all(taskId, caller, MAX_PLANNER_SUBMISSIONS)
      const attempt = previous.length + 1
      const stopReason = previous.some(row => row.fingerprint === failure.fingerprint) ? 'duplicate'
        : attempt >= MAX_PLANNER_SUBMISSIONS ? 'limit' : undefined
      this.appendEvent(taskId, 'planner_rejected', 'mcp', { ...failure, attempt, stopReason }, { conversationId: caller })
      // Keep the read-only link until the actual Stop hook. Only a new manual launch gets a fresh budget.
      if (stopReason) cancelPlanner(this.db, taskId)
      this.notifyRevision()
      return { stopReason, remaining: stopReason ? 0 : MAX_PLANNER_SUBMISSIONS - attempt }
    })
  }

  publishPlan(input: PlanInput, caller?: string): TaskRecord {
    const session = restrictedSession(this.db, caller)
    checkReadOnlySession(session, caller, 'plan_to_board', { taskId: input.taskId })
    const id = input.taskId || session?.taskId
    const task = id ? this.getTask(id) : undefined
    if (id && !task) throw new DomainError('task-not-found', 'The target card no longer exists.')
    if (task) requireInQueue(task)
    if (task && (task.phase !== 'todo' || !['idea', 'draft'].includes(task.subPhase) || task.archivedAt !== undefined)) {
      throw new DomainError('draft-required', 'Plans may be published only to an idea or draft.')
    }
    if (task && (task.subPhase === 'idea' || session?.role === 'planner')) {
      if (!caller || task.plannerConversationId !== caller || task.subPhase !== 'idea') {
        throw new DomainError('planner-mismatch', 'Only the assigned planner may submit the current idea once.')
      }
      if ((input.workspaceId && input.workspaceId !== task.workspaceId) ||
          (input.workspacePath && pathComparisonKey(input.workspacePath) !== pathComparisonKey(task.workspacePath ?? ''))) {
        throw new DomainError('planner-workspace', 'The planner cannot change the target workspace.')
      }
    }
    const compiled = compilePlan(input, task)
    if (!task) return this.createTask(compiled, 'mcp')
    const binding = input.workspaceId || input.workspacePath
      ? this.resolveWorkspaceBinding(input, this.listWorkspaces()) : task
    const tags = input.tags ? this.resolveAgentTagPolicy(input.tags).applied : task.tags
    const freeze = input.freeze !== undefined ? parseFreezeInput(input.freeze, 'mcp', this.now()) : task.freeze
    return this.planBreakdown({ taskId: task.id, replace: true, subgoals: compiled.subgoals }, 'mcp', () => {
      const current = this.db.getTask(task.id)
      if (!current || current.archivedAt !== undefined || current.phase !== task.phase || current.subPhase !== task.subPhase ||
          (task.subPhase === 'idea' && current.plannerConversationId !== caller) || plannerDigest(current) !== plannerDigest(task)) {
        throw new DomainError('plan-changed', 'The task changed while planning. Re-read the card.')
      }
      const original = task.subPhase === 'idea' && this.db.db.prepare(
        'SELECT initial_priority FROM task_planner_assignments WHERE task_id=? AND conversation_id=?',
      ).get(task.id, caller!)
      const priority = original && original.initial_priority !== current.priority ? current.priority : input.priority ?? current.priority
      cancelPlanner(this.db, task.id)
      const result = this.db.db.prepare(`UPDATE tasks SET title=?, description=?, next_action=?, sub_phase='draft',
        approved_at=NULL, workspace_id=?, workspace_path=?, workspace_label=?, priority=?, due_at=?, tags_json=?,
        task_kind=?, freeze_json=?, prompt=? WHERE id=? AND archived_at IS NULL AND phase='todo' AND sub_phase=? AND plan_revision=?`)
        .run(compiled.title, compiled.description, compiled.nextAction, binding.workspaceId ?? null, binding.workspacePath ?? null,
          binding.workspaceLabel ?? null, priority, input.dueAt ?? task.dueAt ?? null, JSON.stringify(tags),
          compiled.taskKind, freeze ? JSON.stringify(freeze) : null, compiled.prompt, task.id, task.subPhase, task.planRevision)
      if (!result.changes) throw new DomainError('plan-changed', 'The task changed while planning. Re-read the card.')
      for (const ref of input.refs ?? []) {
        this.db.db.prepare(
          "INSERT OR IGNORE INTO task_refs (id, task_id, kind, target, label, added_by, created_at) VALUES (?, ?, ?, ?, ?, 'mcp', ?)",
        ).run(randomUUID(), task.id, ref.kind, ref.target.trim(), ref.label?.trim() || null, this.now())
      }
      this.appendEvent(task.id, 'plan_compiled', 'mcp', { count: compiled.subgoals?.length }, { conversationId: caller })
    })
  }

  planBreakdown(
    input: PlanBreakdownInput,
    source: MutationSource = 'mcp',
    applyPlan?: () => void,
  ): TaskRecord {
    for (const item of input.subgoals ?? []) {
      if (item.reminderTime) checkStepReminder(item.reminderTime.trim(), item.timeSlot)
    }
    const title = input.title?.trim() ?? ''
    if (!input.taskId && !title) {
      throw new DomainError('title-required', 'Provide either taskId or title for plan breakdown.')
    }

    this.flushHookEffects()
    const taskId = this.db.inTransaction(() => {
      // A failed dependency check, gate or caller check must leave no empty card behind.
      const id = input.taskId || this.insertTask({
        title, description: input.description,
        workspaceId: input.workspaceId, workspacePath: input.workspacePath,
      }, source, true)
      const task = this.db.getTask(id)
      if (!task) throw new DomainError('task-not-found', `No task with id '${id}'.`)
      this.writeBreakdown(task, input, source, applyPlan)
      this.notifyRevision()
      return id
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  /** Validate dependencies against the graph protected by the write transaction. */
  private writeBreakdown(
    task: TaskRecord, input: PlanBreakdownInput, source: MutationSource, applyPlan?: () => void,
  ): void {
    requireInQueue(task)
    requireWholePlan(task)
    const defaultAssignee: StepAssignee = task.taskKind === 'human' ? 'human' : 'agent'
    const rawItems =
      input.subgoals && input.subgoals.length > 0
        ? input.subgoals
        : input.linesText?.trim()
          ? parseSubgoalLines(input.linesText, defaultAssignee)
          : []
    if (rawItems.length === 0) {
      throw new DomainError('invalid-subgoal', 'Provide at least one subgoal or non-empty linesText.')
    }

    const now = this.now()
    const baseOrder = input.replace ? 0 : task.subgoals.length
    const incoming = rawItems.map((sg, idx) => {
      const title = sg.title?.trim() ?? ''
      if (!title) throw new DomainError('invalid-subgoal', 'Subgoal title must not be blank.')
      const rawSg: Record<string, unknown> = { ...sg }
      const assignee: StepAssignee = isStepAssignee(rawSg.assignee) ? rawSg.assignee : defaultAssignee
      const reminderTime = typeof rawSg.reminderTime === 'string' && rawSg.reminderTime.trim() ? rawSg.reminderTime.trim() : undefined
      const remindCycle = isRemindCycle(rawSg.remindCycle) ? rawSg.remindCycle : reminderTime ? 'once' : undefined
      const timeSlot = typeof rawSg.timeSlot === 'string' && rawSg.timeSlot.trim() ? rawSg.timeSlot.trim() : undefined
      const stepNote = typeof rawSg.stepNote === 'string' && rawSg.stepNote.trim() ? rawSg.stepNote.trim() : undefined
      const stepPrompt = typeof rawSg.stepPrompt === 'string' && rawSg.stepPrompt.trim() ? rawSg.stepPrompt.trim() : undefined
      const handoffTrigger = isHandoffTrigger(rawSg.handoffTrigger) ? rawSg.handoffTrigger : undefined
      const sandboxDir = typeof rawSg.sandboxDir === 'string' && rawSg.sandboxDir.trim() ? rawSg.sandboxDir.trim() : undefined
      return {
        id: (typeof rawSg.id === 'string' ? rawSg.id.trim() : '') || randomUUID(),
        title,
        detail: typeof rawSg.detail === 'string' ? rawSg.detail.trim() : '',
        kind: (typeof rawSg.kind === 'string' ? rawSg.kind : 'custom') as SubgoalKind,
        required: rawSg.required !== false,
        sortOrder: baseOrder + idx,
        dependencies: Array.isArray(rawSg.dependencies) ? (rawSg.dependencies as string[]) : [],
        assignee,
        reminderTime,
        remindCycle,
        timeSlot,
        stepNote,
        stepPrompt,
        handoffTrigger,
        sandboxDir,
      }
    })

    const combinedForDeps = input.replace
      ? incoming
      : [...task.subgoals.map((s) => ({ id: s.id, dependencies: s.dependencies })), ...incoming]
    const seenIds = new Set<string>()
    for (const item of combinedForDeps) {
      if (seenIds.has(item.id)) {
        throw new DomainError('duplicate-subgoal-id', `Duplicate subgoal id '${item.id}'.`)
      }
      seenIds.add(item.id)
    }
    const depCheck = checkSubgoalDependencies(combinedForDeps)
    if (!depCheck.ok) throw new DomainError('invalid-subgoal-deps', depCheck.error)

    const hasMixedAssignees =
      (task.taskKind === 'agent' && incoming.some((s) => s.assignee === 'human')) ||
      (task.taskKind === 'human' && incoming.some((s) => s.assignee === 'agent'))

    applyPlan?.()
    if (input.replace && this.db.db.prepare(
      "SELECT 1 FROM task_executions WHERE task_id=? AND ended_at IS NULL AND COALESCE(subgoal_id,'')!=''",
    ).get(task.id)) throw new DomainError('execution-open', 'Finish or stop the assigned worker before replacing its plan.')
    // A new plan revision cannot accept a verdict issued for the old plan.
    discardOpenReviews(this.db, task.id, now)
    if (input.replace) {
      this.db.db.prepare("UPDATE tasks SET schedule_json=NULL WHERE id=? AND CASE WHEN json_valid(schedule_json) THEN json_extract(schedule_json,'$.reminderStepId') END IS NOT NULL")
        .run(task.id)
      this.db.db.prepare('DELETE FROM task_subgoals WHERE task_id = ?').run(task.id)
    }
    const stmt = this.db.db.prepare(
      `INSERT INTO task_subgoals (
        id, task_id, title, detail, kind, required, status, sort_order, dependencies_json, added_by, created_at,
        assignee, reminder_time, remind_cycle, time_slot, step_note, step_prompt, handoff_trigger, sandbox_dir
       ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const sg of incoming) {
      stmt.run(
        sg.id,
        task.id,
        sg.title,
        sg.detail,
        sg.kind,
        sg.required ? 1 : 0,
        sg.sortOrder,
        JSON.stringify(sg.dependencies),
        source,
        now,
        sg.assignee,
        sg.reminderTime ?? null,
        sg.remindCycle ?? null,
        sg.timeSlot ?? null,
        sg.stepNote ?? null,
        sg.stepPrompt ?? null,
        sg.handoffTrigger ?? null,
        sg.sandboxDir ?? null,
      )
      if (sg.sandboxDir) validateGatePath(sg.sandboxDir)
      storeGate(this.db, task.id, sg.id, normalizeGate(
        rawItems[sg.sortOrder - baseOrder] as GateSpec, sg.kind, sg.sortOrder - baseOrder === incoming.length - 1, task.defaultGateMode,
      ))
    }
    if (task.approvedAt !== undefined && (rawItems.some((sg) => (sg as GateSpec).verifyCmd) ||
        (!humanSource(source) && (input.replace || task.research || hasMixedAssignees || task.taskKind !== 'human')))) {
      revokeGates(this.db, task.id, now, task.phase !== 'closed')
    }
    this.db.db
      .prepare(
        `UPDATE tasks SET plan_revision = plan_revision + 1,
         task_kind = CASE WHEN ? THEN 'relay' ELSE task_kind END,
         updated_at = ? WHERE id = ?`,
      )
      .run(hasMixedAssignees ? 1 : 0, now, task.id)
    updateResearchPlan(this.db, task)
    this.reconcileStepEdit(task.id, now)
    this.syncAppointment(task.id, now, source, input.replace ? undefined : task)
    this.appendEvent(
      task.id,
      'plan_breakdown',
      source,
      { replace: Boolean(input.replace), count: incoming.length, planRevision: task.planRevision + 1 },
      { createdAt: now },
    )
  }

  /** A manual edit can invalidate a pending handoff or the previous acceptance prompt.
   * Re-evaluate the saved plan without dispatching a worker as a side effect of editing. */
  private reconcileStepEdit(taskId: string, now: number): void {
    const task = this.db.getTask(taskId)
    if (!task || task.archivedAt !== undefined || task.approvedAt === undefined || task.taskKind === 'human' ||
        task.phase === 'closed' || task.phase === 'on_hold' || hasOpenExecution(task) ||
        task.subgoals.some((s) => s.status === 'verifying') || task.runScope?.finishedAt !== undefined) return
    const next = nextExecutableStep(task)
    const human = next && (next.assignee === 'human' || next.gateMode === 'manual')
    const staleReview = task.subPhase === 'review' && task.subgoalRollup.requiredRemaining > 0
    const staleBaton = task.subPhase === 'human_turn' && !human
    if (!staleReview && !staleBaton && task.subPhase !== 'verifying') return
    const target = human ? 'human_turn' : 'needs_input'
    this.db.db.prepare(`UPDATE tasks SET phase='needs_you', sub_phase=?, status='in_progress',
      blocked_reason=NULL, updated_at=? WHERE id=?`).run(target, now, taskId)
    this.clearSnoozeForTask(taskId, now)
  }

  addSubgoal(
    taskId: string,
    input: GateSpec & {
      title: string
      detail?: string
      kind?: SubgoalKind
      required?: boolean
      dependencies?: string[]
      assignee?: StepAssignee
      reminderTime?: string
      remindCycle?: RemindCycle
      timeSlot?: string
      stepNote?: string
      stepPrompt?: string
      handoffTrigger?: HandoffTrigger
      sandboxDir?: string
    },
    source: MutationSource = 'ui',
    assignment?: TaskAssignment,
  ): TaskRecord {
    this.flushHookEffects()
    this.db.inTransaction(() => {
      assertAssignment(this.db, taskId, assignment)
      const task = this.db.getTask(taskId)
      if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
      requireInQueue(task)
      requireWholePlan(task)
      const title = input.title?.trim() ?? ''
      if (!title) throw new DomainError('invalid-subgoal', 'Subgoal title must not be blank.')
      const id = randomUUID()
      const deps = input.dependencies ?? []
      const depCheck = checkSubgoalDependencies([
        ...task.subgoals.map((s) => ({ id: s.id, dependencies: s.dependencies })),
        { id, dependencies: deps },
      ])
      if (!depCheck.ok) throw new DomainError('invalid-subgoal-deps', depCheck.error)

      const assignee: StepAssignee = isStepAssignee(input.assignee)
        ? input.assignee
        : task.taskKind === 'human'
          ? 'human'
          : 'agent'
      const reminderTime = input.reminderTime?.trim() || undefined
      const remindCycle: RemindCycle | undefined = isRemindCycle(input.remindCycle)
        ? input.remindCycle
        : reminderTime
          ? 'once'
          : undefined
      const timeSlot = input.timeSlot?.trim() || undefined
      if (assignee === 'human') checkStepReminder(reminderTime, timeSlot)
      const stepNote = input.stepNote?.trim() || undefined
      const stepPrompt = input.stepPrompt?.trim() || undefined
      const handoffTrigger = isHandoffTrigger(input.handoffTrigger) ? input.handoffTrigger : undefined
      const sandboxDir = input.sandboxDir?.trim() || undefined
      const promoteToRelay =
        (task.taskKind === 'agent' && assignee === 'human') ||
        (task.taskKind === 'human' && assignee === 'agent')

      const now = this.now()
      this.db.db
        .prepare(
          `INSERT INTO task_subgoals (
            id, task_id, title, detail, kind, required, status, sort_order, dependencies_json, added_by, created_at,
            assignee, reminder_time, remind_cycle, time_slot, step_note, step_prompt, handoff_trigger, sandbox_dir
           ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          taskId,
          title,
          input.detail?.trim() ?? '',
          input.kind ?? 'custom',
          input.required !== false ? 1 : 0,
          task.subgoals.length,
          JSON.stringify(deps),
          source,
          now,
          assignee,
          reminderTime ?? null,
          remindCycle ?? null,
          timeSlot ?? null,
          stepNote ?? null,
          stepPrompt ?? null,
          handoffTrigger ?? null,
          sandboxDir ?? null,
        )
      this.db.db
        .prepare(
          `UPDATE tasks SET task_kind = CASE WHEN ? THEN 'relay' ELSE task_kind END, updated_at = ? WHERE id = ?`,
        )
        .run(promoteToRelay ? 1 : 0, now, taskId)
      if (sandboxDir) validateGatePath(sandboxDir)
      const gate = normalizeGate(input, input.kind ?? 'custom', true, task.defaultGateMode)
      storeGate(this.db, taskId, id, gate)
      if (task.approvedAt !== undefined && (gate.verifyCmd ||
          (!humanSource(source) && (task.research || promoteToRelay || task.taskKind !== 'human')))) {
        revokeGates(this.db, taskId, now, task.phase !== 'closed')
      }
      updateResearchPlan(this.db, task)
      this.reconcileStepEdit(taskId, now)
      this.syncAppointment(taskId, now, source, task)
      this.appendEvent(taskId, 'subgoal_added', source, { subgoalId: id, title, required: input.required !== false, assignee }, { subgoalId: id, createdAt: now })
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  private updateSubgoalInternal(
    taskId: string,
    subgoalId: string,
    patch: SubgoalPatch,
    source: MutationSource = 'ui',
    context: SubgoalWriteContext = {},
  ): { task: TaskRecord; autoDispatchSubgoalId?: string } {
    this.flushHookEffects()
    // Two workers may finish in different MCP processes. Read the graph after taking the writer
    // lock, so the last writer sees every predecessor and queues exactly one join.
    const { task, autoDispatchSubgoalId } = this.db.inTransaction(() => {
      if (!context.claim) assertAssignment(this.db, taskId, context.assignment)
      const next = this.writeSubgoal(taskId, subgoalId, patch, source, context)
      return { task: this.db.getTask(taskId)!, autoDispatchSubgoalId: next }
    })
    this.syncTaskSpaceProjection(taskId)
    return { task: this.withLiveConversations(task), autoDispatchSubgoalId }
  }

  private writeSubgoal(
    taskId: string, subgoalId: string, patch: SubgoalPatch, source: MutationSource,
    { claim, accepted, planReceipt }: SubgoalWriteContext,
  ): string | undefined {
    const task = this.taskForCardAction(taskId, planReceipt)
    requireInQueue(task)
    const sg = task.subgoals.find((item) => item.id === subgoalId)
    if (!sg) throw new DomainError('subgoal-not-found', `No subgoal '${subgoalId}' on task '${taskId}'.`)

    assertSelectedStep(task, subgoalId)
    if (task.runScope && (patch.sortOrder !== undefined || patch.dependencies !== undefined ||
        patch.assignee !== undefined || patch.required !== undefined)) requireWholePlan(task)
    if (sg.status === 'verifying' && !accepted && !(humanSource(source) && patch.status === 'open')) {
      throw new DomainError('review-pending', 'Only the assigned reviewer may decide a pending review.')
    }
    if (patch.status === 'verifying') throw new DomainError('review-required', 'Submit done to request independent verification.')
    const nextTitle = patch.title !== undefined ? patch.title.trim() : sg.title
    if (!nextTitle) throw new DomainError('invalid-subgoal', 'Subgoal title must not be blank.')
    const nextDetail = patch.detail !== undefined ? patch.detail.trim() : sg.detail
    const nextKind = patch.kind ?? sg.kind
    const nextRequired = patch.required ?? sg.required
    let nextStatus = patch.status ?? sg.status
    const nextOrder = patch.sortOrder ?? sg.sortOrder
    const nextDeps = patch.dependencies ?? sg.dependencies
    const nextAssignee: StepAssignee =
      patch.assignee !== undefined && isStepAssignee(patch.assignee) ? patch.assignee : (sg.assignee ?? 'agent')
    const nextTimeSlot =
      patch.timeSlot === null
        ? undefined
        : patch.timeSlot !== undefined
          ? patch.timeSlot.trim() || undefined
          : sg.timeSlot
    const clearRelative = patch.timeSlot !== undefined && !nextTimeSlot &&
      patch.reminderTime === undefined && sg.reminderTime === BEFORE_SLOT
    const nextReminderTime =
      nextAssignee !== 'human' || clearRelative || patch.reminderTime === null
        ? undefined
        : patch.reminderTime !== undefined
          ? patch.reminderTime.trim() || undefined
          : sg.reminderTime
    const nextRemindCycle: RemindCycle | undefined =
      nextAssignee !== 'human' || patch.remindCycle === null
        ? undefined
        : patch.remindCycle !== undefined && isRemindCycle(patch.remindCycle)
          ? patch.remindCycle
          : nextReminderTime
            ? (sg.remindCycle ?? 'once')
            : undefined
    if (patch.reminderTime !== undefined || patch.timeSlot !== undefined || patch.assignee === 'human') {
      checkStepReminder(nextReminderTime, nextTimeSlot)
    }
    const nextStepNote =
      patch.stepNote === null
        ? undefined
        : patch.stepNote !== undefined
          ? patch.stepNote.trim() || undefined
          : sg.stepNote
    const nextStepPrompt =
      patch.stepPrompt === null
        ? undefined
        : patch.stepPrompt !== undefined
          ? patch.stepPrompt.trim() || undefined
          : sg.stepPrompt
    const nextHandoffTrigger: HandoffTrigger | undefined =
      patch.handoffTrigger === null
        ? undefined
        : patch.handoffTrigger !== undefined && isHandoffTrigger(patch.handoffTrigger)
          ? patch.handoffTrigger
          : sg.handoffTrigger
    const takingOver = task.research && !task.research.group && !sg.sandboxDir &&
      sg.assignee === 'human' && nextAssignee === 'agent' && humanSource(source)
    const nextSandboxDir = takingOver ? 'runs/' + task.research!.runId + '/' + randomUUID() :
      patch.sandboxDir === null
        ? undefined
        : patch.sandboxDir !== undefined
          ? patch.sandboxDir.trim() || undefined
          : sg.sandboxDir

    if (task.research && !task.research.group && nextAssignee === 'agent' &&
        !takingOver && (!nextSandboxDir || nextSandboxDir !== sg.sandboxDir)) {
      throw new DomainError('research-isolation', 'Keep each research step in its assigned run directory.')
    }
    if (nextSandboxDir) validateGatePath(nextSandboxDir)
    const gate = normalizeGate({
      gateMode: patch.gateMode ?? (takingOver && sg.gateMode === 'manual' ? 'auto' : sg.gateMode),
      verifyCmd: patch.verifyCmd ?? sg.verifyCmd,
      expectedRefs: patch.expectedRefs ?? sg.expectedRefs,
    }, nextKind, nextOrder === task.subgoals.length - 1, task.defaultGateMode)
    if ((sg.research?.role === 'figure' || sg.research?.role === 'writing') &&
        (gate.gateMode !== 'review' || !gate.expectedRefs.length ||
          (sg.research.role === 'figure' && !gate.expectedRefs.some((ref) => ref.toLowerCase().endsWith('.png'))))) {
      throw new DomainError('research-review', 'Keep a review gate with the required figure or manuscript output.')
    }
    const revisedByAgent = source === 'mcp' && task.approvedAt !== undefined &&
      task.taskKind !== 'human' && changesStepInstructions(sg, patch)
    const contractChanged = revisedByAgent || gate.gateMode !== sg.gateMode || gate.verifyCmd !== (sg.verifyCmd ?? '') ||
      JSON.stringify(gate.expectedRefs) !== JSON.stringify(sg.expectedRefs ?? []) || nextSandboxDir !== sg.sandboxDir
    const reapprove = contractChanged && Boolean(sg.verifyCmd || gate.verifyCmd || !humanSource(source))
    if (contractChanged && (patch.status === 'done' || patch.status === 'skipped' ||
        (reapprove && patch.status === 'in_progress'))) {
      throw new DomainError('gate-changed', 'Save and review the changed instructions before reporting progress.')
    }
    if ((contractChanged && sg.status === 'done') || (reapprove && sg.status === 'in_progress')) nextStatus = 'open'
    if (isStepComplete(sg) && !isStepComplete({ ...sg, required: nextRequired, status: nextStatus })) {
      assertPrerequisiteIdle(task, sg.id)
    }
    if (hasStaleInputs(sg) && !humanSource(source) && (contractChanged || nextStatus !== sg.status)) {
      throw new DomainError('stale-inputs', 'Only a human can authorize rerunning a step with changed inputs.')
    }
    const completing = nextStatus === 'done' && sg.status !== 'done'
    if (completing && (patch.dependencies || patch.assignee || patch.required !== undefined)) {
      throw new DomainError('gate-changed', 'Save ownership and prerequisites before requesting completion.')
    }
    if (!accepted && (completing || (patch.status === 'in_progress' && sg.status !== patch.status)) && !availableSteps(task).some((s) => s.id === sg.id)) {
      throw new DomainError('subgoal-blocked', 'Complete all prerequisites before starting this step.')
    }
    if (task.runScope && patch.status === 'skipped' && (!humanSource(source) ||
        !availableSteps(task).some((s) => s.id === sg.id))) {
      throw new DomainError('outside-run-scope', 'Only a human can skip the current optional step.')
    }
    if (!humanSource(source) && (
      (sg.assignee === 'human' && (patch.status || patch.assignee)) ||
      (sg.required && (patch.required === false || patch.status === 'skipped')) ||
      (patch.dependencies !== undefined && task.approvedAt !== undefined) ||
      (patch.assignee !== undefined && sg.assignee !== patch.assignee && task.approvedAt !== undefined)
    )) throw new DomainError('human-override-required', 'Agents cannot bypass human steps or approved dependencies.')
    if (completing && !accepted) this.checkCompletion(task, sg, source, claim)
    const depCheck = checkSubgoalDependencies(
      task.subgoals.map((item) => (item.id === subgoalId ? { id: item.id, dependencies: nextDeps } : { id: item.id, dependencies: item.dependencies })),
    )
    if (!depCheck.ok) throw new DomainError('invalid-subgoal-deps', depCheck.error)

    const now = this.now()
    const closedAt = nextStatus === 'done' || nextStatus === 'skipped' ? (sg.closedAt ?? now) : null

    const simulated = task.subgoals.map((item) =>
      item.id === subgoalId
        ? {
            ...item,
            title: nextTitle,
            detail: nextDetail,
            kind: nextKind,
            required: nextRequired,
            status: nextStatus,
            sortOrder: nextOrder,
            dependencies: nextDeps,
            assignee: nextAssignee,
            reminderTime: nextReminderTime,
            remindCycle: nextRemindCycle,
            timeSlot: nextTimeSlot,
            stepNote: nextStepNote,
            stepPrompt: nextStepPrompt,
            handoffTrigger: nextHandoffTrigger,
            sandboxDir: nextSandboxDir,
          }
        : item,
    )
    const after = { ...task, subgoals: simulated }
    const scopeComplete = completedRange(after)
    const rollup = computeSubgoalRollup(simulated)
    const shouldRollToReview = !task.runScope && rollup.readyForReview && task.phase === 'active'
    const rawClean = sanitizeExecutionSummary(patch.summary, 240)
    const cleanSummary = rawClean && !isSystemReviewBoilerplate(rawClean) ? rawClean : undefined

    // Relay baton routing when subgoal completes or taskKind is relay
    let relayPhaseTarget: { phase: TaskPhase; subPhase: TaskSubPhase; status: CanonicalStatus } | undefined
    let autoDispatchSubgoalId: string | undefined
    const effectiveTaskKind: TaskKind =
      task.taskKind === 'agent' && nextAssignee === 'human'
        ? 'relay'
        : task.taskKind === 'human' && nextAssignee === 'agent'
          ? 'relay'
          : (task.taskKind ?? 'agent')

    const parallelCompletion = task.runnerMode === 'parallel' && task.approvedAt !== undefined && task.phase !== 'closed' &&
      (completing || (patch.status === 'skipped' && sg.status !== 'skipped'))
    const nextBranches: SubgoalRecord[] = []
    if (scopeComplete) {
      relayPhaseTarget = reconcilePhaseStatus('needs_you', rollup.readyForReview ? 'review' : 'needs_input')
      cancelBatons(this.db, taskId, now)
      this.db.db.prepare('UPDATE tasks SET run_scope=? WHERE id=?').run(JSON.stringify({ ...task.runScope, finishedAt: now }), taskId)
      this.appendEvent(taskId, 'run_scope_finished', source, { scopeId: task.runScope!.id }, { subgoalId, createdAt: now })
    } else if (parallelCompletion) {
      const ready = availableSteps(after)
      const remaining = ready.filter((s) => s.status === 'open' && s.assignee !== 'human' && s.gateMode !== 'manual')
      const resuming = this.db.db.prepare(
        "SELECT 1 FROM task_baton_queue WHERE task_id=? AND subgoal_id<>? AND kind='overflow' AND state IN ('pending','claimed')",
      ).get(taskId, subgoalId)
      const others = Boolean(resuming) || task.executions.some((e) => e.endedAt === undefined && e.subgoalId !== subgoalId)
      if (task.subPhase !== 'blocked' && task.phase !== 'on_hold') {
        if (!task.runScope && rollup.readyForReview && !others) {
          relayPhaseTarget = reconcilePhaseStatus('needs_you', 'review')
        } else {
          const work = remaining.filter((s) => s.gateMode !== 'review')
          if (work.length) nextBranches.push(...work)
          else if (!others) nextBranches.push(...remaining.slice(0, 1))
          if (nextBranches.length || others) {
            const waitingSibling = task.executions.some((e) => e.endedAt === undefined && e.subgoalId !== subgoalId && e.pendingQuestions?.length)
            if (!waitingSibling) relayPhaseTarget = reconcilePhaseStatus('active', 'running')
          } else if (ready.some((s) => s.assignee === 'human' || s.gateMode === 'manual')) {
            relayPhaseTarget = reconcilePhaseStatus('needs_you', 'human_turn')
          } else if (!rollup.readyForReview) relayPhaseTarget = reconcilePhaseStatus('needs_you', 'blocked')
        }
      }
    } else if (
      (effectiveTaskKind === 'relay' || sg.gateMode === 'manual' || nextExecutableStep(after)?.gateMode === 'manual') &&
      task.approvedAt !== undefined && task.phase !== 'closed' && task.phase !== 'on_hold' &&
      !contractChanged && (completing || (patch.status === 'skipped' && sg.status !== 'skipped'))
    ) {
      const nextOpen = nextExecutableStep(after)
      if (!nextOpen) {
        if (rollup.readyForReview) {
          relayPhaseTarget = reconcilePhaseStatus('needs_you', 'review')
        }
      } else if (nextOpen.assignee === 'human' || nextOpen.gateMode === 'manual') {
        relayPhaseTarget = reconcilePhaseStatus('needs_you', 'human_turn')
      } else {
        // Next baton is an Agent step
        relayPhaseTarget = reconcilePhaseStatus('todo', 'ready')
        if (nextOpen.handoffTrigger === 'auto' && task.runnerMode !== 'manual') {
          autoDispatchSubgoalId = nextOpen.id
        }
      }
    } else if ((shouldRollToReview || (accepted && rollup.readyForReview && !task.runScope)) && task.approvedAt !== undefined && completing) {
      relayPhaseTarget = reconcilePhaseStatus('needs_you', 'review')
    } else if (accepted) {
      const next = nextExecutableStep(after)
      relayPhaseTarget = next?.assignee === 'human' || next?.gateMode === 'manual'
        ? reconcilePhaseStatus('needs_you', 'human_turn')
        : reconcilePhaseStatus('todo', 'ready')
      if (next && task.runnerMode !== 'manual' && relayPhaseTarget.phase === 'todo') autoDispatchSubgoalId = next.id
    }

    // Do not advance the plan revision while a reviewer can still disclose a model change.
    // A final/parked verdict has no successor to release and can be displayed immediately.
    if (accepted && !accepted.human && !accepted.afterStop && (autoDispatchSubgoalId || nextBranches.length)) {
      const receipt = { ...accepted.receipt, passed: false, reviewState: 'awaiting_stop' as const }
      storeReviewDecision(this.db, taskId, subgoalId, { ...accepted, receipt })
      this.db.db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(now, taskId)
      this.appendEvent(taskId, 'review_submitted', source, { receipt },
        { subgoalId, conversationId: accepted.link.conversationId, createdAt: now })
      this.notifyRevision()
      return
    }
    if (accepted) {
      storeReviewDecision(this.db, taskId, subgoalId, accepted)
      this.appendEvent(taskId, 'review_verdict', source, { receipt: accepted.receipt, human: accepted.human },
        { subgoalId, conversationId: accepted.link.conversationId, createdAt: now })
    }
    if (claim) this.verifier.record(taskId, subgoalId, claim)
    if (completing && task.research && sg.sandboxDir && (accepted?.receipt.passed || claim?.receipt.passed)) {
      const add = this.db.db.prepare(`INSERT OR IGNORE INTO task_refs
        (id, task_id, subgoal_id, kind, target, label, added_by, created_at) VALUES(?,?,?,'file',?,?,?,?)`)
      for (const ref of sg.expectedRefs ?? []) {
        const target = sg.sandboxDir + '/' + ref
        if (add.run(randomUUID(), taskId, sg.id, target, sg.title, source, now).changes) {
          changeReference(this.db, taskId, sg.id, undefined, { kind: 'file', target })
        }
      }
    }
    if (contractChanged) {
      storeGate(this.db, taskId, subgoalId, gate)
      if (reapprove && task.approvedAt !== undefined) revokeGates(this.db, taskId, now, task.phase !== 'closed')
    }
    if (!contractChanged && patch.status === 'open' && humanSource(source)) {
      this.db.db.prepare('UPDATE task_subgoals SET gate_lease=NULL, gate_started_at=NULL, attempt_count=0, last_gate_receipt_json=NULL, input_fingerprints_json=NULL, stale_inputs_json=NULL WHERE task_id=? AND id=?')
        .run(taskId, subgoalId)
    }
    if (parallelCompletion) {
      const current = task.executions.find((e) => e.endedAt === undefined && e.subgoalId === subgoalId)
      if (current) {
        this.db.db.prepare("UPDATE task_executions SET ended_at=?, result='succeeded', summary=COALESCE(?,summary) WHERE id=? AND ended_at IS NULL")
          .run(now, cleanSummary ?? null, current.id)
        if (cleanSummary) this.syncExecutionSummaryToConversation(taskId, current.conversationId, subgoalId, cleanSummary, true)
      }
      for (const branch of nextBranches) enqueueBaton(this.db, taskId, branch.id, 'parallel', now)
    }
    if (autoDispatchSubgoalId) {
      if (accepted && effectiveTaskKind !== 'relay') enqueueBaton(this.db, taskId, '', 'review_resume', now)
      else enqueueBaton(this.db, taskId, autoDispatchSubgoalId, 'relay', now)
    }
    this.db.db
      .prepare(
        `UPDATE task_subgoals SET
          title = ?, detail = ?, kind = ?, required = ?, status = ?, sort_order = ?, dependencies_json = ?, closed_at = ?,
          assignee = ?, reminder_time = ?, remind_cycle = ?, time_slot = ?, step_note = ?, step_prompt = ?, handoff_trigger = ?, sandbox_dir = ?
         WHERE id = ? AND task_id = ?`,
      )
      .run(
        nextTitle,
        nextDetail,
        nextKind,
        nextRequired ? 1 : 0,
        nextStatus,
        nextOrder,
        JSON.stringify(nextDeps),
        closedAt,
        nextAssignee,
        nextReminderTime ?? null,
        nextRemindCycle ?? null,
        nextTimeSlot ?? null,
        nextStepNote ?? null,
        nextStepPrompt ?? null,
        nextHandoffTrigger ?? null,
        nextSandboxDir ?? null,
        subgoalId,
        taskId,
      )

    if (takingOver && sg.research?.role === 'appointment') {
      this.db.db.prepare('UPDATE task_subgoals SET research_json=?, reminder_time=NULL, remind_cycle=NULL WHERE task_id=? AND id=?')
        .run(JSON.stringify({ role: 'custom' }), taskId, subgoalId)
    }
    if (relayPhaseTarget && relayPhaseTarget.phase === 'needs_you' && (scopeComplete || relayPhaseTarget.subPhase === 'review')) {
      const openExecs = task.executions.filter((e) => e.endedAt === undefined)
      this.db.db
        .prepare(
          `UPDATE task_executions
           SET ended_at = ?, result = 'succeeded',
               summary = CASE WHEN ? IS NOT NULL THEN ? ELSE summary END
           WHERE task_id = ? AND ended_at IS NULL`,
        )
        .run(now, cleanSummary ?? null, cleanSummary ?? null, taskId)
      if (cleanSummary) {
        for (const ex of openExecs) {
          this.syncExecutionSummaryToConversation(taskId, ex.conversationId, ex.subgoalId, cleanSummary, true)
        }
      }
      this.db.db
        .prepare('UPDATE tasks SET phase = ?, sub_phase = ?, status = ?, blocked_reason = NULL, task_kind = ?, updated_at = ? WHERE id = ?')
        .run(relayPhaseTarget.phase, relayPhaseTarget.subPhase, relayPhaseTarget.status, effectiveTaskKind, now, taskId)
      this.clearSnoozeForTask(taskId, now)
      this.appendEvent(
        taskId,
        scopeComplete && !rollup.readyForReview ? 'selection_ready_for_review' : 'subgoals_ready_for_review',
        source,
        { requiredDone: rollup.requiredDone, requiredTotal: rollup.requiredTotal, ...(cleanSummary ? { summary: cleanSummary } : {}) },
        { subgoalId, createdAt: now },
      )
    } else if (relayPhaseTarget) {
      this.db.db
        .prepare('UPDATE tasks SET phase = ?, sub_phase = ?, status = ?, blocked_reason = NULL, task_kind = ?, updated_at = ? WHERE id = ?')
        .run(relayPhaseTarget.phase, relayPhaseTarget.subPhase, relayPhaseTarget.status, effectiveTaskKind, now, taskId)
      if (relayPhaseTarget.phase === 'needs_you') {
        this.clearSnoozeForTask(taskId, now)
      }
    } else {
      this.db.db.prepare('UPDATE tasks SET task_kind = ?, updated_at = ? WHERE id = ?').run(effectiveTaskKind, now, taskId)
    }

    if (nextStatus === 'open' && sg.status !== 'open' && humanSource(source)) {
      cancelBatons(this.db, taskId, now, task.runnerMode === 'parallel' ? subgoalId : undefined)
    }
    if (!completing && !relayPhaseTarget && !reapprove &&
        (nextStatus !== sg.status || nextRequired !== sg.required || nextAssignee !== sg.assignee || contractChanged)) {
      this.reconcileStepEdit(taskId, now)
    }
    if (task.schedule?.reminderStepId || task.subgoals.some(step => step.assignee === 'human') || nextAssignee === 'human') {
      this.syncAppointment(taskId, now, source, task)
    }

    this.appendEvent(
      taskId,
      'subgoal_updated',
      source,
      {
        subgoalId,
        status: nextStatus,
        required: nextRequired,
        assignee: nextAssignee,
        ...(nextReminderTime ? { reminderTime: nextReminderTime } : {}),
      },
      { subgoalId, createdAt: now },
    )
    this.notifyRevision()
    return autoDispatchSubgoalId
  }

  updateSubgoal(
    taskId: string,
    subgoalId: string,
    patch: SubgoalPatch,
    source: MutationSource = 'ui',
  ): TaskRecord {
    return this.updateSubgoalInternal(taskId, subgoalId, patch, source).task
  }

  async updateSubgoalAndHandoff(
    taskId: string,
    subgoalId: string,
    patch: Parameters<BoardService['updateSubgoal']>[2],
    source: MutationSource = 'ui',
    assignment?: TaskAssignment,
    planReceipt?: string | null,
  ): Promise<{ task: TaskRecord; dispatchedConversationId?: string }> {
    const before = this.getTask(taskId)
    if (before && planReceipt !== undefined) checkDisplayedPlan(before, planReceipt)
    if (before) requireInQueue(before)
    const step = before?.subgoals.find((item) => item.id === subgoalId)
    let claim: GateClaim | undefined
    if (before && step && patch.status === 'done' && step.status !== 'done') {
      if (patch.verifyCmd !== undefined || patch.expectedRefs !== undefined || patch.sandboxDir !== undefined ||
          patch.gateMode !== undefined || patch.dependencies || patch.assignee || patch.required !== undefined ||
          ((source === 'mcp' || planReceipt !== undefined) && before.approvedAt !== undefined && changesStepInstructions(step, patch))) {
        throw new DomainError('gate-changed', 'Save the gate separately before requesting completion.')
      }
      this.checkCompletion(before, step, source, undefined, true)
      if (step.gateMode === 'review' || step.verifyCmd || step.expectedRefs?.length || tracksInputs(before, step)) {
        claim = await this.verifier.verify(taskId, subgoalId, assignment, planReceipt)
      }
    }
    try {
      if (before && step && claim) {
        if (!claim.receipt.passed) this.rejectGate(before, step, claim, source, planReceipt)
        if (step.gateMode === 'review') return { task: this.queueStepReview(before, step, claim, source, planReceipt) }
      }
      const { task, autoDispatchSubgoalId } = this.updateSubgoalInternal(
        taskId, subgoalId, patch, source, { claim, assignment, planReceipt },
      )
      if (task.runnerMode === 'parallel' && patch.status === 'done') requestBatonWake(this.db.dbPath)
      if (autoDispatchSubgoalId && !hasOpenExecution(task) && !requestBatonWake(this.db.dbPath) && humanSource(source)) {
        const [dispatchedConversationId] = await this.drainBatons(taskId)
        return { task: this.getTask(taskId)!, dispatchedConversationId }
      }
      return { task }
    } catch (error) {
      if (claim) this.verifier.release(taskId, subgoalId, claim.lease)
      throw error
    }
  }

  private checkCompletion(
    task: TaskRecord, step: SubgoalRecord, source: MutationSource, claim?: GateClaim, beforeVerification = false,
  ): void {
    assertSelectedStep(task, step.id)
    requireConfirmedLaunch(task, step.id)
    if (task.archivedAt !== undefined || task.phase === 'closed' || task.phase === 'on_hold') {
      throw new DomainError(claim ? 'gate-changed' : 'gate-inactive', 'Resume or reopen the task before verifying this step.')
    }
    if (!availableSteps(task).some((sg) => sg.id === step.id)) {
      throw new DomainError('subgoal-blocked', 'Complete the dependencies before submitting this step.')
    }
    if ((step.assignee === 'human' || step.gateMode === 'manual') && !humanSource(source)) {
      throw new DomainError('human-override-required', 'A human must confirm this step.')
    }
    if (!humanSource(source) && task.executions.some((e) => e.endedAt === undefined && e.pendingQuestions?.length &&
        (!e.subgoalId || e.subgoalId === step.id))) {
      throw new DomainError('question-pending', 'Wait for the answer before completing this step.')
    }
    if (step.gateMode === 'review' && task.runnerMode === 'parallel' &&
        task.executions.some((e) => e.endedAt === undefined && e.subgoalId !== step.id)) {
      throw new DomainError('execution-open', 'Wait for active branches before submitting a review.')
    }
    if (step.gateMode === 'review' && !beforeVerification) throw new DomainError('review-required', 'This step requires an independent verdict.')
    if (task.research && task.approvedAt === undefined) {
      throw new DomainError('draft-not-approved', 'Approve the research draft before starting its steps.')
    }
    if (blockedByStaleInputs(task)) throw new DomainError('stale-inputs', 'Review the changed inputs before continuing.')
    if (step.gateMode === 'review' || step.verifyCmd || step.expectedRefs?.length || tracksInputs(task, step)) {
      if (task.approvedAt === undefined) throw new DomainError('command-approval-required', 'Approve this draft as Ready before checking files or commands.')
      if (!claim?.receipt.passed && !beforeVerification) throw new DomainError('gate-required', 'Use the async verification action to complete this step.')
    }
  }

  private queueStepReview(
    task: TaskRecord, step: SubgoalRecord, claim: GateClaim, source: MutationSource, planReceipt?: string | null,
  ): TaskRecord {
    const now = this.now()
    this.db.inTransaction(() => {
      const current = this.taskForCardAction(task.id, planReceipt)
      if (current.approvedAt === undefined || current.archivedAt !== undefined ||
          current.phase === 'closed' || current.phase === 'on_hold' || !availableSteps(current).some((sg) => sg.id === step.id && sg.gateMode === 'review')) {
        throw new DomainError('gate-changed', 'This review no longer matches the approved plan.')
      }
      this.verifier.record(task.id, step.id, { ...claim, receipt: {
        ...claim.receipt, passed: false, reviewState: 'pending', summary: 'Awaiting independent review.',
      } })
      this.db.db.prepare("UPDATE task_subgoals SET status='verifying' WHERE task_id=? AND id=?").run(task.id, step.id)
      this.db.db.prepare("UPDATE tasks SET phase='active', sub_phase='verifying', status='in_progress', blocked_reason=NULL, updated_at=? WHERE id=?")
        .run(now, task.id)
      enqueueBaton(this.db, task.id, step.id, 'review', now)
      this.appendEvent(task.id, 'review_queued', source, { attempt: claim.receipt.attempt }, { subgoalId: step.id, createdAt: now })
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(task.id)
    if (!hasOpenExecution(task)) requestBatonWake(this.db.dbPath)
    return this.getTask(task.id)!
  }

  fetchReviewImage(taskId: string, subgoalId: string, index: number, caller: string) {
    const image = readReviewImage(this.db, taskId, subgoalId, index, caller, this.now())
    this.notifyRevision()
    return image
  }

  submitSubgoalVerdict(taskId: string, subgoalId: string, input: VerdictInput, caller: string): Promise<TaskRecord> {
    return this.resolveStepReview(taskId, subgoalId, input, caller, false)
  }

  confirmStepReview(taskId: string, subgoalId: string, input: VerdictInput, planReceipt?: string | null): Promise<TaskRecord> {
    return this.resolveStepReview(taskId, subgoalId, input, undefined, true, planReceipt)
  }

  private async resolveStepReview(
    taskId: string, subgoalId: string, input: VerdictInput, caller: string | undefined, human: boolean,
    planReceipt?: string | null,
  ): Promise<TaskRecord> {
    const task = this.getTask(taskId)
    if (task && planReceipt !== undefined) checkDisplayedPlan(task, planReceipt)
    const step = task?.subgoals.find((s) => s.id === subgoalId)
    if (!task || !step) throw new DomainError('subgoal-not-found', 'Check the task and subgoal IDs.')
    const now = this.now()
    const decision = decideReview(task, step, input, caller, human, now)
    const { receipt } = decision
    if (input.pass && tracksInputs(task, step)) await checkSubmission(task, step)
    const source = human ? 'ui' : 'mcp'
    if (receipt.passed) {
      const result = this.updateSubgoalInternal(taskId, subgoalId, {
        status: 'done', summary: receipt.summary,
      }, source, { accepted: decision, planReceipt })
      requestBatonWake(this.db.dbPath)
      return result.task
    }

    const hold = receipt.reviewState === 'needs_human'
    const blocked = !hold && receipt.attempt >= (task.maxSubgoalAttempts ?? 3)
    const rework = !hold && !blocked && task.runnerMode !== 'manual'
    const rec = rework ? reconcilePhaseStatus('todo', 'ready') :
      reconcilePhaseStatus('needs_you', blocked ? 'blocked' : 'needs_input')
    const open = decision.ledger?.items.filter((item) => !item.resolved)
      .map((item) => [item.id, item.text, item.evidence].filter(Boolean).join(' · '))
    const message = hold ? 'Reviewer model changed. Please review the evidence.' :
      [receipt.reviewHint, ...(open ?? receipt.issues ?? [])].filter(Boolean).join('\n').slice(0, 4000)
    this.db.inTransaction(() => {
      if (planReceipt !== undefined) this.taskForCardAction(taskId, planReceipt)
      storeReviewDecision(this.db, taskId, subgoalId, decision)
      if (!hold) this.db.db.prepare("UPDATE task_subgoals SET status='open', closed_at=NULL WHERE task_id=? AND id=?")
        .run(taskId, subgoalId)
      this.db.db.prepare('UPDATE tasks SET phase=?, sub_phase=?, status=?, blocked_reason=?, updated_at=? WHERE id=?')
        .run(rec.phase, rec.subPhase, rec.status, message, now, taskId)
      if (rework) {
        enqueueBaton(this.db, taskId, subgoalId, 'review_rework', now, {
          instruction: 'Rework the deliverables for ' + step.title + '. Resolve all defects and resubmit this step for independent review.\n' + message,
        })
      } else this.clearSnoozeForTask(taskId, now)
      this.appendEvent(taskId, 'review_verdict', source, { receipt, blocked, human }, { subgoalId, conversationId: caller, createdAt: now })
      this.notifyRevision()
    })
    if (rework) requestBatonWake(this.db.dbPath)
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  private rejectGate(
    task: TaskRecord, step: SubgoalRecord, claim: GateClaim, source: MutationSource, planReceipt?: string | null,
  ): never {
    const { receipt } = claim
    const blocked = receipt.attempt >= (task.maxSubgoalAttempts ?? 3)
    const now = this.now()
    this.db.inTransaction(() => {
      if (planReceipt !== undefined) this.taskForCardAction(task.id, planReceipt)
      this.verifier.record(task.id, step.id, claim)
      if (blocked) {
        cancelBatons(this.db, task.id, now)
        this.db.db.prepare("UPDATE tasks SET phase='needs_you', sub_phase='blocked', status='in_progress', blocked_reason=?, updated_at=? WHERE id=?")
          .run(step.title + ' · ' + receipt.summary, now, task.id)
        this.clearSnoozeForTask(task.id, now)
      } else {
        this.db.db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(now, task.id)
      }
      this.appendEvent(task.id, 'gate_failed', source, { attempt: receipt.attempt, blocked, summary: receipt.summary }, { subgoalId: step.id, createdAt: now })
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(task.id)
    throw new DomainError(blocked ? 'gate-blocked' : 'gate-failed', [receipt.summary, receipt.outputTail].filter(Boolean).join('\n'))
  }

  async drainBatons(taskId?: string): Promise<string[]> {
    this.flushHookEffects()
    const launched: string[] = []
    for (let index = 0; index < 32; index++) {
      const baton = claimBaton(this.db, this.now(), taskId)
      if (!baton) break
      try {
        const result = baton.kind === 'review'
          ? await this.dispatchAdversarialReview(baton.taskId, { source: 'scheduler', subgoalId: baton.subgoalId }, baton)
          : await this.dispatchTask(baton.taskId, {
              subgoalId: baton.subgoalId || undefined, mode: 'new', source: 'scheduler', initiatedBy: baton.kind,
              extraInstruction: baton.payload.instruction,
              model: baton.payload.launch?.model, profile: baton.payload.launch?.profile,
              reasoningEffort: baton.payload.launch?.reasoningEffort, scheduleClaim: baton.payload.launch?.scheduleClaim,
            }, baton)
        launched.push(result.conversationId)
      } catch (error) {
        if (baton.kind === 'review' && !(error instanceof DomainError && error.code === 'baton-expired')) {
          this.failReviewLaunch(baton.taskId, baton.subgoalId, 'Review could not start. Please retry the step.',
            undefined, { baton, error })
        } else failBaton(this.db, baton, this.now(), error)
        if (error instanceof DomainError && error.code === 'execution-open') break
      }
    }
    return launched
  }

  deleteSubgoal(taskId: string, subgoalId: string, source: MutationSource = 'ui'): TaskRecord {
    this.flushHookEffects()
    const now = this.now()
    this.db.inTransaction(() => {
      const task = this.db.getTask(taskId)
      if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
      if (!humanSource(source) && task.approvedAt !== undefined) {
        throw new DomainError('human-override-required', 'Only a human can remove an approved step.')
      }
      requireInQueue(task)
      requireWholePlan(task)
      if (!task.subgoals.some((s) => s.id === subgoalId)) return
      if (task.executions.some((e) => e.subgoalId === subgoalId && e.endedAt === undefined)) {
        throw new DomainError('execution-open', 'Finish or stop this assigned worker before removing its step.')
      }
      assertPrerequisiteIdle(task, subgoalId)
      const remaining = task.subgoals.filter((sg) => sg.id !== subgoalId)
      const rollup = computeSubgoalRollup(remaining)
      const shouldRollToReview = rollup.readyForReview && task.approvedAt !== undefined && task.archivedAt === undefined &&
        (task.phase === 'active' || (task.subgoalRollup.requiredRemaining > 0 &&
          ['ready', 'needs_input', 'human_turn'].includes(task.subPhase))) &&
        !remaining.some((s) => s.status === 'verifying') && !task.executions.some((e) => e.subgoalId && e.endedAt === undefined)
      cancelBatons(this.db, taskId, now, shouldRollToReview ? undefined : subgoalId)
      if (task.schedule?.reminderStepId === subgoalId) {
        const held = task.schedule.deferredReminder
        const restored = held && task.approvedAt === undefined
          ? { ...held, enabled: false, nextRunAt: undefined, missedSlotAt: undefined }
          : held ?? task.schedule.deferredDispatch
        this.db.db.prepare('UPDATE tasks SET schedule_json = ? WHERE id = ?')
          .run(JSON.stringify(restored) ?? null, taskId)
        reconcileDueReminder(this.db, taskId)
      }
      this.db.db.prepare('DELETE FROM task_subgoals WHERE id = ? AND task_id = ?').run(subgoalId, taskId)
      for (const sg of remaining) {
        if (sg.dependencies.includes(subgoalId)) {
          const nextDeps = sg.dependencies.filter((d) => d !== subgoalId)
          this.db.db
            .prepare('UPDATE task_subgoals SET dependencies_json = ? WHERE id = ? AND task_id = ?')
            .run(JSON.stringify(nextDeps), sg.id, taskId)
        }
      }
      if (shouldRollToReview) {
        this.db.db
          .prepare(
            "UPDATE task_executions SET ended_at = ?, result = 'cancelled' WHERE task_id = ? AND ended_at IS NULL",
          )
          .run(now, taskId)
        const rec = reconcilePhaseStatus('needs_you', 'review')
        this.db.db
          .prepare('UPDATE tasks SET phase = ?, sub_phase = ?, status = ?, blocked_reason = NULL, updated_at = ? WHERE id = ?')
          .run(rec.phase, rec.subPhase, rec.status, now, taskId)
        this.clearSnoozeForTask(taskId, now)
        this.appendEvent(taskId, 'subgoals_ready_for_review', source, { requiredDone: rollup.requiredDone, requiredTotal: rollup.requiredTotal }, { createdAt: now })
      } else {
        this.db.db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now, taskId)
      }
      updateResearchPlan(this.db, task)
      if (!shouldRollToReview) this.reconcileStepEdit(taskId, now)
      this.syncAppointment(taskId, now, source, task)
      this.appendEvent(taskId, 'subgoal_deleted', source, { subgoalId }, { subgoalId, createdAt: now })
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  reorderSubgoals(taskId: string, orderedSubgoalIds: string[], source: MutationSource = 'ui'): TaskRecord {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    requireInQueue(task)
    requireWholePlan(task)
    const existingIds = new Set(task.subgoals.map((s) => s.id))
    const seen = new Set<string>()
    const finalOrder: string[] = []
    for (const id of orderedSubgoalIds) {
      if (existingIds.has(id) && !seen.has(id)) {
        seen.add(id)
        finalOrder.push(id)
      }
    }
    for (const sg of task.subgoals) {
      if (!seen.has(sg.id)) {
        seen.add(sg.id)
        finalOrder.push(sg.id)
      }
    }
    const now = this.now()
    this.db.inTransaction(() => {
      const stmt = this.db.db.prepare('UPDATE task_subgoals SET sort_order = ? WHERE id = ? AND task_id = ?')
      finalOrder.forEach((sgId, index) => {
        stmt.run(index, sgId, taskId)
      })
      this.db.db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now, taskId)
      updateResearchPlan(this.db, task)
      this.reconcileStepEdit(taskId, now)
      this.syncAppointment(taskId, now, source, task)
      this.appendEvent(taskId, 'subgoals_reordered', source, { orderedIds: finalOrder }, { createdAt: now })
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  addTaskComment(
    taskId: string,
    input: { author?: string; bodyMd: string },
    source: MutationSource = 'ui',
  ): { task: TaskRecord; comment: TaskCommentRecord } {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    const bodyMd = input.bodyMd?.trim() ?? ''
    if (!bodyMd) throw new DomainError('invalid-comment', 'Comment bodyMd must not be blank.')
    const author = input.author?.trim() || source
    const id = randomUUID()
    const now = this.now()
    this.db.inTransaction(() => {
      this.db.db
        .prepare('INSERT INTO task_comments (id, task_id, author, body_md, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, taskId, author, bodyMd, now)
      this.db.db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now, taskId)
      this.appendEvent(taskId, 'comment_added', source, { commentId: id, author }, { createdAt: now })
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    const updated = this.getTask(taskId)!
    const comment = updated.comments?.find((c) => c.id === id) ?? { id, taskId, author, bodyMd, createdAt: now }
    return { task: updated, comment }
  }

  // --- TaskSpace Refs ---
  addTaskRef(
    taskId: string,
    input: { kind: TaskRefKind; target: string; label?: string; subgoalId?: string; round?: number },
    source: MutationSource = 'ui',
    assignment?: TaskAssignment,
  ): { task: TaskRecord; ref: TaskRefRecord } {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    const target = input.target?.trim()
    if (!target) throw new DomainError('invalid-ref', 'Reference target must not be blank.')
    const existing = task.refs.find((r) => r.kind === input.kind && r.target === target)
    if (existing) return { task, ref: existing }

    const id = randomUUID()
    const now = this.now()
    this.db.inTransaction(() => {
      assertAssignment(this.db, taskId, assignment)
      this.db.db
        .prepare(
          `INSERT INTO task_refs (id, task_id, subgoal_id, kind, target, label, round, added_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, taskId, input.subgoalId ?? null, input.kind, target, input.label?.trim() || null, input.round ?? null, source, now)
      changeReference(this.db, taskId, input.subgoalId, undefined, { kind: input.kind, target })
      this.db.db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now, taskId)
      this.appendEvent(taskId, 'ref_added', source, { refId: id, kind: input.kind, target }, { subgoalId: input.subgoalId, createdAt: now })
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    const updated = this.getTask(taskId)!
    return { task: updated, ref: updated.refs.find((r) => r.id === id)! }
  }

  removeTaskRef(taskId: string, refId: string, source: MutationSource = 'ui'): TaskRecord {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    const now = this.now()
    this.db.inTransaction(() => {
      const old = this.db.db.prepare(`SELECT r.kind, r.target, r.subgoal_id, m.value AS file_hash
        FROM task_refs r LEFT JOIN board_meta m ON m.key='file_progress:'||r.id WHERE r.id=? AND r.task_id=?`).get(refId, taskId)
      if (!old) return
      this.db.db.prepare('DELETE FROM task_refs WHERE id = ? AND task_id = ?').run(refId, taskId)
      this.db.db.prepare('DELETE FROM board_meta WHERE key=?').run('file_progress:' + refId)
      changeReference(this.db, taskId, old.subgoal_id ? String(old.subgoal_id) : undefined,
        { kind: String(old.kind), target: String(old.target), fileHash: old.file_hash as string | null }, undefined)
      this.db.db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now, taskId)
      this.appendEvent(taskId, 'ref_removed', source, { refId }, { createdAt: now })
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  previewRef(taskId: string, refIdOrTarget: string): RefPreviewResult | RefPreviewError {
    const task = this.getTask(taskId)
    if (!task) return { ok: false, code: 'not-found', message: `No task with id '${taskId}'.` }
    return previewTaskRef(task, refIdOrTarget)
  }

  // --- Conversation Links ---
  linkConversation(
    taskId: string,
    input: {
      conversationId: string
      subgoalId?: string
      role?: ConversationRole
      workspaceId?: string
      summary?: string
      includeInHandoff?: boolean
    },
    source: MutationSource = 'ui',
  ): TaskRecord {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    const convId = input.conversationId?.trim()
    if (!convId) throw new DomainError('invalid-conversation', 'conversationId must not be empty.')
    const now = this.now()
    this.db.inTransaction(() => {
      const role = prepareLinkChange(this.db, taskId, convId, input.subgoalId ?? '', input.role)!
      this.db.db
        .prepare(
          `INSERT INTO task_conversations (task_id, subgoal_id, conversation_id, role, workspace_id, linked_at, summary, include_in_handoff, inspection_state)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(task_id, subgoal_id, conversation_id) DO UPDATE SET
             role = excluded.role,
             workspace_id = COALESCE(excluded.workspace_id, task_conversations.workspace_id),
             linked_at = CASE WHEN task_conversations.role IN ('reviewer','planner') THEN task_conversations.linked_at ELSE excluded.linked_at END,
             summary = COALESCE(excluded.summary, task_conversations.summary),
             include_in_handoff = CASE WHEN excluded.include_in_handoff = 1 THEN 1 ELSE task_conversations.include_in_handoff END`,
        )
        .run(
          taskId,
          input.subgoalId ?? '',
          convId,
          role,
          input.workspaceId ?? task.workspaceId ?? null,
          now,
          input.summary?.trim() || null,
          input.includeInHandoff ? 1 : 0,
          role === 'planner' || role === 'reviewer' ? 'manual' : null,
        )
      this.db.db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now, taskId)
      this.appendEvent(taskId, 'conversation_linked', source, { conversationId: convId, role }, { subgoalId: input.subgoalId, conversationId: convId, createdAt: now })
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  unlinkConversation(taskId: string, conversationId: string, subgoalId = ''): TaskRecord {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    const now = this.now()
    this.db.inTransaction(() => {
      prepareLinkChange(this.db, taskId, conversationId, subgoalId, null)
      this.db.db
        .prepare('DELETE FROM task_conversations WHERE task_id = ? AND subgoal_id = ? AND conversation_id = ?')
        .run(taskId, subgoalId, conversationId)
      this.db.db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now, taskId)
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  updateConversationMeta(
    taskId: string,
    input: { conversationId: string; subgoalId?: string; summary?: string | null; includeInHandoff?: boolean; role?: ConversationRole },
    source: MutationSource = 'ui',
  ): TaskRecord {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    const convId = input.conversationId?.trim()
    if (!convId) throw new DomainError('invalid-conversation', 'conversationId must not be empty.')
    const now = this.now()
    this.db.inTransaction(() => {
      if (input.role !== undefined) prepareLinkChange(this.db, taskId, convId, input.subgoalId ?? '', input.role)
      this.db.updateConversationLinkMeta(taskId, convId, input.subgoalId ?? '', {
        ...(input.summary !== undefined ? { summary: input.summary === null ? null : input.summary.trim() } : {}),
        ...(input.includeInHandoff !== undefined ? { includeInHandoff: input.includeInHandoff } : {}),
        ...(input.role !== undefined ? { role: input.role } : {}),
      })
      this.db.db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now, taskId)
      this.appendEvent(
        taskId,
        'conversation_meta_updated',
        source,
        {
          conversationId: convId,
          ...(input.includeInHandoff !== undefined ? { includeInHandoff: input.includeInHandoff } : {}),
          ...(input.summary !== undefined ? { hasSummary: Boolean(input.summary?.trim()) } : {}),
        },
        { subgoalId: input.subgoalId, conversationId: convId, createdAt: now },
      )
      this.notifyRevision()
    })
    return this.getTask(taskId)!
  }

  getNotifications() {
    return notificationState(this.db)
  }

  updateNotifications(patch: unknown) {
    return this.db.inTransaction(() => {
      const state = saveNotifications(this.db, patch, this.now())
      this.notifyRevision()
      return state
    })
  }

  claimDesktopNotifications(port?: number, now = this.now()) {
    return claimNotifications(this.db, now, port)
  }

  // --- Cross-process UI Focus Request (board_meta KV, zero schema migration) ---
  getFocusRequest(): BoardFocusRequest | null {
    try {
      const row = this.db.db
        .prepare('SELECT value FROM board_meta WHERE key = ?')
        .get(FOCUS_REQUEST_META_KEY) as { value?: string } | undefined
      if (!row?.value) return null
      const parsed = JSON.parse(row.value) as Partial<BoardFocusRequest>
      if (
        typeof parsed.taskId === 'string' &&
        parsed.taskId.trim() &&
        typeof parsed.nonce === 'string' &&
        parsed.nonce.trim() &&
        typeof parsed.ts === 'number' &&
        Number.isFinite(parsed.ts)
      ) {
        const cleanConvId =
          typeof parsed.conversationId === 'string' && parsed.conversationId.trim()
            ? parsed.conversationId.trim()
            : undefined
        return {
          taskId: parsed.taskId.trim(),
          ...(cleanConvId ? { conversationId: cleanConvId } : {}),
          nonce: parsed.nonce.trim(),
          ts: parsed.ts,
        }
      }
      return null
    } catch {
      return null
    }
  }

  requestFocusTask(taskId: string, options: { conversationId?: string } = {}): BoardFocusRequest {
    const cleanId = taskId.trim()
    if (!cleanId) throw new DomainError('task-not-found', 'taskId is required.')
    const task = this.getTask(cleanId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${cleanId}'.`)
    const cleanConvId = options.conversationId?.trim() || undefined
    const focus: BoardFocusRequest = {
      taskId: task.id,
      ...(cleanConvId ? { conversationId: cleanConvId } : {}),
      nonce: randomUUID(),
      ts: this.nowFn(),
    }
    this.db.db
      .prepare(
        `INSERT INTO board_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(FOCUS_REQUEST_META_KEY, JSON.stringify(focus))
    this.onFocusRequested?.(focus)
    return focus
  }

  // --- Conversation Governance (Antigravity 2.35+ ConversationService) ---
  getConversationGovernanceConfig(): ConversationGovernanceConfig {
    try {
      const row = this.db.db
        .prepare('SELECT value FROM board_meta WHERE key = ?')
        .get(CONVERSATION_GOVERNANCE_META_KEY) as { value?: string } | undefined
      if (!row?.value) return { ...DEFAULT_CONVERSATION_GOVERNANCE }
      const parsed = JSON.parse(row.value) as Partial<ConversationGovernanceConfig>
      return {
        autoRename:
          typeof parsed.autoRename === 'boolean' ? parsed.autoRename : DEFAULT_CONVERSATION_GOVERNANCE.autoRename,
        titlePrefix:
          typeof parsed.titlePrefix === 'string' && parsed.titlePrefix.trim()
            ? parsed.titlePrefix.trim().slice(0, 40)
            : DEFAULT_CONVERSATION_GOVERNANCE.titlePrefix,
        autoTag: typeof parsed.autoTag === 'boolean' ? parsed.autoTag : DEFAULT_CONVERSATION_GOVERNANCE.autoTag,
        autoGroup: typeof parsed.autoGroup === 'boolean' ? parsed.autoGroup : DEFAULT_CONVERSATION_GOVERNANCE.autoGroup,
        conversationGroupId:
          typeof parsed.conversationGroupId === 'string' && parsed.conversationGroupId.trim()
            ? parsed.conversationGroupId.trim().slice(0, 64)
            : DEFAULT_CONVERSATION_GOVERNANCE.conversationGroupId,
        autoArchiveOnFinish:
          typeof parsed.autoArchiveOnFinish === 'boolean'
            ? parsed.autoArchiveOnFinish
            : DEFAULT_CONVERSATION_GOVERNANCE.autoArchiveOnFinish,
      }
    } catch {
      return { ...DEFAULT_CONVERSATION_GOVERNANCE }
    }
  }

  updateConversationGovernanceConfig(patch: Partial<ConversationGovernanceConfig>): ConversationGovernanceConfig {
    const current = this.getConversationGovernanceConfig()
    const next: ConversationGovernanceConfig = {
      autoRename: typeof patch.autoRename === 'boolean' ? patch.autoRename : current.autoRename,
      titlePrefix:
        typeof patch.titlePrefix === 'string' && patch.titlePrefix.trim()
          ? patch.titlePrefix.trim().slice(0, 40)
          : current.titlePrefix,
      autoTag: typeof patch.autoTag === 'boolean' ? patch.autoTag : current.autoTag,
      autoGroup: typeof patch.autoGroup === 'boolean' ? patch.autoGroup : current.autoGroup,
      conversationGroupId:
        typeof patch.conversationGroupId === 'string' && patch.conversationGroupId.trim()
          ? patch.conversationGroupId.trim().slice(0, 64)
          : current.conversationGroupId,
      autoArchiveOnFinish:
        typeof patch.autoArchiveOnFinish === 'boolean'
          ? patch.autoArchiveOnFinish
          : current.autoArchiveOnFinish,
    }
    this.db.inTransaction(() => {
      this.db.db
        .prepare(
          `INSERT INTO board_meta (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(CONVERSATION_GOVERNANCE_META_KEY, JSON.stringify(next))
      this.notifyRevision()
    })
    return next
  }

  private collectArchivableConversationIds(
    tasks: readonly TaskRecord[],
    options?: { excludeTaskIdsFromOpenCheck?: Set<string> },
  ): { candidateIds: string[]; skippedIds: string[] } {
    const protectedIds = new Set<string>()
    for (const task of tasks) {
      for (const link of task.conversations) {
        if (link.role === 'origin' || link.role === 'reference') {
          const convId = link.conversationId.trim()
          if (convId) protectedIds.add(convId)
        }
      }
    }

    const rawCandidates = new Set<string>()
    for (const task of tasks) {
      for (const link of task.conversations) {
        if (link.role === 'origin' || link.role === 'reference') continue
        const convId = link.conversationId.trim()
        if (convId && !protectedIds.has(convId)) rawCandidates.add(convId)
      }
      for (const exec of task.executions) {
        const convId = exec.conversationId?.trim()
        if (convId && exec.endedAt !== undefined && !protectedIds.has(convId)) {
          rawCandidates.add(convId)
        }
      }
    }

    const excludeIds = options?.excludeTaskIdsFromOpenCheck
    const candidateIds: string[] = []
    const skippedIds: string[] = []

    for (const convId of rawCandidates) {
      if (!SAFE_CONVERSATION_ID_RE.test(convId)) {
        skippedIds.push(convId)
        continue
      }
      const linkedTasks = this.db.findTasksByConversationId(convId)
      const isProtectedRole = linkedTasks.some((t) =>
        t.conversations.some(
          (c) => (c.role === 'origin' || c.role === 'reference') && c.conversationId.trim() === convId,
        ),
      )
      if (isProtectedRole) {
        skippedIds.push(convId)
        continue
      }
      const hasOpenExec = linkedTasks.some((t) =>
        t.executions.some((e) => e.endedAt === undefined && e.conversationId === convId),
      )
      if (hasOpenExec) {
        skippedIds.push(convId)
        continue
      }
      const hasOtherOpenTask = linkedTasks.some(
        (t) => !(excludeIds?.has(t.id) ?? false) && t.archivedAt === undefined && t.phase !== 'closed',
      )
      if (hasOtherOpenTask) {
        skippedIds.push(convId)
        continue
      }
      candidateIds.push(convId)
    }

    return { candidateIds, skippedIds }
  }

  private scheduleArchiveConversationsForTasks(
    tasks: readonly TaskRecord[],
    options?: { excludeTaskIdsFromOpenCheck?: Set<string> },
  ): void {
    if (tasks.length === 0 || typeof this.agentBridge.updateConversation !== 'function') return
    const config = this.getConversationGovernanceConfig()
    if (!config.autoArchiveOnFinish) return
    const { candidateIds } = this.collectArchivableConversationIds(tasks, options)
    if (candidateIds.length === 0) return

    const updateConv = this.agentBridge.updateConversation.bind(this.agentBridge)
    const job = (async () => {
      for (const convId of candidateIds) {
        try {
          await updateConv(convId, { archived: true })
        } catch {
          // Fault-tolerant degradation: never block or crash primary board flow
        }
      }
    })()
    this.pendingGovernance.add(job)
    void job.finally(() => {
      this.pendingGovernance.delete(job)
    })
  }

  async flushConversationGovernance(): Promise<void> {
    while (this.pendingGovernance.size > 0) {
      await Promise.allSettled([...this.pendingGovernance])
    }
  }

  async cleanupFinishedConversations(
    options: { workspaceId?: string; dryRun?: boolean } = {},
  ): Promise<ConversationCleanupResult> {
    const allTasks = this.db.listTasks({ includeArchived: true })
    const finishedTasks = allTasks.filter(
      (t) =>
        (t.phase === 'closed' || t.archivedAt !== undefined) &&
        (!options.workspaceId || t.workspaceId === options.workspaceId),
    )
    const { candidateIds, skippedIds } = this.collectArchivableConversationIds(finishedTasks)
    const available = typeof this.agentBridge.updateConversation === 'function'
    const dryRun = Boolean(options.dryRun)
    if (dryRun || !available || candidateIds.length === 0) {
      return {
        ok: true,
        available,
        dryRun,
        scannedTasks: finishedTasks.length,
        candidateCount: candidateIds.length,
        archivedIds: [],
        skippedIds,
        failedIds: [],
        errors: [],
      }
    }

    const archivedIds: string[] = []
    const failedIds: string[] = []
    const errors: Array<{ conversationId: string; error: string }> = []
    for (const convId of candidateIds) {
      try {
        await this.agentBridge.updateConversation!(convId, { archived: true })
        archivedIds.push(convId)
      } catch (err) {
        failedIds.push(convId)
        errors.push({ conversationId: convId, error: err instanceof Error ? err.message : String(err) })
      }
    }

    return {
      ok: true,
      available,
      dryRun,
      scannedTasks: finishedTasks.length,
      candidateCount: candidateIds.length,
      archivedIds,
      skippedIds,
      failedIds,
      errors,
    }
  }

  // --- Dispatch / Resume / Rework ---
  /** Explicit human action. Persist an inclusive range before starting any session. */
  async startRunScope(taskId: string, request: RunScopeRequest): Promise<TaskRecord> {
    this.flushHookEffects()
    const before = this.db.getTask(taskId)
    if (before?.research && before.archivedAt === undefined && before.subPhase !== 'cancelled') {
      await this.refreshResearchInputs(before, this.now())
      const current = this.db.getTask(taskId)
      if (current && request.rerun) {
        // Confirm prerequisites are readable before reopening any completed step.
        const selection = createRunScope(current, request, this.now())
        const first = current.subgoals.find((s) => s.id === selection.startSubgoalId)
        if (first && tracksInputs(current, first)) await captureInputs(current, first)
      }
    }
    const now = this.now()
    const { scope, human, planReceipt } = this.db.inTransaction(() => {
      const task = this.db.getTask(taskId)
      if (!task) throw new DomainError('task-not-found', 'No such task.')
      assertScopeIdle(this.verifier, task)
      const scope = createRunScope(task, request, now)
      if (requiresPermissionConfirmation(task, this.sessionDefaultPermission)) {
        throw new DomainError('confirmation-required', 'Confirm elevated permissions on the task first.')
      }
      if (!task.workspaceId && !task.workspacePath) throw new DomainError('workspace-required', 'Link a workspace first.')
      if (request.rerun === true) {
        const reset = this.db.db.prepare("UPDATE task_subgoals SET status='open', closed_at=NULL, attempt_count=0, " +
          "last_gate_receipt_json=NULL, input_fingerprints_json=NULL, stale_inputs_json=NULL, " +
          "gate_lease=NULL, gate_started_at=NULL WHERE task_id=? AND id=?")
        for (const id of scope.subgoalIds) reset.run(taskId, id)
      }
      const selected = { ...this.db.getTask(taskId)!, runScope: scope }
      const first = nextExecutableStep(selected)
      if (!first) throw new DomainError('subgoal-blocked', 'Check the prerequisites for this range.')
      const human = first.assignee === 'human' || first.gateMode === 'manual'
      const phase = human ? reconcilePhaseStatus('needs_you', 'human_turn') : reconcilePhaseStatus('todo', 'ready')
      cancelBatons(this.db, taskId, now)
      this.db.db.prepare('UPDATE tasks SET run_scope=?, phase=?, sub_phase=?, status=?, completed_at=NULL, blocked_reason=NULL, updated_at=? WHERE id=?')
        .run(JSON.stringify(scope), phase.phase, phase.subPhase, phase.status, now, taskId)
      this.syncAppointment(taskId, now, 'ui', task)
      this.appendEvent(taskId, 'run_scope_started', 'ui', { scope, rerun: request.rerun === true }, { createdAt: now })
      this.notifyRevision()
      return { scope, human, planReceipt: this.db.getTask(taskId)!.planReceipt ?? null }
    })
    this.syncTaskSpaceProjection(taskId)
    if (!human) await this.dispatchTask(taskId, { mode: 'new', expectedScopeId: scope.id, source: 'ui', planReceipt })
    return this.getTask(taskId)!
  }

  /** Disarming a range never starts work. The user decides what runs next. */
  releaseRunScope(taskId: string, scopeId: string): TaskRecord {
    const now = this.now()
    this.db.inTransaction(() => {
      const task = this.db.getTask(taskId)
      if (!task?.runScope || scopeId !== task.runScope.id) throw new DomainError('scope-changed', 'Refresh the task to see the current selection.')
      assertScopeIdle(this.verifier, task)
      cancelBatons(this.db, taskId, now)
      const next = task.phase === 'active' ? reconcilePhaseStatus('needs_you', 'needs_input') : task
      this.db.db.prepare('UPDATE tasks SET run_scope=NULL, phase=?, sub_phase=?, status=?, updated_at=? WHERE id=?')
        .run(next.phase, next.subPhase, next.status, now, taskId)
      this.reconcileStepEdit(taskId, now)
      this.syncAppointment(taskId, now, 'ui', task)
      this.appendEvent(taskId, 'run_scope_released', 'ui', { scopeId }, { createdAt: now })
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  private async launchParallelGroup(task: TaskRecord, steps: SubgoalRecord[], options: DispatchOptions): Promise<DispatchResult> {
    const calls = steps.map((step) => this.dispatchTask(task.id, {
      ...options, mode: 'new', conversationId: undefined, subgoalId: step.id, runGroupId: task.id,
    }))
    const launched = await Promise.allSettled(calls)
    const branches = launched.flatMap((result, i) => result.status === 'fulfilled' ? [{
      executionId: result.value.executionId, conversationId: result.value.conversationId, subgoalId: steps[i].id,
    }] : [])
    const failures = launched.filter((entry) => entry.status === 'rejected')
    // Promise.allSettled preserves input order, not the order of admission.
    // A blocked sibling can be listed before the worker whose launch actually failed.
    const failure = failures.find(({ reason }) => !(reason instanceof DomainError &&
      ['question-pending', 'dispatch-changed', 'launch-abandoned'].includes(reason.code))) ??
      failures.find(({ reason }) => !(reason instanceof DomainError && reason.code === 'question-pending'))
    if (!branches.length) throw (failure ?? failures[0]).reason
    if (failure) {
      this.db.inTransaction(() => {
        const current = this.db.getTask(task.id)
        if (current?.phase !== 'active' || !branches.some((b) =>
          current.executions.some((e) => e.id === b.executionId && e.endedAt === undefined))) return
        this.db.db.prepare("UPDATE tasks SET phase='needs_you', sub_phase='blocked', blocked_reason=?, updated_at=? WHERE id=?")
          .run('One or more parallel steps could not start. Check the step directories.', this.now(), task.id)
        this.appendEvent(task.id, 'parallel_launch_incomplete', options.source ?? 'ui',
          { launched: branches.length, requested: steps.length })
        this.notifyRevision()
      })
    }
    return { task: this.getTask(task.id)!, ...branches[0], action: 'new', branches }
  }

  async dispatchTask(
    taskId: string,
    options: DispatchOptions = {},
    baton?: Baton,
  ): Promise<DispatchResult> {
    let task = this.getTask(taskId)
    if (task) requireInQueue(task)
    if (task?.research && task.archivedAt === undefined && task.subPhase !== 'cancelled') {
      // A wake can arrive before the next scheduler tick.
      await this.refreshResearchInputs(task, this.now())
      task = this.getTask(taskId)
    }
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    if (options.scheduleClaim) assertScheduleClaim(task, options.scheduleClaim, this.now())
    if (askingExecution(task)) throw new DomainError('question-pending', 'Answer the pending question before starting another session.')
    if (task.archivedAt !== undefined) throw new DomainError('task-archived', 'Cannot dispatch an archived task.')
    if (task.phase === 'on_hold' && !humanSource(options.source ?? 'ui')) {
      throw new DomainError('task-paused', 'A human must resume the paused task before automatic dispatch.')
    }
    if (blockedByStaleInputs(task)) throw new DomainError('stale-inputs', 'Rerun the affected steps before continuing.')
    if (options.expectedScopeId !== undefined && options.expectedScopeId !== task.runScope?.id) {
      throw new DomainError('scope-changed', 'Check the current step selection before dispatching.')
    }
    if (task.runScope) {
      if (task.runScope.finishedAt !== undefined || (!baton && options.source === 'scheduler')) {
        throw new DomainError('scope-parked', 'Release or change the selected range before starting another run.')
      }
      if (options.subgoalId) assertSelectedStep(task, options.subgoalId)
      if (!availableSteps(task).length) throw new DomainError('scope-blocked', 'No executable step remains in this range.')
    }
    if (task.approvedAt === undefined || (task.phase === 'todo' && task.subPhase !== 'ready')) {
      throw new DomainError(
        'draft-not-approved',
        'This todo is an AI draft. Review it and approve it to Ready before dispatching.',
      )
    }

    if (options.planReceipt !== undefined) checkDisplayedPlan(task, options.planReceipt)
    let expectedPlan = task
    if (requiresPermissionConfirmation(task, this.sessionDefaultPermission)) {
      const now = this.now()
      this.db.inTransaction(() => {
        const current = this.db.getTask(taskId)
        if (!current || current.planReceipt !== expectedPlan.planReceipt) {
          throw new DomainError('dispatch-changed', 'Review the current plan before requesting permission.')
        }
        const rec = reconcilePhaseStatus('needs_you', 'permission_pending')
        this.db.db
          .prepare('UPDATE tasks SET phase = ?, sub_phase = ?, status = ?, blocked_reason = ?, updated_at = ? WHERE id = ?')
          .run(rec.phase, rec.subPhase, rec.status, 'Elevated permission requires human confirmation in the board UI.', now, taskId)
        this.clearSnoozeForTask(taskId, now)
        this.notifyRevision()
      })
      throw new DomainError(
        'confirmation-required',
        'Elevated permission requires human confirmation in the board UI before dispatch.',
      )
    }

    const parallel = task.runnerMode === 'parallel'
    const mode = parallel || task.runScope || task.research ? 'new' : options.mode ?? 'auto'
    const legacyRecurring = options.source === 'scheduler' && task.schedule && isRecurringSchedule(task.schedule)
    if (task.phase === 'closed' && !legacyRecurring) throw new DomainError('task-closed', 'Reopen this task before dispatching.')
    if (task.subgoals.some((s) => s.status === 'verifying')) throw new DomainError('review-pending', 'Wait for the current review.')
    if (task.taskKind === 'human') throw new DomainError('human-only', 'Use preparation for human-owned tasks.')
    if (parallel && !options.subgoalId) {
      if (hasOpenExecution(task)) throw new DomainError('execution-open', 'This task is already running.')
      const eligible = availableSteps(task).filter((s) => s.assignee !== 'human' && s.gateMode !== 'manual')
      if (!eligible.length) throw new DomainError('subgoal-blocked', 'No unblocked agent steps are available.')
      const steps = eligible.filter((s) => s.gateMode !== 'review')
      return this.launchParallelGroup(task, steps.length ? steps : eligible.slice(0, 1), options)
    }
    const nextStep = nextExecutableStep(task)
    const subgoal = options.subgoalId ? task.subgoals.find((s) => s.id === options.subgoalId)
      : task.taskKind === 'relay' ? nextStep : undefined
    if (task.research && !subgoal) throw new DomainError('subgoal-blocked', 'Choose an open step or select a range to rerun.')
    if (subgoal?.assignee === 'human' || subgoal?.gateMode === 'manual' ||
        (!parallel && (nextStep?.assignee === 'human' || nextStep?.gateMode === 'manual'))) {
      throw new DomainError('human-turn', 'A human owns the next step.')
    }
    if (subgoal && mode !== 'rework' && !availableSteps(task).some((s) => s.id === subgoal.id)) {
      throw new DomainError('subgoal-blocked', 'Choose an unfinished step with completed prerequisites.')
    }
    if (!subgoal && task.subgoalRollup.requiredRemaining > 0 && !nextStep) {
      throw new DomainError('subgoal-blocked', 'There are no executable steps. Check the prerequisites.')
    }
    if (selectedSteps(task).some((s) => s.status !== 'done' && (s.attemptCount ?? 0) >= (task.maxSubgoalAttempts ?? 3))) {
      throw new DomainError('gate-blocked', 'Reopen the blocked step to reset its verification attempts.')
    }
    if (task.subgoals.some((s) => s.verifyCmd) && options.useWorktree !== undefined && options.useWorktree !== !!task.useWorktree) {
      throw new DomainError('command-approval-required', 'Review the new execution directory before dispatching.')
    }
    if (options.subgoalId && !subgoal) {
      throw new DomainError('subgoal-not-found', `No subgoal '${options.subgoalId}' on task '${taskId}'.`)
    }

    if (mode === 'rework' && !options.reworkInstructions?.trim()) {
      throw new DomainError('rework-instructions-required', 'Rework requires non-empty reworkInstructions.')
    }

    if (executionConflict(task, subgoal)) {
      throw new DomainError('execution-open', 'Task already has an open running execution.')
    }

    const projectId = this.executionProject(task)

    const convDiscovery = readRecentConversations(this.paths, { limit: 300 })
    const convById = new Map(convDiscovery.conversations.map((c) => [c.conversationId, c]))
    const linkedConvIds = [
      ...task.conversations.map((c) => c.conversationId),
      ...(options.conversationId?.trim() ? [options.conversationId.trim()] : []),
    ]
    const directLookup = findConversationsByIds(this.paths, linkedConvIds)
    for (const [id, conv] of directLookup.map) {
      convById.set(id, conv)
    }
    const discoveryAvailable = convDiscovery.available || directLookup.available
    const idleSessionIds = discoveryAvailable
      ? new Set([...convById.values()].filter((c) => c.isIdle).map((c) => c.conversationId))
      : undefined

    let targetConvId: string | undefined
    let action: 'new' | 'resume' | 'rework' = 'new'

    if (mode === 'rework') {
      action = 'rework'
      const candidate =
        options.conversationId?.trim() ||
        reusableSessionId(task, idleSessionIds, { force: true, subgoalId: options.subgoalId }) ||
        task.conversations.find((c) => (c.role === 'primary' || c.role === 'worker') && (!subgoal || c.subgoalId === subgoal.id))?.conversationId
      if (!candidate) {
        throw new DomainError('no-conversation-to-rework', 'No existing conversation linked to rework; dispatch a new conversation instead.')
      }
      const liveConv = convById.get(candidate)
      if (liveConv && !liveConv.isIdle) {
        throw new DomainError('session-busy', `Conversation '${candidate}' is currently running (${liveConv.status}); wait for it to finish before sending rework.`)
      }
      targetConvId = candidate
    } else if (mode === 'resume') {
      action = 'resume'
      const candidate =
        options.conversationId?.trim() ||
        reusableSessionId(task, idleSessionIds, { force: true, subgoalId: options.subgoalId }) ||
        task.conversations.find((c) => (c.role === 'primary' || c.role === 'worker') && (!subgoal || c.subgoalId === subgoal.id))?.conversationId
      if (!candidate) {
        throw new DomainError('no-conversation-to-resume', 'No existing conversation linked to resume.')
      }
      const liveConv = convById.get(candidate)
      if (liveConv && !liveConv.isIdle) {
        throw new DomainError('session-busy', `Conversation '${candidate}' is currently running (${liveConv.status}); wait for it to settle before resuming.`)
      }
      targetConvId = candidate
    } else if (mode === 'auto') {
      const reused = options.conversationId?.trim() || reusableSessionId(task, idleSessionIds, { subgoalId: options.subgoalId })
      if (reused) {
        action = 'resume'
        targetConvId = reused
      }
    }

    if (targetConvId && withdrawnExecution(this.db, targetConvId)) {
      if (mode !== 'auto' || options.conversationId) {
        throw new DomainError('session-busy', 'This conversation is finishing a withdrawn turn. Start a new session instead.')
      }
      action = 'new'
      targetConvId = undefined
    }
    // The user can explicitly promote a linked chat for this run. Never infer that intent from provenance.
    const explicitResume = humanSource(options.source ?? 'ui') && mode === 'resume' && options.conversationId?.trim() === targetConvId
    if (targetConvId && !explicitResume && task.conversations.some((c) => c.conversationId === targetConvId) &&
        !task.conversations.some((c) => c.conversationId === targetConvId && (c.role === 'primary' || c.role === 'worker'))) {
      throw new DomainError('not-execution-conversation', 'Choose a working conversation or start a new one.')
    }
    const requestedModel = options.model?.trim() || task.model?.trim() || this.defaultModel
    const shouldUseWorktree = !parallel && (options.useWorktree ?? Boolean(task.useWorktree))
    let isolation: ExecutionIsolation | undefined
    if (subgoal && (parallel || (!shouldUseWorktree && subgoal.sandboxDir))) {
      isolation = await prepareStepIsolation(task, subgoal)
    }
    let activeWorktreePath = isolation?.worktreePath ?? (parallel ? undefined : task.worktreePath)
    let activeWorktreeBranch = isolation?.worktreeBranch ?? (parallel ? undefined : task.worktreeBranch)
    const source = options.source ?? 'ui'
    if (shouldUseWorktree && task.workspacePath) {
      const wt = await ensureTaskWorktree(task.workspacePath, taskId)
      if (wt.ok) {
        activeWorktreePath = wt.worktreePath
        activeWorktreeBranch = wt.worktreeBranch
        isolation = {
          workspacePath: task.workspacePath, runnerMode: task.runnerMode, stepDir: subgoal?.sandboxDir,
          worktreePath: wt.worktreePath, worktreeBranch: wt.worktreeBranch, baseBranch: wt.baseBranch,
          ...(subgoal?.sandboxDir ? { sandboxDir: prepareFolder(wt.worktreePath, subgoal.sandboxDir) } : {}),
        }
        const wtNow = this.now()
        expectedPlan = this.db.inTransaction(() => {
          const current = this.db.getTask(taskId)
          if (!current || current.planReceipt !== expectedPlan.planReceipt) {
            throw new DomainError('dispatch-changed', 'The plan changed during worktree preparation.')
          }
          this.db.db
            .prepare('UPDATE tasks SET use_worktree = 1, worktree_path = ?, worktree_branch = ?, updated_at = ? WHERE id = ?')
            .run(wt.worktreePath, wt.worktreeBranch, wtNow, taskId)
          this.appendEvent(
            taskId,
            'worktree_ready',
            source,
            { worktreePath: wt.worktreePath, worktreeBranch: wt.worktreeBranch, reused: wt.reused },
            { createdAt: wtNow },
          )
          this.notifyRevision()
          return this.db.getTask(taskId)!
        })
      } else if (wt.reason === 'not-git-repo') {
        if (subgoal?.sandboxDir) isolation = await prepareStepIsolation(task, subgoal)
        this.db.inTransaction(() => {
          this.appendEvent(taskId, 'worktree_skipped', source, { reason: wt.reason, message: wt.message })
          this.notifyRevision()
        })
      } else {
        throw new DomainError('worktree-failed', wt.message)
      }
    }

    const worktreeDirective = activeWorktreePath
      ? `Work strictly inside the isolated git worktree directory: ${activeWorktreePath}${activeWorktreeBranch ? ` (branch: ${activeWorktreeBranch})` : ''}.`
      : undefined
    const combinedExtraInstruction = [worktreeDirective, isolationInstructions(task, subgoal, isolation),
      options.extraInstruction?.trim(), action === 'new' ? options.reworkInstructions?.trim() : undefined].filter(Boolean).join('\n\n') || undefined

    const latestTaskForPrompt = parallel ? { ...task, worktreePath: activeWorktreePath, worktreeBranch: activeWorktreeBranch }
      : expectedPlan
    const promptText =
      action === 'rework'
        ? buildReworkPrompt(latestTaskForPrompt, options.reworkInstructions!, subgoal)
        : buildDispatchPrompt(latestTaskForPrompt, { subgoal, extraInstruction: combinedExtraInstruction })

    const inputFingerprints = subgoal && tracksInputs(task, subgoal)
      ? await captureInputs(task, subgoal) : undefined
    const executionId = randomUUID()
    const startedAt = this.now()
    const dispatchPlanRevision = latestTaskForPrompt.planRevision + (parallel && hasOpenExecution(task) ? 0 : 1)
    const promotedHandoff = task.research ? [] : latestTaskForPrompt.conversations
      .filter((c) => c.includeInHandoff && c.summary?.trim())
      .map((c) => ({
        conversationId: c.conversationId,
        role: c.role,
        summary: c.summary!.trim(),
      }))
    const brief = executionBrief(latestTaskForPrompt)
    const contractSnapshot: ExecutionContractSnapshot = {
      ...(targetConvId ? { resumeConversationId: targetConvId } : {}),
      ...(inputFingerprints ? { inputFingerprints } : {}),
      planRevision: dispatchPlanRevision,
      capturedAt: startedAt,
      title: latestTaskForPrompt.title,
      description: brief.description,
      userNotes: latestTaskForPrompt.userNotes ?? '',
      prompt: brief.prompt,
      ...(brief.nextAction ? { nextAction: brief.nextAction } : {}),
      ...(subgoal ? { subgoalId: subgoal.id } : {}),
      ...(task.runScope ? { runScope: task.runScope } : {}),
      subgoals: selectedSteps(latestTaskForPrompt).map((sg) => ({
        id: sg.id,
        title: sg.title,
        required: sg.required,
        status: sg.status,
      })),
      refs: latestTaskForPrompt.refs.map((r) => ({
        kind: r.kind,
        target: r.target,
        ...(r.label ? { label: r.label } : {}),
      })),
      ...(promotedHandoff.length > 0 ? { handoffConclusions: promotedHandoff } : {}),
      ...(latestTaskForPrompt.freeze
        ? {
            freeze: {
              goal: latestTaskForPrompt.freeze.goal,
              progress: latestTaskForPrompt.freeze.progress,
              next: latestTaskForPrompt.freeze.next,
            },
          }
        : {}),
      dispatchedPrompt: promptText,
    }
    const runGroupId = options.runGroupId ?? taskId
    const dispatchLockPath =
      this.db.dbPath && this.db.dbPath !== ':memory:'
        ? join(dirname(this.db.dbPath), `dispatch.lock.${executionId}`)
        : undefined
    const releaseDispatchLock = () => {
      if (!dispatchLockPath) return
      try {
        if (existsSync(dispatchLockPath)) unlinkSync(dispatchLockPath)
      } catch {
        // ignore cleanup failure
      }
    }

    // Only the current dispatch may defer itself. Explicit requests that arrive
    // after the question opened have already been refused above.
    const deferBranch = (step: SubgoalRecord, reserved: boolean) => {
      const now = this.now()
      deferParallelLaunch(this.db, taskId, step.id, now, {
        instruction: [options.extraInstruction?.trim(), options.reworkInstructions?.trim()].filter(Boolean).join('\n\n') || undefined,
        launch: {
          model: requestedModel, profile: options.profile ?? task.handover?.mode ?? task.mode,
          reasoningEffort: options.reasoningEffort, scheduleClaim: options.scheduleClaim,
        },
      }, reserved && baton ? { job: baton, executionId } : undefined)
      this.appendEvent(taskId, 'parallel_launch_deferred', source,
        { reason: 'question-pending', kind: baton?.kind ?? 'parallel' }, { subgoalId: step.id, createdAt: now })
      this.notifyRevision()
    }

    // Record open execution immediately with an immutable dispatch Contract snapshot
    const reserved = this.db.inTransaction(() => {
      const latest = this.db.getTask(taskId)
      if (options.scheduleClaim) assertScheduleClaim(latest, options.scheduleClaim, this.now())
      const waiting = latest && askingExecution(latest)
      const deferGroup = waiting && parallel && subgoal && !baton && options.runGroupId === taskId &&
        latest.phase === 'needs_you' && latest.subPhase === 'needs_input'
      if (waiting && !deferGroup) throw new DomainError('question-pending', 'Answer the pending question first.')
      const sameGroup = parallel && latest && (deferGroup || (latest.phase === 'active' && latest.subPhase === 'running')) &&
        latest.planRevision === dispatchPlanRevision && latest.runnerMode === 'parallel'
      const changedPlan = latest && latest.planReceipt !== expectedPlan.planReceipt &&
        (!sameGroup || parallelPlanKey(latest) !== parallelPlanKey(expectedPlan, options.reasoningEffort))
      if (!latest || changedPlan || blockedByStaleInputs(latest) || latest.approvedAt === undefined || latest.approvedAt !== task.approvedAt ||
          latest.approvalDigest !== task.approvalDigest || latest.runnerMode !== task.runnerMode || latest.taskKind !== task.taskKind ||
          latest.workspaceId !== task.workspaceId || latest.handover?.workspaceId !== task.handover?.workspaceId ||
          requiresPermissionConfirmation(latest, this.sessionDefaultPermission) ||
          latest.runScope?.id !== task.runScope?.id || latest.runScope?.finishedAt !== undefined ||
          latest.archivedAt !== undefined || (!sameGroup && (latest.phase !== task.phase || latest.subPhase !== task.subPhase ||
          latest.planRevision !== task.planRevision)) || latest.workspacePath !== task.workspacePath ||
          ((parallel || task.runScope) && !availableSteps(latest).some((s) => s.id === (subgoal ?? nextStep)?.id))) {
        throw new DomainError('dispatch-changed', 'Task approval or execution settings changed. Review the current card.')
      }
      if (targetConvId) assertConversationFree(this.db, targetConvId, executionId)
      if (deferGroup && subgoal && !executionConflict(latest, subgoal)) {
        deferBranch(subgoal, false)
        return false
      }
      if (baton) reserveBaton(this.db, baton, latest, executionId, startedAt)
      else cancelBatons(this.db, taskId, startedAt, subgoal?.id)
      if (executionConflict(latest, subgoal)) {
        throw new DomainError('execution-open', 'Task already has an open running execution.')
      }
      if (dispatchLockPath) {
        try {
          writeFileSync(dispatchLockPath, String(process.pid), 'utf8')
        } catch {
          // best-effort advisory lock
        }
      }
      const rec = reconcilePhaseStatus('active', 'running')
      this.db.db
        .prepare(
          `INSERT INTO task_executions (
            id, task_id, subgoal_id, conversation_id, workspace_id, started_at,
            initiated_by, rework_instructions, frozen_at, plan_revision, contract_snapshot_json, requested_model, continuation_count, isolation_json, run_scope
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          executionId,
          taskId,
          subgoal?.id ?? null,
          null,
          projectId ?? task.workspaceId ?? null,
          startedAt,
          options.initiatedBy ?? source,
          action === 'rework' ? options.reworkInstructions!.trim() : null,
          task.freeze?.frozenAt ?? null,
          dispatchPlanRevision,
          JSON.stringify(contractSnapshot),
          requestedModel || 'host-default',
          baton?.payload.continuationCount ?? 0,
          isolation ? JSON.stringify(isolation) : null,
          task.runScope ? JSON.stringify(task.runScope) : null,
        )

      this.db.db
        .prepare(
          'UPDATE tasks SET phase = ?, sub_phase = ?, status = ?, blocked_reason = NULL, reasoning_effort = COALESCE(?, reasoning_effort), plan_revision = ?, updated_at = ? WHERE id = ?',
        )
        .run(rec.phase, rec.subPhase, rec.status, options.reasoningEffort?.trim() || null, dispatchPlanRevision, startedAt, taskId)

      if (subgoal && subgoal.status === 'open') {
        this.db.db.prepare("UPDATE task_subgoals SET status = 'in_progress' WHERE id = ? AND task_id = ?").run(subgoal.id, taskId)
      }
      this.notifyRevision()
      return true
    })
    this.syncTaskSpaceProjection(taskId)
    if (!reserved) throw new DomainError('question-pending', 'The branch will resume after the pending answer.')

    const isCurrentLaunch = (afterReply = false) => this.db.db.prepare(`SELECT 1 FROM tasks t
      JOIN task_executions e ON t.id=e.task_id WHERE e.id=? AND e.ended_at IS NULL
        AND t.approved_at=? AND t.archived_at IS NULL AND t.phase NOT IN ('closed','on_hold')
        AND (? OR (t.phase='active' AND t.sub_phase IN ('running','working')))`)
      .get(executionId, task.approvedAt!, afterReply ? 1 : 0)
    const attachConversation = (convId: string, now: number) => {
      assertConversationFree(this.db, convId, executionId)
      this.db.db.prepare('UPDATE task_executions SET conversation_id = ? WHERE id = ?').run(convId, executionId)
      this.db.db
        .prepare(
          `INSERT INTO task_conversations (task_id, subgoal_id, conversation_id, role, workspace_id, linked_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(task_id, subgoal_id, conversation_id) DO UPDATE SET linked_at = excluded.linked_at`,
        )
        .run(taskId, subgoal?.id ?? '', convId, subgoal ? 'worker' : 'primary', projectId ?? task.workspaceId ?? null, now)
    }
    const releaseStep = () => {
      if (subgoal?.status === 'open') {
        this.db.db.prepare("UPDATE task_subgoals SET status='open' WHERE task_id=? AND id=? AND status='in_progress'")
          .run(taskId, subgoal.id)
      }
    }
    // Park only a reservation that has never reached the host. A real launch
    // already in flight when a sibling asks must keep its execution and link.
    const deferIfWaiting = (step: SubgoalRecord) => this.db.inTransaction(() => {
      const current = this.db.getTask(taskId)
      if (!current || current.phase !== 'needs_you' || current.subPhase !== 'needs_input' || !askingExecution(current) ||
          !isCurrentLaunch(true) || current.planRevision !== dispatchPlanRevision || current.runnerMode !== 'parallel' ||
          current.runScope?.id !== task.runScope?.id || current.runScope?.finishedAt !== undefined) return false
      const removed = this.db.db.prepare(`DELETE FROM task_executions WHERE task_id=? AND subgoal_id=? AND id=?
        AND conversation_id IS NULL AND ended_at IS NULL`).run(taskId, step.id, executionId)
      if (!removed.changes) return false
      releaseStep()
      deferBranch(step, true)
      return true
    })
    // A task can be paused, revoked, closed or retried while a launch is queued
    // or while the host is responding. Never overwrite a settled execution.
    let hostResponded = false
    const endLaunch = (message: string, reason: 'failed' | 'abandoned' | 'rescheduled') => {
      const now = this.now()
      this.db.inTransaction(() => {
        if (!hostResponded) discardUnlaunchedTurn(this.db, executionId)
        const current = isCurrentLaunch()
        const cancelled = reason !== 'failed' || !current
        const changed = this.db.db.prepare(`UPDATE task_executions SET ended_at=?, result=?, error=?
          WHERE id=? AND ended_at IS NULL`).run(now, cancelled ? 'cancelled' : 'failed', message, executionId)
        if (!changed.changes) return
        const slot = options.scheduleClaim
        const superseded = slot && this.db.db.prepare('SELECT 1 FROM tasks WHERE id=? AND schedule_json IS NOT ?')
          .get(taskId, slot.rule)
        if (parallel || (slot && (reason === 'rescheduled' || superseded))) releaseStep()
        if (current && slot && (reason === 'rescheduled' || superseded)) {
          // The previous slot can fail after a replacement has been saved. Preserve the
          // execution outcome, but don't block the replacement or disturb active siblings.
          const rec = reconcilePhaseStatus(slot.phase, slot.subPhase)
          this.db.db.prepare(`UPDATE tasks SET phase=?, sub_phase=?, status=?, blocked_reason=?, updated_at=?
            WHERE id=? AND NOT EXISTS (SELECT 1 FROM task_executions WHERE task_id=? AND ended_at IS NULL)`)
            .run(rec.phase, rec.subPhase, rec.status, slot.blockedReason ?? null, now, taskId, taskId)
        } else if (current) {
          const abandoned = reason === 'abandoned'
          const rec = abandoned ? reconcilePhaseStatus('on_hold', 'paused') : reconcilePhaseStatus('needs_you', 'blocked')
          if (abandoned) this.suspendPendingWork(taskId, now, source, rec.phase)
          this.db.db.prepare('UPDATE tasks SET phase=?, sub_phase=?, status=?, blocked_reason=?, updated_at=? WHERE id=?')
            .run(rec.phase, rec.subPhase, rec.status, message, now, taskId)
          if (!abandoned) this.clearSnoozeForTask(taskId, now)
        }
        this.appendEvent(taskId, cancelled ? 'dispatch_cancelled' : 'dispatch_failed', source,
          { executionId, error: message }, { subgoalId: subgoal?.id, createdAt: now })
        this.notifyRevision()
      })
      this.syncTaskSpaceProjection(taskId)
    }

    return new Promise((resolve, reject) => {
      this.admissionQueue.enqueue({
        groupId: runGroupId,
        start: async () => {
          try {
            if (options.scheduleClaim) assertScheduleClaim(this.db.getTask(taskId), options.scheduleClaim, this.now())
            if (!isCurrentLaunch()) {
              if (parallel && subgoal && deferIfWaiting(subgoal)) {
                this.syncTaskSpaceProjection(taskId)
                reject(new DomainError('question-pending', 'The branch will resume after the pending answer.'))
                return
              }
              if (!isCurrentLaunch()) throw new DomainError('dispatch-changed', 'The execution is no longer approved.')
            }
            const governanceConfig = this.getConversationGovernanceConfig()
            const baseTitle = subgoal ? `${task.title} · ${subgoal.title}` : task.title
            const launchTitle = governanceConfig.autoRename
              ? formatGovernedConversationTitle(task.title, subgoal?.title, governanceConfig.titlePrefix)
              : baseTitle
            const launchTags = governanceConfig.autoTag
              ? buildGovernedConversationTags(task)
              : task.tags.length > 0
                ? task.tags.map((t) => t.name)
                : undefined

            // A prior turn in a reused chat can still emit Stop or ask_question
            // while waiting for a free slot. Accept callbacks only from send onward.
            if (targetConvId) {
              const target = targetConvId
              this.db.inTransaction(() => {
                if (!isCurrentLaunch()) throw new DomainError('dispatch-changed', 'The execution is no longer approved.')
                attachConversation(target, this.now())
                this.notifyRevision()
              })
            }
            const launchResult =
              action === 'new'
                ? await this.agentBridge.startConversation({
                    prompt: promptText,
                    title: launchTitle,
                    model: requestedModel,
                    profile: options.profile ?? task.handover?.mode ?? task.mode,
                    projectId,
                    tags: launchTags,
                  })
                : await this.agentBridge.sendMessage({
                    conversationId: targetConvId!,
                    message: promptText,
                    title: baseTitle,
                    projectId,
                  })

            hostResponded = true
            const convId = launchResult.conversationId
            const now = this.now()
            const linked = this.db.inTransaction(() => {
              if (!isCurrentLaunch(true)) {
                // A resumed conversation can settle through a hook before sendMessage returns.
                if (targetConvId !== convId || !this.db.db.prepare(
                  "SELECT 1 FROM task_executions WHERE id=? AND conversation_id=? AND result='succeeded' AND ended_at IS NOT NULL",
                ).get(executionId, convId)) {
                  bindWithdrawnTurn(this.db, executionId, convId)
                  return false
                }
              } else if (targetConvId !== convId) attachConversation(convId, now)
              this.appendEvent(
                taskId,
                action === 'new' ? 'task_dispatched' : action === 'rework' ? 'task_reworked' : 'task_resumed',
                source,
                { executionId, conversationId: convId, projectId, subgoalId: subgoal?.id, worktreePath: activeWorktreePath },
                { subgoalId: subgoal?.id, conversationId: convId, createdAt: now },
              )
              this.notifyRevision()
              return true
            })
            if (!linked) throw new DomainError('dispatch-changed', 'The task changed while the host was responding.')
            this.syncTaskSpaceProjection(taskId)

            if (
              action === 'new' &&
              typeof this.agentBridge.updateConversation === 'function' &&
              SAFE_CONVERSATION_ID_RE.test(convId)
            ) {
              const annotations = buildDispatchGovernanceAnnotations(task, subgoal, governanceConfig)
              if (Object.keys(annotations).length > 0) {
                try {
                  await this.agentBridge.updateConversation(convId, annotations)
                } catch {
                  // Fault-tolerant degradation: never block dispatch if LS < 2.35 or unreachable
                }
              }
            }

            resolve({ task: this.getTask(taskId)!, executionId, conversationId: convId, action })
          } catch (err) {
            try {
              endLaunch(err instanceof Error ? err.message : String(err),
                err instanceof DomainError && err.code === 'schedule-changed' ? 'rescheduled' : 'failed')
            } finally { reject(err) }
          } finally {
            releaseDispatchLock()
          }
        },
        abandon: () => {
          try {
            endLaunch('Queue drained before launch', 'abandoned')
          } finally {
            releaseDispatchLock()
            reject(new DomainError('launch-abandoned', 'Launch abandoned because queue drained.'))
          }
        },
      })
    })
  }

  async getTaskWorktreeDiff(taskId: string): Promise<WorktreeDiffResult | WorktreeErrorResult> {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    if (!task.worktreePath) {
      throw new DomainError('no-worktree', `Task '${taskId}' does not have an attached git worktree.`)
    }
    return getWorktreeDiffHelper(task.worktreePath)
  }

  /**
   * Dispatch an on-demand, strictly read-only independent adversarial review conversation
   * (`role: 'reviewer'`, `mode: 'new'`) without overwriting the primary execution record or phase.
   */
  async dispatchAdversarialReview(
    taskId: string,
    options: ReviewOptions = {},
    baton?: Baton,
  ): Promise<{ ok: true; task: TaskRecord; conversationId: string }> {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    if (options.planReceipt !== undefined) checkDisplayedPlan(task, options.planReceipt)
    if (task.archivedAt !== undefined) throw new DomainError('task-archived', 'Cannot review an archived task.')
    if (options.subgoalId) assertSelectedStep(task, options.subgoalId)
    requireInQueue(task)
    if (task.approvedAt === undefined) throw new DomainError('draft-not-approved', 'Approve the draft before launching review.')
    const step = options.subgoalId ? task.subgoals.find((s) => s.id === options.subgoalId) : undefined
    if (options.subgoalId && (!baton || !step || step.status !== 'verifying' || step.lastGateReceipt?.reviewState !== 'pending')) {
      throw new DomainError('review-required', 'Submit this step to the review queue first.')
    }
    if (task.phase === 'closed' || task.phase === 'on_hold' || blockedByStaleInputs(task)) {
      throw new DomainError('review-changed', 'Resume or refresh the current task before requesting review.')
    }
    const request = claimReviewLaunch(this.db, task, baton, this.now(), options.planReceipt)
    try {
      return await this.launchReview(task, options, request, step, baton)
    } finally {
      request.release()
    }
  }

  private async launchReview(
    task: TaskRecord, options: ReviewOptions, request: ReturnType<typeof claimReviewLaunch>,
    step?: SubgoalRecord, baton?: Baton,
  ): Promise<{ ok: true; task: TaskRecord; conversationId: string }> {
    const taskId = task.id
    const requestedModel = options.model?.trim() || task.model?.trim() || this.defaultModel

    const source = options.source ?? 'ui'
    const workspaces = this.listWorkspaces()
    const projectId = task.handover?.workspaceId
      ? matchProjectIdForWorkspace(task.handover.workspaceId, undefined, workspaces)
      : matchProjectIdForWorkspace(task.workspaceId, task.workspacePath, workspaces)

    const worktreeDiff = task.worktreePath
      ? await getWorktreeDiffHelper(task.worktreePath).catch(() => undefined)
      : undefined
    const promptText = buildAdversarialReviewPrompt(task, {
      ...(worktreeDiff && worktreeDiff.ok
        ? { worktreeStatus: worktreeDiff.status, worktreeDiff: worktreeDiff.diff }
        : {}),
      extraInstruction: step ? [
        reviewInstructions(task, step),
        ...[step.id, ...step.dependencies].flatMap((id) => {
          const dir = isolationRoot(stepIsolation(task, id))
          return dir ? ['Read-only evidence for ' + id + ': ' + dir] : []
        }),
      ].join('\n') : options.extraInstruction,
    })

    const governanceConfig = this.getConversationGovernanceConfig()
    const reviewBaseTitle = `Review: ${task.title}`
    const launchTitle = governanceConfig.autoRename
      ? formatGovernedConversationTitle(reviewBaseTitle, undefined, governanceConfig.titlePrefix)
      : `[Review] ${task.title}`
    const launchTags = governanceConfig.autoTag
      ? buildGovernedConversationTags(task)
      : task.tags.length > 0
        ? task.tags.map((t) => t.name)
        : undefined

    const attach = (conversationId: string) => this.db.inTransaction(() => {
      requireCleanInspector(this.db, conversationId, 'reviewer')
      const now = this.now()
      try {
        const current = request.current()
        if (baton) reserveBaton(this.db, baton, current, conversationId, now)
      } catch (error) {
        if (!(error instanceof DomainError)) throw error
        retireInspector(this.db, conversationId)
        return error
      }
      const review: ConversationReview = {
        requestedModel: requestedModel || 'host-default', planRevision: task.planRevision, round: step?.attemptCount,
        ...(!step ? { inputDigest: request.digest } : {}),
      }
      this.db.db.prepare(
        `INSERT INTO task_conversations (task_id, subgoal_id, conversation_id, role, workspace_id, linked_at, include_in_handoff, review_json, inspection_state)
         VALUES (?, ?, ?, 'reviewer', ?, ?, 0, ?, 'open')`,
      ).run(taskId, step?.id ?? '', conversationId, projectId ?? task.workspaceId ?? null, now, JSON.stringify(review))
      if (step) {
        this.db.db.prepare(`UPDATE task_subgoals SET last_gate_receipt_json=? WHERE task_id=? AND id=? AND status='verifying'`)
          .run(JSON.stringify({ ...step.lastGateReceipt, reviewConversationId: conversationId, requestedModel: review.requestedModel }),
            taskId, step.id)
      }
      this.db.db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now, taskId)
      this.appendEvent(
        taskId,
        'review_dispatched',
        source,
        { conversationId, projectId, worktreePath: task.worktreePath, requestedModel: review.requestedModel },
        { conversationId, subgoalId: step?.id, createdAt: now },
      )
      this.notifyRevision()
    })

    const convId = await this.startAuxiliary(taskId, 'review', async () => {
      this.db.inTransaction(() => request.current())
      const { conversationId } = await this.agentBridge.startConversation({
        prompt: promptText,
        title: launchTitle,
        model: requestedModel,
        projectId,
        tags: launchTags,
      })
      const error = attach(conversationId)
      if (error) throw error
      return conversationId
    })

    this.syncTaskSpaceProjection(taskId)

    if (typeof this.agentBridge.updateConversation === 'function' && SAFE_CONVERSATION_ID_RE.test(convId)) {
      const annotations = buildDispatchGovernanceAnnotations(
        { title: reviewBaseTitle, tags: task.tags },
        undefined,
        governanceConfig,
      )
      if (Object.keys(annotations).length > 0) {
        try {
          await this.agentBridge.updateConversation(convId, annotations)
        } catch {
          // Fault-tolerant degradation
        }
      }
    }

    return { ok: true, task: this.getTask(taskId)!, conversationId: convId }
  }

  private failReviewLaunch(
    taskId: string, subgoalId: string, reason: string, conversationId?: string,
    launch?: { baton: Baton; error: unknown },
  ): void {
    this.db.inTransaction(() => {
      // A pause or retry can replace the request while the older host call fails.
      if (launch && !failBaton(this.db, launch.baton, this.now(), launch.error)) return
      const result = this.db.db.prepare(`UPDATE task_subgoals SET status='open',
          last_gate_receipt_json=json_set(last_gate_receipt_json, '$.reviewState','rejected', '$.summary',?)
        WHERE task_id=? AND id=? AND status='verifying' AND json_extract(last_gate_receipt_json,'$.reviewState')='pending'
          AND COALESCE(json_extract(last_gate_receipt_json,'$.reviewConversationId'),'')=?`)
        .run(reason, taskId, subgoalId, conversationId ?? '')
      if (result.changes) {
        this.db.db.prepare("UPDATE tasks SET phase='needs_you', sub_phase='blocked', status='in_progress', blocked_reason=?, updated_at=? WHERE id=? AND sub_phase='verifying'")
          .run(reason, this.now(), taskId)
        this.appendEvent(taskId, 'review_interrupted', 'hook', { reason }, { subgoalId, conversationId })
        this.notifyRevision()
      }
    })
  }

  async mergeAcceptedWork(
    taskId: string, includeChanges = false, planReceipt?: string | null,
  ): Promise<{ task: TaskRecord; commit: string; branches: string[] }> {
    this.flushHookEffects()
    const task = this.taskForCardAction(taskId, planReceipt)
    const accepted = acceptedWorktrees(task)
    if (!task.workspacePath || !accepted.length) {
      throw new DomainError('acceptance-required', 'Accept the latest work on the current steps before merging.')
    }
    const result = await mergeAcceptedBranches(task.workspacePath, accepted.map(e => e.isolation), includeChanges,
      undefined, () => this.taskForCardAction(taskId, task.planReceipt)).catch(error => {
        if (error instanceof DomainError) throw error
        throw new DomainError('worktree-merge-failed', error instanceof Error ? error.message : String(error))
      })
    const now = this.now()
    this.db.inTransaction(() => {
      for (const e of accepted) {
        if (result.branches.includes(e.isolation.worktreeBranch)) {
          this.db.db.prepare('UPDATE task_executions SET isolation_json=? WHERE id=?')
            .run(JSON.stringify({ ...e.isolation, mergedAt: now, mergedCommit: result.commit }), e.id)
        }
      }
      this.appendEvent(taskId, 'worktrees_merged', 'ui', result, { createdAt: now })
      this.notifyRevision()
    })
    return { ...result, task: this.getTask(taskId)! }
  }

  async cleanupTaskWorktree(
    taskId: string, force = false, source: MutationSource = 'ui', planReceipt?: string | null,
  ): Promise<TaskRecord> {
    this.flushHookEffects()
    const idleTask = (receipt?: string | null) => this.db.inTransaction(() => {
      const current = this.taskForCardAction(taskId, receipt)
      if (current.worktreePath && this.hasPendingAssignment(current)) {
        throw new DomainError('worktree-busy', 'Finish the running execution or check before removing its worktree.')
      }
      return current
    })
    const task = idleTask(planReceipt)
    if (!task.worktreePath) return task
    const res = await cleanupWorktreeHelper(task.workspacePath, task.worktreePath, task.worktreeBranch, force,
      undefined, () => idleTask(task.planReceipt))
    if (!res.ok) {
      throw new DomainError('worktree-cleanup-failed', res.message)
    }
    const now = this.now()
    this.db.inTransaction(() => {
      this.db.db
        .prepare('UPDATE tasks SET worktree_path = NULL, worktree_branch = NULL, updated_at = ? WHERE id = ? AND worktree_path = ?')
        .run(now, taskId, task.worktreePath!)
      this.appendEvent(
        taskId,
        'worktree_cleaned',
        source,
        { removedPath: res.removedPath, branchDeleted: res.branchDeleted },
        { createdAt: now },
      )
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  settleExecution(
    taskId: string,
    outcome: ExecutionOutcome,
    options: { executionId?: string; summary?: string; error?: string; targetPhase?: TaskPhase; force?: boolean; source?: MutationSource } = {},
  ): TaskRecord {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    const now = this.now()
    if (!['succeeded', 'failed', 'cancelled'].includes(outcome) || (options.targetPhase && !isTaskPhase(options.targetPhase))) {
      throw new DomainError('invalid-outcome', 'Supply a valid execution outcome and target phase.')
    }
    const open = task.executions.filter((e) => e.endedAt === undefined)
    if (options.executionId === undefined && open.length > 1) {
      throw new DomainError('execution-ambiguous', 'Choose the specific running step to settle.')
    }
    const targetExec = options.executionId === undefined ? open[0] : open.find((e) => e.id === options.executionId)
    if (!targetExec) throw new DomainError('execution-changed', 'The selected execution is no longer running.')
    if (outcome === 'succeeded' && !targetExec.conversationId) {
      throw new DomainError('launch-pending', 'Wait for the host to start the conversation before recording success.')
    }

    const nextPhase =
      options.targetPhase ??
      (outcome === 'cancelled'
        ? 'on_hold'
        : 'needs_you')
    const nextSubPhase: TaskSubPhase =
      nextPhase === 'closed'
        ? outcome === 'cancelled'
          ? 'cancelled'
          : 'done'
        : outcome === 'cancelled'
          ? 'paused'
          : outcome === 'failed'
            ? 'blocked'
            : task.subgoalRollup.readyForReview
              ? 'review'
              : 'needs_input'
    const rec = reconcilePhaseStatus(nextPhase, nextSubPhase)
    if (rec.phase === 'closed' && rec.subPhase !== 'cancelled') {
      checkResearchGroup(task, Boolean(options.force))
      const gate = canCloseTaskWithSubgoals(task.subgoals, Boolean(options.force))
      if (!gate.allowed) {
        throw new DomainError('required-subgoals-open', gate.reason)
      }
    }
    const completedAt = rec.phase === 'closed' ? (task.completedAt ?? now) : null
    const rawCleanSummary = sanitizeExecutionSummary(options.summary, 240)
    const cleanSummary = rawCleanSummary && !isSystemReviewBoilerplate(rawCleanSummary) ? rawCleanSummary : undefined
    const blockedReason = options.error?.trim() ? options.error.trim() : null

    this.db.inTransaction(() => {
      const updated = this.db.db.prepare(`UPDATE task_executions SET ended_at=?, result=?, error=?, summary=COALESCE(?,summary)
        WHERE task_id=? AND id=? AND ended_at IS NULL AND EXISTS (
          SELECT 1 FROM tasks WHERE id=? AND phase=? AND sub_phase=? AND archived_at IS NULL)`)
        .run(now, outcome, options.error ?? null, cleanSummary ?? null, taskId, targetExec.id, taskId, task.phase, task.subPhase)
      if (!updated.changes) throw new DomainError('execution-changed', 'The selected execution changed before settlement.')
      releaseUnstartedStep(this.db, taskId, targetExec)
      const others = this.db.db.prepare('SELECT 1 FROM task_executions WHERE task_id=? AND ended_at IS NULL').get(taskId)
      if (others && options.executionId === undefined) throw new DomainError('execution-ambiguous', 'Select a specific running step.')
      if (others && options.targetPhase) throw new DomainError('execution-open', 'Wait for the other running steps before changing phase.')
      // A successful worker exit must leave existing handoffs and sibling branches intact.
      const keepPhase = outcome === 'succeeded' && !options.targetPhase &&
        (others || task.phase !== 'active' || task.subPhase === 'verifying')
      if (!keepPhase && (rec.phase === 'on_hold' || rec.phase === 'closed' || task.subPhase === 'verifying')) {
        this.suspendPendingWork(taskId, now, options.source ?? 'ui', rec.phase)
      }
      // Mirror the distilled conclusion onto the conversation capsule so the
      // next dispatch can carry it without reading the whole transcript.
      if (targetExec.conversationId && cleanSummary) {
        this.syncExecutionSummaryToConversation(
          taskId,
          targetExec.conversationId,
          targetExec.subgoalId,
          cleanSummary,
          outcome === 'succeeded',
        )
      }
      if (keepPhase) {
        this.db.db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(now, taskId)
        if (others && targetExec.pendingQuestions?.length) this.restoreRunningSiblings(taskId, now)
      } else {
        this.db.db.prepare('UPDATE tasks SET phase=?, sub_phase=?, status=?, blocked_reason=?, completed_at=?, updated_at=? WHERE id=?')
          .run(rec.phase, rec.subPhase, rec.status, blockedReason, completedAt, now, taskId)
        if (rec.phase === 'needs_you') this.clearSnoozeForTask(taskId, now)
        if (rec.phase === 'closed') this.stopScheduleOnClose(taskId, task.schedule, now)
      }
      this.appendEvent(
        taskId,
        'execution_settled',
        options.source ?? 'ui',
        { executionId: targetExec.id, outcome, error: options.error, summary: cleanSummary },
        { createdAt: now },
      )
      this.notifyRevision()
    })

    if (targetExec.pendingQuestions?.length) requestBatonWake(this.db.dbPath)
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  // --- Schedule & Reminders ---
  /** Closing a task is the explicit "finish and stop repeating" action. */
  private stopScheduleOnClose(taskId: string, schedule: ScheduleRule | undefined, now: number): void {
    if (!schedule || (!schedule.enabled && schedule.snoozedReminderAt === undefined && !schedule.deferredDispatch && !schedule.deferredReminder)) return
    const stopped: ScheduleRule = {
      ...cleanScheduleTransient(schedule),
      deferredDispatch: undefined,
      deferredReminder: undefined,
      enabled: false,
      snoozedReminderAt: undefined,
      nextRunAt: undefined,
      endedAt: now,
      endedReason: 'closed',
    }
    this.db.db.prepare('UPDATE tasks SET schedule_json = ? WHERE id = ?').run(JSON.stringify(stopped), taskId)
  }

  private advanceScheduleNextRun(sched: ScheduleRule, fromMs: number, zone: string): number | undefined {
    if (sched.mode === 'cron' && sched.cron) {
      return nextRuleAtMs(sched, fromMs, zone)
    }
    if (sched.mode === 'after_completion') {
      return undefined
    }
    return undefined
  }

  /** Call inside the same transaction as the schedule claim. A due human step
   * consumes one round without launching an agent or recording a launch failure. */
  private startScheduledHumanTurn(taskId: string, now: number, source: MutationSource, scheduledFor = now): boolean {
    const task = this.db.getTask(taskId)!
    if (task.phase !== 'todo' || task.subPhase !== 'ready' || hasOpenExecution(task) || task.research?.group) return false
    const step = nextHumanTurn(task)
    if (!step) return false
    this.syncAppointment(taskId, now, source, undefined, { step, at: scheduledFor })
    return true
  }

  /** A second process can edit the schedule after the initial read. Recheck under
   * the same writer lock that advances this slot and delivers its reminder. */
  private recordScheduleAction(
    task: TaskRecord, rule: ScheduleRule, now: number, source: MutationSource,
    event: 'schedule_cycle_skipped' | 'schedule_missed_dismissed' | 'schedule_run_now' | 'schedule_caught_up',
    payload: Record<string, unknown>,
  ): boolean {
    const handled = this.db.inTransaction(() => {
      const live = this.db.getTask(task.id)
      checkDisplayedSchedule(live, task.scheduleReceipt ?? null)
      this.db.db.prepare('UPDATE tasks SET schedule_json=?, updated_at=? WHERE id=?')
        .run(JSON.stringify(rule), now, task.id)
      this.appendEvent(task.id, event, source, payload, { createdAt: now })
      const starting = event === 'schedule_run_now' || event === 'schedule_caught_up'
      if (starting && rule.action === 'remind') {
        this.markScheduledReminder(live!, now, source)
        return true
      }
      const at = event === 'schedule_caught_up' ? live?.schedule?.missedSlotAt : now
      const human = starting && this.startScheduledHumanTurn(task.id, now, source, at)
      this.notifyRevision()
      return human
    })
    this.syncTaskSpaceProjection(task.id)
    return handled
  }

  private async startManualSchedule(
    task: TaskRecord, nextRule: ScheduleRule, now: number, source: MutationSource,
    event: 'schedule_run_now' | 'schedule_caught_up', payload: Record<string, unknown>,
  ): Promise<TaskRecord> {
    const previous = task.schedule!
    const dispatch = previous.action !== 'remind'
    if (dispatch) {
      if (hasOpenExecution(task)) throw new DomainError('execution-open', 'Task already has an open running execution.')
      requireInQueue(task)
      requireWholePlan(task)
      if (task.approvedAt === undefined || task.taskKind === 'human') {
        throw new DomainError('draft-not-approved', 'Only approved agent tasks can be scheduled for execution.')
      }
      if (requiresPermissionConfirmation(task, this.sessionDefaultPermission)) {
        throw new DomainError('confirmation-required', 'Elevated permission requires human confirmation in the board UI before dispatch.')
      }
      if (deferScheduledDispatch(task, now) || task.phase === 'closed') {
        throw new DomainError('schedule-changed', 'Check the current task before starting a scheduled session.')
      }
    }
    if (this.recordScheduleAction(task, nextRule, now, source, event, payload)) return this.getTask(task.id)!
    const scheduleClaim: ScheduleClaim = {
      rule: JSON.stringify(nextRule), tick: now, phase: task.phase, subPhase: task.subPhase,
      approvedAt: task.approvedAt, blockedReason: task.blockedReason,
    }
    const mode = previous.sessionMode ?? (event === 'schedule_caught_up' && previous.mode === 'once' ? 'auto' : 'new')
    try {
      await this.dispatchTask(task.id, { mode, source, initiatedBy: source, scheduleClaim })
    } catch (error) {
      // A rejected reservation did not spend a run. Do not resurrect a timer that
      // was cleared or replaced while the host was busy.
      this.db.inTransaction(() => {
        const current = this.db.getTask(task.id)
        if (!current || current.phase === 'closed' || JSON.stringify(current.schedule) !== scheduleClaim.rule) return
        this.db.db.prepare('UPDATE tasks SET schedule_json=?, updated_at=? WHERE id=?')
          .run(JSON.stringify(previous), this.now(), task.id)
        this.appendEvent(task.id, 'schedule_launch_refunded', source, { event, runCount: previous.runCount })
        this.notifyRevision()
      })
      this.syncTaskSpaceProjection(task.id)
      throw error
    }
    return this.getTask(task.id)!
  }

  private markScheduledReminder(current: TaskRecord, now: number, source: MutationSource): void {
    const taskId = current.id
    // A reminder is not approval. Keep the draft controls and any pending human decision.
    const keepReason = current.approvedAt === undefined || current.subPhase === 'paused' ||
      (current.phase === 'needs_you' && current.subPhase !== 'reminder_due')
    if (!keepReason && (current.phase === 'todo' || current.phase === 'on_hold' || current.phase === 'needs_you')) {
      const rec = reconcilePhaseStatus('needs_you', 'reminder_due')
      this.db.db
        .prepare(
          `UPDATE tasks
           SET phase = ?, sub_phase = ?, status = ?, blocked_reason = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(rec.phase, rec.subPhase, rec.status, 'Scheduled reminder due', now, taskId)
      this.clearSnoozeForTask(taskId, now)
    } else {
      this.db.db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now, taskId)
    }
    this.appendEvent(taskId, 'schedule_reminder_due', source, {}, { createdAt: now })
    this.notifyRevision()
  }

  setTaskSchedule(
    taskId: string,
    patch: ScheduleInputSpec | null,
    source: MutationSource = 'ui',
    receipt?: string | null,
  ): TaskRecord {
    this.flushHookEffects()
    const now = this.now()
    this.db.inTransaction(() => {
      const task = this.db.getTask(taskId)
      if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
      checkDisplayedSchedule(task, receipt)
      if (patch) requireInQueue(task)
      const prior = task.schedule
      const clearHeldTime = () => {
        const owner = prior?.deferredReminder?.reminderStepId
        if (owner) this.db.db.prepare('UPDATE task_subgoals SET reminder_time=NULL, remind_cycle=NULL WHERE id=? AND task_id=?')
          .run(owner, taskId)
      }
      if (patch?.discardDeferredDispatch || patch?.discardDeferredReminder) {
        const personal = patch.discardDeferredReminder === true
        if (!prior || !(personal ? prior.deferredReminder : prior.deferredDispatch) || Object.keys(patch).length !== 1) {
          throw new DomainError('schedule-changed', 'Check the held series before removing it.')
        }
        if (personal) clearHeldTime()
        const schedule = { ...prior, deferredDispatch: undefined, deferredReminder: undefined }
        this.db.db.prepare('UPDATE tasks SET schedule_json=?, updated_at=? WHERE id=?')
          .run(JSON.stringify(schedule), now, taskId)
        this.appendEvent(taskId, 'schedule_updated', source, { schedule, ...(personal ? { discardedReminder: true } : { discardedDispatch: true }) }, { createdAt: now })
        this.notifyRevision()
        return
      }
      const rule = patch === null || patch.clear
        ? undefined : this.buildScheduleRule(patch, now, task.phase, prior)
      const priorStep = prior?.reminderStepId
      const linked = priorStep && task.subgoals.find((s) => s.id === priorStep)
      if (rule?.action === 'remind' && prior && linked && linked.reminderTime &&
          prior.mode === rule.mode && prior.cron === rule.cron && prior.at === rule.at &&
          (prior.timeZone === rule.timeZone || linked.reminderTime === BEFORE_SLOT && rule.mode === 'cron')) {
        // Pausing a slot or editing its catch-up policy must not convert an offset into a fixed clock.
        rule.reminderStepId = linked.id
        rule.appointmentCron = prior.appointmentCron
        rule.atHour = prior.atHour
        rule.atMinute = prior.atMinute
        if (rule.enabled && rule.appointmentCron) rule.nextRunAt = nextRuleAtMs(rule, now)
      } else if (rule?.action === 'remind' && rule.enabled) {
        this.linkScheduleToStep(task, rule)
      }
      if (rule?.action === 'remind' && (prior?.deferredDispatch || prior?.deferredReminder)) {
        // Editing the appointment does not edit the original cadence, counts or limits.
        rule.deferredDispatch = prior.deferredDispatch
        rule.deferredReminder = prior.deferredReminder
        rule.reminderStepId ??= prior.reminderStepId
      } else if (!rule) clearHeldTime()
      if (priorStep && (priorStep !== rule?.reminderStepId ||
          (!rule?.enabled && linked && linked.reminderTime !== BEFORE_SLOT))) {
        this.db.db.prepare('UPDATE task_subgoals SET reminder_time=NULL, remind_cycle=NULL WHERE id=? AND task_id=?')
          .run(priorStep, taskId)
      }
      // A schedule owns its next slot. Only a separately set one-off owns reminder_at.
      this.db.db.prepare('UPDATE tasks SET schedule_json=?, updated_at=? WHERE id=?')
        .run(rule ? JSON.stringify(rule) : null, now, taskId)
      this.appendEvent(taskId, rule ? 'schedule_updated' : 'schedule_cleared', source,
        rule ? { schedule: rule } : {}, { createdAt: now })
      reconcileDueReminder(this.db, taskId)
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  private executionProject(task: TaskRecord) {
    const workspaces = this.listWorkspaces()
    if (task.handover?.workspaceId) {
      const explicitWs = workspaces.find(
        (w) => w.id === task.handover!.workspaceId || w.antigravityProjectId === task.handover!.workspaceId,
      )
      if (!explicitWs) {
        throw new DomainError(
          'unknown-handover-workspace',
          `Handover workspace '${task.handover.workspaceId}' is not registered or discovered.`,
        )
      }
    }
    return task.handover?.workspaceId
      ? matchProjectIdForWorkspace(task.handover.workspaceId, undefined, workspaces)
      : matchProjectIdForWorkspace(task.workspaceId, task.workspacePath, workspaces)
  }

  async dispatchPrepConversation(
    taskId: string,
    input: { prompt: string; subgoalId?: string; source?: MutationSource; planReceipt?: string | null } = { prompt: '' },
  ): Promise<{ task: TaskRecord; conversationId: string }> {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    if (input.planReceipt !== undefined) checkDisplayedPlan(task, input.planReceipt)
    requireInQueue(task)
    if (task.approvedAt === undefined || (task.phase === 'todo' && task.subPhase !== 'ready')) {
      throw new DomainError('draft-not-approved', 'Approve the task before launching preparation.')
    }
    if (task.phase === 'closed' || task.phase === 'on_hold' || task.archivedAt !== undefined) {
      throw new DomainError('prep-inactive', 'Reopen or resume the task before launching preparation.')
    }
    if (requiresPermissionConfirmation(task, this.sessionDefaultPermission)) {
      throw new DomainError('confirmation-required', 'Confirm the task permissions before requesting preparation.')
    }
    const cleanPrompt = input.prompt?.trim()
    if (!cleanPrompt) throw new DomainError('invalid-prep-prompt', 'Preparation prompt must not be blank.')
    const subgoal = input.subgoalId ? task.subgoals.find((s) => s.id === input.subgoalId) : undefined
    if (input.subgoalId && !subgoal) throw new DomainError('subgoal-not-found', 'Select an existing step.')
    if (subgoal) assertSelectedStep(task, subgoal.id)
    const fullPrompt = [
      '# Preparation for a human-owned task',
      'Prepare the requested material only. Do not change the board, mark steps complete or claim execution.',
      'Task: ' + task.title + ' (' + task.id + ')',
      task.description, task.userNotes ? 'Human notes: ' + task.userNotes : '',
      subgoal ? 'Step: ' + subgoal.title : '', subgoal?.detail, subgoal?.stepNote,
      '## Preparation request', cleanPrompt,
    ].filter(Boolean).join('\n')
    const digest = plannerDigest(task)
    const claim = claimCardLaunch(this.db, taskId, 'prep', this.now())
    const changed = () => new DomainError('prep-changed', 'The request changed. Review the latest task before preparing.')
    const current = () => {
      const live = this.db.getTask(taskId)
      return live && live.archivedAt === undefined && live.phase === task.phase && live.subPhase === task.subPhase &&
        (input.planReceipt === undefined || live.planReceipt === input.planReceipt) &&
        live.approvedAt === task.approvedAt && live.mode === task.mode && plannerDigest(live) === digest &&
        !requiresPermissionConfirmation(live, this.sessionDefaultPermission) && claim.active()
    }
    try {
      const conversationId = await this.startAuxiliary(taskId, 'prep', async () => {
        const projectId = this.executionProject(task)
        if (!this.db.inTransaction(current)) throw changed()
        const reply = await this.agentBridge.startConversation({
          prompt: fullPrompt, title: '[Prep] ' + task.title, projectId,
          model: task.model || this.defaultModel, profile: task.mode,
        })
        const attached = this.db.inTransaction(() => {
          const { conversationId } = reply
          requireCleanInspector(this.db, conversationId, 'prep')
          if (!current()) {
            retireInspector(this.db, conversationId)
            return false
          }
          const now = this.now()
          this.db.db.prepare(`INSERT INTO task_conversations
            (task_id, subgoal_id, conversation_id, role, workspace_id, linked_at, summary, inspection_state)
            VALUES (?, ?, ?, 'prep', ?, ?, ?, 'open')`)
            .run(taskId, subgoal?.id ?? '', conversationId, projectId ?? task.workspaceId ?? null, now, cleanPrompt.slice(0, 180))
          this.appendEvent(taskId, 'prep_conversation_started', input.source ?? 'ui', { conversationId },
            { conversationId, subgoalId: subgoal?.id, createdAt: now })
          this.notifyRevision()
          return true
        })
        if (!attached) throw changed()
        return reply.conversationId
      })
      this.syncTaskSpaceProjection(taskId)
      return { task: this.getTask(taskId)!, conversationId }
    } finally {
      claim.release()
    }
  }

  completeScheduleCycle(
    taskId: string,
    options: { force?: boolean; note?: string; planReceipt?: string } = {},
    source: MutationSource = 'ui',
    receipt?: string | null,
  ): TaskRecord {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    checkDisplayedSchedule(task, receipt)
    if (options.planReceipt !== undefined) checkDisplayedPlan(task, options.planReceipt)
    if (task.archivedAt !== undefined) throw new DomainError('task-archived', 'Restore archived task before completing a cycle.')
    if (!task.schedule) throw new DomainError('invalid-schedule', 'Task does not have an active schedule.')

    if (!humanSource(source)) throw new DomainError('human-override-required', 'Only a person can accept a recurring task.')
    if (task.approvedAt === undefined || (task.phase === 'todo' && task.subPhase !== 'ready')) {
      throw new DomainError('draft-not-approved', 'Approve the draft before accepting a round.')
    }
    if (task.phase === 'closed' || task.phase === 'on_hold' || task.schedule.deferredDispatch) {
      throw new DomainError('schedule-inactive', 'Resume the task or finish the human handoff before accepting a round.')
    }
    requireInQueue(task)
    requireWholePlan(task)
    if (hasOpenExecution(task) && !options.force) {
      throw new DomainError('execution-open', 'Cannot complete cycle while an execution is still running (settle or force first).')
    }
    checkResearchGroup(task, Boolean(options.force))
    const gate = canCloseTaskWithSubgoals(task.subgoals, Boolean(options.force))
    if (!gate.allowed) {
      throw new DomainError('required-subgoals-open', gate.reason)
    }

    const now = this.now()
    const sched = task.schedule.deferredReminder ?? task.schedule
    const nextRule = scheduleAfterAcceptance(sched, now)
    // Preserve the decision and its evidence in history while releasing per-round state.
    const checks = task.subgoals
      .filter(s => s.attemptCount || s.lastGateReceipt || s.reviewLedger || s.inputFingerprints || s.staleInputs)
      .map(s => ({
        id: s.id, attemptCount: s.attemptCount, receipt: s.lastGateReceipt, ledger: s.reviewLedger,
        inputs: s.inputFingerprints, staleInputs: s.staleInputs,
      }))

    const reconciled = reconcilePhaseStatus('todo', 'ready')
    const clearStaleDue = task.dueAt !== undefined && task.dueAt <= now

    this.db.inTransaction(() => {
      const live = this.db.getTask(taskId)
      checkDisplayedSchedule(live, task.scheduleReceipt ?? null)
      if (!live || live.archivedAt !== undefined || live.approvedAt !== task.approvedAt ||
          live.planRevision !== task.planRevision || JSON.stringify(live.schedule) !== JSON.stringify(task.schedule)) {
        throw new DomainError('schedule-changed', 'Review the latest cycle before accepting it.')
      }
      checkDisplayedPlan(live, task.planReceipt ?? null)
      if (hasOpenExecution(live) && !options.force) throw new DomainError('execution-open', 'Wait for the current execution.')
      this.suspendPendingWork(taskId, now, source, 'todo')
      if (hasOpenExecution(live)) withdrawExecutions(this.db, taskId, now, 'Cycle accepted before the worker finished.')
      this.db.db.prepare(`UPDATE task_subgoals SET status='open', closed_at=NULL, attempt_count=0,
        last_gate_receipt_json=NULL, review_ledger_json=NULL, input_fingerprints_json=NULL, stale_inputs_json=NULL,
        gate_lease=NULL, gate_started_at=NULL WHERE task_id=?`).run(taskId)
      this.db.db
        .prepare(
          `UPDATE tasks
           SET phase = ?, sub_phase = ?, status = ?,
               blocked_reason = NULL,
               completed_at = NULL,
               due_at = CASE WHEN ? THEN NULL ELSE due_at END,
               plan_revision = plan_revision + 1,
               schedule_json = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          reconciled.phase,
          reconciled.subPhase,
          reconciled.status,
          clearStaleDue ? 1 : 0,
          JSON.stringify(nextRule),
          now,
          taskId,
        )
      this.appendEvent(
        taskId,
        'cycle_accepted',
        source,
        {
          round: sched.runCount,
          planRevision: task.planRevision,
          ...(checks.length ? { checks } : {}),
          nextRunAt: nextRule.nextRunAt,
          ...(options.note?.trim() ? { note: options.note.trim() } : {}),
        },
        { createdAt: now },
      )
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    const updated = this.getTask(taskId)!
    const reusesAcrossCycles = sched.sessionMode === 'auto' && task.reuseSession
    if (!reusesAcrossCycles) {
      this.scheduleArchiveConversationsForTasks([updated], {
        excludeTaskIdsFromOpenCheck: new Set([taskId]),
      })
    }
    return updated
  }

  async handleMissedSchedule(
    taskId: string,
    action: 'run' | 'skip',
    source: MutationSource = 'ui',
    receipt?: string | null,
  ): Promise<TaskRecord> {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    checkDisplayedSchedule(task, receipt)
    if (task.archivedAt !== undefined) throw new DomainError('task-archived', 'Restore archived task first.')
    const sched = task.schedule
    if (!sched) throw new DomainError('invalid-schedule', 'Task does not have a schedule.')
    if (sched.missedSlotAt === undefined && sched.skippedReason !== 'missed') {
      if (action === 'skip') return task
      throw new DomainError('schedule-changed', 'This schedule no longer has a missed occurrence.')
    }
    const now = this.now()
    const zone = sched.timeZone ?? resolveHostTimeZone()

    if (action === 'skip') {
      const updated = cleanScheduleTransient(sched)
      if (sched.mode === 'once') {
        updated.enabled = false
        updated.nextRunAt = undefined
        updated.endedAt = sched.endedAt ?? now
        updated.endedReason = 'skipped'
      } else if (sched.mode === 'after_completion') {
        if (updated.nextRunAt !== undefined && updated.nextRunAt <= now) {
          updated.nextRunAt = undefined
        }
      } else if (sched.mode === 'cron' && sched.cron) {
        if (updated.enabled && (updated.nextRunAt === undefined || updated.nextRunAt <= now)) {
          const future = nextRuleAtMs(sched, now, zone)
          if (future !== undefined) {
            updated.nextRunAt = future
          } else {
            updated.enabled = false
            updated.nextRunAt = undefined
            updated.endedAt = now
            updated.endedReason = 'no-target'
          }
        }
      }
      if (sched.endedReason === 'missed') {
        updated.endedAt = sched.endedAt ?? now
        updated.endedReason = 'skipped'
      }
      this.recordScheduleAction(task, updated, now, source, 'schedule_missed_dismissed', { missedSlotAt: sched.missedSlotAt })
      return this.getTask(taskId)!
    }

    const nextRule = scheduleAfterTrigger(sched, now)
    return this.startManualSchedule(task, nextRule, now, source, 'schedule_caught_up',
      { scheduledFor: sched.missedSlotAt ?? sched.skippedAt ?? now })
  }

  skipScheduleCycle(taskId: string, source: MutationSource = 'ui', receipt?: string | null): TaskRecord {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    checkDisplayedSchedule(task, receipt)
    const sched = task.schedule
    if (!sched) throw new DomainError('invalid-schedule', 'Task does not have a schedule.')
    const now = this.now()
    const zone = sched.timeZone ?? resolveHostTimeZone()
    const baseCursor = Math.max(now, sched.nextRunAt ?? now)

    let updated: ScheduleRule = {
      ...cleanScheduleTransient(sched),
      skippedAt: now,
      skippedReason: 'skipped',
    }
    if (sched.mode === 'cron' && sched.cron) {
      const nextTick = nextRuleAtMs(sched, baseCursor, zone)
      updated = nextTick !== undefined
        ? { ...updated, nextRunAt: nextTick }
        : { ...updated, enabled: false, nextRunAt: undefined, endedAt: now, endedReason: 'no-target' }
    } else if (sched.mode === 'after_completion') {
      updated.nextRunAt = nextAfterCompletionAtMs(baseCursor, sched.intervalDays ?? 1, zone, sched.atHour, sched.atMinute)
    } else {
      updated = { ...updated, enabled: false, nextRunAt: undefined, endedAt: now, endedReason: 'skipped' }
    }

    this.recordScheduleAction(task, updated, now, source, 'schedule_cycle_skipped',
      { skippedFor: sched.nextRunAt, nextRunAt: updated.nextRunAt })
    return this.getTask(taskId)!
  }

  async runScheduleNow(taskId: string, source: MutationSource = 'ui', receipt?: string | null): Promise<TaskRecord> {
    const task = this.getTask(taskId)
    if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
    checkDisplayedSchedule(task, receipt)
    if (task.archivedAt !== undefined) throw new DomainError('task-archived', 'Restore archived task first.')
    const sched = task.schedule
    if (!sched) throw new DomainError('invalid-schedule', 'Task does not have a schedule.')
    const now = this.now()
    const nextCount = sched.runCount + 1
    let nextRule: ScheduleRule = {
      ...cleanScheduleTransient(sched),
      lastTriggeredAt: now,
      runCount: nextCount,
      consecutiveFailures: 0,
    }
    if (sched.mode === 'once') {
      // Preserve future one-shot trigger if it hasn't fired yet
      const futureAt = sched.at !== undefined && sched.at > now ? sched.at : undefined
      if (sched.enabled && futureAt !== undefined) {
        nextRule.enabled = true
        nextRule.nextRunAt = futureAt
      } else {
        nextRule.enabled = false
        nextRule.nextRunAt = undefined
      }
    } else if (sched.maxRuns !== undefined && nextCount >= sched.maxRuns) {
      nextRule = {
        ...nextRule,
        enabled: false,
        nextRunAt: undefined,
        endedAt: now,
        endedReason: 'limit',
      }
    }

    return this.startManualSchedule(task, nextRule, now, source, 'schedule_run_now', { runCount: nextCount })
  }

  respondToReminder(
    taskId: string, receipt: string | undefined, action: 'ack' | 'snooze' | 'cancel-snooze',
  ): TaskRecord {
    this.flushHookEffects()
    const now = this.now()
    this.db.inTransaction(() => {
      const task = this.db.getTask(taskId)
      if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
      const stale = () => new DomainError('reminder-changed', 'This reminder changed. Refresh the task before responding.')
      if (!receipt || receipt !== task.reminderReceipt || task.archivedAt !== undefined ||
          task.phase === 'closed' || task.subPhase === 'paused') throw stale()

      const current = task.schedule
      if (action === 'cancel-snooze') {
        if (current?.snoozedReminderAt === undefined) throw stale()
        this.db.db.prepare('UPDATE tasks SET schedule_json=?, updated_at=? WHERE id=?')
          .run(JSON.stringify({ ...current, snoozedReminderAt: undefined }), now, taskId)
        this.appendEvent(taskId, 'reminder_snooze_cancelled', 'ui', {}, { createdAt: now })
      } else {
        const showing = task.phase === 'needs_you' && task.subPhase === 'reminder_due'
        const oneOff = task.reminderFromSchedule ? undefined : task.reminderAt
        const due = oneOff !== undefined && oneOff <= now
        if (!showing && !(due && (task.remindedAt === undefined || task.remindedAt < oneOff))) throw stale()

        const until = action === 'snooze' ? now + 4 * 3_600_000 : undefined
        const slot = showing && current?.action === 'remind' && this.db.db.prepare(
          `SELECT slot.id AS pending FROM tasks t ${REMINDER_JOINS} WHERE t.id=?`,
        ).get(taskId)?.pending
        let schedule = current
        let alarm = due ? undefined : oneOff
        if (until !== undefined) {
          // Leave the next recurring slot and any other one-off intact.
          if (slot && current) schedule = { ...current, snoozedReminderAt: until }
          else if (alarm === undefined) alarm = until
          else if (!current) schedule = this.buildScheduleRule({ mode: 'once', action: 'remind', at: until, enabled: true }, now)
          else throw stale()
        }
        // Never call transitionPhase(ready) here: it also approves an unreviewed card.
        const restore = showing && task.approvedAt !== undefined
        const target = restore ? reconcilePhaseStatus('todo', 'ready') : task
        this.db.db.prepare(`UPDATE tasks SET phase=?, sub_phase=?, status=?, blocked_reason=?,
          reminder_at=?, reminded_at=?, schedule_json=?, updated_at=? WHERE id=?`)
          .run(target.phase, target.subPhase, target.status, restore ? null : task.blockedReason ?? null,
            alarm ?? null, alarm === oneOff ? task.remindedAt ?? null : null,
            schedule ? JSON.stringify(schedule) : null, now, taskId)
        this.appendEvent(taskId, 'reminder_acknowledged', 'ui', { action, until }, { createdAt: now })
      }
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  setTaskReminder(taskId: string, reminderAt: number | null, source: MutationSource = 'ui', expectedAt?: number): TaskRecord {
    this.flushHookEffects()
    const now = this.now()
    this.db.inTransaction(() => {
      const task = this.db.getTask(taskId)
      if (!task) throw new DomainError('task-not-found', `No task with id '${taskId}'.`)
      if (reminderAt !== null) requireInQueue(task)
      if (expectedAt !== undefined && (task.reminderFromSchedule || task.reminderAt !== expectedAt)) {
        throw new DomainError('reminder-changed', 'The reminder has already been edited in another window.')
      }
      this.db.db.prepare('UPDATE tasks SET reminder_at=?, reminded_at=NULL, updated_at=? WHERE id=?')
        .run(reminderAt === null ? null : Math.trunc(reminderAt), now, taskId)
      // One-off alarms have their own lifetime. They never edit an appointment.
      this.appendEvent(taskId, 'reminder_updated', source, { reminderAt }, { createdAt: now })
      reconcileDueReminder(this.db, taskId)
      this.notifyRevision()
    })
    this.syncTaskSpaceProjection(taskId)
    return this.getTask(taskId)!
  }

  /** No transaction spans file reads. A stale scan cannot overwrite a new run or resurrect an old warning. */
  private async refreshResearchInputs(task: TaskRecord, now: number, cache?: InputReadCache): Promise<void> {
    const updates = await inputUpdates(task, cache)
    if (!updates.length) return
    const changed = this.db.inTransaction(() => {
      const live = this.db.getTask(task.id)
      if (!live || live.archivedAt !== undefined || live.subPhase === 'cancelled' ||
          live.workspacePath !== task.workspacePath || live.worktreePath !== task.worktreePath ||
          live.planRevision !== task.planRevision || live.runScope?.id !== task.runScope?.id) return false
      const save = this.db.db.prepare('UPDATE task_subgoals SET stale_inputs_json=? WHERE task_id=? AND id=?')
      const affected: string[] = []
      for (const { step, stale } of updates) {
        const current = live.subgoals.find((s) => s.id === step.id)
        if (!current || current.status !== 'done' || current.closedAt !== step.closedAt ||
            current.sandboxDir !== step.sandboxDir ||
            JSON.stringify(current.inputFingerprints) !== JSON.stringify(step.inputFingerprints) ||
            JSON.stringify(current.staleInputs) !== JSON.stringify(step.staleInputs)) continue
        save.run(stale.length ? JSON.stringify(stale) : null, task.id, step.id)
        affected.push(step.id)
      }
      if (!affected.length) return false
      const flagged = this.db.getTask(task.id)!.subgoals.filter(hasStaleInputs).map((s) => s.id)
      const kind = !flagged.length ? 'research_inputs_restored'
        : live.subgoals.some(hasStaleInputs) ? 'research_inputs_updated' : 'research_inputs_changed'
      this.appendEvent(task.id, kind, 'scheduler', { affected, flagged }, { createdAt: now })
      this.notifyRevision()
      return true
    })
    if (changed) this.syncTaskSpaceProjection(task.id)
  }

  private holdUnconfirmedReviews(now: number): void {
    // Use the same recovery window as the baton consumer. Only submitted verdicts expire,
    // never an active reviewer that is still inspecting the evidence.
    const missing = this.db.db.prepare(`SELECT s.task_id, s.id,
        json_extract(s.last_gate_receipt_json,'$.reviewConversationId') AS reviewer
      FROM tasks t JOIN task_subgoals s ON t.id=s.task_id WHERE t.phase='active' AND t.sub_phase='verifying'
        AND t.archived_at IS NULL AND s.status='verifying'
        AND json_extract(s.last_gate_receipt_json,'$.reviewState')='awaiting_stop'
        AND json_extract(s.last_gate_receipt_json,'$.checkedAt') < ?`).all(now - BATON_RECOVERY_MS)
    if (!missing.length) return
    this.db.inTransaction(() => {
      for (const row of missing) this.holdUnconfirmedReview(String(row.task_id), String(row.id), String(row.reviewer), now, 'scheduler')
    })
  }

  private holdUnconfirmedReview(
    taskId: string, subgoalId: string, conversationId: string, now: number, source: MutationSource,
  ): void {
    if (!holdInterruptedReview(this.db, taskId, subgoalId, conversationId, now)) return
    this.clearSnoozeForTask(taskId, now)
    this.appendEvent(taskId, 'review_interrupted', source, { submitted: true }, { subgoalId, conversationId, createdAt: now })
    this.notifyRevision()
  }

  async runSchedulerTick(now = this.now()): Promise<{ firedReminders: string[]; firedSchedules: string[] }> {
    this.flushHookEffects()
    this.holdUnconfirmedReviews(now)
    const watched = this.db.db.prepare(`SELECT t.id FROM tasks t WHERE t.research_brief_json IS NOT NULL
      AND t.archived_at IS NULL AND t.sub_phase!='cancelled' AND EXISTS (SELECT 1 FROM task_subgoals s
        WHERE s.task_id=t.id AND s.status='done' AND s.input_fingerprints_json IS NOT NULL)`).all()
    const cache = this.scheduledInputHashes.beginScan(now)
    for (const row of watched) {
      const task = this.db.getTask(String(row.id))
      if (task && task.archivedAt === undefined && task.subPhase !== 'cancelled') await this.refreshResearchInputs(task, now, cache)
    }
    await this.drainBatons()
    const tasks = this.db.listTasks({ includeArchived: false })
    const firedReminders: string[] = []
    const firedSchedules: string[] = []
    const missedWindowMs = 5 * 60 * 1000
    const catchUpMaxAgeMs = 7 * 86_400_000
    const dueTriggers: Array<{
      task: TaskRecord; sched: ScheduleRule; nextRule: ScheduleRule; zone: string; caughtUpFrom?: number
    }> = []

    for (const task of tasks) {
      if (task.userMarks?.ignoredAt !== undefined || task.userMarks?.laterAt !== undefined || task.subPhase === 'paused') continue
      let scheduledSnapshot = task

      if (
        !task.reminderFromSchedule && task.reminderAt !== undefined &&
        task.reminderAt <= now &&
        (task.remindedAt === undefined || task.remindedAt < task.reminderAt) &&
        task.phase !== 'closed'
      ) {
        let reminderClaimed = false
        this.db.inTransaction(() => {
          const current = this.db.getTask(task.id)
          if (!current || current.archivedAt !== undefined || current.phase === 'closed' || current.subPhase === 'paused' ||
              current.userMarks?.ignoredAt !== undefined || current.reminderFromSchedule || current.reminderAt !== task.reminderAt) return
          const shouldSurface = current.approvedAt !== undefined && (current.phase === 'todo' || current.phase === 'on_hold')
          const rec = shouldSurface ? reconcilePhaseStatus('needs_you', 'reminder_due') : null
          const res = rec
            ? this.db.db
                .prepare(
                  `UPDATE tasks
                   SET reminded_at = ?, phase = ?, sub_phase = ?, status = ?, blocked_reason = ?, updated_at = ?
                   WHERE id = ? AND reminder_at IS NOT NULL AND reminder_at <= ? AND (reminded_at IS NULL OR reminded_at < reminder_at)`,
                )
                .run(now, rec.phase, rec.subPhase, rec.status, 'Reminder due', now, task.id, now)
            : this.db.db
                .prepare(
                  `UPDATE tasks
                   SET reminded_at = ?, updated_at = ?
                   WHERE id = ? AND reminder_at IS NOT NULL AND reminder_at <= ? AND (reminded_at IS NULL OR reminded_at < reminder_at)`,
                )
                .run(now, now, task.id, now)
          if (res.changes > 0) {
            reminderClaimed = true
            if (rec) {
              // A simultaneous scheduled reminder must recognize the phase we just wrote.
              scheduledSnapshot = { ...task, ...rec, remindedAt: now, blockedReason: 'Reminder due' }
              this.clearSnoozeForTask(task.id, now)
            }
            this.appendEvent(task.id, 'reminder_due', 'scheduler', { reminderAt: task.reminderAt }, { createdAt: now })
            this.notifyRevision()
          }
        })
        if (reminderClaimed) {
          this.syncTaskSpaceProjection(task.id)
          firedReminders.push(task.id)
        }
      }

      let sched = task.schedule
      if (sched?.action === 'remind' && sched.snoozedReminderAt !== undefined &&
          sched.snoozedReminderAt <= now && task.phase !== 'closed') {
        const resumed = { ...sched, snoozedReminderAt: undefined, lastTriggeredAt: now }
        const claimed = this.db.inTransaction(() => {
          if (!advanceDueRule(this.db, scheduledSnapshot, resumed, now)) return
          this.markScheduledReminder(scheduledSnapshot, now, 'scheduler')
          return this.db.getTask(task.id)
        })
        if (!claimed) continue
        this.syncTaskSpaceProjection(task.id)
        firedSchedules.push(task.id)
        scheduledSnapshot = claimed
        sched = claimed.schedule
      }
      if (!sched || !sched.enabled || sched.nextRunAt === undefined || sched.nextRunAt > now) continue
      // A recurring rule survives an accidental close (legacy rows); closing via
      // transitionPhase disables the rule explicitly, so this only rescues
      // schedules that were killed before that fix existed.
      if (task.phase === 'closed' && !isRecurringSchedule(sched)) continue

      const zone = sched.timeZone ?? resolveHostTimeZone()
      const schedAction: ScheduleAction = sched.action ?? 'dispatch'
      // Let the existing overlap and retry policies handle approved recurring jobs.
      if (schedAction === 'dispatch' && deferScheduledDispatch(task, now)) continue
      let caughtUpFrom: number | undefined

      // Evaluate misfire (> 5 minutes overdue) according to misfirePolicy
      if (now - sched.nextRunAt > missedWindowMs) {
        const misfirePolicy = sched.misfirePolicy ?? 'prompt'
        if (misfirePolicy === 'catch_up_once' && now - sched.nextRunAt <= catchUpMaxAgeMs) {
          caughtUpFrom = sched.nextRunAt
        } else if (misfirePolicy === 'skip') {
          const updatedRule: ScheduleRule =
            sched.mode === 'once'
              ? { ...cleanScheduleTransient(sched), enabled: false, nextRunAt: undefined, endedAt: now, endedReason: 'skipped', skippedAt: now, skippedReason: 'skipped' }
              : {
                  ...cleanScheduleTransient(sched),
                  skippedAt: now,
                  skippedReason: 'skipped',
                  nextRunAt: this.advanceScheduleNextRun(sched, now, zone),
                }
          this.db.inTransaction(() => {
            if (!advanceDueRule(this.db, scheduledSnapshot, updatedRule, now)) return
            this.appendEvent(task.id, 'schedule_missed', 'scheduler', { scheduledFor: sched.nextRunAt, policy: 'skip' }, { createdAt: now })
            this.notifyRevision()
          })
          continue
        } else {
          // `prompt` misfire policy: surface the miss for a human decision
          // (catch-up / skip) instead of silently killing a one-shot rule.
          // Already-surfaced misses are left untouched so ticks do not spam.
          if (sched.skippedReason === 'missed' && sched.missedSlotAt === sched.nextRunAt) continue
          const updatedRule: ScheduleRule =
            sched.mode === 'once'
              ? {
                  ...cleanScheduleTransient(sched),
                  // Keep enabled and keep the missed slot so /schedule/catch-up
                  // can still run it; do not mark endedAt.
                  missedSlotAt: sched.nextRunAt,
                  skippedAt: now,
                  skippedReason: 'missed',
                }
              : {
                  ...cleanScheduleTransient(sched),
                  missedSlotAt: sched.nextRunAt,
                  skippedAt: now,
                  skippedReason: 'missed',
                  nextRunAt: this.advanceScheduleNextRun(sched, now, zone),
                }
          this.db.inTransaction(() => {
            if (!advanceDueRule(this.db, scheduledSnapshot, updatedRule, now)) return
            this.appendEvent(
              task.id,
              'schedule_missed',
              'scheduler',
              { scheduledFor: sched.nextRunAt, policy: 'prompt', surfaced: true },
              { createdAt: now },
            )
            this.notifyRevision()
          })
          continue
        }
      }

      if (schedAction === 'dispatch' && hasOpenExecution(task)) {
        const updatedRule: ScheduleRule = {
          ...sched,
          skippedAt: now,
          skippedReason: 'busy',
          nextRunAt: this.advanceScheduleNextRun(sched, now, zone),
          ...(sched.mode === 'once' ? { enabled: false, endedAt: now, endedReason: 'busy' } : {}),
        }
        this.db.inTransaction(() => {
          if (!advanceDueRule(this.db, scheduledSnapshot, updatedRule, now)) return
          this.notifyRevision()
        })
        continue
      }

      if (
        schedAction === 'dispatch' && task.phase === 'needs_you' &&
        sched.overlapPolicy !== 'allow_replace' &&
        sched.skippedReason !== 'launch-failed'
      ) {
        const updatedRule: ScheduleRule = {
          ...sched,
          skippedAt: now,
          skippedReason: 'awaiting-review',
          nextRunAt: this.advanceScheduleNextRun(sched, now, zone),
          ...(sched.mode === 'once' ? { enabled: false, endedAt: now, endedReason: 'awaiting-review' } : {}),
        }
        this.db.inTransaction(() => {
          if (!advanceDueRule(this.db, scheduledSnapshot, updatedRule, now)) return
          this.appendEvent(task.id, 'schedule_held_for_review', 'scheduler', { scheduledFor: sched.nextRunAt }, { createdAt: now })
          this.notifyRevision()
        })
        continue
      }

      if (schedAction === 'dispatch' && requiresPermissionConfirmation(task, this.sessionDefaultPermission)) {
        const updatedRule: ScheduleRule = {
          ...sched,
          skippedAt: now,
          skippedReason: 'permission',
          nextRunAt: this.advanceScheduleNextRun(sched, now, zone),
          ...(sched.mode === 'once' ? { enabled: false, endedAt: now, endedReason: 'permission' } : {}),
        }
        this.db.inTransaction(() => {
          if (!advanceDueRule(this.db, scheduledSnapshot, updatedRule, now)) return
          this.notifyRevision()
        })
        continue
      }

      const nextRule = scheduleAfterTrigger(sched, now)

      // Wait for a free scheduler worker before advancing a rule or consuming a one-shot run.
      dueTriggers.push({ task: scheduledSnapshot, sched, nextRule, zone, caughtUpFrom })
    }

    if (dueTriggers.length > 0) {
      const concurrency = Math.max(1, Math.min(this.maxConcurrentLaunches, 4))
      let cursor = 0
      const runWorker = async () => {
        while (cursor < dueTriggers.length) {
          const { task, sched, nextRule, zone, caughtUpFrom } = dueTriggers[cursor++]
          const taskId = task.id
          const remind = sched.action === 'remind'
          const claimed = this.db.inTransaction(() => {
            if (!advanceDueRule(this.db, task, nextRule, now)) return false
            if (caughtUpFrom !== undefined) {
              this.appendEvent(taskId, 'schedule_caught_up', 'scheduler', { scheduledFor: caughtUpFrom }, { createdAt: now })
            }
            const delivered = remind || this.startScheduledHumanTurn(taskId, now, 'scheduler', sched.nextRunAt)
            if (remind && !firedSchedules.includes(taskId)) this.markScheduledReminder(task, now, 'scheduler')
            else this.notifyRevision()
            return delivered ? 'delivered' : 'dispatch'
          })
          if (!claimed) continue
          if (claimed === 'delivered') {
            this.syncTaskSpaceProjection(taskId)
            if (!firedSchedules.includes(taskId)) firedSchedules.push(taskId)
            continue
          }
          const scheduleClaim: ScheduleClaim = {
            rule: JSON.stringify(nextRule), tick: now, phase: task.phase, subPhase: task.subPhase,
            approvedAt: task.approvedAt, blockedReason: task.blockedReason,
          }
          try {
            const mode = sched.sessionMode ?? (sched.mode === 'once' ? 'auto' : 'new')
            await this.dispatchTask(taskId, { mode, source: 'scheduler', initiatedBy: 'scheduler', scheduleClaim })
            firedSchedules.push(taskId)
          } catch (err) {
            // Refund budget & restore the active schedule window on launch failure.
            const refundedNextRun =
              sched.mode === 'cron' && sched.cron
                ? nextRuleAtMs(sched, now, zone)
                : sched.mode === 'after_completion' && sched.nextRunAt !== undefined
                  ? sched.nextRunAt
                  : sched.mode === 'once'
                    ? (sched.at ?? sched.nextRunAt)
                    : undefined
            const failures = (sched.consecutiveFailures ?? 0) + 1
            const tripped = failures >= 3
            this.db.inTransaction(() => {
              const current = this.db.getTask(taskId)
              // An old failure must not restore a deleted schedule, replace a new one or
              // spend the retry budget when the user interrupted the launch.
              if (!current || JSON.stringify(current.schedule) !== scheduleClaim.rule || current.phase === 'closed') return
              if (current.phase === 'on_hold' || current.archivedAt !== undefined || current.approvedAt !== task.approvedAt ||
                  (err instanceof DomainError && ['schedule-changed', 'dispatch-changed', 'execution-open'].includes(err.code))) {
                this.db.db.prepare('UPDATE tasks SET schedule_json=? WHERE id=?').run(JSON.stringify(sched), taskId)
                this.notifyRevision()
                return
              }
              const refunded: ScheduleRule = {
                ...sched,
                enabled: tripped ? false : refundedNextRun !== undefined ? sched.enabled : false,
                nextRunAt: tripped ? undefined : refundedNextRun,
                runCount: sched.runCount,
                endedAt: tripped ? now : refundedNextRun !== undefined ? undefined : now,
                endedReason: tripped ? 'launch-failed' : refundedNextRun !== undefined ? undefined : 'launch-failed',
                skippedAt: now,
                skippedReason: 'launch-failed',
                consecutiveFailures: failures,
              }
              this.db.db.prepare('UPDATE tasks SET schedule_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(refunded), now, taskId)
              this.appendEvent(
                taskId,
                tripped ? 'schedule_circuit_open' : 'schedule_launch_failed',
                'scheduler',
                { failures, error: err instanceof Error ? err.message : String(err) },
                { createdAt: now },
              )
              if (tripped) {
                const rec = reconcilePhaseStatus('needs_you', 'blocked')
                this.db.db
                  .prepare('UPDATE tasks SET phase = ?, sub_phase = ?, status = ?, blocked_reason = ?, updated_at = ? WHERE id = ?')
                  .run(
                    rec.phase,
                    rec.subPhase,
                    rec.status,
                    `Scheduled launch failed ${failures} times; automatic scheduling paused.`,
                    now,
                    taskId,
                  )
                this.clearSnoozeForTask(taskId, now)
              }
              this.notifyRevision()
            })
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, dueTriggers.length) }, () => runWorker()))
    }

    return { firedReminders, firedSchedules }
  }

  private realPathOrSelf(rawPath: string): string {
    const resolved = resolve(rawPath)
    try {
      if (existsSync(resolved)) return normalizeFsPath(realpathSync(resolved))
      const parent = dirname(resolved)
      if (existsSync(parent)) {
        return normalizeFsPath(join(realpathSync(parent), resolved.slice(parent.length).replace(/^[\\/]+/, '')))
      }
    } catch {
      // fall back to normalized lexical path
    }
    return normalizeFsPath(resolved)
  }

  private resolveTargetPath(rawTarget: string, cwdStr?: string, fallbackWorkspace?: string): string {
    let cleaned = rawTarget.trim()
    if (cleaned.toLowerCase().startsWith('file://')) {
      cleaned = fileUriToPath(cleaned)
    }
    const baseDir = cwdStr?.trim() || fallbackWorkspace?.trim()
    const resolved = !isAbsolute(cleaned) && baseDir ? resolve(baseDir, cleaned) : resolve(cleaned)
    return this.realPathOrSelf(resolved)
  }

  private findProtectedTargetHit(
    toolName: string,
    args: Record<string, unknown>,
    cwdStr: string | undefined,
    linkedTasks: readonly TaskRecord[],
  ): string | undefined {
    const realDbPath =
      this.paths.dbPath && this.paths.dbPath !== ':memory:' ? this.realPathOrSelf(this.paths.dbPath) : ''
    const dbKey = realDbPath ? pathComparisonKey(realDbPath) : ''
    const rawTaskspaceDir = this.taskSpaceDir()
    const taskspaceDir = rawTaskspaceDir ? this.realPathOrSelf(rawTaskspaceDir) : undefined
    const taskspaceKey = taskspaceDir ? pathComparisonKey(taskspaceDir) : ''
    const realBoardDir = this.paths.boardDir ? this.realPathOrSelf(this.paths.boardDir) : undefined

    const handoverTargets: Array<{ href: string; realPath: string; key: string; workspaceKey: string }> = []
    for (const t of linkedTasks) {
      const wsReal = t.workspacePath ? this.realPathOrSelf(t.workspacePath) : ''
      const workspaceKey = wsReal ? pathComparisonKey(wsReal) : ''
      for (const href of t.handover?.references ?? []) {
        if (/^https?:\/\//i.test(href.trim())) continue
        const refCheck = resolveAllowedRefPath(href, t.workspacePath ?? cwdStr)
        if (!refCheck.ok) continue
        const refReal = this.resolveTargetPath(refCheck.path, cwdStr, t.workspacePath)
        const key = pathComparisonKey(refReal)
        if (key) handoverTargets.push({ href, realPath: refReal, key, workspaceKey })
      }
    }

    const checkCandidatePath = (rawPath: string): string | undefined => {
      const resolved = this.resolveTargetPath(rawPath, cwdStr, linkedTasks[0]?.workspacePath)
      const candKey = pathComparisonKey(resolved)
      if (!candKey) return undefined
      if (
        dbKey &&
        (candKey === dbKey ||
          candKey === `${dbKey}-wal` ||
          candKey === `${dbKey}-shm` ||
          candKey === `${dbKey}-journal`)
      ) {
        return 'board.db SQLite storage is protected from direct tool writes.'
      }
      if (taskspaceKey && taskspaceDir && isPathEqualOrInside(resolved, taskspaceDir)) {
        return 'TaskSpace projection files under taskspace/ are read-only.'
      }
      for (const ref of handoverTargets) {
        if (candKey === ref.key || isPathEqualOrInside(resolved, ref.realPath)) {
          return `Handover reference '${ref.href}' is read-only and cannot be modified.`
        }
      }
      return undefined
    }

    const fileKeys = ['TargetFile', 'AbsolutePath', 'Path', 'path', 'file_path', 'target_file', 'TargetDirectory']
    for (const key of fileKeys) {
      const val = args[key]
      if (typeof val === 'string' && val.trim()) {
        const hit = checkCandidatePath(val)
        if (hit) return hit
      }
    }

    if (toolName === 'run_command' || toolName === 'send_command_input') {
      const cmd = String(args.CommandLine ?? args.Input ?? '')
      if (cmd.trim()) {
        const lowerCmd = cmd.replace(/\\/g, '/').toLowerCase()
        const mutatingShell = /(>>|>|\brm\b|\brmdir\b|\brd\b|\bdel\b|\berase\b|\bmv\b|\bmove\b|\bren\b|\bcp\b|\bcopy\b|\bsed\s+-i|\btee\b|\bsqlite3\b|\bpython|\bnode\b|\bpowershell|\bpwsh\b|\bunlink\b|\btruncate\b|set-content|add-content|out-file|remove-item|rename-item)/i.test(
          cmd,
        )
        if (mutatingShell) {
          if (dbKey && (lowerCmd.includes(dbKey) || /\bboard\.db\b/.test(lowerCmd))) {
            return 'Shell mutation targeting board.db is blocked by Write Gate.'
          }
          const resolvedCwd = cwdStr ? this.realPathOrSelf(cwdStr) : ''
          const cwdKey = resolvedCwd ? pathComparisonKey(resolvedCwd) : ''
          const boardKey = realBoardDir ? pathComparisonKey(realBoardDir) : ''
          const inBoardDir = Boolean(
            cwdKey && boardKey && realBoardDir && (cwdKey === boardKey || isPathEqualOrInside(resolvedCwd, realBoardDir)),
          )
          if (
            taskspaceKey &&
            (lowerCmd.includes(taskspaceKey) ||
              (inBoardDir && /(?:^|[\s"'\\/])taskspace(?:$|[\s"'\\/])/i.test(lowerCmd)))
          ) {
            return 'Shell mutation targeting read-only taskspace/ projection is blocked by Write Gate.'
          }
          for (const ref of handoverTargets) {
            const relUnix = ref.href.trim().replace(/\\/g, '/').toLowerCase()
            const cwdInsideRefWs = Boolean(cwdKey && ref.workspaceKey && (cwdKey === ref.workspaceKey || cwdKey.startsWith(`${ref.workspaceKey}/`)))
            if (lowerCmd.includes(ref.key) || (cwdInsideRefWs && relUnix && lowerCmd.includes(relUnix))) {
              return `Shell mutation targeting read-only handover reference '${ref.href}' is blocked by Write Gate.`
            }
          }
        }
      }
    }

    return undefined
  }

  // --- Antigravity Hook Integration ---
  private readonly pendingStopEffects: StopPlan[] = []

  /** The hook entry point sends this response before writing receipts or touching the filesystem. */
  prepareStopHook(input: Record<string, unknown>): StopPlan {
    return planStop(this.db, input, this.now())
  }

  applyStop(plan: StopPlan): void {
    const { run, now, conversationId, target, model } = plan
    if (plan.withdrawnId) {
      releaseWithdrawnTurn(this.db, plan.withdrawnId, conversationId)
      return
    }
    if (run) {
      const persisted = this.db.inTransaction(() => {
        const current = this.db.db.prepare(`SELECT t.phase, t.sub_phase, t.approved_at, t.archived_at, t.run_scope, e.actual_model FROM tasks t
          JOIN task_executions e ON t.id=e.task_id WHERE e.id=? AND e.ended_at IS NULL AND e.conversation_id=?`)
          .get(run.id, conversationId)
        if (!current) {
          if (plan.decision.decision === 'allow') releaseWithdrawnTurn(this.db, run.id, conversationId)
          return false
        }
        const stateUnchanged = run.phase === current.phase && run.sub_phase === current.sub_phase &&
          run.approved_at === current.approved_at && run.archived_at === current.archived_at && run.run_scope === current.run_scope
        if (model) {
          const requested = run.requested_model ?? undefined
          const actual = observedModel(requested, model, cleanModelName(current.actual_model))
          this.db.db.prepare('UPDATE task_executions SET actual_model=?, model_downgraded=? WHERE id=?')
            .run(actual, modelChanged(requested, actual) ? 1 : 0, run.id)
        }
        if (plan.fingerprint && stateUnchanged) {
          this.db.db.prepare('UPDATE task_executions SET last_progress_fingerprint=?, stalled_count=? WHERE id=?')
            .run(plan.fingerprint, plan.stalled ?? 0, run.id)
        }
        if (plan.decision.decision === 'continue') return false
        this.db.db.prepare('UPDATE task_executions SET ended_at=?, result=?, error=? WHERE id=? AND ended_at IS NULL')
          .run(now, plan.result ?? 'failed', plan.result === 'failed' ? plan.blockedReason ?? plan.reason : null, run.id)
        if (target && stateUnchanged) {
          if (target.phase === 'on_hold' || run.sub_phase === 'verifying') {
            this.suspendPendingWork(run.task_id, now, 'hook', target.phase)
          }
          this.db.db.prepare(`UPDATE tasks SET phase=?, sub_phase=?, status=?, blocked_reason=?, updated_at=?,
              freeze_json=COALESCE(?, freeze_json) WHERE id=?`)
            .run(target.phase, target.subPhase, target.status, plan.blockedReason ?? null, now,
              plan.freeze ? JSON.stringify(plan.freeze) : null, run.task_id)
          if (target.phase === 'needs_you') this.clearSnoozeForTask(run.task_id, now)
          if (plan.freeze) {
            enqueueBaton(this.db, run.task_id, run.subgoal_id ?? '', 'overflow', now,
              { continuationCount: run.continuation_count + 1, fromExecutionId: run.id,
                ...(run.runner_mode === 'parallel' ? { instruction: plan.freeze.next } : {}) })
          } else if (plan.result !== 'succeeded') cancelBatons(this.db, run.task_id, now)
        }
        const restored = !target && stateUnchanged && run.pending_questions_json && this.restoreRunningSiblings(run.task_id, now)
        this.appendEvent(run.task_id, 'hook_stop', 'hook', {
          terminationReason: plan.reason, outcome: plan.result, executionId: run.id,
          targetPhase: restored ? 'active' : stateUnchanged && target ? target.phase : current.phase,
          targetSubPhase: restored ? 'running' : stateUnchanged && target ? target.subPhase : current.sub_phase,
          ...(plan.freeze ? { continuationCount: run.continuation_count + 1 } : {}),
        }, { conversationId, createdAt: now })
        this.notifyRevision()
        return true
      })
      if (!persisted) return
    } else if (!plan.auxiliary?.length) return
    this.pendingStopEffects.push(plan)
  }

  /** Run after the host decision, or when an in-process caller next reads the card. */
  flushHookEffects(): void {
    for (const plan of this.pendingStopEffects.splice(0)) {
      const { run, conversationId, now } = plan
      const wholeReview = plan.auxiliary?.some((link) => link.role === 'reviewer' && !link.subgoalId)
      const onlyPlanning = !run && plan.auxiliary?.every((link) => link.role === 'planner')
      const transcript = extractTranscriptReceipt(onlyPlanning ? undefined : plan.transcriptPath, wholeReview)
      const reported = transcript.model ?? plan.model
      const clean = sanitizeExecutionSummary(transcript.summary, 240)
      const summary = clean && !isSystemReviewBoilerplate(clean) ? clean : undefined
      const links = run ? [{
        taskId: run.task_id, subgoalId: run.subgoal_id ?? '', executionId: run.id, role: 'worker',
      }] : plan.auxiliary ?? []
      for (const { taskId, subgoalId, role, executionId } of links) {
        if (role === 'planner') {
          // Release the turn even after archival or publication. A fully idle
          // planner that never published can be retried without a worker run.
          this.db.inTransaction(() => {
            if (!finishInspection(this.db, taskId, conversationId, subgoalId)) return
            if (this.db.db.prepare('DELETE FROM task_planner_assignments WHERE task_id=? AND conversation_id=?')
              .run(taskId, conversationId).changes) {
              this.appendEvent(taskId, 'hook_planner_stop', 'hook',
                { conversationId, interrupted: plan.interrupted }, { conversationId, createdAt: now })
            }
            this.notifyRevision()
          })
          continue
        }
        const hasReceipt = summary || reported || role === 'prep' || role === 'reviewer'
        const advanced = hasReceipt && this.db.inTransaction(() => {
          if (!executionId && (role === 'reviewer' || role === 'prep')) {
            if (!finishInspection(this.db, taskId, conversationId, subgoalId)) return false
            const actual = reported && role === 'reviewer'
              ? recordReviewModel(this.db, conversationId, reported, now, plan.model)?.actual ?? reported : reported
            let saveSummary = role === 'prep'
            if (role === 'reviewer' && subgoalId) {
              // A duplicated Stop cannot invalidate a completed review or undo a human decision.
              this.db.db.prepare(`UPDATE task_conversations SET review_json=json_set(review_json, '$.exit', ?)
                WHERE task_id=? AND subgoal_id=? AND conversation_id=? AND role='reviewer' AND review_json IS NOT NULL
                  AND json_extract(review_json,'$.exit') IS NULL`)
                .run(plan.interrupted ? 'interrupted' : 'completed', taskId, subgoalId, conversationId)
            } else if (role === 'reviewer') {
              saveSummary = recordWholeReviewExit(this.db, taskId, conversationId, transcript.verdict, plan.interrupted)
            }
            if (summary && saveSummary) {
              this.syncExecutionSummaryToConversation(taskId, conversationId, subgoalId, summary)
            }
            this.appendEvent(taskId, role === 'prep' ? 'hook_prep_stop' : 'hook_reviewer_stop', 'hook',
              { conversationId, summary, actual }, { conversationId, createdAt: now })
          } else if (executionId) {
            const row = this.db.db.prepare('SELECT result, summary, requested_model, actual_model FROM task_executions WHERE id=? AND conversation_id=?')
              .get(executionId, conversationId)
            if (!row) return
            if (reported) {
              const requested = cleanModelName(row.requested_model)
              const actual = observedModel(requested, reported, plan.model, cleanModelName(row.actual_model))
              this.db.db.prepare('UPDATE task_executions SET actual_model=?, model_downgraded=? WHERE id=?')
                .run(actual, modelChanged(requested, actual) ? 1 : 0, executionId)
            }
            if (summary && (!String(row.summary ?? '').trim() || isSystemReviewBoilerplate(String(row.summary)))) {
              this.db.db.prepare('UPDATE task_executions SET summary=? WHERE id=?').run(summary, executionId)
              this.syncExecutionSummaryToConversation(taskId, conversationId, subgoalId, summary, row.result === 'succeeded')
              this.appendEvent(taskId, 'hook_summary_backfilled', 'hook', { executionId, summary }, { conversationId, createdAt: now })
            }
          }
          this.notifyRevision()
          if (role !== 'reviewer' || !subgoalId) return false
          // Persist the reviewer's exit and the release of its successor atomically.
          if (plan.interrupted) {
            this.holdUnconfirmedReview(taskId, subgoalId, conversationId, now, 'hook')
            return false
          }
          const task = this.db.getTask(taskId)
          const submitted = task && submittedReview(task, subgoalId, conversationId)
          if (!submitted) return false
          this.writeSubgoal(taskId, subgoalId, { status: 'done', summary: submitted.receipt.summary }, 'mcp', { accepted: submitted })
          return true
        })
        if (role === 'reviewer' && subgoalId) {
          if (advanced) requestBatonWake(this.db.dbPath)
          else this.failReviewLaunch(taskId, subgoalId, 'The reviewer stopped without a verdict. Please retry this step.', conversationId)
        }
        this.syncTaskSpaceProjection(taskId)
      }
      if (run && (plan.freeze || run.pending_questions_json || run.task_kind === 'relay' || run.sub_phase === 'verifying')) requestBatonWake(this.db.dbPath)
    }
  }

  private restoreRunningSiblings(taskId: string, now: number): boolean {
    const restored = this.db.db.prepare(`UPDATE tasks SET phase='active', sub_phase='running', blocked_reason=NULL, updated_at=?
      WHERE id=? AND phase='needs_you' AND sub_phase='needs_input' AND blocked_reason=?
        AND EXISTS (SELECT 1 FROM task_executions WHERE task_id=? AND ended_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM task_executions WHERE task_id=? AND ended_at IS NULL AND pending_questions_json IS NOT NULL)`)
      .run(now, taskId, 'Waiting for user answer (ask_question)', taskId, taskId)
    return Boolean(restored.changes)
  }

  /** Attribute child questions to the live worker, but require the same asking conversation to answer. */
  private recordQuestion(task: TaskRecord, owner: string, conversationId: string, asking: boolean, now: number): void {
    const expected = task.executions.find((e) => e.conversationId === owner && e.endedAt === undefined)
    if (!expected) return
    const result = this.db.inTransaction(() => {
      const current = this.db.getTask(task.id)
      if (!current || current.archivedAt !== undefined) return
      const run = current.executions.find((e) => e.id === expected.id && e.endedAt === undefined)
      if (!run) return
      const waiting = current.phase === 'needs_you' && current.subPhase === 'needs_input' && askingExecution(current)
      if (asking && !waiting && (current.phase !== 'active' || current.subPhase === 'verifying')) return
      const ids = new Set(run.pendingQuestions)
      if (ids.has(conversationId) === asking) return
      if (asking) ids.add(conversationId)
      else ids.delete(conversationId)
      run.pendingQuestions = [...ids]
      this.db.db.prepare('UPDATE task_executions SET pending_questions_json=? WHERE id=? AND ended_at IS NULL')
        .run(ids.size ? JSON.stringify(run.pendingQuestions) : null, run.id)

      const remaining = askingExecution(current)
      const resume = Boolean(waiting && !remaining)
      if (asking && !waiting) {
        this.db.db.prepare("UPDATE tasks SET phase='needs_you', sub_phase='needs_input', status='in_progress', blocked_reason=?, updated_at=? WHERE id=?")
          .run('Waiting for user answer (ask_question)', now, task.id)
        this.clearSnoozeForTask(task.id, now)
      } else if (resume) {
        this.db.db.prepare("UPDATE tasks SET phase='active', sub_phase='running', status='in_progress', blocked_reason=NULL, updated_at=? WHERE id=?")
          .run(now, task.id)
      }
      const kind = asking ? 'hook_ask_question' : remaining ? 'hook_question_resolved' : 'hook_ask_question_answered'
      this.appendEvent(task.id, kind, 'hook',
        { executionId: run.id, previousPhase: current.phase, previousSubPhase: current.subPhase },
        { subgoalId: run.subgoalId, conversationId, createdAt: now })
      this.notifyRevision()
      return { resume }
    })
    if (result?.resume) requestBatonWake(this.db.dbPath)
    if (result) this.syncTaskSpaceProjection(task.id)
  }

  private recordModel(task: TaskRecord, conversationId: string, reported: string): void {
    const execution = [...task.executions].reverse().find((e) => e.conversationId === conversationId &&
      e.endedAt === undefined)
    if (!execution) return
    const actual = observedModel(execution.requestedModel, reported, execution.actualModel)
    if (execution.actualModel === actual) return
    this.db.db.prepare('UPDATE task_executions SET actual_model=?, model_downgraded=? WHERE id=?')
      .run(actual, modelChanged(execution.requestedModel, actual) ? 1 : 0, execution.id)
  }

  handleHookEvent(payload: Record<string, unknown>): Record<string, unknown> {
    const hookEventName = String(payload.hookEventName ?? '')
    if (hookEventName === 'Stop') {
      const plan = this.prepareStopHook(payload)
      this.applyStop(plan)
      return plan.decision
    }
    const directConv = typeof payload.conversationId === 'string' ? payload.conversationId.trim() : ''
    let parentConv = typeof payload.parentConversationId === 'string' ? payload.parentConversationId.trim() : ''
    let rootConv = typeof payload.rootConversationId === 'string' ? payload.rootConversationId.trim() : ''
    let ancestorChain: string[] = []

    if (directConv && (!parentConv || !rootConv)) {
      const lineage = resolveConversationLineage(this.paths, directConv)
      if (!parentConv && lineage.parentConversationId) parentConv = lineage.parentConversationId
      if (!rootConv && lineage.rootConversationId) rootConv = lineage.rootConversationId
      ancestorChain = lineage.ancestors
    }

    const lookupActiveTasks = (convId: string): TaskRecord[] =>
      convId ? this.db.findTasksByConversationId(convId).filter((t) => t.archivedAt === undefined &&
        (t.conversations.some((link) => link.conversationId === convId && !['origin', 'reference'].includes(link.role)) ||
         t.executions.some((e) => e.conversationId === convId && e.endedAt === undefined))) : []

    let ownerConversation = directConv
    let linkedTasks = lookupActiveTasks(directConv)
    // For SessionStart, PreToolUse (Write Gate), and PostToolUse (deliverables),
    // fall back to parent/ancestor/root conversation so spawned subagents cannot bypass a locked Write Gate.
    // For Stop, NEVER fall back to parent/root so a subagent finishing cannot falsely settle the parent task.
    if (linkedTasks.length === 0) {
      const fallbacks = [parentConv, ...ancestorChain, rootConv].filter(Boolean)
      for (const candidate of fallbacks) {
        linkedTasks = lookupActiveTasks(candidate)
        if (linkedTasks.length > 0) {
          ownerConversation = candidate
          break
        }
      }
    }

    if (hookEventName === 'PreToolUse') {
      const tool = (payload.toolCall ?? {}) as Record<string, unknown>
      const name = String(tool.name ?? '')
      const args = (tool.args ?? {}) as Record<string, unknown>
      const ids = new Set([directConv, parentConv, ...ancestorChain, rootConv].filter(Boolean))
      try {
        for (const id of ids) {
          checkExecutionScope(this.db, id, name, args, typeof payload.cwd === 'string' ? payload.cwd : undefined)
          checkReadOnlySession(restrictedSession(this.db, id), directConv, name, args)
        }
        checkTaskAssignment(this.db, ids, name, args)
      } catch (error) {
        return { decision: 'deny', reason: error instanceof Error ? error.message : 'Read-only conversation.' }
      }
    }

    // Always enforce protected board.db* and taskspace/* writes in PreToolUse even for unlinked conversations
    if (hookEventName === 'PreToolUse') {
      const toolCall = (payload.toolCall ?? {}) as Record<string, unknown>
      const toolName = String(toolCall.name ?? '').toLowerCase()
      const args = (toolCall.args ?? {}) as Record<string, unknown>
      const cwdStr = typeof payload.cwd === 'string' ? payload.cwd : undefined
      const writeTools = new Set([
        'write_to_file',
        'replace_file_content',
        'multi_replace_file_content',
        'run_command',
        'edit_file',
        'write_file',
        'delete_file',
        'send_command_input',
      ])
      if (writeTools.has(toolName)) {
        const protectedReason = this.findProtectedTargetHit(toolName, args, cwdStr, linkedTasks)
        if (protectedReason) {
          return { decision: 'deny', reason: protectedReason }
        }
      }
    }

    if (linkedTasks.length === 0) {
      if (hookEventName === 'PreToolUse') {
        return { decision: 'allow' }
      }
      return {}
    }

    const conversationId = directConv || parentConv || rootConv
    const owners = linkedTasks.filter((t) =>
      t.executions.some((e) => e.conversationId === ownerConversation && e.endedAt === undefined))
    const primaryTask = owners[0] ?? linkedTasks[0]
    const hookModel = cleanModelName(payload.modelName)
    if (hookModel && directConv === ownerConversation) {
      for (const task of owners) this.recordModel(task, directConv, hookModel)
      if (linkedTasks.some((task) => task.conversations.some((c) => c.conversationId === directConv && c.role === 'reviewer' &&
          c.review && c.review.actualModel !== hookModel))) {
        this.db.inTransaction(() => {
          if (recordReviewModel(this.db, directConv, hookModel, this.now())?.changed) this.notifyRevision()
        })
      }
    }
    if (hookEventName === 'PostToolUse' && owners.length === 0) return {}

    if (hookEventName === 'SessionStart') {
      const steps = primaryTask.research ? [] : selectedSteps(primaryTask)
      const lines = [
        `[agy-board linked task] ${primaryTask.title} (id: ${primaryTask.id}, phase: ${primaryTask.phase})`,
        ...(primaryTask.workspacePath ? [`Workspace: ${primaryTask.workspacePath}`] : []),
        ...(primaryTask.worktreePath ? [`Worktree: ${primaryTask.worktreePath}`] : []),
        ...(primaryTask.research ? [researchHandoff(primaryTask)] : []),
        ...(primaryTask.freeze && !primaryTask.research
          ? [`Goal: ${primaryTask.freeze.goal}`, `Progress: ${primaryTask.freeze.progress}`, `Next: ${primaryTask.freeze.next}`]
          : []),
        ...(steps.length > 0
          ? [
              `Subgoals: ${steps
                .map((s) => `${s.status === 'done' ? '[x]' : s.status === 'skipped' ? '[-]' : '[ ]'} ${s.title}${s.required ? ' (required)' : ''}`)
                .join(' | ')}`,
            ]
          : []),
      ]
      const active = primaryTask.executions.find((e) => !e.endedAt && e.conversationId === ownerConversation)
      const instruction = active && nextStepInstruction(primaryTask, active.subgoalId)
      if (instruction) lines.push(instruction)
      if (active?.isolation) lines.push(isolationInstructions(primaryTask,
        primaryTask.subgoals.find((s) => s.id === active.subgoalId), active.isolation))
      return {
        injectSteps: [{ systemMessage: { systemMessage: lines.join('\n') } }],
      }
    }

    if (hookEventName === 'PreToolUse') {
      const toolCall = (payload.toolCall ?? {}) as Record<string, unknown>
      const toolName = String(toolCall.name ?? '').toLowerCase()
      const args = (toolCall.args ?? {}) as Record<string, unknown>

      if (toolName === 'ask_question') {
        const now = this.now()
        for (const task of owners) this.recordQuestion(task, ownerConversation, conversationId, true, now)
        return { decision: 'allow' }
      }

      const normalizedTool = toolName.includes('/') ? toolName.split('/').pop()! : toolName
      const isBoardMutation =
        normalizedTool === 'board_transition' ||
        normalizedTool.endsWith('_board_transition') ||
        normalizedTool === 'board_update' ||
        normalizedTool.endsWith('_board_update') ||
        normalizedTool === 'board_archive' ||
        normalizedTool.endsWith('_board_archive') ||
        normalizedTool === 'board_delete' ||
        normalizedTool.endsWith('_board_delete')

      if (isBoardMutation) {
        const targetTaskId = typeof args.taskId === 'string' ? args.taskId.trim() : undefined
        const lockedTask = linkedTasks.find(
          (t) => t.writeGate === 'locked' && (!targetTaskId || t.id === targetTaskId),
        )
        const targetTask = targetTaskId ? this.db.getTask(targetTaskId) : undefined
        const effectiveLocked =
          lockedTask ?? (linkedTasks.some((t) => t.writeGate === 'locked') && targetTask?.writeGate === 'locked' ? targetTask : undefined)
        if (effectiveLocked) {
          const patchArgs = (args.patch && typeof args.patch === 'object' ? args.patch : args) as Record<string, unknown>
          const isDelete = normalizedTool === 'board_delete' || normalizedTool.endsWith('_board_delete')
          const isArchive =
            normalizedTool === 'board_archive' ||
            normalizedTool.endsWith('_board_archive') ||
            ((normalizedTool === 'board_transition' || normalizedTool.endsWith('_board_transition')) && args.action === 'archive')
          const isClosing =
            (normalizedTool === 'board_transition' || normalizedTool.endsWith('_board_transition')) && args.phase === 'closed'
          const isUnlocking =
            (normalizedTool === 'board_update' || normalizedTool.endsWith('_board_update')) && patchArgs.writeGate === 'unlocked'

          if (isDelete || isArchive || isClosing || isUnlocking) {
            return {
              decision: 'deny',
              reason: `agy-board Write Gate is LOCKED on task "${effectiveLocked.title}" (${effectiveLocked.id}). Closing, archiving, deleting, or unlocking writeGate from a locked conversation is denied.`,
            }
          }
        }
        return { decision: 'allow' }
      }

      const writeTools = new Set([
        'write_to_file',
        'replace_file_content',
        'multi_replace_file_content',
        'run_command',
        'edit_file',
        'write_file',
        'delete_file',
        'send_command_input',
      ])
      if (writeTools.has(toolName)) {
        const isReadOnlyReviewer =
          Boolean(directConv) &&
          linkedTasks.some((t) =>
            t.conversations.some((c) => c.conversationId === directConv && c.role === 'reviewer') &&
            !t.conversations.some((c) => c.conversationId === directConv && c.role !== 'reviewer'),
          )
        if (isReadOnlyReviewer) {
          return {
            decision: 'deny',
            reason: 'Read-only adversarial reviewer session cannot modify workspace files or run mutating commands.',
          }
        }
        const lockedTask = linkedTasks.find(
          (t) => t.writeGate === 'locked' && (t.phase === 'active' || t.phase === 'needs_you'),
        )
        if (lockedTask) {
          return {
            decision: 'deny',
            reason: `agy-board Write Gate is LOCKED on task "${lockedTask.title}" (${lockedTask.id}). Unlock it in Agy Board before modifying files or running mutating commands.`,
          }
        }
        const hasActiveOrNeedsYou = linkedTasks.some((t) => t.phase === 'active' || t.phase === 'needs_you')
        if (!hasActiveOrNeedsYou) {
          const pausedOrClosed = linkedTasks.find((t) => t.phase === 'on_hold' || t.phase === 'closed')
          if (pausedOrClosed) {
            return {
              decision: 'ask',
              reason: `Linked agy-board task "${pausedOrClosed.title}" is currently ${pausedOrClosed.phase}. Confirm before modifying workspace files.`,
            }
          }
        }
      }
      return { decision: 'allow' }
    }

    if (hookEventName === 'PostToolUse') {
      const toolCall = (payload.toolCall ?? {}) as Record<string, unknown>
      const toolName = String(toolCall.name ?? '')
      const lowerName = toolName.toLowerCase()
      const args = (toolCall.args ?? {}) as Record<string, unknown>
      const now = this.now()

      if (lowerName === 'ask_question') {
        if (payload.error) {
          this.db.inTransaction(() => {
            this.appendEvent(
              primaryTask.id,
              'hook_tool_error',
              'hook',
              { tool: toolName, error: String(payload.error).slice(0, 400) },
              { conversationId, createdAt: now },
            )
            this.notifyRevision()
          })
          return {}
        }
        for (const task of owners) this.recordQuestion(task, ownerConversation, conversationId, false, now)
        return {}
      }

      const fileCandidate =
        args.TargetFile ?? args.AbsolutePath ?? args.Path ?? args.path ?? args.file_path ?? args.target_file
      const writeRefTools = new Set([
        'write_to_file',
        'replace_file_content',
        'multi_replace_file_content',
        'edit_file',
        'write_file',
      ])

      const assigned = primaryTask.executions.find((e) => e.endedAt === undefined && e.conversationId === ownerConversation)
      if (!assigned) return {}
      let target: string | undefined
      let digest: string | undefined
      if (!payload.error) {
        if (typeof fileCandidate !== 'string' || !fileCandidate.trim() || !writeRefTools.has(lowerName)) return {}
        const rawFile = fileCandidate.trim()
        const cwd = typeof payload.cwd === 'string' && payload.cwd.trim() ? payload.cwd.trim() : undefined
        const assignedDir = isolationRoot(assigned.isolation)
        const root = assignedDir || primaryTask.worktreePath || primaryTask.workspacePath
        const file = !isAbsolute(rawFile) && cwd ? resolve(cwd, rawFile) : rawFile
        target = normalizeFsPath(file)
        if (assignedDir && checkIsolatedTool(assignedDir, lowerName, { path: target }, cwd)) return {}
        // Avoid holding a SQLite writer lock during filesystem access.
        digest = fileProgress(!isAbsolute(target) && root ? resolve(root, target) : target, root)
      }
      let changed = false
      this.db.inTransaction(() => {
        if (!this.db.db.prepare('SELECT 1 FROM task_executions WHERE id=? AND ended_at IS NULL AND conversation_id=?')
          .get(assigned.id, ownerConversation)) return
        if (payload.error) {
          this.appendEvent(
            primaryTask.id,
            'hook_tool_error',
            'hook',
            { tool: toolName, error: String(payload.error).slice(0, 400) },
            { conversationId, createdAt: now },
          )
          changed = true
        } else if (target) {
          const previous = this.db.db.prepare(`SELECT r.id, m.value AS file_hash
            FROM task_refs r LEFT JOIN board_meta m ON m.key='file_progress:'||r.id
            WHERE r.task_id=? AND r.kind='file' AND r.target=?`).get(primaryTask.id, target)
          const id = previous ? String(previous.id) : randomUUID()
          if (!previous) {
            this.db.db.prepare(`INSERT INTO task_refs (id, task_id, subgoal_id, kind, target, label, added_by, created_at)
               VALUES (?, ?, ?, 'file', ?, ?, 'hook', ?)`)
              .run(id, primaryTask.id, assigned?.subgoalId ?? null, target, toolName, now)
          }
          const before = previous ? { kind: 'file', target, fileHash: previous.file_hash as string | null } : undefined
          if (digest && digest !== before?.fileHash) {
            this.db.db.prepare(`INSERT INTO board_meta(key, value) VALUES(?, ?)
              ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run('file_progress:' + id, digest)
          }
          changeReference(this.db, primaryTask.id, assigned?.subgoalId, before,
            { kind: 'file', target, fileHash: digest ?? before?.fileHash })
          this.appendEvent(
            primaryTask.id,
            'hook_deliverable_captured',
            'hook',
            { tool: toolName, target },
            { conversationId, createdAt: now },
          )
          changed = true
        }
        if (changed) this.notifyRevision()
      })
      if (changed) this.syncTaskSpaceProjection(primaryTask.id)
      return {}
    }

    return {}
  }
}

/** Sample file contents on a successful write, never from the Stop decision. */
function fileProgress(path: string, workspace?: string): string | undefined {
  try {
    if (!workspace || !isAbsolute(path)) return undefined
    const actual = realpathSync(path)
    if (!isPathEqualOrInside(actual, realpathSync(workspace))) return undefined
    const stat = statSync(actual)
    if (!stat.isFile()) return undefined
    const fd = openSync(actual, 'r')
    try {
      const digest = createHash('sha256').update(String(stat.size))
      // Read normal reports in full. Spread bounded samples across large files, including the centre.
      const chunkSize = 64 * 1024
      const bytes = Buffer.allocUnsafe(chunkSize)
      const chunks = Math.ceil(stat.size / chunkSize)
      const samples = Math.min(17, chunks)
      for (let i = 0; i < samples; i++) {
        const start = chunks <= samples ? i * chunkSize : Math.floor(i * (stat.size - chunkSize) / (samples - 1))
        const count = Math.min(stat.size - start, chunkSize)
        const n = readSync(fd, bytes, 0, count, start)
        if (n !== count) return undefined
        digest.update(bytes.subarray(0, n))
      }
      return digest.digest('hex')
    } finally { closeSync(fd) }
  } catch { return undefined }
}

function extractTextFromPlannerContent(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? trimmed : undefined
  }
  if (Array.isArray(value)) {
    const joined = value
      .map((item) => {
        if (typeof item === 'string') return item.trim()
        if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
          return String((item as { text: string }).text).trim()
        }
        return ''
      })
      .filter(Boolean)
      .join('\n')
    return joined || undefined
  }
  if (value && typeof value === 'object') {
    const obj = value as { parts?: unknown; text?: unknown; response?: unknown }
    if (Array.isArray(obj.parts)) {
      return extractTextFromPlannerContent(obj.parts)
    }
    if (typeof obj.text === 'string' && obj.text.trim()) {
      return obj.text.trim()
    }
    if (typeof obj.response === 'string' && obj.response.trim()) {
      return obj.response.trim()
    }
  }
  return undefined
}

interface TranscriptReceipt { summary?: string; model?: string; verdict?: ConversationReview['verdict'] }

export function extractTranscriptReceipt(transcriptPath: string | undefined, wholeReview = false): TranscriptReceipt {
  const receipt: TranscriptReceipt = {}
  if (!transcriptPath) return receipt
  try {
    const stat = statSync(transcriptPath)
    if (!stat.isFile() || stat.size <= 0) return receipt
    const maxTail = 524_288
    const offset = Math.max(0, stat.size - maxTail)
    const length = stat.size - offset
    const fd = openSync(transcriptPath, 'r')
    try {
      const buf = Buffer.allocUnsafe(length)
      readSync(fd, buf, 0, length, offset)
      const text = buf.toString('utf8')
      const lines = text.split(/\r?\n/)
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i].trim()
        if (!line) continue
        try {
          const parsed = JSON.parse(line) as {
            type?: string
            content?: unknown
            plannerResponse?: { response?: unknown; modifiedResponse?: unknown }
            modelName?: string
            model?: string
            metadata?: { modelName?: string }
            step?: { modelName?: string; plannerResponse?: { response?: unknown; modifiedResponse?: unknown } }
            response?: unknown
          }
          const reported = cleanModelName(parsed.modelName ?? parsed.step?.modelName ?? parsed.metadata?.modelName ?? parsed.model)
          receipt.model ??= reported
          if (parsed.type === 'PLANNER_RESPONSE' || parsed.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') {
            const summary =
              extractTextFromPlannerContent(parsed.content) ??
              extractTextFromPlannerContent(parsed.plannerResponse?.modifiedResponse) ??
              extractTextFromPlannerContent(parsed.plannerResponse?.response) ??
              extractTextFromPlannerContent(parsed.step?.plannerResponse?.modifiedResponse) ??
              extractTextFromPlannerContent(parsed.step?.plannerResponse?.response) ??
              extractTextFromPlannerContent(parsed.response)
            if (summary && !receipt.summary) {
              // Prefer the model on the response to an echo from trailing session metadata.
              receipt.model = reported ?? receipt.model
              const conclusion = wholeReview ? reviewConclusion(summary) : undefined
              if (conclusion?.verdict) receipt.verdict = conclusion.verdict
              receipt.summary = (conclusion?.objection ?? summary).slice(0, 2000)
            }
            if (receipt.model && receipt.summary) return receipt
          }
        } catch {
          // ignore partial first line
        }
      }
    } finally {
      closeSync(fd)
    }
  } catch {
    return receipt
  }
  return receipt
}

