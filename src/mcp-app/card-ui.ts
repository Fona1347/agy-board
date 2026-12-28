import { allBranchesAccepted } from '../core/research.ts'
import { latestReviewState } from '../core/review-receipt.ts'
import {
  TASK_TEXT_FIELDS, type TaskTextField, type TextReceipts,
  RUNNER_MODES, activeRoundKind, isRecurringSchedule, type ConversationReview, type GateReceipt, type GateSpec,
  type RunnerMode, type ScheduleRule,
} from '../core/types.ts'
import { accessDetails, commandDetails, gateLabel, modelLabel, ownerLabel, pendingQuestionLabel, readyDisplaySteps, relayHint, reviewModelLabel, runnerLabel, stepOwner, stepTimeLabel } from '../client/runner-display.ts'

export interface CardSubgoal extends GateSpec {
  staleInputs?: import('../core/research.ts').StaleInput[]
  lastGateReceipt?: GateReceipt
  dependencies?: string[]
  sortOrder?: number
  id: string
  title: string
  detail?: string
  kind?: string
  required?: boolean
  status: 'open' | 'in_progress' | 'verifying' | 'done' | 'skipped'
  assignee?: 'agent' | 'human'
  reminderTime?: string
  remindCycle?: string
  timeSlot?: string
  stepNote?: string
  sandboxDir?: string
  handoffTrigger?: 'manual' | 'auto' | 'scheduled'
}

export interface CardSubgoalRollup {
  total: number
  done: number
  inProgress?: number
  open?: number
  skipped?: number
  requiredTotal: number
  requiredDone: number
  requiredRemaining?: number
}

export interface CardRef {
  id?: string
  kind: string
  target: string
  label?: string
}

export interface CardTag {
  name: string
}

export interface CardFreeze {
  goal: string
  progress: string
  next: string
}

export interface CardTask {
  id: string
  textReceipts?: TextReceipts
  title: string
  description?: string
  userNotes?: string
  prompt?: string
  phase: string
  subPhase?: string
  priority?: 'urgent' | 'high' | 'normal' | 'low'
  taskKind?: 'agent' | 'human' | 'relay'
  humanSubKind?: 'schedule' | 'reminder'
  timeSlot?: string
  trackName?: string
  reminderAt?: number
  workspaceId?: string
  workspacePath?: string
  workspaceLabel?: string
  blockedReason?: string
  nextAction?: string
  dueAt?: number
  writeGate?: 'unlocked' | 'locked'
  permission?: string
  handover?: { workspaceId?: string; permission?: string }
  permissionConfirmedAt?: number
  worktreeBranch?: string
  planRevision?: number
  originSummary?: string
  tags?: CardTag[]
  subgoals?: CardSubgoal[]
  researchBranches?: Array<{ phase?: string; subPhase?: string; stale?: boolean }>
  subgoalRollup?: CardSubgoalRollup
  refs?: CardRef[]
  freeze?: CardFreeze
  runnerMode?: RunnerMode
  runScope?: { subgoalIds: string[]; endSubgoalId: string; finishedAt?: number }
  approvalDigest?: string
  planReceipt?: string
  schedule?: ScheduleRule
  scheduleReceipt?: string
  useWorktree?: boolean
  executions?: Array<{ startedAt?: number; endedAt?: number; pendingQuestions?: string[]; modelDowngraded?: boolean; requestedModel?: string; actualModel?: string }>
  conversations?: Array<{ conversationId: string; subgoalId?: string; role?: string; title?: string; linkedAt?: number; summary?: string; review?: ConversationReview }>
  hasUserNotes?: boolean
  updatedAt?: number
}

export interface CardCounts {
  needs_you?: number
  active?: number
  on_hold?: number
  todo?: number
  closed?: number
}

export interface CardListPayload {
  scope?: 'selection' | 'workspace' | 'overview'
  total?: number
  counts?: CardCounts
  tasks: CardTask[]
}

export interface ToolResultLike {
  isError?: boolean
  structuredContent?: Record<string, unknown>
  content?: Array<{ type?: string; text?: string }>
}

export type CallToolFn = (name: string, args: Record<string, unknown>) => Promise<ToolResultLike>

export type CardLocale = 'zh' | 'en'

export function resolveCardLocale(localeHint?: string): CardLocale {
  const raw = (
    localeHint ||
    (typeof navigator !== 'undefined' ? navigator.language : '') ||
    'en'
  ).toLowerCase()
  return raw.startsWith('zh') ? 'zh' : 'en'
}

export function extractPayloadFromToolResult(
  result: ToolResultLike | null | undefined,
): Record<string, unknown> | null {
  if (!result) return null
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent
  }
  const text = result.content?.find((c) => typeof c.text === 'string')?.text
  if (!text) return null
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, unknown>
    }
  } catch {
    // ignore non-JSON fallback
  }
  return null
}

export function extractErrorMessage(result: ToolResultLike | null | undefined, fallback: string): string {
  const payload = extractPayloadFromToolResult(result)
  if (payload && typeof payload.error === 'string' && payload.error.trim()) {
    return payload.error.trim()
  }
  const text = result?.content?.find((c) => typeof c.text === 'string')?.text?.trim()
  if (text) return text
  return fallback
}

export function extractTaskFromPayload(payload: Record<string, unknown> | null | undefined): CardTask | null {
  if (!payload) return null
  const full = payload.fullTask
  if (full && typeof full === 'object' && typeof (full as CardTask).id === 'string') {
    return full as CardTask
  }
  const single = payload.task
  if (single && typeof single === 'object' && typeof (single as CardTask).id === 'string') {
    return single as CardTask
  }
  return null
}

export function isTaskDraft(task: Pick<CardTask, 'phase' | 'subPhase'>): boolean {
  return task.phase === 'todo' && task.subPhase === 'draft'
}

export function isTaskPermissionPending(task: Pick<CardTask, 'subPhase'>): boolean {
  return task.subPhase === 'permission_pending'
}

export function isTaskDispatchable(
  task: Pick<CardTask, 'phase' | 'subPhase' | 'workspaceId' | 'workspacePath' | 'taskKind'>,
): boolean {
  if (task.taskKind === 'human') return false
  if (isTaskDraft(task) || task.subPhase === 'idea' || task.subPhase === 'backlog' || task.phase === 'active') return false
  if (isTaskPermissionPending(task)) return false
  if (task.phase === 'closed') return false
  return Boolean(task.workspaceId || task.workspacePath)
}

interface CopyStrings {
  loading: string
  cancelled: string
  emptyList: string
  boardTitle: string
  backToList: string
  edit: string
  closeEdit: string
  save: string
  saving: string
  cancel: string
  detailsExpand: string
  detailsCollapse: string
  dispatch: string
  dispatching: string
  openInBoard: string
  approveDraftBtn: string
  approveAndRunBtn: string
  confirmPermBtn: string
  completeHumanBtn: string
  completeBatonBtn: string
  approveCloseBtn: string
  refresh: string
  titleLabel: string
  briefLabel: string
  briefHint: string
  nextActionLabel: string
  contractLabel: string
  statusNoteLabel: string
  humanNotesTitle: string
  humanNotesHint: string
  editNotes: string
  saveNotes: string
  freezeTitle: string
  refsTitle: string
  subgoalsTitle: string
  requiredTag: string
  optionalTag: string
  addSubgoalPlaceholder: string
  addSubgoalBtn: string
  draftBannerTitle: string
  draftBannerBody: string
  permBannerTitle: string
  permBannerBody: string
  writeGateLocked: string
  focusSentToast: string
  savedToast: string
  approvedDraftToast: string
  confirmedPermToast: string
  dispatchedToast: string
  noWorkspaceDispatchTip: string
  draftDispatchTip: string
  permDispatchTip: string
  closedDispatchTip: string
  locateShort: string
  priorityLabel: string
  noContract: string
  originLabel: string
}

const COPY: Record<CardLocale, CopyStrings> = {
  zh: {
    loading: '正在加载 Agy Board 任务卡...',
    cancelled: '工具调用已取消。',
    emptyList: '暂无匹配任务。',
    boardTitle: 'Agy Board 任务',
    backToList: '返回列表',
    edit: '编辑',
    closeEdit: '收起编辑',
    save: '保存更改',
    saving: '保存中...',
    cancel: '取消',
    detailsExpand: '展开说明',
    detailsCollapse: '收起说明',
    dispatch: '立即开跑',
    dispatching: '启动中...',
    openInBoard: '在看板打开',
    approveDraftBtn: '审校通过',
    approveAndRunBtn: '审校并开跑',
    confirmPermBtn: '确认提权',
    completeHumanBtn: '标记为已完成',
    completeBatonBtn: '确认本步完成',
    approveCloseBtn: '验收通过',
    refresh: '刷新',
    titleLabel: '任务标题',
    briefLabel: '任务简述 (1-3 句)',
    briefHint: '保持简短可读；详细计划放在执行契约。',
    nextActionLabel: '下一步',
    contractLabel: '执行契约 (Prompt)',
    statusNoteLabel: '状态说明',
    humanNotesTitle: '我的备注',
    humanNotesHint: 'AI 只读最高优先级覆盖',
    editNotes: '编辑备注',
    saveNotes: '保存备注',
    freezeTitle: '上下文冻结快照',
    refsTitle: '已登记产出 (Refs)',
    subgoalsTitle: '步骤',
    requiredTag: '必达',
    optionalTag: '可选',
    addSubgoalPlaceholder: '添加步骤，回车确认...',
    addSubgoalBtn: '添加',
    draftBannerTitle: 'AI 草稿 · 待你审校',
    draftBannerBody: '审校无误后可直接原地放行或立即开跑，无需跳转侧边栏。',
    permBannerTitle: '请求提权确认',
    permBannerBody: '此任务请求了高于默认会话级别的权限，确认后即可启动。',
    writeGateLocked: '写门禁锁定',
    focusSentToast: '已在右侧看板定位该任务。',
    savedToast: '已保存到 Agy Board。',
    approvedDraftToast: '已审校通过，转入 Ready。',
    confirmedPermToast: '已确认提权。',
    dispatchedToast: '已启动会话：',
    noWorkspaceDispatchTip: '需先绑定工作区后方可启动',
    draftDispatchTip: '点击「审校并开跑」直接放行启动',
    permDispatchTip: '请先确认提权',
    closedDispatchTip: '已完成任务不可启动',
    locateShort: '定位',
    priorityLabel: '优先级',
    noContract: '暂未填写执行契约。',
    originLabel: '来源线索',
  },
  en: {
    loading: 'Loading Agy Board card...',
    cancelled: 'Tool call cancelled.',
    emptyList: 'No matching tasks.',
    boardTitle: 'Agy Board',
    backToList: 'Back to list',
    edit: 'Edit',
    closeEdit: 'Close Edit',
    save: 'Save',
    saving: 'Saving...',
    cancel: 'Cancel',
    detailsExpand: 'Details',
    detailsCollapse: 'Less',
    dispatch: 'Start Session',
    dispatching: 'Starting...',
    openInBoard: 'Open in Board',
    approveDraftBtn: 'Approve',
    approveAndRunBtn: 'Approve & Run',
    confirmPermBtn: 'Confirm Permission',
    completeHumanBtn: 'Mark Done',
    completeBatonBtn: 'Confirm step',
    approveCloseBtn: 'Approve & Close',
    refresh: 'Refresh',
    titleLabel: 'Title',
    briefLabel: 'Task Brief (1-3 sentences)',
    briefHint: 'Keep concise; detailed instructions belong in Contract.',
    nextActionLabel: 'Next',
    contractLabel: 'Execution Contract (Prompt)',
    statusNoteLabel: 'Status Note',
    humanNotesTitle: 'My Notes',
    humanNotesHint: 'Human-exclusive highest override',
    editNotes: 'Edit notes',
    saveNotes: 'Save notes',
    freezeTitle: 'Freeze Snapshot',
    refsTitle: 'Deliverables (Refs)',
    subgoalsTitle: 'Subgoals',
    requiredTag: 'Required',
    optionalTag: 'Optional',
    addSubgoalPlaceholder: 'Add step, press Enter...',
    addSubgoalBtn: 'Add',
    draftBannerTitle: 'AI Draft · Ready to Review',
    draftBannerBody: 'Approve inline to mark Ready or Approve & Run immediately.',
    permBannerTitle: 'Elevated Permission Requested',
    permBannerBody: 'Confirm elevated permission inline before launching.',
    writeGateLocked: 'WRITE GATE LOCKED',
    focusSentToast: 'Focused task in Agy Board sidebar.',
    savedToast: 'Saved to Agy Board.',
    approvedDraftToast: 'Draft approved to Ready.',
    confirmedPermToast: 'Permission confirmed.',
    dispatchedToast: 'Started session: ',
    noWorkspaceDispatchTip: 'Bind a workspace before starting',
    draftDispatchTip: 'Click Approve & Run to start immediately',
    permDispatchTip: 'Confirm permission first',
    closedDispatchTip: 'Closed tasks cannot be launched',
    locateShort: 'Locate',
    priorityLabel: 'Priority',
    noContract: 'No execution contract written yet.',
    originLabel: 'Origin',
  },
}

const PRIORITY_LABELS: Record<CardLocale, Record<'urgent' | 'high' | 'normal' | 'low', string>> = {
  zh: { urgent: '紧急', high: '高', normal: '普通', low: '低' },
  en: { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' },
}

type IconKind = 'branch' | 'clock' | 'star' | 'check' | 'play' | 'shield' | 'user' | 'bot' | 'chevron' | 'arrowLeft'

function svgIcon(kind: IconKind, size = 12): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.style.flexShrink = '0'

  const add = (tag: string, attrs: Record<string, string>) => {
    const n = document.createElementNS(ns, tag)
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v)
    svg.appendChild(n)
  }

  switch (kind) {
    case 'branch':
      add('line', { x1: '6', y1: '3', x2: '6', y2: '15' })
      add('circle', { cx: '18', cy: '6', r: '3' })
      add('circle', { cx: '6', cy: '18', r: '3' })
      add('path', { d: 'M18 9a9 9 0 0 1-9 9' })
      break
    case 'clock':
      add('circle', { cx: '12', cy: '12', r: '10' })
      add('polyline', { points: '12 6 12 12 16 14' })
      break
    case 'star':
      add('polygon', { points: '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2' })
      break
    case 'check':
      add('polyline', { points: '20 6 9 17 4 12' })
      break
    case 'play':
      add('polygon', { points: '6 3 20 12 6 21 6 3' })
      break
    case 'shield':
      add('path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10' })
      add('path', { d: 'M12 8v4' })
      add('path', { d: 'M12 16h.01' })
      break
    case 'user':
      add('path', { d: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2' })
      add('circle', { cx: '12', cy: '7', r: '4' })
      break
    case 'bot':
      add('rect', { width: '18', height: '12', x: '3', y: '8', rx: '2' })
      add('path', { d: 'M12 8V4H8' })
      break
    case 'arrowLeft':
      add('path', { d: 'm12 19-7-7 7-7' })
      add('path', { d: 'M19 12H5' })
      break
    case 'chevron':
    default:
      add('path', { d: 'm6 9 6 6 6-6' })
      break
  }
  return svg
}

function btnWithIcon(
  kind: IconKind,
  label: string,
  cls: string,
): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = cls
  btn.appendChild(svgIcon(kind, 11))
  btn.appendChild(document.createTextNode(label))
  return btn
}

export function formatPhaseBadge(phase: string, subPhase: string | undefined, locale: CardLocale): string {
  const isZh = locale === 'zh'
  if (phase === 'todo' && subPhase === 'idea') return isZh ? '想法' : 'Idea'
  if (phase === 'active' && subPhase === 'verifying') return isZh ? '复核中' : 'Reviewing'
  if (phase === 'todo' && subPhase === 'draft') return isZh ? 'AI 草稿' : 'AI Draft'
  if (phase === 'todo' && subPhase === 'backlog') return isZh ? '储备池' : 'Backlog'
  if (phase === 'todo') return isZh ? '待启动' : 'Ready'
  if (phase === 'active') return isZh ? '执行中' : 'Active'
  if (phase === 'needs_you') {
    if (subPhase === 'permission_pending') return isZh ? '待提权' : 'Permission'
    if (subPhase === 'blocked') return isZh ? '受阻' : 'Blocked'
    if (subPhase === 'needs_input') return isZh ? '待回复' : 'Input'
    if (subPhase === 'reminder_due') return isZh ? '到点提醒' : 'Reminder'
    if (subPhase === 'human_turn') return isZh ? '轮到你了' : 'Your turn'
    return isZh ? '待验收' : 'Review'
  }
  if (phase === 'on_hold') return isZh ? '停住了' : 'On Hold'
  if (phase === 'closed') return subPhase === 'cancelled' ? (isZh ? '已取消' : 'Cancelled') : (isZh ? '已完成' : 'Done')
  return subPhase ? `${phase} / ${subPhase}` : phase
}

function resolvePillClass(phase: string, subPhase?: string): string {
  if (phase === 'todo' && subPhase === 'draft') return 'pill pill-warn'
  if (phase === 'needs_you') {
    if (subPhase === 'blocked') return 'pill pill-danger'
    if (subPhase === 'permission_pending' || subPhase === 'needs_input' || subPhase === 'reminder_due' || subPhase === 'human_turn') {
      return 'pill pill-warn'
    }
    return 'pill pill-ok'
  }
  if (phase === 'active') return 'pill pill-active'
  if (phase === 'on_hold') return 'pill pill-danger'
  if (phase === 'closed') return 'pill pill-ok'
  return 'pill'
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string | number | null,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

export interface CardControllerOptions {
  root: HTMLElement
  callTool: CallToolFn
  locale?: CardLocale
  canCallTools?: () => boolean
  onRendered?: () => void
}

export interface CardAppController {
  setLocale(locale: CardLocale): void
  showLoading(hintTitle?: string): void
  showCancelled(): void
  handleToolResult(result: ToolResultLike): void
  handlePayload(payload: Record<string, unknown> | null | undefined): void
  getState(): {
    mode: 'loading' | 'cancelled' | 'error' | 'single' | 'list'
    task: CardTask | null
    list: CardListPayload | null
    editing: boolean
    expanded: boolean
  }
}

export function createCardAppController(options: CardControllerOptions): CardAppController {
  const { root, callTool, onRendered } = options
  const canCallTools = options.canCallTools ?? (() => true)

  let locale: CardLocale = options.locale ?? resolveCardLocale()
  let mode: 'loading' | 'cancelled' | 'error' | 'single' | 'list' = 'loading'
  let currentTask: CardTask | null = null
  let currentList: CardListPayload | null = null
  let editing = false
  let editingNotes = false
  let expanded = false
  let stepsOpen: boolean | undefined
  let listExpanded = false
  let prioMenuOpen = false
  let expandedSubgoalId: string | null = null
  let busyAction: string | null = null
  let feedback: { kind: 'ok' | 'info' | 'error'; text: string } | null = null

  const drafts = { title: '', description: '', nextAction: '', prompt: '', userNotes: '' }
  const base = { ...drafts }
  let newSubgoalDraft = ''
  let gateDraft: { id: string; mode: NonNullable<GateSpec['gateMode']>; command: string } | undefined
  const hasEdit = () => editing || editingNotes || !!gateDraft || !!newSubgoalDraft.trim()
  function resetEditors() {
    editing = false
    editingNotes = false
    gateDraft = undefined
    newSubgoalDraft = ''
    expandedSubgoalId = null
    stepsOpen = undefined
    expanded = false
    seenApproval = undefined
  }
  let seenApproval: string | undefined

  const c = () => COPY[locale]

  function setFeedback(kind: 'ok' | 'info' | 'error', text: string) {
    feedback = { kind, text }
    render()
  }

  function syncDraftsFromTask(task: CardTask, preserveEdits = false) {
    for (const field of TASK_TEXT_FIELDS) {
      const latest = task[field] ?? ''
      if (preserveEdits && drafts[field] !== base[field] && drafts[field].trim() !== latest) continue
      drafts[field] = base[field] = latest
    }
  }

  function conflicted(task: CardTask, field: TaskTextField) {
    return base[field] !== (task[field] ?? '')
  }

  function showConflict(container: HTMLElement, task: CardTask, field: TaskTextField) {
    if (!conflicted(task, field)) return
    const zh = locale === 'zh'
    const box = el('div', 'inline-callout')
    box.dataset.testid = 'text-conflict-' + field
    box.setAttribute('role', 'alert')
    box.appendChild(el('div', 'callout-label', zh ? '其他窗口已保存的内容' : 'Saved in another window'))
    const latest = task[field] ?? ''
    const content = el('div', 'pre-wrap', latest || (zh ? '（空）' : '(empty)'))
    content.style.maxHeight = '9em'
    content.style.overflow = 'auto'
    content.tabIndex = 0
    box.appendChild(content)
    const row = el('div', 'row')
    for (const useLatest of [true, false]) {
      const label = useLatest ? (zh ? '采用最新内容' : 'Use latest') : (zh ? '保留我的编辑' : 'Keep my edit')
      const btn = el('button', 'btn btn-xs btn-ghost', label)
      btn.type = 'button'
      btn.dataset.action = useLatest ? 'use-latest' : 'keep-local'
      btn.disabled = Boolean(busyAction)
      btn.addEventListener('click', () => {
        if (currentTask !== task) return
        base[field] = latest
        if (useLatest) drafts[field] = latest
        feedback = null
        render()
      })
      row.appendChild(btn)
    }
    box.appendChild(row)
    container.appendChild(box)
  }

  async function refreshTask(taskId: string): Promise<void> {
    const res = await callTool('board_get', { taskId })
    if (res.isError) {
      throw new Error(extractErrorMessage(res, 'Failed to refresh task'))
    }
    const fresh = extractTaskFromPayload(extractPayloadFromToolResult(res))
    if (fresh?.id === taskId && currentTask?.id === taskId) {
      currentTask = fresh
      syncDraftsFromTask(fresh, editing || editingNotes)
    }
  }

  async function runAction(actionName: string, fn: () => Promise<void>) {
    if (busyAction) return
    busyAction = actionName
    render()
    try {
      await fn()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      feedback = { kind: 'error', text: locale === 'zh' && msg.includes('step-in-use')
        ? '正在执行或复核的步骤依赖此结果，请等它结束后再重开。' : msg }
    } finally {
      busyAction = null
      render()
    }
  }

  function applyTaskResponse(res: ToolResultLike, taskId: string, fallbackErr: string): Promise<void> | void {
    if (res.isError) {
      throw new Error(extractErrorMessage(res, fallbackErr))
    }
    const payload = extractPayloadFromToolResult(res)
    const updated = extractTaskFromPayload(payload)
    if (updated?.id === taskId && currentTask?.id === taskId && Array.isArray(updated.subgoals)) {
      currentTask = updated
      syncDraftsFromTask(updated, editing || editingNotes)
      return
    }
    return refreshTask(taskId)
  }

  async function saveText(taskId: string, notes: boolean, args: Record<string, unknown>) {
    await runAction(notes ? 'save-notes' : 'save', async () => {
      const res = await callTool(notes ? 'board_app_save_user_notes' : 'board_update', args)
      if (currentTask?.id !== taskId) return
      if (res.isError && extractErrorMessage(res, '').includes('text-changed')) {
        await refreshTask(taskId)
        feedback = { kind: 'error', text: locale === 'zh'
          ? '文字已更新，已保留你的编辑，请核对后再保存。'
          : 'Text changed. Compare your edit with the latest version before saving.' }
        return
      }
      await applyTaskResponse(res, taskId, 'Failed to save text')
      if (currentTask?.id !== taskId) return
      editing = editingNotes = false
      syncDraftsFromTask(currentTask)
      feedback = { kind: 'ok', text: c().savedToast }
    })
  }

  async function handleSaveEdits() {
    const task = currentTask
    if (!task || !editing) return
    if (!drafts.title.trim()) {
      setFeedback('error', locale === 'zh' ? '标题不能为空。' : 'Title cannot be empty.')
      return
    }
    const patch: Record<string, unknown> = {}
    const textReceipts: TextReceipts = {}
    for (const field of TASK_TEXT_FIELDS) {
      if (field === 'userNotes') continue
      if (conflicted(task, field)) return
      const value = drafts[field].trim()
      if (value === base[field]) continue
      patch[field] = field === 'nextAction' && !value ? null : value
      textReceipts[field] = task.textReceipts?.[field]
    }
    if (Object.keys(patch).length === 0) {
      editing = false
      render()
      return
    }
    await saveText(task.id, false, { taskId: task.id, ...patch, textReceipts })
  }

  async function handleSaveNotes() {
    const task = currentTask
    if (!task || !editingNotes || conflicted(task, 'userNotes')) return
    await saveText(task.id, true, {
      taskId: task.id, userNotes: drafts.userNotes, noteReceipt: task.textReceipts?.userNotes,
    })
  }

  async function handlePriorityChange(priority: 'urgent' | 'high' | 'normal' | 'low') {
    prioMenuOpen = false
    if (!currentTask || currentTask.priority === priority) {
      render()
      return
    }
    const taskId = currentTask.id
    await runAction('priority', async () => {
      const res = await callTool('board_update', { taskId, priority })
      await applyTaskResponse(res, taskId, 'Failed to update priority')
      feedback = { kind: 'ok', text: c().savedToast }
    })
  }

  async function handleApproveDraft(task: CardTask) {
    if (currentTask !== task || hasEdit()) return
    const { id: taskId, approvalDigest, planReceipt } = task
    await runAction('approve-draft', async () => {
      const res = await callTool('board_app_approve_draft', { taskId, approvalDigest, planReceipt })
      await applyTaskResponse(res, taskId, 'Failed to approve draft')
      feedback = { kind: 'ok', text: c().approvedDraftToast }
    })
  }

  async function handleApproveAndDispatch(task: CardTask) {
    if (currentTask !== task || hasEdit()) return
    const { id: taskId, approvalDigest, planReceipt } = task
    await runAction('approve-dispatch', async () => {
      const res = await callTool('board_app_approve_and_dispatch', { taskId, mode: 'auto', approvalDigest, planReceipt })
      if (res.isError) throw new Error(extractErrorMessage(res, 'Failed to approve & dispatch'))
      const payload = extractPayloadFromToolResult(res)
      const convId = typeof payload?.conversationId === 'string' ? payload.conversationId : ''
      const updated = extractTaskFromPayload(payload)
      if (updated && Array.isArray(updated.subgoals)) currentTask = updated
      else await refreshTask(taskId)
      feedback = {
        kind: 'ok',
        text: convId ? `${c().dispatchedToast}${convId.slice(0, 8)}` : c().approvedDraftToast,
      }
    })
  }

  async function handleConfirmPermission(task: CardTask) {
    if (currentTask !== task || hasEdit()) return
    const { id: taskId, approvalDigest, planReceipt } = task
    await runAction('confirm-perm', async () => {
      const res = await callTool('board_app_confirm_permission', { taskId, approvalDigest, planReceipt })
      await applyTaskResponse(res, taskId, 'Failed to confirm permission')
      feedback = { kind: 'ok', text: c().confirmedPermToast }
    })
  }

  async function handleToggleSubgoalStatus(task: CardTask, sg: CardSubgoal) {
    if (currentTask !== task || hasEdit()) return
    const taskId = task.id
    const nextStatus = sg.status === 'done' ? 'open' : 'done'
    await runAction(`sg:${sg.id}`, async () => {
      const tool = sg.assignee === 'human' || sg.gateMode === 'manual' ? 'board_app_human_step' : 'board_subgoal_update'
      const res = await callTool(tool, {
        taskId,
        subgoalId: sg.id,
        status: nextStatus,
        planReceipt: task.planReceipt ?? '',
      })
      await applyTaskResponse(res, taskId, 'Failed to update subgoal')
    })
  }

  async function handleToggleSubgoalRequired(sg: CardSubgoal) {
    if (!currentTask) return
    const taskId = currentTask.id
    await runAction(`sg-req:${sg.id}`, async () => {
      const res = await callTool('board_subgoal_update', {
        taskId,
        subgoalId: sg.id,
        required: !sg.required,
      })
      await applyTaskResponse(res, taskId, 'Failed to update subgoal')
    })
  }

  async function handleAddSubgoal() {
    if (!currentTask) return
    const title = newSubgoalDraft.trim()
    if (!title) return
    const taskId = currentTask.id
    await runAction('sg-add', async () => {
      const res = await callTool('board_subgoal_update', {
        taskId,
        title,
        required: true,
        assignee: currentTask?.taskKind === 'human' ? 'human' : 'agent',
      })
      await applyTaskResponse(res, taskId, 'Failed to add subgoal')
      newSubgoalDraft = ''
    })
  }

  async function handleFocusInBoard(taskId: string) {
    await runAction(`focus:${taskId}`, async () => {
      const res = await callTool('board_card', { taskId, focusInBoard: true })
      if (res.isError) {
        throw new Error(extractErrorMessage(res, 'Failed to focus task in board'))
      }
      feedback = { kind: 'info', text: c().focusSentToast }
    })
  }

  async function handleDispatch(task: CardTask) {
    if (currentTask !== task || hasEdit()) return
    const taskId = currentTask.id
    await runAction('dispatch', async () => {
      const res = await callTool('board_dispatch', { taskId, mode: 'auto', planReceipt: task.planReceipt ?? '' })
      if (res.isError) {
        throw new Error(extractErrorMessage(res, 'Failed to dispatch task'))
      }
      const payload = extractPayloadFromToolResult(res)
      const convId = typeof payload?.conversationId === 'string' ? payload.conversationId : ''
      const updated = extractTaskFromPayload(payload)
      if (updated && Array.isArray(updated.subgoals)) currentTask = updated
      else await refreshTask(taskId)
      feedback = {
        kind: 'ok',
        text: convId ? `${c().dispatchedToast}${convId.slice(0, 8)}` : c().savedToast,
      }
    })
  }

  async function handleAcceptRound(task: CardTask) {
    if (currentTask !== task || hasEdit() || !task.planReceipt || !task.scheduleReceipt) return
    await runAction('accept-round', async () => {
      const res = await callTool('board_app_accept_round', {
        taskId: task.id, planReceipt: task.planReceipt, scheduleReceipt: task.scheduleReceipt,
      })
      await applyTaskResponse(res, task.id, 'Failed to accept this round')
      feedback = { kind: 'ok', text: locale === 'zh' ? '本轮已完成' : 'Round complete' }
    })
  }

  async function handleTransitionDone(task: CardTask) {
    if (currentTask !== task || hasEdit()) return
    const taskId = task.id
    await runAction('complete', async () => {
      const res = await callTool('board_transition', { taskId, phase: 'closed', subPhase: 'done', planReceipt: task.planReceipt ?? '' })
      await applyTaskResponse(res, taskId, 'Failed to mark complete')
      feedback = { kind: 'ok', text: c().savedToast }
    })
  }

  async function handleCompleteHumanBaton(task: CardTask, subgoalId: string) {
    if (currentTask !== task || hasEdit()) return
    const taskId = task.id
    await runAction('complete-baton', async () => {
      const res = await callTool('board_app_human_step', {
        taskId,
        subgoalId,
        status: 'done',
        planReceipt: task.planReceipt ?? '',
      })
      await applyTaskResponse(res, taskId, 'Failed to complete baton')
      feedback = { kind: 'ok', text: c().savedToast }
    })
  }

  async function handleOpenFromList(taskId: string) {
    const sourceList = currentList
    await runAction(`open:${taskId}`, async () => {
      const res = await callTool('board_get', { taskId })
      if (res.isError) throw new Error(extractErrorMessage(res, 'Failed to load task'))
      const task = extractTaskFromPayload(extractPayloadFromToolResult(res))
      if (task?.id === taskId && currentList === sourceList && currentList?.tasks.some(t => t.id === taskId)) {
        currentTask = task
        syncDraftsFromTask(task)
        mode = 'single'
        resetEditors()
        prioMenuOpen = false
        feedback = null
      }
    })
  }

  function renderSingleTask(task: CardTask) {
    const strings = c()
    const interactive = canCallTools()
    const taskKind = task.taskKind ?? 'agent'
    const draft = isTaskDraft(task)
    const zh = locale === 'zh'
    const commands = commandDetails(task, zh)
    const access = accessDetails(task, zh)
    const confirmation = task.approvalDigest && [task.approvalDigest, task.planReceipt].join('/')
    const canApprove = !(commands || access) || Boolean(confirmation && seenApproval === confirmation)
    const review = latestReviewState(task)
    const round = activeRoundKind(task)
    const personalSchedule = task.schedule?.deferredReminder ?? task.schedule
    const personalRecurring = taskKind === 'human' && personalSchedule?.enabled && isRecurringSchedule(personalSchedule)
    const questions = pendingQuestionLabel(task, zh)
    const held = task.subgoals?.some((sg) => sg.status === 'verifying')
    const permPending = isTaskPermissionPending(task)
    const dispatchable = isTaskDispatchable(task)
    const hasWorkspace = Boolean(task.workspaceId || task.workspacePath)

    const card = el('div', 'agy-card')
    card.dataset.taskId = task.id

    // Optional back button if drilled down from list
    if (currentList) {
      const navRow = el('div', 'row between nav-strip')
      const backBtn = btnWithIcon('arrowLeft', strings.backToList, 'btn btn-ghost btn-xs')
      backBtn.disabled = Boolean(busyAction)
      backBtn.addEventListener('click', () => {
        if (hasEdit()) return setFeedback('info', editHint.textContent ?? '')
        if (currentList) currentList.tasks = currentList.tasks.map(t =>
          t.id === task.id ? { ...task, hasUserNotes: Boolean(task.userNotes?.trim()) } : t)
        currentTask = null
        mode = 'list'
        resetEditors()
        prioMenuOpen = false
        feedback = null
        render()
      })
      navRow.appendChild(backBtn)
      card.appendChild(navRow)
    }

    // Use a single status indicator. The role belongs with the workspace and date.
    const header = el('div', 'row between header-row')
    const titleWrap = el('div', 'title-group')
    const h2 = el('h2', 'card-title', task.title || '(Untitled task)')
    titleWrap.appendChild(h2)
    header.appendChild(titleWrap)

    const rightPills = el('div', 'row pills-group')
    const metaRow = el('div', 'row meta-row')
    const role = el('span', 'meta-chip task-owner')
    const owners = new Set(task.subgoals?.map(s => stepOwner(s, taskKind)))
    const relay = taskKind === 'relay' || owners.size > 1
    const owner = task.subgoals?.length ? stepOwner(task.subgoals[0], taskKind) : stepOwner({}, taskKind)
    role.appendChild(svgIcon(!relay && owner === 'agent' ? 'bot' : 'user', 12))
    role.appendChild(document.createTextNode(relay ? (zh ? '人机接力' : 'Human + AI') : ownerLabel(owner, zh)))
    metaRow.appendChild(role)
    rightPills.appendChild(
      el('span', resolvePillClass(task.phase, task.subPhase), formatPhaseBadge(task.phase, task.subPhase, locale)),
    )

    if (interactive) {
      const prioWrap = el('div', 'prio-menu-wrap')
      const prioBtn = el('button', `prio-pill-btn prio-${task.priority || 'normal'}`)
      prioBtn.type = 'button'
      prioBtn.dataset.testid = 'card-prio-btn'
      prioBtn.setAttribute('aria-label', strings.priorityLabel)
      prioBtn.setAttribute('aria-haspopup', 'listbox')
      prioBtn.setAttribute('aria-expanded', prioMenuOpen ? 'true' : 'false')
      prioBtn.disabled = Boolean(busyAction)
      prioBtn.appendChild(document.createTextNode(PRIORITY_LABELS[locale][task.priority || 'normal']))
      prioBtn.appendChild(svgIcon('chevron', 11))
      prioBtn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        prioMenuOpen = !prioMenuOpen
        render()
      })
      prioWrap.appendChild(prioBtn)

      if (prioMenuOpen) {
        const menu = el('div', 'prio-menu-pop')
        menu.setAttribute('role', 'listbox')
        menu.dataset.testid = 'card-prio-menu'
        for (const p of ['urgent', 'high', 'normal', 'low'] as const) {
          const optBtn = el('button', `prio-menu-item${(task.priority || 'normal') === p ? ' is-selected' : ''}`)
          optBtn.type = 'button'
          optBtn.setAttribute('role', 'option')
          optBtn.setAttribute('aria-selected', (task.priority || 'normal') === p ? 'true' : 'false')
          optBtn.dataset.prioValue = p
          optBtn.appendChild(document.createTextNode(PRIORITY_LABELS[locale][p]))
          if ((task.priority || 'normal') === p) optBtn.appendChild(svgIcon('check', 11))
          optBtn.addEventListener('click', () => {
            void handlePriorityChange(p)
          })
          menu.appendChild(optBtn)
        }
        prioWrap.appendChild(menu)
      }
      rightPills.appendChild(prioWrap)
    } else {
      rightPills.appendChild(el('span', 'pill', PRIORITY_LABELS[locale][task.priority || 'normal']))
    }

    if (task.writeGate === 'locked') {
      rightPills.appendChild(el('span', 'pill pill-danger', strings.writeGateLocked))
    }
    header.appendChild(rightPills)
    card.appendChild(header)

    if (task.workspaceLabel || task.workspacePath) {
      const wsChip = el('span', 'ws-chip', task.workspaceLabel || task.workspacePath)
      if (task.workspacePath) wsChip.title = task.workspacePath
      metaRow.prepend(wsChip)
    }
    if (task.trackName) {
      metaRow.appendChild(el('span', 'tag-chip', task.trackName))
    }
    const permission = task.handover?.permission ?? task.permission
    if (permission === 'workspace-write' || permission === 'danger-full-access') {
      const permLabel =
        permission === 'danger-full-access'
          ? (locale === 'zh' ? '完全权限' : 'Full Access')
          : (locale === 'zh' ? '写工作区' : 'Workspace Write')
      const pChip = el(
        'span',
        permission === 'danger-full-access' ? 'pill pill-danger' : 'pill pill-warn',
      )
      pChip.dataset.testid = 'card-perm-badge'
      pChip.appendChild(svgIcon('shield', 10))
      pChip.appendChild(document.createTextNode(permLabel))
      metaRow.appendChild(pChip)
    }
    if (task.worktreeBranch) {
      const brChip = el('span', 'meta-chip meta-mono')
      brChip.appendChild(svgIcon('branch', 11))
      brChip.appendChild(document.createTextNode(task.worktreeBranch))
      metaRow.appendChild(brChip)
    }
    const date = task.dueAt ?? task.reminderAt
    if (task.timeSlot || date) {
      const tmChip = el('span', 'meta-chip tabular-nums')
      tmChip.appendChild(svgIcon('clock', 12))
      const label = task.timeSlot || (date ? new Date(date).toLocaleString(zh ? 'zh-CN' : 'en', {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
      }) : '')
      tmChip.appendChild(document.createTextNode(label))
      if (date) tmChip.title = new Date(date).toLocaleString()
      metaRow.appendChild(tmChip)
    }
    const longBrief = (task.description?.length ?? 0) > 90 || (task.description?.trim().split('\n').length ?? 0) > 2
    const hasDetails = taskKind !== 'human' || longBrief || task.originSummary?.trim() || task.prompt?.trim() || task.refs?.length || task.freeze
    if ((expanded || !hasDetails) && task.tags?.length) {
      for (const t of task.tags.slice(0, 5)) {
        metaRow.appendChild(el('span', 'tag-chip', `#${t.name}`))
      }
    }
    if (metaRow.childNodes.length > 0) {
      card.appendChild(metaRow)
    }

    if (taskKind !== 'human' && task.subPhase !== 'idea') {
      const modes = el('div', 'row runner-options')
      const mode = task.runnerMode ?? 'goal_continuous'
      if (interactive && task.phase === 'todo') {
        for (const value of RUNNER_MODES) {
          const btn = el('button', 'btn btn-ghost btn-xs', runnerLabel(value, zh))
          btn.type = 'button'
          btn.dataset.runner = value
          btn.setAttribute('aria-pressed', String(mode === value))
          btn.disabled = Boolean(busyAction) || mode === value
          btn.addEventListener('click', () => void runAction('runner', async () => {
            const result = await callTool('board_update', { taskId: task.id, runnerMode: value })
            await applyTaskResponse(result, task.id, 'Unable to change execution mode')
          }))
          modes.appendChild(btn)
        }
      } else {
        modes.appendChild(el('span', 'meta-chip', runnerLabel(mode, zh)))
      }
      card.appendChild(modes)
    }
    const models = [reviewModelLabel(review, zh), ...(task.executions ?? []).map((run) => modelLabel(run, zh))]
    for (const label of new Set(models.filter(Boolean))) {
      card.appendChild(el('div', 'pre-wrap gate-warn', label))
    }
    // Keep focus and the cursor in the text field while the actions update.
    const editHint = el('div', 'muted-xs', zh
      ? '请先保存或取消编辑，再审批或启动任务。'
      : 'Save or discard your edits before approval or launch.')
    const decisions = new Map<HTMLButtonElement | HTMLInputElement, boolean>()
    const syncEdits = () => {
      const pending = hasEdit()
      editHint.hidden = !pending
      for (const [control, disabled] of decisions) control.disabled = pending || disabled || Boolean(busyAction)
    }
    card.appendChild(editHint)
    if (draft && (commands || access)) {
      const container = el('div', 'section gate-commands')
      container.appendChild(el('div', 'sec-title', commands
        ? (zh ? '将允许执行以下本地命令' : 'Local commands to approve')
        : (zh ? '核对会话权限与工作区' : 'Check session access and workspace')))
      container.appendChild(el('pre', 'pre-wrap', commands || access))
      const label = el('label', 'row')
      const check = el('input', 'sg-check')
      check.type = 'checkbox'
      check.dataset.role = commands ? 'review-commands' : 'review-access'
      check.checked = canApprove
      decisions.set(check, !interactive || !task.approvalDigest)
      check.addEventListener('change', () => {
        seenApproval = check.checked ? confirmation : undefined
        render()
      })
      label.append(check, document.createTextNode(commands
        ? (zh ? '已核对命令、权限和工作区' : 'I checked the commands, access and workspace')
        : (zh ? '批准时同时确认以上会话设置' : 'Approve these session settings with the draft')))
      container.appendChild(label)
      card.appendChild(container)
    }

    // Direct Human-Gate Notice (Calm Quiet Workbench surface with IN-PLACE app action)
    if (draft) {
      const banner = el('div', 'gate-banner gate-warn')
      banner.dataset.testid = 'draft-gate-banner'
      const textCol = el('div', 'gate-text')
      textCol.appendChild(el('div', 'gate-title', strings.draftBannerTitle))
      banner.appendChild(textCol)
      if (interactive) {
        const approveBtn = btnWithIcon('check', strings.approveDraftBtn, 'btn btn-accent-outline btn-sm')
        approveBtn.dataset.action = 'approve-draft'
        decisions.set(approveBtn, !canApprove)
        approveBtn.addEventListener('click', () => {
          void handleApproveDraft(task)
        })
        banner.appendChild(approveBtn)
      }
      card.appendChild(banner)
    } else if (permPending) {
      const banner = el('div', 'gate-banner gate-danger')
      banner.dataset.testid = 'perm-gate-banner'
      const textCol = el('div', 'gate-text')
      textCol.appendChild(el('div', 'gate-title', strings.permBannerTitle))
      if (access) textCol.appendChild(el('div', 'pre-wrap', access))
      banner.appendChild(textCol)
      if (interactive) {
        const permBtn = btnWithIcon('shield', strings.confirmPermBtn, 'btn btn-primary btn-sm')
        permBtn.dataset.action = 'confirm-permission'
        decisions.set(permBtn, !task.approvalDigest)
        permBtn.addEventListener('click', () => {
          void handleConfirmPermission(task)
        })
        banner.appendChild(permBtn)
      }
      card.appendChild(banner)
    }

    // Layer 2: Human-Exclusive Notes (Quiet Workbench --s1 surface + IN-PLACE editing via board_app_save_user_notes)
    const hasNotesText = Boolean(task.userNotes && task.userNotes.trim())
    let addNoteBtn: HTMLButtonElement | undefined
    if (hasNotesText || editingNotes) {
      const notesBox = el('div', 'human-notes-box')
      notesBox.dataset.testid = 'human-notes-box'
      const notesHdr = el('div', 'row between')
      const notesTitle = el('span', 'human-notes-title')
      notesTitle.appendChild(svgIcon('star', 11))
      notesTitle.appendChild(document.createTextNode(strings.humanNotesTitle))
      notesHdr.appendChild(notesTitle)

      const notesRight = el('div', 'row')
      notesRight.appendChild(el('span', 'muted-xs', strings.humanNotesHint))
      if (interactive && !editingNotes) {
        const editNoteBtn = el('button', 'btn btn-ghost btn-xs', strings.editNotes)
        editNoteBtn.type = 'button'
        editNoteBtn.dataset.action = 'edit-user-notes'
        editNoteBtn.disabled = editing || Boolean(busyAction)
        editNoteBtn.addEventListener('click', () => {
          syncDraftsFromTask(task)
          seenApproval = undefined
          editingNotes = true
          render()
        })
        notesRight.appendChild(editNoteBtn)
      }
      notesHdr.appendChild(notesRight)
      notesBox.appendChild(notesHdr)

      if (editingNotes && interactive) {
        const ta = el('textarea', 'field-textarea')
        ta.name = 'userNotes'
        ta.rows = 2
        ta.value = drafts.userNotes
        ta.addEventListener('input', () => {
          drafts.userNotes = ta.value
        })
        notesBox.appendChild(ta)
        showConflict(notesBox, task, 'userNotes')
        const nActions = el('div', 'row edit-actions')
        const saveNoteBtn = el('button', 'btn btn-primary btn-xs', strings.saveNotes)
        saveNoteBtn.type = 'button'
        saveNoteBtn.dataset.action = 'save-user-notes'
        saveNoteBtn.disabled = Boolean(busyAction) || conflicted(task, 'userNotes')
        saveNoteBtn.addEventListener('click', () => {
          void handleSaveNotes()
        })
        const cancelNoteBtn = el('button', 'btn btn-ghost btn-xs', strings.cancel)
        cancelNoteBtn.type = 'button'
        cancelNoteBtn.addEventListener('click', () => {
          editingNotes = false
          syncDraftsFromTask(task)
          render()
        })
        nActions.appendChild(cancelNoteBtn)
        nActions.appendChild(saveNoteBtn)
        notesBox.appendChild(nActions)
      } else {
        notesBox.appendChild(el('div', 'pre-wrap notes-body', task.userNotes!.trim()))
      }
      card.appendChild(notesBox)
    } else if (interactive) {
      addNoteBtn = el('button', 'human-notes-add-btn btn btn-sm btn-ghost')
      addNoteBtn.type = 'button'
      addNoteBtn.dataset.action = 'edit-user-notes'
      addNoteBtn.disabled = editing || Boolean(busyAction)
      addNoteBtn.appendChild(svgIcon('star', 11))
      addNoteBtn.title = strings.humanNotesHint
      addNoteBtn.appendChild(document.createTextNode(zh ? '备注' : 'Add note'))
      addNoteBtn.addEventListener('click', () => {
        syncDraftsFromTask(task)
        seenApproval = undefined
        editingNotes = true
        render()
      })
    }

    // Keep the decision and any blockers visible. Extra context opens on demand.
    if (!editing) {
      if (task.description?.trim()) {
        const brief = el('div', 'brief-text pre-wrap', task.description.trim())
        if (longBrief && !expanded && !draft && !permPending) brief.classList.add('brief-preview')
        card.appendChild(brief)
      }
      if (task.originSummary && task.originSummary.trim()) {
        const origNote = el('div', 'origin-note')
        origNote.dataset.testid = 'card-origin-note'
        origNote.hidden = !expanded
        origNote.appendChild(el('span', 'callout-label', `${strings.originLabel}: `))
        origNote.appendChild(el('span', '', task.originSummary.trim()))
        card.appendChild(origNote)
      }
      const redundantReminder = task.subPhase === 'reminder_due' && task.blockedReason?.trim() === 'Reminder due'
      if (questions || (task.blockedReason && !redundantReminder)) {
        const noteSec = el('div', 'inline-callout')
        noteSec.appendChild(el('span', 'callout-label', `${strings.statusNoteLabel}: `))
        noteSec.appendChild(el('span', '', questions || task.blockedReason))
        card.appendChild(noteSec)
      }
    }

    // Inline Edit Form (Title / Brief / Next Action / Contract Prompt)
    if (editing && interactive) {
      const form = el('div', 'edit-form')
      form.dataset.testid = 'inline-edit-form'

      const titleField = el('label', 'field-label')
      titleField.appendChild(el('span', 'field-caption', strings.titleLabel))
      const titleInput = el('input', 'field-input')
      titleInput.type = 'text'
      titleInput.name = 'title'
      titleInput.value = drafts.title
      titleInput.addEventListener('input', () => {
        drafts.title = titleInput.value
      })
      titleField.appendChild(titleInput)
      form.appendChild(titleField)
      showConflict(form, task, 'title')

      const briefField = el('label', 'field-label')
      briefField.appendChild(el('span', 'field-caption', strings.briefLabel))
      const briefInput = el('textarea', 'field-textarea')
      briefInput.name = 'description'
      briefInput.rows = 2
      briefInput.value = drafts.description
      briefInput.addEventListener('input', () => {
        drafts.description = briefInput.value
      })
      briefField.appendChild(briefInput)
      briefField.appendChild(el('span', 'muted-xs', strings.briefHint))
      form.appendChild(briefField)
      showConflict(form, task, 'description')

      const nextField = el('label', 'field-label')
      nextField.appendChild(el('span', 'field-caption', strings.nextActionLabel))
      const nextInput = el('input', 'field-input')
      nextInput.type = 'text'
      nextInput.name = 'nextAction'
      nextInput.value = drafts.nextAction
      nextInput.addEventListener('input', () => {
        drafts.nextAction = nextInput.value
      })
      nextField.appendChild(nextInput)
      form.appendChild(nextField)
      showConflict(form, task, 'nextAction')

      if (taskKind !== 'human' || Boolean(task.prompt?.trim()) || Boolean(drafts.prompt.trim())) {
        const promptField = el('label', 'field-label')
        promptField.appendChild(
          el(
            'span',
            'field-caption',
            taskKind === 'human'
              ? (locale === 'zh' ? '补充细则 / 后续步骤' : 'Supplementary Details / Steps')
              : strings.contractLabel,
          ),
        )
        const promptInput = el('textarea', 'field-textarea field-mono')
        promptInput.name = 'prompt'
        promptInput.rows = 3
        promptInput.value = drafts.prompt
        promptInput.addEventListener('input', () => {
          drafts.prompt = promptInput.value
        })
        promptField.appendChild(promptInput)
        form.appendChild(promptField)
        showConflict(form, task, 'prompt')
      }

      const formActions = el('div', 'row edit-actions')
      const cancelBtn = el('button', 'btn btn-ghost btn-sm', strings.cancel)
      cancelBtn.type = 'button'
      cancelBtn.disabled = Boolean(busyAction)
      cancelBtn.addEventListener('click', () => {
        editing = false
        syncDraftsFromTask(task)
        render()
      })
      const saveBtn = el('button', 'btn btn-primary btn-sm', busyAction === 'save' ? strings.saving : strings.save)
      saveBtn.type = 'button'
      saveBtn.dataset.action = 'save-edit'
      saveBtn.disabled = Boolean(busyAction) || TASK_TEXT_FIELDS.some(field => field !== 'userNotes' && conflicted(task, field))
      saveBtn.addEventListener('click', () => {
        void handleSaveEdits()
      })
      formActions.appendChild(cancelBtn)
      formActions.appendChild(saveBtn)
      form.appendChild(formActions)
      card.appendChild(form)
    }

    // Subgoals Section (Strict Left Checkbox vs Row-Body Step Inspector anti-misfire split)
    const subgoals = Array.isArray(task.subgoals) ? task.subgoals : []
    const staleInputs = subgoals.some((s) => s.status === 'done' && s.staleInputs?.length) || task.researchBranches?.some((b) => b.stale)
    const rollup = task.subgoalRollup ?? {
      total: subgoals.length,
      done: subgoals.filter((s) => s.status === 'done').length,
      requiredTotal: subgoals.filter((s) => s.required !== false).length,
      requiredDone: subgoals.filter((s) => s.required !== false && s.status === 'done').length,
    }
    if (rollup.total > 0 || interactive) {
      const steps = el('details', 'steps')
      steps.open = stepsOpen ?? Boolean(staleInputs || held || task.subPhase === 'human_turn' || (draft && rollup.total))
      steps.addEventListener('toggle', () => {
        if (root.contains(steps)) stepsOpen = steps.open
      })
      const sgHdr = el('summary', 'row')
      sgHdr.appendChild(svgIcon('chevron', 14))
      sgHdr.appendChild(el('span', 'sec-title', rollup.total ? strings.subgoalsTitle : (zh ? '添加步骤' : 'Add step')))
      if (rollup.total) {
        sgHdr.appendChild(el('span', 'tabular-nums', `${rollup.done}/${rollup.total}`))
        const barWrap = el('span', 'bar-wrap')
        const barFill = el('span', 'bar-fill')
        barFill.style.width = `${Math.round((rollup.done / Math.max(1, rollup.total)) * 100)}%`
        barWrap.appendChild(barFill)
        sgHdr.appendChild(barWrap)
        if (rollup.requiredTotal && rollup.requiredTotal !== rollup.total) {
          sgHdr.appendChild(el('span', 'muted-xs tabular-nums', `${strings.requiredTag} ${rollup.requiredDone}/${rollup.requiredTotal}`))
        }
      }
      const next = staleInputs ? '' : relayHint(task, zh)
      if (next) sgHdr.appendChild(el('span', 'next-owner', next))
      if (staleInputs) sgHdr.appendChild(el('span', 'pill pill-warn', zh ? '上游数据有变化' : 'Input data changed'))
      const sgSec = el('div', 'steps-body')
      steps.append(sgHdr, sgSec)

      if (subgoals.length > 0) {
        const list = el('div', 'sg-list')
        for (const sg of subgoals) {
          const sgItem = el('div', 'sg-item')
          const row = el('div', `sg-row${sg.status === 'done' ? ' is-done' : ''}`)

          // TARGET 1: Checkbox ONLY toggles done status
          const check = el('input', 'sg-check')
          check.type = 'checkbox'
          check.checked = sg.status === 'done'
          decisions.set(check, !interactive || Boolean(staleInputs) || sg.status === 'verifying' ||
            Boolean(task.runScope && (task.runScope.finishedAt !== undefined || !task.runScope.subgoalIds.includes(sg.id))))
          check.setAttribute('aria-label', sg.title)
          check.addEventListener('change', () => {
            void handleToggleSubgoalStatus(task, sg)
          })
          row.appendChild(check)

          // TARGET 2: Row body ONLY toggles inline detail view (NEVER toggles done)
          const titleBtn = el('button', 'sg-title-btn', sg.title)
          titleBtn.type = 'button'
          titleBtn.dataset.role = 'subgoal-body'
          titleBtn.dataset.subId = sg.id
          titleBtn.setAttribute('aria-expanded', expandedSubgoalId === sg.id ? 'true' : 'false')
          titleBtn.addEventListener('click', () => {
            if (gateDraft) return setFeedback('info', editHint.textContent ?? '')
            expandedSubgoalId = expandedSubgoalId === sg.id ? null : sg.id
            render()
          })
          const gate = sg.status === 'done' && sg.staleInputs?.length
            ? (zh ? '输入已变化' : 'Inputs changed') : gateLabel(sg, zh)
          const owner = stepOwner(sg, taskKind)
          const when = owner !== 'agent' && stepTimeLabel(sg, zh)
          if (gate && (owner !== 'confirm' || sg.lastGateReceipt || sg.staleInputs?.length)) {
            titleBtn.appendChild(el('span', 'gate-tag', gate))
          }
          if (when) titleBtn.appendChild(el('span', 'sg-time', when))
          row.appendChild(titleBtn)

          const rolePill = el('span', 'sg-owner')
          rolePill.dataset.owner = owner
          rolePill.append(svgIcon(owner === 'agent' ? 'bot' : 'user', 13), ownerLabel(owner, zh))
          row.appendChild(rolePill)

          const reqBtn = el(
            'button',
            `sg-req-badge${sg.required !== false ? ' is-required' : ''}`,
            sg.required !== false ? strings.requiredTag : strings.optionalTag,
          )
          reqBtn.type = 'button'
          reqBtn.disabled = !interactive || Boolean(busyAction)
          reqBtn.addEventListener('click', () => {
            void handleToggleSubgoalRequired(sg)
          })
          row.appendChild(reqBtn)
          sgItem.appendChild(row)

          if (expandedSubgoalId === sg.id) {
            const insp = el('div', 'sg-inspector')
            insp.dataset.role = 'card-step-inspector'
            const infoParts: string[] = []
            if (sg.reminderTime) infoParts.push((zh ? '提醒时间 ' : 'Reminder ') + stepTimeLabel(sg, zh))
            if (sg.timeSlot) infoParts.push(`${locale === 'zh' ? '时段：' : 'Slot: '}${sg.timeSlot}`)
            if (sg.sandboxDir) infoParts.push(`${locale === 'zh' ? '目录：' : 'Dir: '}${sg.sandboxDir}`)
            if (infoParts.length > 0) insp.appendChild(el('div', '', infoParts.join(' · ')))
            if (sg.stepNote) insp.appendChild(el('div', 'pre-wrap', sg.stepNote))
            if (sg.detail) insp.appendChild(el('div', 'pre-wrap', sg.detail))
            if (sg.expectedRefs?.length) insp.appendChild(el('div', 'pre-wrap', sg.expectedRefs.join('\n')))
            if (sg.lastGateReceipt) {
              const model = modelLabel(sg.lastGateReceipt, zh)
              if (model) insp.appendChild(el('div', 'pre-wrap gate-warn', model))
              insp.appendChild(el('div', 'pre-wrap', sg.lastGateReceipt.summary))
            }
            if (interactive && task.phase === 'todo' && task.subPhase !== 'idea') {
              const modeRow = el('div', 'row runner-options')
              const previous = gateDraft?.id === sg.id ? gateDraft : undefined
              let gateMode = previous?.mode ?? sg.gateMode ?? 'auto'
              const cmd = el('textarea', 'field-input')
              cmd.value = previous?.command ?? sg.verifyCmd ?? ''
              const remember = () => {
                gateDraft = gateMode !== (sg.gateMode ?? 'auto') || cmd.value.trim() !== (sg.verifyCmd ?? '')
                  ? { id: sg.id, mode: gateMode, command: cmd.value } : undefined
                syncEdits()
              }
              cmd.addEventListener('input', remember)
              for (const mode of ['auto', 'review', 'manual'] as const) {
                const btn = el('button', 'btn btn-xs btn-ghost', mode === 'auto'
                  ? (zh ? '自动' : 'Auto') : mode === 'review' ? (zh ? '独立复核' : 'Review') : (zh ? '人工' : 'Manual'))
                btn.type = 'button'
                btn.disabled = Boolean(busyAction)
                btn.setAttribute('aria-pressed', String(mode === gateMode))
                btn.addEventListener('click', () => {
                  gateMode = mode
                  remember()
                  for (const other of modeRow.children) other.setAttribute('aria-pressed', String(other === btn))
                })
                modeRow.appendChild(btn)
              }
              cmd.rows = 2
              cmd.maxLength = 4096
              cmd.placeholder = zh ? '验证命令 · 修改后需重新审校' : 'Command · changes require approval'
              cmd.setAttribute('aria-label', cmd.placeholder)
              const save = el('button', 'btn btn-sm', zh ? '保存关卡' : 'Save check')
              save.type = 'button'
              save.disabled = Boolean(busyAction)
              save.addEventListener('click', () => void runAction('gate', async () => {
                const res = await callTool('board_subgoal_update', {
                  taskId: task.id, subgoalId: sg.id, gateMode, verifyCmd: cmd.value.trim(),
                })
                await applyTaskResponse(res, task.id, 'Failed to update check')
                gateDraft = undefined
              }))
              const cancel = el('button', 'btn btn-ghost btn-sm', strings.cancel)
              cancel.type = 'button'
              cancel.dataset.action = 'cancel-check'
              cancel.disabled = Boolean(busyAction)
              cancel.addEventListener('click', () => {
                gateDraft = undefined
                render()
              })
              insp.append(modeRow, cmd, save, cancel)
            } else if (sg.verifyCmd) insp.appendChild(el('pre', 'pre-wrap', sg.verifyCmd))
            if (insp.childNodes.length === 0) {
              insp.appendChild(el('div', '', locale === 'zh' ? '点击左侧复选框完成此步骤。' : 'Use the left checkbox to mark this step complete.'))
            }
            sgItem.appendChild(insp)
          }

          list.appendChild(sgItem)
        }
        sgSec.appendChild(list)
      }

      if (interactive) {
        const addRow = el('div', 'sg-add-row')
        const addInput = el('input', 'field-input field-input-sm')
        addInput.type = 'text'
        addInput.placeholder = strings.addSubgoalPlaceholder
        const newOwner = stepOwner({}, taskKind)
        const addOwner = el('span', 'sg-owner')
        addOwner.dataset.owner = newOwner
        addOwner.append(svgIcon(newOwner === 'agent' ? 'bot' : 'user', 13), ownerLabel(newOwner, zh))
        addOwner.title = zh ? '新增步骤默认由此方执行，可在看板里更改' : 'Default for new steps. Change it on the board.'
        addInput.value = newSubgoalDraft
        addInput.disabled = Boolean(busyAction)
        addInput.addEventListener('input', () => {
          newSubgoalDraft = addInput.value
          syncEdits()
        })
        addInput.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault()
            void handleAddSubgoal()
          }
        })
        const addBtn = el('button', 'btn btn-ghost btn-xs sg-add-btn', strings.addSubgoalBtn)
        addBtn.type = 'button'
        addBtn.dataset.action = 'add-subgoal'
        addBtn.disabled = Boolean(busyAction)
        addBtn.addEventListener('click', () => {
          void handleAddSubgoal()
        })
        addRow.append(addInput, addOwner, addBtn)
        sgSec.appendChild(addRow)
      }
      card.appendChild(steps)
    }

    // Expandable Layer 3 Details (for Human tasks, still expose non-empty prompt as Supplementary Details)
    if (expanded) {
      const details = el('div', 'section details-panel')
      details.dataset.testid = 'details-panel'

      if (taskKind !== 'human' || Boolean(task.prompt?.trim())) {
        const contractBlock = el('div', 'detail-block')
        contractBlock.appendChild(
          el(
            'div',
            'sec-title',
            taskKind === 'human'
              ? (locale === 'zh' ? '补充细则 / 后续步骤' : 'Supplementary Details / Steps')
              : strings.contractLabel,
          ),
        )
        contractBlock.appendChild(
          el(
            'div',
            task.prompt?.trim() ? 'contract-pre pre-wrap' : 'muted-xs',
            task.prompt?.trim() || strings.noContract,
          ),
        )
        details.appendChild(contractBlock)
      }

      if (task.freeze) {
        const frBlock = el('div', 'detail-block')
        frBlock.appendChild(el('div', 'sec-title', strings.freezeTitle))
        frBlock.appendChild(el('div', 'muted-xs', `Goal: ${task.freeze.goal}`))
        if (task.freeze.progress) frBlock.appendChild(el('div', 'muted-xs', `Progress: ${task.freeze.progress}`))
        frBlock.appendChild(el('div', 'muted-xs', `Next: ${task.freeze.next}`))
        details.appendChild(frBlock)
      }

      if (Array.isArray(task.refs) && task.refs.length > 0) {
        const refBlock = el('div', 'detail-block')
        refBlock.appendChild(el('div', 'sec-title', `${strings.refsTitle} (${task.refs.length})`))
        const ul = el('ul', 'ref-list')
        for (const r of task.refs.slice(0, 10)) {
          ul.appendChild(el('li', 'ref-item', `[${r.kind}] ${r.label ? `${r.label} — ` : ''}${r.target}`))
        }
        refBlock.appendChild(ul)
        details.appendChild(refBlock)
      }

      if (details.childNodes.length) card.appendChild(details)
    }

    // Action Footer Bar: compact helpers on left, taskKind-aware SINGLE Primary CTA on right
    const footer = el('div', 'row between action-footer')
    const leftBtns = el('div', 'row action-btns')

    if (interactive) {
      const editBtn = el('button', 'btn btn-ghost btn-sm', editing ? strings.closeEdit : strings.edit)
      editBtn.type = 'button'
      editBtn.dataset.action = 'toggle-edit'
      editBtn.disabled = editingNotes || Boolean(busyAction)
      editBtn.addEventListener('click', () => {
        editing = !editing
        if (editing) {
          seenApproval = undefined
          syncDraftsFromTask(task)
        }
        render()
      })
      leftBtns.appendChild(editBtn)
    }

    if (addNoteBtn) leftBtns.appendChild(addNoteBtn)
    if (hasDetails) {
      const expandLabel = expanded ? strings.detailsCollapse : strings.detailsExpand
      const detailsBtn = el('button', 'btn btn-ghost btn-sm', expandLabel)
      detailsBtn.type = 'button'
      detailsBtn.dataset.action = 'toggle-details'
      detailsBtn.setAttribute('aria-expanded', String(expanded))
      detailsBtn.addEventListener('click', () => {
        expanded = !expanded
        render()
      })
      leftBtns.appendChild(detailsBtn)
    }

    if (interactive) {
      const focusBtn = el('button', 'btn btn-ghost btn-sm', strings.openInBoard)
      focusBtn.type = 'button'
      focusBtn.dataset.action = 'focus-in-board'
      focusBtn.disabled = Boolean(busyAction)
      focusBtn.addEventListener('click', () => {
        void handleFocusInBoard(task.id)
      })
      leftBtns.appendChild(focusBtn)
    }
    footer.appendChild(leftBtns)

    const rightBtns = el('div', 'row action-btns')
    if (interactive) {
      const ready = readyDisplaySteps(task)
      const openHumanBaton = taskKind === 'relay' && task.subPhase === 'human_turn'
        ? ready.find(s => stepOwner(s) !== 'agent') : undefined
      const nextStep = ready.find(s => s.status === 'in_progress') ?? ready[0]
      const awaitingPerson = nextStep && (task.runnerMode === 'parallel'
        ? ready.every(s => stepOwner(s, taskKind) !== 'agent')
        : stepOwner(nextStep, taskKind) !== 'agent')

      if (staleInputs) {
        const inspect = el('button', 'btn btn-sm', zh ? '查看数据变化' : 'Check inputs')
        inspect.type = 'button'
        inspect.dataset.action = 'inspect-inputs'
        inspect.addEventListener('click', () => void handleFocusInBoard(task.id))
        rightBtns.appendChild(inspect)
      } else if (task.runScope?.finishedAt !== undefined && task.phase !== 'closed' && task.subPhase !== 'review') {
        const inspect = el('button', 'btn btn-sm', zh ? '检查本次选步' : 'Inspect selection')
        inspect.type = 'button'
        inspect.addEventListener('click', () => void handleFocusInBoard(task.id))
        rightBtns.appendChild(inspect)
      } else if (questions) {
        const answer = el('button', 'btn btn-sm btn-primary', zh ? '去看板答复' : 'Answer via board')
        answer.type = 'button'
        answer.dataset.action = 'answer-question'
        answer.addEventListener('click', () => void handleFocusInBoard(task.id))
        rightBtns.appendChild(answer)
      } else if (task.researchBranches && task.phase !== 'closed' && !draft && !allBranchesAccepted(task.researchBranches)) {
        const inspect = el('button', 'btn btn-sm', zh ? '查看支线' : 'Check branches')
        inspect.type = 'button'
        inspect.dataset.action = 'inspect-branches'
        inspect.addEventListener('click', () => void handleFocusInBoard(task.id))
        rightBtns.appendChild(inspect)
      } else if (held || task.subPhase === 'idea' || ((task.subPhase === 'review' || task.researchBranches || round) && review?.needsInspection)) {
        const label = task.subPhase === 'idea' ? (zh ? '在看板拆计划' : 'Plan in board') : (zh ? '查看复核' : 'Inspect review')
        const inspect = el('button', 'btn btn-sm', label)
        inspect.type = 'button'
        inspect.addEventListener('click', () => void handleFocusInBoard(task.id))
        rightBtns.appendChild(inspect)
      } else if (round || (personalRecurring && task.phase !== 'closed' && !draft && !permPending)) {
        // Completing a recurring task via board_transition would end the series.
        // A partial result or an older summary card needs a full board view first.
        if (!round || task.runScope || !task.scheduleReceipt || !task.planReceipt ||
            rollup.requiredDone < rollup.requiredTotal || task.executions?.some(e => e.endedAt === undefined)) {
          const inspect = el('button', 'btn btn-sm', zh ? '查看本轮' : 'Check round')
          inspect.type = 'button'
          inspect.dataset.action = 'inspect-round'
          inspect.addEventListener('click', () => void handleFocusInBoard(task.id))
          rightBtns.appendChild(inspect)
        } else {
          const label = round === 'personal' ? (zh ? '完成本轮' : 'Complete round') : (zh ? '验收本轮' : 'Accept Round')
          const accept = btnWithIcon('check', label, 'btn btn-primary btn-sm')
          accept.dataset.action = 'accept-round'
          decisions.set(accept, false)
          accept.addEventListener('click', () => void handleAcceptRound(task))
          rightBtns.appendChild(accept)
        }
      } else if (taskKind === 'human' && task.phase !== 'closed' && !draft && !permPending) {
        const doneBtn = btnWithIcon('check', strings.completeHumanBtn, 'btn btn-primary btn-sm')
        doneBtn.dataset.action = 'complete-human'
        decisions.set(doneBtn, false)
        doneBtn.addEventListener('click', () => {
          void handleTransitionDone(task)
        })
        rightBtns.appendChild(doneBtn)
      } else if (taskKind === 'relay' && task.phase === 'needs_you' && task.subPhase === 'human_turn' && openHumanBaton) {
        const batonBtn = btnWithIcon('check', strings.completeBatonBtn, 'btn btn-primary btn-sm')
        batonBtn.dataset.action = 'complete-human-baton'
        decisions.set(batonBtn, false)
        batonBtn.addEventListener('click', () => {
          void handleCompleteHumanBaton(task, openHumanBaton.id)
        })
        rightBtns.appendChild(batonBtn)
      } else if (draft) {
        const approveLabel =
          busyAction === 'approve-dispatch'
            ? strings.dispatching
            : permission === 'danger-full-access' && !task.permissionConfirmedAt
              ? (locale === 'zh' ? '确认完全权限并开跑' : 'Confirm Full Access & Run')
              : strings.approveAndRunBtn
        const approveRunBtn = btnWithIcon(
          'play',
          approveLabel,
          'btn btn-primary btn-sm',
        )
        approveRunBtn.dataset.action = 'approve-and-dispatch'
        decisions.set(approveRunBtn, !canApprove || !hasWorkspace)
        if (!hasWorkspace) approveRunBtn.title = strings.noWorkspaceDispatchTip
        approveRunBtn.addEventListener('click', () => {
          void handleApproveAndDispatch(task)
        })
        rightBtns.appendChild(approveRunBtn)
      } else if (permPending) {
        const permBtn = btnWithIcon('shield', strings.confirmPermBtn, 'btn btn-primary btn-sm')
        permBtn.dataset.action = 'confirm-permission'
        decisions.set(permBtn, !task.approvalDigest)
        permBtn.addEventListener('click', () => {
          void handleConfirmPermission(task)
        })
        rightBtns.appendChild(permBtn)
      } else if (task.phase === 'needs_you' && task.subPhase === 'review' && rollup.requiredDone >= rollup.requiredTotal) {
        const approveCloseBtn = btnWithIcon('check', strings.approveCloseBtn, 'btn btn-primary btn-sm')
        approveCloseBtn.dataset.action = 'approve-close'
        decisions.set(approveCloseBtn, false)
        approveCloseBtn.addEventListener('click', () => {
          void handleTransitionDone(task)
        })
        rightBtns.appendChild(approveCloseBtn)
      } else if (task.subPhase === 'human_turn' || (task.phase === 'todo' && task.subPhase === 'ready' && awaitingPerson)) {
        // The board may still need a human to confirm the step or release a range.
        const inspect = el('button', 'btn btn-sm', zh ? '查看待确认步骤' : 'Check pending step')
        inspect.type = 'button'
        inspect.dataset.action = 'inspect-step'
        inspect.disabled = Boolean(busyAction)
        inspect.addEventListener('click', () => void handleFocusInBoard(task.id))
        rightBtns.appendChild(inspect)
      } else if (task.phase !== 'closed' && task.phase !== 'active') {
        const dispatchBtn = btnWithIcon(
          'play',
          busyAction === 'dispatch' ? strings.dispatching : strings.dispatch,
          `btn btn-sm${dispatchable ? ' btn-primary' : ''}`,
        )
        dispatchBtn.dataset.action = 'dispatch'
        decisions.set(dispatchBtn, !dispatchable)
        if (!dispatchable) dispatchBtn.title = strings.noWorkspaceDispatchTip
        dispatchBtn.addEventListener('click', () => {
          void handleDispatch(task)
        })
        rightBtns.appendChild(dispatchBtn)
      } else {
        const refreshBtn = el('button', 'btn btn-ghost btn-sm', strings.refresh)
        refreshBtn.type = 'button'
        refreshBtn.dataset.action = 'refresh'
        refreshBtn.disabled = Boolean(busyAction)
        refreshBtn.addEventListener('click', () => {
          void runAction('refresh', async () => {
            await refreshTask(task.id)
          })
        })
        rightBtns.appendChild(refreshBtn)
      }
    }
    syncEdits()
    footer.appendChild(rightBtns)
    card.appendChild(footer)

    if (feedback) {
      const fb = el('div', `feedback-bar feedback-${feedback.kind}`, feedback.text)
      fb.dataset.testid = 'card-feedback'
      card.appendChild(fb)
    }

    root.innerHTML = ''
    root.appendChild(card)
  }

  function renderTaskList(data: CardListPayload) {
    const strings = c()
    const interactive = canCallTools()
    const card = el('div', 'agy-card')

    const zh = locale === 'zh'
    const rows = data.tasks.slice(0, 12)
    const total = data.total ?? rows.length
    const title = data.scope === 'selection' ? (zh ? '相关任务' : 'Selected tasks')
      : data.scope === 'workspace' ? (zh ? '工作区任务' : 'Workspace tasks') : strings.boardTitle
    const hdr = el('div', 'row between header-row')
    const heading = el('h2', 'card-title', title)
    heading.appendChild(el('span', 'count', String(total)))
    hdr.appendChild(heading)
    if (total > rows.length) {
      hdr.appendChild(el('span', 'muted-xs', zh ? `仅列前 ${rows.length} 项` : `First ${rows.length} shown`))
    }
    card.appendChild(hdr)

    const listWrap = el('div', 'section list-wrap')
    if (rows.length === 0) {
      listWrap.appendChild(el('div', 'muted-xs', strings.emptyList))
    } else {
      for (const t of rows.slice(0, listExpanded ? rows.length : 3)) {
        const item = el('div', 'list-row row between')
        const left = el('div', 'list-text')
        const titleBtn = el('button', 'list-title-btn', t.title)
        titleBtn.type = 'button'
        titleBtn.disabled = !interactive || Boolean(busyAction)
        titleBtn.addEventListener('click', () => {
          void handleOpenFromList(t.id)
        })
        left.appendChild(titleBtn)
        item.appendChild(left)

        const right = el('div', 'row pills-group')
        right.appendChild(el('span', resolvePillClass(t.phase, t.subPhase), formatPhaseBadge(t.phase, t.subPhase, locale)))
        if (t.writeGate === 'locked') right.appendChild(el('span', 'pill pill-danger', strings.writeGateLocked))
        if (interactive) {
          const locBtn = el('button', 'btn btn-ghost btn-xs', strings.locateShort)
          locBtn.type = 'button'
          locBtn.title = strings.openInBoard
          locBtn.setAttribute('aria-label', strings.locateShort + ' · ' + t.title)
          locBtn.disabled = Boolean(busyAction)
          locBtn.addEventListener('click', (ev) => {
            ev.stopPropagation()
            void handleFocusInBoard(t.id)
          })
          right.appendChild(locBtn)
        }
        item.appendChild(right)

        const sub: string[] = []
        if (t.workspaceLabel) sub.push(t.workspaceLabel)
        if (t.taskKind) sub.push(t.taskKind === 'relay' ? (zh ? '人机接力' : 'Human + AI') : ownerLabel(t.taskKind, zh))
        if (t.subgoalRollup && t.subgoalRollup.total > 0) {
          sub.push(`${strings.subgoalsTitle} ${t.subgoalRollup.done}/${t.subgoalRollup.total}`)
        }
        if (t.hasUserNotes) sub.push(locale === 'zh' ? '含我的备注' : 'Has notes')
        if (sub.length > 0) {
          left.appendChild(el('div', 'muted-xs list-sub', sub.join(' · ')))
        }
        listWrap.appendChild(item)
      }
    }
    card.appendChild(listWrap)
    if (rows.length > 3) {
      const label = listExpanded ? (zh ? '收起' : 'Show less') : (zh ? `展开其余 ${rows.length - 3} 项` : `Show ${rows.length - 3} more`)
      const toggle = btnWithIcon('chevron', label, 'btn btn-ghost btn-xs list-toggle')
      toggle.setAttribute('aria-expanded', String(listExpanded))
      toggle.disabled = Boolean(busyAction)
      toggle.addEventListener('click', () => {
        listExpanded = !listExpanded
        render()
        root.querySelector<HTMLButtonElement>('.list-toggle')?.focus({ preventScroll: true })
      })
      card.appendChild(toggle)
    }

    if (feedback) {
      const fb = el('div', `feedback-bar feedback-${feedback.kind}`, feedback.text)
      fb.dataset.testid = 'card-feedback'
      card.appendChild(fb)
    }

    root.innerHTML = ''
    root.appendChild(card)
  }

  function render() {
    if (mode === 'single' && currentTask) {
      renderSingleTask(currentTask)
    } else if (mode === 'list' && currentList) {
      renderTaskList(currentList)
    } else if (mode === 'cancelled' || mode === 'error') {
      root.innerHTML = ''
      const card = el('div', 'agy-card')
      card.appendChild(mode === 'error'
        ? el('div', 'feedback-bar feedback-error', feedback?.text)
        : el('div', 'muted-xs', c().cancelled))
      root.appendChild(card)
    } else {
      root.innerHTML = ''
      const card = el('div', 'agy-card')
      card.appendChild(el('div', 'muted-xs', c().loading))
      root.appendChild(card)
    }
    onRendered?.()
  }

  return {
    setLocale(next: CardLocale) {
      if (locale === next) return
      locale = next
      render()
    },
    showLoading(hintTitle?: string) {
      mode = 'loading'
      root.innerHTML = ''
      const card = el('div', 'agy-card')
      card.appendChild(
        el('div', 'muted-xs', hintTitle ? `${c().loading} (${hintTitle})` : c().loading),
      )
      root.appendChild(card)
      onRendered?.()
    },
    showCancelled() {
      mode = 'cancelled'
      render()
    },
    handleToolResult(result: ToolResultLike) {
      if (result.isError) {
        mode = 'error'
        currentTask = null
        currentList = null
        resetEditors()
        feedback = { kind: 'error', text: extractErrorMessage(result, 'Tool call failed') }
        render()
        return
      }
      this.handlePayload(extractPayloadFromToolResult(result))
    },
    handlePayload(payload: Record<string, unknown> | null | undefined) {
      if (!payload) return
      const single = extractTaskFromPayload(payload)
      if (single) {
        currentList = null
        if (currentTask?.id !== single.id) resetEditors()
        if (gateDraft && !single.subgoals?.some(sg => sg.id === gateDraft?.id)) gateDraft = undefined
        currentTask = single
        syncDraftsFromTask(single, editing || editingNotes)
        mode = 'single'
        prioMenuOpen = false
        feedback = null
        render()
        return
      }
      if (Array.isArray(payload.tasks)) {
        listExpanded = false
        currentList = {
          scope: payload.scope === 'selection' || payload.scope === 'workspace' ? payload.scope : 'overview',
          total: typeof payload.total === 'number' ? payload.total : payload.tasks.length,
          counts: (payload.counts as CardCounts | undefined) ?? undefined,
          tasks: payload.tasks as CardTask[],
        }
        currentTask = null
        mode = 'list'
        resetEditors()
        prioMenuOpen = false
        feedback = null
        render()
      }
    },
    getState() {
      return {
        mode,
        task: currentTask,
        list: currentList,
        editing,
        expanded,
      }
    },
  }
}
