import { useDetailLayout } from './TaskWorkspace.tsx'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Bell,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Columns2,
  CornerDownRight,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FolderGit2,
  GitBranch,
  GripVertical,
  Link2,
  ListPlus,
  Lock,
  MessageSquare,
  MessageSquareReply,
  MoreHorizontal,
  Play,
  Plus,
  RotateCcw,
  Send,
  ShieldAlert,
  Sliders,
  Sparkles,
  Star,
  Target,
  Trash2,
  Unlock,
  User,
  X,
} from 'lucide-react'
import { parseFreezeRequest } from '../../core/freeze.ts'
import { requiresPermissionConfirmation } from '../../core/handover.ts'
import {
  formatObjectiveReceipt,
  isSystemReviewBoilerplate,
  latestReviewState,
  reviewInUse,
  resolveReviewReceipt,
} from '../../core/review-receipt.ts'
import {
  CURATED_BOARD_TAGS,
  askingExecution,
  type ConversationLink,
  type ConversationRole,
  type DiscoveredConversation,
  type StepAssignee,
  type SubgoalRecord,
  type SubgoalStatus,
  type TaskEventRecord,
  type TaskKind,
  type TaskPermission,
  type TaskPhase,
  type TaskPriority,
  type TaskRecord,
  type TaskRefKind,
  type TaskSubPhase,
  type WorkspaceRecord,
} from '../../core/types.ts'
import { isPathEqualOrInside, matchWorkspaceForPath, pathComparisonKey } from '../../core/workspace.ts'
import { plannerStopNotice } from '../planner-notice.ts'
import {
  boardApi,
  getSidecar,
  type ClientTaskRecord,
  type TaskCommentRecord,
  type WorktreeDiffResponse,
} from '../api.ts'
import { exhaustedGate, hasPendingPersonalWork, isPersonalRound, needsRangeRelease, resolveTaskCta } from '../cta.ts'
import { acceptedRoundMessage } from '../schedule-time.ts'
import {
  formatConversationRole,
  formatPhaseLabel,
  formatPhaseSubPhaseLabel,
  formatPriorityLabel,
  tr,
  type Locale,
} from '../i18n.ts'
import { undoArchive, undoPhase, undoPlanChange } from '../plan-undo.ts'
import { boardKeyTarget, isEditableElement, keepBoardFocus, type UndoActionEntry } from '../shortcuts.ts'
import {
  buildWorkspaceFolderChoices,
  collectWorkspaceFolders,
  dateTimeLocalToEpoch,
  decodeWorkspaceFolderValue,
  epochToDateTimeLocal,
  firstLinePreview,
  formatCreatedStamp,
  fsPathToFileUri,
  isAbsoluteFsPath,
  isSafeExternalUrl,
  latestPrimaryConversation,
  latestReviewerConversation,
  latestSubgoalConversation,
  pathBasename,
} from '../utils.ts'
import { canChooseToday } from '../organization.ts'
import { computeSnoozeTarget, isTaskSnoozed } from '../viewFilters.ts'
import { MarkdownText } from './MarkdownText.tsx'
import { DateTimePopover, PopoverMenu } from './PopoverMenu.tsx'
import { RefPreviewModal, type PreviewData } from './RefPreviewModal.tsx'
import { BEFORE_SLOT } from '../../core/schedule.ts'
import { isRecurringActiveSchedule, TaskScheduleBar } from './ScheduleComposer.tsx'
import { StatusGlyph } from './StatusGlyph.tsx'
import { acceptedWorktrees } from '../../core/accepted-work.ts'
import { availableSteps, hasStaleInputs, nextExecutableStep, researchNeedsCheck } from '../../core/subgoals.ts'
import { gateLabel, modelLabel, ownerLabel, pendingQuestionLabel, relayHint, reviewModelLabel, stepOwner, stepTimeLabel } from '../runner-display.ts'
import { ResearchBrief } from './ResearchBrief.tsx'
import { RunScopeControl } from './RunScopeControl.tsx'
import { RunnerSelect, type GateControlProps } from './RunnerControls.tsx'
import { useDraftField, useReportDirty, useTextDraft } from '../useDraftField.ts'
import { DraftConflict } from './DraftConflict.tsx'
import { StepInspector } from './StepInspector.tsx'

const SUBPHASES_BY_PHASE: Record<TaskPhase, readonly TaskSubPhase[]> = {
  needs_you: ['review', 'blocked', 'needs_input', 'permission_pending', 'reminder_due', 'human_turn'],
  active: ['running', 'working'],
  on_hold: ['paused', 'waiting'],
  todo: ['draft', 'ready', 'backlog'],
  closed: ['done', 'cancelled'],
}

function extractShortMemo(raw: string): { memo: string; hasMore: boolean } {
  const trimmed = raw.trim()
  if (!trimmed) return { memo: '', hasMore: false }
  const plain = trimmed
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
  const sentences =
    plain
      .match(/[^。！？.!?\n]+[。！？.!?]?/g)
      ?.map((s) => s.trim())
      .filter(Boolean) ?? [plain]
  if (sentences.length <= 3 && plain.length <= 220) {
    return { memo: trimmed, hasMore: false }
  }
  const shortText = sentences.slice(0, 3).join(' ')
  const clipped = shortText.length > 220 ? `${shortText.slice(0, 217).trim()}…` : shortText
  return { memo: clipped, hasMore: true }
}

interface SortableSubgoalItemProps extends GateControlProps {
  taskId: string
  taskKind: TaskKind
  subgoal: SubgoalRecord
  index: number
  total: number
  refs: TaskRecord['refs']
  linkedConv?: ConversationLink
  locale: Locale
  busy: boolean
  expanded: boolean
  pendingEdit: boolean
  disabledDispatch: boolean
  preparationHint?: string
  selectionLocked?: boolean
  assignedWorker: boolean
  paused: boolean
  onToggleDone: (sg: SubgoalRecord, next: SubgoalStatus) => void
  onToggleExpand: (subgoalId: string) => void
  onUpdateSubgoal: (
    sgId: string,
    patch: Record<string, unknown>,
    toastMsg?: string,
  ) => Promise<void>
  onMove: (sgId: string, delta: -1 | 1) => Promise<void>
  onDelete: (subgoalId: string) => Promise<void>
  onDispatchSubgoal: (sg: SubgoalRecord) => Promise<void>
  onPrepStep: (sg: SubgoalRecord, prompt: string) => Promise<void>
  onPreviewRef: (refId: string) => void
  onJump: (convId: string) => void
}

function SortableSubgoalItem({
  steps,
  maxAttempts,
  onVerdict,
  onDirtyChange,
  pendingEdit,
  taskId,
  taskKind,
  subgoal,
  index,
  total,
  refs,
  linkedConv,
  locale,
  busy,
  expanded,
  disabledDispatch,
  preparationHint,
  selectionLocked,
  assignedWorker,
  paused,
  onToggleDone,
  onToggleExpand,
  onUpdateSubgoal,
  onMove,
  onDelete,
  onDispatchSubgoal,
  onPrepStep,
  onPreviewRef,
  onJump,
}: SortableSubgoalItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({
    id: subgoal.id,
    disabled: expanded || selectionLocked,
  })
  const style: CSSProperties = { transform: CSS.Transform.toString(transform), transition }
  const isDone = subgoal.status === 'done'
  const owner = stepOwner(subgoal, taskKind)
  const isHumanSg = owner !== 'agent'
  const when = isHumanSg && stepTimeLabel(subgoal, locale === 'zh')
  const conv = linkedConv ?? subgoal.conversations?.at(-1)

  return (
    <div
      ref={setNodeRef}
      data-subgoal-item={subgoal.id}
      className={`sg-item${expanded ? ' is-expanded' : ''}`}
      style={style}
    >
      <div className="sg-row-main">
        {/* Drag Handle */}
        <span
          className="sg-drag-handle"
          data-role="subgoal-drag-handle"
          title={locale === 'zh' ? '拖拽调整步骤顺序' : 'Drag to reorder'}
          {...attributes}
          {...listeners}
        >
          <GripVertical size={13} />
        </span>

        {/* STRICT TARGET 1: Left checkbox ONLY toggles done status */}
        <button
          type="button"
          role="checkbox"
          aria-checked={isDone}
          aria-label={`${locale === 'zh' ? '勾选完成' : 'Toggle done'} ${subgoal.title}`}
          data-role="subgoal-checkbox"
          disabled={busy || pendingEdit || (paused && !isDone) || subgoal.status === 'verifying'}
          data-task-id={taskId}
          data-sub-id={subgoal.id}
          className={`sg-checkbox-btn${isDone ? ' is-checked' : ''}`}
          onClick={(e) => {
            e.stopPropagation()
            onToggleDone(subgoal, isDone ? 'open' : 'done')
          }}
        >
          {isDone && <Check size={11} strokeWidth={2.6} />}
        </button>

        {/* STRICT TARGET 2: Row body ONLY toggles StepInspector (NEVER toggles done) */}
        <button
          type="button"
          data-role="subgoal-body"
          data-task-id={taskId}
          data-sub-id={subgoal.id}
          aria-expanded={expanded}
          className="sg-body-btn"
          onClick={(e) => {
            e.stopPropagation()
            onToggleExpand(subgoal.id)
          }}
        >
          <span className={`sg-body-title${isDone ? ' is-done' : ''}`}>{subgoal.title}</span>
          <span className="sg-body-meta">
            {hasStaleInputs(subgoal) && <span className="input-warning-pill">
              {locale === 'zh' ? '输入已变化' : 'Inputs changed'}
            </span>}
            {(owner !== 'confirm' || subgoal.lastGateReceipt) && gateLabel(subgoal, locale === 'zh') && (
              <span className="pill gate-label" title={subgoal.lastGateReceipt?.summary}
                data-attention={subgoal.lastGateReceipt?.passed === false || subgoal.lastGateReceipt?.modelDowngraded}>
                {gateLabel(subgoal, locale === 'zh')}
              </span>
            )}
            <span className="sg-assignee" data-role="baton-badge" data-owner={owner} data-sub-id={subgoal.id}>
              {isHumanSg ? <User size={12} /> : <Bot size={12} />}
              {ownerLabel(owner, locale === 'zh')}
            </span>
            {when && <span className="sg-assignee-time">{when}</span>}
            {!subgoal.required && <span className="pill">{tr(locale, 'optional')}</span>}
            <ChevronDown
              size={12}
              style={{
                color: 'var(--fg-subtle)',
                transform: expanded ? 'rotate(180deg)' : 'none',
                transition: 'transform 140ms ease',
              }}
            />
          </span>
        </button>
      </div>

      {expanded && (
        <StepInspector
          taskKind={taskKind}
          steps={steps}
          maxAttempts={maxAttempts}
          onVerdict={paused || pendingEdit ? undefined : onVerdict}
          onDirtyChange={onDirtyChange}
          taskId={taskId}
          subgoal={subgoal}
          index={index}
          total={total}
          refs={refs}
          linkedConv={conv}
          locale={locale}
          busy={busy}
          disabledDispatch={disabledDispatch}
          preparationHint={preparationHint}
          removalLock={selectionLocked ? 'selection' : assignedWorker ? 'assigned' : undefined}
          onUpdateSubgoal={(patch, toastMsg) => onUpdateSubgoal(subgoal.id, { ...patch }, toastMsg)}
          onMove={(delta) => onMove(subgoal.id, delta)}
          onDelete={() => onDelete(subgoal.id)}
          onDispatchSubgoal={() => onDispatchSubgoal(subgoal)}
          onPrepStep={(prompt) => onPrepStep(subgoal, prompt)}
          onPreviewRef={onPreviewRef}
          onJumpSession={onJump}
        />
      )}
    </div>
  )
}

export interface TaskDetailViewProps {
  task: TaskRecord
  boardRevision?: number
  allTasks?: readonly TaskRecord[]
  locale: Locale
  workspaces: WorkspaceRecord[]
  recentConversations: DiscoveredConversation[]
  sessionDefaultPermission: TaskPermission
  autoOpenSession?: boolean
  defaultTimeZone?: string
  isCurrentConversation?: boolean
  variant?: 'drawer' | 'inline'
  showBackButton?: boolean
  backLabel?: string
  onSelectTaskId?: (taskId: string) => void
  onDeriveFollowUp?: (sourceTask: TaskRecord) => void
  onPushUndo?: (entry: UndoActionEntry) => void
  onDirtyChange?: (dirty: boolean) => void
  onClose: () => void
  onTaskUpdated: () => Promise<void>
  onToast: (msg: string, opts?: { canUndo?: boolean }) => void
}

export function TaskDetailView({
  task: initialTask,
  boardRevision,
  allTasks,
  locale,
  workspaces,
  recentConversations,
  sessionDefaultPermission,
  autoOpenSession = false,
  defaultTimeZone,
  isCurrentConversation = false,
  variant = 'drawer',
  showBackButton = true,
  backLabel,
  onSelectTaskId,
  onDeriveFollowUp,
  onPushUndo,
  onDirtyChange,
  onClose,
  onTaskUpdated,
  onToast,
}: TaskDetailViewProps) {
  const initialClientTask = initialTask as ClientTaskRecord
  const [task, setTask] = useState<ClientTaskRecord>(initialClientTask)
  const detailRequest = useRef(0)
  const detailRevision = useRef(boardRevision)
  const [events, setEvents] = useState<TaskEventRecord[]>([])
  const [comments, setComments] = useState<TaskCommentRecord[]>(initialClientTask.comments ?? [])

  const [titleDraft, setTitleDraft, titleConflict] = useTextDraft(task.id, task.title)
  const [titleFocused, setTitleFocused] = useState(false)
  const titleInputRef = useRef<HTMLTextAreaElement>(null)
  const [descDraft, setDescDraft, descConflict] = useTextDraft(task.id, task.description)
  const [descEditing, setDescEditing] = useState(false)
  const [userNotesDraft, setUserNotesDraft, userNotesConflict] = useTextDraft(task.id, task.userNotes ?? '')
  const [notesEditing, setNotesEditing] = useState(false)
  const [promptDraft, setPromptDraft, promptConflict] = useTextDraft(task.id, task.prompt)
  const [contractEditing, setContractEditing] = useState(false)
  const [contractExpanded, setContractExpanded] = useState(false)
  const [humanPromptOpen, setHumanPromptOpen] = useState(false)

  const [nextActionDraft, setNextActionDraft, nextActionConflict] = useTextDraft(task.id, task.nextAction ?? '')
  const [dueAtDraft, setDueAtDraft] = useState(epochToDateTimeLocal(initialTask.dueAt))
  const [priorityDraft, setPriorityDraft] = useState<TaskPriority>(initialTask.priority)
  const [tagsDraft, setTagsDraft] = useDraftField(task.id, task.tags.map((t) => t.name).join(', '))
  const [modeDraft, setModeDraft] = useDraftField(task.id, task.mode ?? '')
  const [modelDraft, setModelDraft] = useDraftField(task.id, task.model ?? '')
  const [effortDraft, setEffortDraft] = useDraftField(task.id, task.reasoningEffort ?? '')
  const [workspacePathDraft, setWorkspacePathDraft] = useDraftField(task.id, task.workspacePath ?? '')

  const [stepDirty, setStepDirty] = useState(false)
  const [expandedStepId, setExpandedStepId] = useState<string | null>(null)
  const [subgoalInput, setSubgoalInput] = useState('')
  const [newSgAssignee, setNewSgAssignee] = useState<StepAssignee>(
    initialTask.taskKind === 'human' ? 'human' : 'agent',
  )
  const [subgoalRequired, setSubgoalRequired] = useState(true)
  const [showBulkPlan, setShowBulkPlan] = useState(false)
  const [bulkPlanText, setBulkPlanText] = useState('')
  const [refKind, setRefKind] = useState<TaskRefKind>('file')
  const [refTarget, setRefTarget] = useState('')
  const [refLabel, setRefLabel] = useState('')
  const [showReworkBox, setShowReworkBox] = useState(false)
  const [reworkText, setReworkText] = useState('')
  const [bindConvId, setBindConvId] = useState('')
  const [bindRole, setBindRole] = useState<ConversationRole>('primary')
  const [bindSubgoalId, setBindSubgoalId] = useState('')
  const [showAllConvs, setShowAllConvs] = useState(false)
  const [convSearch, setConvSearch] = useState('')
  const [convLimit, setConvLimit] = useState(100)
  const [queriedConvs, setQueriedConvs] = useState<DiscoveredConversation[] | null>(null)
  const [convHasMore, setConvHasMore] = useState(false)
  const [convLoading, setConvLoading] = useState(false)

  const [freezeGoal, setFreezeGoal] = useDraftField(task.id, task.freeze?.goal ?? '')
  const [freezeProgress, setFreezeProgress] = useDraftField(task.id, task.freeze?.progress ?? '')
  const [freezeNext, setFreezeNext] = useDraftField(task.id, task.freeze?.next ?? '')
  const [freezePaste, setFreezePaste] = useState('')
  const [showPasteBox, setShowPasteBox] = useState(false)

  const [handoverWsId, setHandoverWsId] = useDraftField(task.id, task.handover?.workspaceId ?? '')
  const [handoverMode, setHandoverMode] = useDraftField(task.id, task.handover?.mode ?? '')
  const [handoverPerm, setHandoverPerm] = useDraftField<TaskPermission | ''>(task.id, task.handover?.permission ?? '')
  const [handoverRefsRaw, setHandoverRefsRaw] = useDraftField(task.id, (task.handover?.references ?? []).join('\n'))

  const [commentBodyDraft, setCommentBodyDraft] = useState('')
  const [commentAuthorDraft, setCommentAuthorDraft] = useState('user')

  const [worktreeDiff, setWorktreeDiff] = useState<WorktreeDiffResponse | null>(null)
  const [showFullDiff, setShowFullDiff] = useState(false)

  const [preview, setPreview] = useState<PreviewData | null>(null)
  const [deleteCandidate, setDeleteCandidate] = useState<TaskRecord>()
  const confirmDelete = deleteCandidate?.id === task.id && deleteCandidate.planReceipt === task.planReceipt
  const [showMorePopover, setShowMorePopover] = useState(false)
  const [busy, setBusy] = useState(false)
  const [activeTab, setActiveTab] = useState<'human' | 'agent'>('human')
  const [showFullNotes, setShowFullNotes] = useState(false)
  const [briefExpanded, setBriefExpanded] = useState(false)
  const [isBriefTruncated, setIsBriefTruncated] = useState(false)
  const briefLineRef = useRef<HTMLSpanElement>(null)
  const [showFullReceipt, setShowFullReceipt] = useState(false)
  const [viewedReview, setViewedReview] = useState<string>()
  const [prepPromptInput, setPrepPromptInput] = useState('')
  const [showPrepComposer, setShowPrepComposer] = useState(false)

  // Reset transient UI state cleanly when switching tasks
  useEffect(() => {
    setReworkText('')
    setShowReworkBox(false)
    setPreview(null)
    setDueAtDraft(epochToDateTimeLocal(initialTask.dueAt))
    setCommentBodyDraft('')
    setShowBulkPlan(false)
    setBulkPlanText('')
    setSubgoalInput('')
    setShowPasteBox(false)
    setFreezePaste('')
    setDescEditing(false)
    setNotesEditing(false)
    setContractEditing(false)
    setContractExpanded(false)
    setHumanPromptOpen(false)
    setTitleFocused(false)
    setShowFullNotes(false)
    setBriefExpanded(false)
    setShowFullReceipt(false)
    setActiveTab('human')
    setExpandedStepId(null)
    setNewSgAssignee(initialTask.taskKind === 'human' ? 'human' : 'agent')
    setBindConvId('')
    setBindRole('primary')
    setBindSubgoalId('')
    setConvSearch('')
    setConvLimit(100)
    setQueriedConvs(null)
    setConvHasMore(false)
    setWorktreeDiff(null)
    setShowFullDiff(false)
    setDeleteCandidate(undefined)
    setShowMorePopover(false)
    setShowPrepComposer(false)
    setPrepPromptInput('')
  }, [initialTask.id])

  useLayoutEffect(() => {
    if (boardRevision !== undefined && detailRevision.current !== undefined && boardRevision < detailRevision.current) return
    detailRevision.current = boardRevision
    const ct = initialTask as ClientTaskRecord
    setTask(ct)
    if (ct.comments) setComments(ct.comments)

    setDueAtDraft(epochToDateTimeLocal(initialTask.dueAt))
    setPriorityDraft(initialTask.priority)
  }, [initialTask, boardRevision])

  useEffect(() => {
    setDeleteCandidate(undefined)
  }, [showMorePopover, task.planReceipt])

  useLayoutEffect(() => {
    const el = titleInputRef.current
    if (!el) return
    const fit = () => {
      el.style.height = 'auto'
      if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`
    }
    fit()
    if (!el.parentElement || typeof ResizeObserver === 'undefined') return
    let width = el.parentElement.clientWidth
    const observer = new ResizeObserver(() => {
      const next = el.parentElement?.clientWidth
      if (!next || next === width) return
      width = next
      fit()
    })
    observer.observe(el.parentElement)
    return () => observer.disconnect()
  }, [titleDraft, task.id])

  const titleDirty = titleDraft !== task.title
  const briefDirty = descDraft !== task.description
  const notesDirty = userNotesDraft !== (task.userNotes ?? '')
  const contractDirty = promptDraft !== task.prompt
  const savedTagsJoined = task.tags.map((t) => t.name).join(', ')
  const execMetaDirty =
    nextActionDraft.trim() !== (task.nextAction ?? '') ||
    tagsDraft.trim() !== savedTagsJoined.trim() ||
    modeDraft.trim() !== (task.mode ?? '') ||
    modelDraft.trim() !== (task.model ?? '') ||
    effortDraft.trim() !== (task.reasoningEffort ?? '')

  const handoverDirty = handoverWsId !== (task.handover?.workspaceId ?? '') ||
    handoverMode.trim() !== (task.handover?.mode ?? '') || handoverPerm !== (task.handover?.permission ?? '') ||
    handoverRefsRaw.split(/\r?\n/).map(s => s.trim()).filter(Boolean).join('\n') !== (task.handover?.references ?? []).join('\n')
  const freezeDirty = freezeGoal.trim() !== (task.freeze?.goal ?? '') ||
    freezeProgress.trim() !== (task.freeze?.progress ?? '') || freezeNext.trim() !== (task.freeze?.next ?? '')
  const folderDirty = workspacePathDraft.trim() !== (task.workspacePath ?? '')
  const detailIsDirty = titleDirty || briefDirty || notesDirty || contractDirty || execMetaDirty ||
    stepDirty || handoverDirty || freezeDirty || folderDirty || !!subgoalInput.trim() || (showBulkPlan && !!bulkPlanText.trim())
  const editHint = tr(locale, 'savePlanFirst')

  useReportDirty(detailIsDirty || busy, onDirtyChange)

  const refreshDetail = useCallback(async () => {
    const order = ++detailRequest.current
    const res = await boardApi.getTaskDetail(initialTask.id).catch(() => null)
    if (!res || order !== detailRequest.current || res.task.id !== initialTask.id) return
    if (res.revision !== undefined) {
      if (detailRevision.current !== undefined && res.revision < detailRevision.current) return
      detailRevision.current = res.revision
    }
    setTask(res.task)
    setEvents(res.events)
    setComments(res.comments ?? res.task.comments ?? [])
  }, [initialTask.id])

  useEffect(() => {
    void refreshDetail()
    return () => { detailRequest.current++ }
  }, [refreshDetail, initialTask.updatedAt, initialTask.planReceipt, initialTask.scheduleReceipt, initialTask.reminderReceipt, initialTask.plannerConversationId])

  useEffect(() => {
    if (activeTab !== 'agent') return
    let cancelled = false
    const timer = setTimeout(
      () => {
        setConvLoading(true)
        void boardApi
          .listConversations({
            ...(!showAllConvs && task.workspaceId ? { projectId: task.workspaceId } : {}),
            ...(!showAllConvs && task.workspacePath ? { workspacePath: task.workspacePath } : {}),
            ...(convSearch.trim() ? { query: convSearch.trim() } : {}),
            limit: convLimit,
          })
          .then((res) => {
            if (cancelled) return
            if (Array.isArray(res?.conversations) && res.available !== false) {
              setQueriedConvs(res.conversations)
              setConvHasMore(Boolean(res.hasMore))
            }
          })
          .catch(() => {
            if (!cancelled) {
              setQueriedConvs(null)
              setConvHasMore(false)
            }
          })
          .finally(() => {
            if (!cancelled) setConvLoading(false)
          })
      },
      convSearch.trim() ? 150 : 0,
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [activeTab, convLimit, convSearch, showAllConvs, task.workspaceId, task.workspacePath])

  // Esc closes detail drawer (when not focused inside editable element or secondary menu)
  const [leaving, setLeaving] = useState(false)
  useEffect(() => { if (!detailIsDirty) setLeaving(false) }, [detailIsDirty, task.id])
  const requestClose = useCallback(() => {
    if (busy) return
    if (detailIsDirty) setLeaving(true)
    else onClose()
  }, [busy, detailIsDirty, onClose])
  const surface = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const shell = surface.current?.closest<HTMLElement>('.board-shell')
    if (!showBackButton || !shell) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !boardKeyTarget(shell, e) || surface.current?.closest('[inert]')) return
      if (showMorePopover) {
        setShowMorePopover(false)
        return
      }
      if (preview) {
        setPreview(null)
        return
      }
      if (
        typeof document !== 'undefined' &&
        document.querySelector(
          '[data-testid="dispatch-confirm-dialog"], [data-testid="new-task-modal"], [data-testid="filter-popover"], [data-testid="theme-studio-popover"], [data-testid="shortcut-help-popover"], .snooze-menu, [role="listbox"]',
        )
      ) {
        return
      }
      if (isEditableElement(e.target)) return
      e.preventDefault()
      if (leaving) setLeaving(false)
      else requestClose()
    }
    shell.addEventListener('keydown', onKey)
    return () => shell.removeEventListener('keydown', onKey)
  }, [leaving, requestClose, preview, showBackButton, showMorePopover])

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const needsPerm = requiresPermissionConfirmation(task, sessionDefaultPermission)
  const primaryConv = latestPrimaryConversation(task)
  const review = latestReviewState(task)
  const lastRun = task.executions.at(-1)
  const inspectionTarget = review?.current || review?.stale ? review.link.conversationId
    : lastRun?.conversationId ?? task.conversations.findLast((c) => c.role === 'primary' || c.role === 'worker')?.conversationId
  const reviewKey = JSON.stringify([task.id, task.planRevision, lastRun?.id, inspectionTarget])
  const running = task.executions.filter((e) => e.endedAt === undefined)
  const openExecution = running.length > 0
  const sidecar = getSidecar()
  const folderChoices = useMemo(() => buildWorkspaceFolderChoices(workspaces), [workspaces])
  const taskKind: TaskKind = task.taskKind ?? 'agent'

  const selectedFolderChoiceKey = useMemo(() => {
    if (task.workspacePath) {
      const targetKey = pathComparisonKey(task.workspacePath)
      const exact =
        folderChoices.find(
          (c) =>
            pathComparisonKey(c.folderPath) === targetKey &&
            (!task.workspaceId || c.workspaceId === task.workspaceId),
        ) ?? folderChoices.find((c) => pathComparisonKey(c.folderPath) === targetKey)
      if (exact) return exact.key
      return '__custom_path__'
    }
    if (task.workspaceId) {
      const byWs = folderChoices.find((c) => c.workspaceId === task.workspaceId)
      if (byWs) return byWs.key
    }
    return ''
  }, [folderChoices, task.workspaceId, task.workspacePath])

  const runAction = async (
    fn: () => Promise<unknown>,
    toastMsg?: string,
    undoEntry?: Omit<UndoActionEntry, 'id'> | ((result: unknown) => Omit<UndoActionEntry, 'id'>),
  ) => {
    // Disabling the focused action button sends focus to the page body in Chromium.
    // Keep Esc inside this drawer before the request. Never retake focus after it.
    const panel = surface.current
    if (panel?.ownerDocument.activeElement?.matches('button')) keepBoardFocus(panel)
    setBusy(true)
    try {
      const result = await fn()
      await onTaskUpdated()
      await refreshDetail()
      if (undoEntry && onPushUndo) {
        onPushUndo({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          ...(typeof undoEntry === 'function' ? undoEntry(result) : undoEntry),
        })
      }
      if (toastMsg) onToast(toastMsg, undoEntry && onPushUndo ? { canUndo: true } : undefined)
    } catch (err) {
      if (err instanceof Error && err.message.includes('text-changed')) {
        onToast(locale === 'zh' ? '文字已更新，已保留你的编辑，请核对后再保存。' : 'Text changed. Compare your edit with the latest version before saving.')
        await refreshDetail()
      } else if (err instanceof Error && err.message.includes('step-in-use')) {
        onToast(tr(locale, 'stepInUse'))
        await onTaskUpdated()
      } else if (err instanceof Error && /reminder-changed|schedule-changed|approval-changed|dispatch-changed/.test(err.message)) {
        onToast(tr(locale, /approval-changed|dispatch-changed/.test(err.message) ? 'approvalChanged'
          : err.message.includes('schedule-changed') ? 'scheduleChanged' : 'reminderChanged'))
        await onTaskUpdated()
      } else onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const makeTransitionUndo = (labelZh: string, labelEn: string) =>
    (result: unknown): Omit<UndoActionEntry, 'id'> => ({
      labelZh,
      labelEn,
      ...undoPhase(task, (result as { task?: TaskRecord } | undefined)?.task ?? task),
    })

  const jumpFromTask = async (conversationId: string, opts?: { split?: 'right' }) => {
    const result = await boardApi.jumpToConversation(conversationId, { ...opts, taskId: task.id })
      .catch((err: unknown) => ({ ok: false, message: err instanceof Error ? err.message : String(err) }))
    if (result.ok && task.subPhase === 'review' && conversationId === inspectionTarget) setViewedReview(reviewKey)
    return result
  }

  const handleDispatchFromDetail = async (options: {
    subgoalId?: string
    mode: 'new' | 'resume' | 'rework'
    conversationId?: string
    reworkInstructions?: string
  }) => {
    if (detailIsDirty) throw new Error(editHint)
    const res = await boardApi.dispatch(task.id, {
      ...options, planReceipt: task.planReceipt,
      ...(task.useWorktree ? { useWorktree: true } : {}),
      ...(effortDraft.trim() ? { reasoningEffort: effortDraft.trim() } : {}),
    })
    if (autoOpenSession && res.conversationId) {
      void jumpFromTask(res.conversationId).catch(() => {})
    }
    return res
  }

  const reorderByIds = async (orderedIds: string[]) => {
    await runAction(async () => {
      try {
        await boardApi.reorderSubgoals(task.id, orderedIds)
      } catch {
        for (let idx = 0; idx < orderedIds.length; idx += 1) {
          await boardApi.updateSubgoal(task.id, orderedIds[idx], { sortOrder: idx })
        }
      }
    })
  }

  const handleSubgoalDragEnd = async (e: DragEndEvent) => {
    const { active, over } = e
    if (!over || active.id === over.id) return
    const oldIdx = task.subgoals.findIndex((s) => s.id === active.id)
    const newIdx = task.subgoals.findIndex((s) => s.id === over.id)
    if (oldIdx === -1 || newIdx === -1) return
    const next = [...task.subgoals]
    const [moved] = next.splice(oldIdx, 1)
    next.splice(newIdx, 0, moved)
    await reorderByIds(next.map((s) => s.id))
  }

  const handleMoveSubgoal = async (sgId: string, delta: -1 | 1) => {
    const oldIdx = task.subgoals.findIndex((s) => s.id === sgId)
    const newIdx = oldIdx + delta
    if (oldIdx === -1 || newIdx < 0 || newIdx >= task.subgoals.length) return
    const next = [...task.subgoals]
    const [moved] = next.splice(oldIdx, 1)
    next.splice(newIdx, 0, moved)
    await reorderByIds(next.map((s) => s.id))
  }

  const fallbackWorkspaceConvs = useMemo(() => {
    const base =
      showAllConvs || !task.workspacePath
        ? recentConversations
        : recentConversations.filter(
            (c) =>
              (task.workspaceId && c.projectId === task.workspaceId) ||
              c.workspacePaths.some(
                (p) => isPathEqualOrInside(p, task.workspacePath!) || isPathEqualOrInside(task.workspacePath!, p),
              ),
          )
    const q = convSearch.trim().toLowerCase()
    if (!q) return base
    return base.filter((c) => `${c.title}\n${c.preview}\n${c.conversationId}`.toLowerCase().includes(q))
  }, [convSearch, recentConversations, showAllConvs, task.workspaceId, task.workspacePath])

  const workspaceConvs = queriedConvs ?? fallbackWorkspaceConvs

  const resolveWorkspacePatchForDraft = (
    rawPath: string,
  ): { workspaceId: string | null; workspacePath: string | null } => {
    const trimmedPath = rawPath.trim()
    if (!trimmedPath) {
      return { workspaceId: null, workspacePath: null }
    }
    const matchedWs = matchWorkspaceForPath(trimmedPath, workspaces)
    if (matchedWs) {
      return { workspaceId: matchedWs.id, workspacePath: trimmedPath }
    }
    const currentWs = task.workspaceId
      ? workspaces.find((w) => w.id === task.workspaceId || w.antigravityProjectId === task.workspaceId)
      : undefined
    const staysInCurrent = Boolean(
      currentWs && collectWorkspaceFolders(currentWs).some((fp) => isPathEqualOrInside(trimmedPath, fp)),
    )
    return {
      workspaceId: staysInCurrent ? (task.workspaceId ?? null) : null,
      workspacePath: trimmedPath,
    }
  }

  const conflicts = { title: titleConflict, description: descConflict, userNotes: userNotesConflict, prompt: promptConflict }
  const commitInlineField = async (field: keyof typeof conflicts, rawVal?: string) => {
    if (busy || conflicts[field]) return
    const val = rawVal ?? (
      field === 'title'
        ? titleDraft
        : field === 'description'
          ? descDraft
          : field === 'userNotes'
            ? userNotesDraft
            : promptDraft
    )
    if (field === 'title') {
      const next = val.trim()
      if (!next) {
        setTitleDraft(task.title)
        return
      }
      setTitleDraft(next)
      if (next === task.title) return
      await runAction(
        () => boardApi.updateTask(task.id, { title: next }, task.textReceipts),
        openExecution ? tr(locale, 'savedNextRoundHint') : tr(locale, 'saveSuccess'),
      )
      return
    }
    const curVal =
      field === 'description' ? task.description : field === 'userNotes' ? task.userNotes ?? '' : task.prompt
    const trimmed = val.trim()
    if (field === 'description') setDescDraft(trimmed)
    if (field === 'userNotes') setUserNotesDraft(trimmed)
    if (field === 'prompt') setPromptDraft(trimmed)
    if (trimmed === curVal.trim()) {
      if (field === 'description') setDescEditing(false)
      if (field === 'userNotes') setNotesEditing(false)
      if (field === 'prompt') setContractEditing(false)
      return
    }
    const patch: Record<string, unknown> = { [field]: trimmed }
    await runAction(async () => {
      await boardApi.updateTask(task.id, patch, task.textReceipts)
      if (field === 'description') setDescEditing(false)
      if (field === 'userNotes') setNotesEditing(false)
      if (field === 'prompt') setContractEditing(false)
    }, openExecution ? tr(locale, 'savedNextRoundHint') : tr(locale, 'saveSuccess'))
  }

  const handleSaveExecMeta = () => {
    if (busy || nextActionConflict) return
    const patch: Record<string, unknown> = {}
    if (nextActionDraft.trim() !== (task.nextAction ?? '')) {
      patch.nextAction = nextActionDraft.trim() || null
    }
    if (tagsDraft.trim() !== savedTagsJoined.trim()) {
      const existingPrefixByName = new Map(task.tags.map((t) => [t.name, t.promptPrefix] as const))
      patch.tags = tagsDraft
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => {
          const promptPrefix = existingPrefixByName.get(name)
          return promptPrefix ? { name, promptPrefix } : { name }
        })
    }
    if (modeDraft.trim() !== (task.mode ?? '')) {
      patch.mode = modeDraft.trim() || null
    }
    if (modelDraft.trim() !== (task.model ?? '')) {
      patch.model = modelDraft.trim() || null
    }
    if (effortDraft.trim() !== (task.reasoningEffort ?? '')) {
      patch.reasoningEffort = effortDraft.trim() || null
    }
    if (Object.keys(patch).length === 0) return
    const saveToast = openExecution ? tr(locale, 'savedNextRoundHint') : tr(locale, 'saveSuccess')
    void runAction(() => boardApi.updateTask(task.id, patch, task.textReceipts), saveToast)
  }

  const handleCancelExecMeta = () => {
    setNextActionDraft(task.nextAction ?? '')
    setTagsDraft(savedTagsJoined)
    setModeDraft(task.mode ?? '')
    setModelDraft(task.model ?? '')
    setEffortDraft(task.reasoningEffort ?? '')
  }

  const handleExecMetaKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      handleCancelExecMeta()
    } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && execMetaDirty) {
      e.preventDefault()
      handleSaveExecMeta()
    }
  }

  const handleDelete = async () => {
    if (detailIsDirty) return onToast(editHint)
    if (!confirmDelete) {
      setDeleteCandidate(task)
      return
    }
    setDeleteCandidate(undefined)
    setBusy(true)
    try {
      await boardApi.deleteTask(task.id, deleteCandidate.planReceipt)
      await onTaskUpdated()
      onToast(locale === 'zh' ? '已删除' : 'Deleted')
      onClose()
    } catch (err) {
      if (err instanceof Error && err.message.includes('approval-changed')) {
        setShowMorePopover(false)
        onToast(tr(locale, 'approvalChanged'))
        await onTaskUpdated()
      } else onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleOpenRefInFileView = async (ref: TaskRecord['refs'][number]) => {
    if (!sidecar?.ui?.toggleAuxPane) return
    if (isAbsoluteFsPath(ref.target)) {
      sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: fsPathToFileUri(ref.target) })
      return
    }
    try {
      const res = await boardApi.previewRef(task.id, ref.id)
      if (res.resolvedPath && !res.isUrl) {
        sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: fsPathToFileUri(res.resolvedPath) })
      } else {
        onToast(res.message || 'Cannot open reference in File View')
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleAddComment = () => {
    const body = commentBodyDraft.trim()
    if (!body) return
    void runAction(async () => {
      const res = await boardApi.addComment(task.id, {
        bodyMd: body,
        author: commentAuthorDraft.trim() || 'user',
      })
      const nextComments = res.comments ?? (res.task as ClientTaskRecord | undefined)?.comments
      if (nextComments) {
        setComments(nextComments)
      } else if (res.comment) {
        const added = res.comment
        setComments((prev) => (prev.some((c) => c.id === added.id) ? prev : [...prev, added]))
      }
      setCommentBodyDraft('')
    }, 'Comment added')
  }

  const handleLoadDiff = async () => {
    setBusy(true)
    try {
      const diff = await boardApi.getWorktreeDiff(task.id)
      setWorktreeDiff(diff)
      if (diff.ok === false && diff.message) onToast(diff.message)
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const renderWorktreeDiffBox = (diff: WorktreeDiffResponse, testId?: string) => (
    <div className="worktree-diff-box" data-testid={testId}>
      {(diff.message || diff.error) && (
        <div className="card-meta-line" style={{ whiteSpace: 'normal' }}>
          {diff.message || diff.error}
        </div>
      )}
      {(diff.stat || diff.diffStat || diff.summary || diff.status) && (
        <pre className="code-preview" style={{ maxHeight: 160 }}>
          {diff.stat || diff.diffStat || diff.summary || diff.status}
        </pre>
      )}
      {diff.ok !== false &&
        diff.hasChanges === false &&
        !diff.status &&
        !diff.stat &&
        !diff.diffStat &&
        !diff.summary &&
        !diff.diff &&
        !diff.patch &&
        !(diff.files && diff.files.length > 0) && (
          <div className="card-meta-line">{tr(locale, 'cleanWorktree')}</div>
        )}
      {(diff.diff || diff.patch) && (
        <div>
          <button type="button" className="btn btn-xs" onClick={() => setShowFullDiff((v) => !v)}>
            {showFullDiff ? tr(locale, 'hidePatch') : tr(locale, 'showPatch')}
          </button>
          {showFullDiff && (
            <pre className="code-preview" style={{ maxHeight: 220, marginTop: 6 }}>
              {diff.diff || diff.patch}
            </pre>
          )}
        </div>
      )}
    </div>
  )

  const staleInputs = researchNeedsCheck(task)
  const turnHint = staleInputs ? '' : relayHint(task, locale === 'zh')
  const personalRound = isPersonalRound(task)
  const canManualToggle = (!staleInputs || task.phase === 'closed') && !needsPerm && !openExecution &&
    task.phase !== 'active' && !hasPendingPersonalWork(task)
  const wsShortName = task.workspaceLabel || pathBasename(task.workspacePath) || ''
  const isReminderDue = Boolean(
    task.phase !== 'closed' && task.archivedAt === undefined && task.subPhase !== 'paused' &&
      ((task.phase === 'needs_you' && task.subPhase === 'reminder_due') ||
        (!task.reminderFromSchedule && task.reminderAt !== undefined && task.reminderAt <= Date.now() &&
          (task.remindedAt === undefined || task.remindedAt < task.reminderAt))),
  )
  const rawBlocked = task.blockedReason?.trim() ?? ''
  const questions = pendingQuestionLabel(task, locale === 'zh')
  const showBlockedCallout = Boolean(
    !questions && rawBlocked &&
      !isSystemReviewBoilerplate(rawBlocked) &&
      !(isReminderDue && /^reminder\s+due$/i.test(rawBlocked)),
  )
  const reviewReceipt = useMemo(() => resolveReviewReceipt(task), [task])
  const latestReviewerConv = latestReviewerConversation(task)
  const inspectReview = review?.needsInspection
  const reviewWarning = review?.stale && task.subPhase === 'review' ? '' : reviewModelLabel(review, locale === 'zh')
  const modelsChanged = [...new Set([reviewWarning,
    ...task.executions.map((e) => modelLabel(e, locale === 'zh'))].filter(Boolean))]
  const mergeable = acceptedWorktrees(task).length > 0
  const canApproveReview = Boolean(
    !staleInputs && !hasPendingPersonalWork(task) && !needsRangeRelease(task) && task.phase === 'needs_you' && !needsPerm && !openExecution && task.subgoalRollup.requiredRemaining === 0,
  )
  const isRecurringReview = canApproveReview && isRecurringActiveSchedule(task)
  const isDraft = task.phase === 'todo' && task.subPhase === 'draft'
  const isCompactBriefPhase =
    task.phase === 'active' || (task.phase === 'needs_you' && task.subPhase === 'review')
  const parentTask = useMemo(
    () =>
      task.discoveredFromTaskId && allTasks
        ? allTasks.find((t) => t.id === task.discoveredFromTaskId)
        : undefined,
    [allTasks, task.discoveredFromTaskId],
  )
  const derivedTasks = useMemo(
    () =>
      allTasks
        ? allTasks
            .filter((t) => t.discoveredFromTaskId === task.id && t.archivedAt === undefined)
            .sort((a, b) => a.createdAt - b.createdAt)
        : [],
    [allTasks, task.id],
  )
  const isSnoozed = isTaskSnoozed(task, Date.now())
  const plannerNotice = task.subPhase === 'idea' && !task.plannerConversationId && events[0]?.taskId === task.id
    ? plannerStopNotice(events[0], locale === 'zh') : undefined
  const hasUnifiedStatusBanner = Boolean(
    plannerNotice ||
      needsPerm ||
      showBlockedCallout ||
      isReminderDue ||
      openExecution ||
      task.phase === 'active' ||
      isDraft ||
      worktreeDiff ||
      mergeable ||
      modelsChanged.length > 0 ||
      (task.phase === 'needs_you' && task.subPhase === 'review' && !needsPerm),
  )
  const memoSourceText = descDraft
  const memoInfo = useMemo(() => extractShortMemo(memoSourceText), [memoSourceText])

  useLayoutEffect(() => {
    if (!isCompactBriefPhase || briefExpanded) {
      setIsBriefTruncated(false)
      return
    }
    const el = briefLineRef.current
    const checkOverflow = () => {
      const textTrunc = el ? el.scrollWidth > el.clientWidth + 1 : false
      setIsBriefTruncated(Boolean(textTrunc || memoInfo.hasMore || memoSourceText.includes('\n')))
    }
    checkOverflow()
    let ro: ResizeObserver | undefined
    if (el && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(checkOverflow)
      ro.observe(el)
    }
    return () => ro?.disconnect()
  }, [briefExpanded, isCompactBriefPhase, memoInfo.hasMore, memoSourceText])
  const advancedBadges = [
    task.useWorktree || task.worktreePath ? 'Worktree' : null,
    task.schedule?.enabled ? 'Cron' : null,
    task.freeze ? 'Freeze' : null,
    task.writeGate === 'locked' ? tr(locale, 'writeGateLocked') : null,
    comments.length > 0 ? `${comments.length} ${tr(locale, 'comments')}` : null,
  ].filter(Boolean)

  const sessionViewed = viewedReview === reviewKey
  const inLater = task.userMarks?.laterAt !== undefined
  const inactive = inLater || task.archivedAt !== undefined
  const primaryCta = resolveTaskCta(task, {
    sessionDefaultPermission,
    sessionViewed,
  })

  const prepConvs = task.conversations.filter((c) => c.role === 'prep')
  const preparationHint = inactive || task.phase === 'on_hold' || task.phase === 'closed'
    ? (locale === 'zh' ? '恢复任务后可请求准备方案' : 'Resume the task to request preparation')
    : task.approvedAt === undefined || (task.phase === 'todo' && task.subPhase !== 'ready')
      ? (locale === 'zh' ? '审校通过后可请求准备方案' : 'Approve the task to request preparation')
      : needsPerm ? (locale === 'zh' ? '请先确认执行权限' : 'Confirm permissions first') : undefined
  const expandedSubgoal = expandedStepId ? task.subgoals.find((s) => s.id === expandedStepId) : undefined
  const hideHumanReminderDedup = Boolean(expandedSubgoal && (expandedSubgoal.assignee ?? 'agent') === 'human')
  const appointment = task.subgoals.find((s) => s.id === task.schedule?.reminderStepId && s.reminderTime)
    ?? task.subgoals.find((s) => s.reminderTime && (s.status === 'open' || s.status === 'in_progress'))
  const activeStepReminder = appointment?.reminderTime === BEFORE_SLOT
    ? (locale === 'zh' ? '提前 30 分钟' : '30 min before')
    : appointment?.reminderTime

  const renderPromptEditor = (opts: {
    inputTestId: string
    saveTestId: string
    cancelTestId: string
    ariaLabel: string
    placeholder: string
    emptyLabel: string
  }) =>
    contractEditing || contractDirty ? (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <textarea
          className="editable-textarea mono"
          data-testid={opts.inputTestId}
          aria-label={opts.ariaLabel}
          rows={contractExpanded ? 12 : 5}
          autoFocus={contractEditing}
          value={promptDraft}
          onChange={(e) => setPromptDraft(e.target.value)}
          placeholder={opts.placeholder}
          onBlur={() => {
            if (!contractDirty) setContractEditing(false)
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault()
              void commitInlineField('prompt', promptDraft)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              setPromptDraft(task.prompt)
              setContractEditing(false)
            }
          }}
        />
        <DraftConflict field="prompt" conflict={promptConflict} busy={busy} locale={locale} />
        {contractDirty && (
          <div className="detail-dirty-actions">
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              data-testid={opts.cancelTestId}
              disabled={busy}
              onClick={() => {
                setPromptDraft(task.prompt)
                setContractEditing(false)
              }}
            >
              {tr(locale, 'cancel')} Esc
            </button>
            <button
              type="button"
              className="btn btn-xs btn-primary"
              data-testid={opts.saveTestId}
              disabled={busy || !!promptConflict}
              onClick={() => void commitInlineField('prompt', promptDraft)}
            >
              {tr(locale, 'save')}
            </button>
          </div>
        )}
      </div>
    ) : (
      <div
        role="button"
        tabIndex={0}
        className="editable-prose"
        onClick={() => setContractEditing(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setContractEditing(true)
          }
        }}
      >
        {promptDraft.trim() ? (
          <MarkdownText content={promptDraft} />
        ) : (
          <span className="card-meta-line">{opts.emptyLabel}</span>
        )}
      </div>
    )

  const handleAcceptRecurringRound = () =>
    void runAction(async () => {
      const res = await boardApi.completeScheduleCycle(task.id, { scheduleReceipt: task.scheduleReceipt })
      onToast(acceptedRoundMessage(locale, res.task.schedule))
    })

  const settleTurn = (executionId: string) =>
    void runAction(() => boardApi.settle(task.id, 'succeeded', { executionId }),
      locale === 'zh' ? '已结算所选轮次' : 'Selected turn settled')

  const needsSavedPlan = detailIsDirty && ['approve_draft', 'move_ready', 'confirm_permission', 'dispatch',
    'dispatch_next_baton', 'complete_human_baton', 'plan_idea', 'resume_steps', 'approve_review', 'complete_human', 'accept_round'].includes(primaryCta.action)

  const handleTriggerPrimaryCta = () => {
    if (needsSavedPlan) return onToast(editHint)
    switch (primaryCta.action) {
      case 'completed':
        return
      case 'plan_idea': {
        if (task.plannerConversationId) {
          void jumpFromTask(task.plannerConversationId).then((r) => onToast(r.message))
        } else {
          void runAction(() => boardApi.planIdea(task.id, task.planReceipt), locale === 'zh' ? '已启动只读规划' : 'Read-only planner started')
        }
        return
      }
      case 'inspect_inputs': {
        setActiveTab('human')
        requestAnimationFrame(() => document.querySelector('[data-testid="stale-inputs"], .research-branches')?.scrollIntoView?.({ block: 'center' }))
        return
      }
      case 'inspect_scope': {
        setActiveTab('human')
        setExpandedStepId(task.runScope?.endSubgoalId ?? null)
        requestAnimationFrame(() => document.querySelector('[data-testid="scope-status"]')?.scrollIntoView?.({ block: 'nearest' }))
        return
      }
      case 'resume_steps': {
        const step = task.subgoals.find((s) => s.status === 'verifying') ?? nextExecutableStep(task)
        void runAction(async () => {
          await boardApi.transitionTask(task.id, 'needs_you', {
            subPhase: step?.assignee === 'human' ? 'human_turn' : 'needs_input', blockedReason: null,
          }, task)
          setActiveTab('human')
          setExpandedStepId(step?.id ?? null)
        }, locale === 'zh' ? '已恢复，等待你确认' : 'Resumed. Waiting for your confirmation.')
        return
      }
      case 'inspect_gate': {
        const step = task.subgoals.find((s) => s.status === 'verifying') ?? exhaustedGate(task)
        if (step) {
          setActiveTab('human')
          setExpandedStepId(step.id)
        }
        return
      }
      case 'move_ready':
      case 'approve_draft':
        void runAction(
          () => boardApi.transitionTask(task.id, 'todo', { subPhase: 'ready' }, task),
          locale === 'zh' ? '已审校，移入 Ready' : 'Approved to Ready',
          makeTransitionUndo('移入 Ready', 'Move to Ready'),
        )
        return
      case 'confirm_permission':
        void runAction(() => boardApi.confirmPermission(task), 'Permission confirmed')
        return
      case 'accept_round':
        handleAcceptRecurringRound()
        return
      case 'complete_human':
        void runAction(
          () => boardApi.transitionTask(task.id, 'closed', { subPhase: 'done' }, task),
          locale === 'zh' ? '已完成本人事项' : 'Completed',
          makeTransitionUndo('完成事项', 'Complete item'),
        )
        return
      case 'complete_human_baton': {
        const currentHumanSg = availableSteps(task).find((s) => s.assignee === 'human' || s.gateMode === 'manual')
        if (!currentHumanSg) {
          onToast(locale === 'zh' ? '请先完成前置步骤' : 'Complete prerequisites first')
          return
        }
        void runAction(async () => {
          const res = await boardApi.updateSubgoal(task.id, currentHumanSg.id, { status: 'done' }, task.planReceipt)
          if (res.dispatchedConversationId) {
            onToast(
              locale === 'zh'
                ? `已完成本棒，已自动启动下一棒 AI (${res.dispatchedConversationId.slice(0, 8)})`
                : `Completed baton, dispatched next AI (${res.dispatchedConversationId.slice(0, 8)})`,
            )
          } else {
            onToast(locale === 'zh' ? '本步状态已更新' : 'Step updated')
          }
        })
        return
      }
      case 'dispatch_next_baton': {
        const nextAgentSg = task.runnerMode === 'parallel' ? undefined : nextExecutableStep(task)
        void runAction(async () => {
          const res = await handleDispatchFromDetail({
            ...(nextAgentSg ? { subgoalId: nextAgentSg.id } : {}),
            mode: 'new',
          })
          onToast(
            locale === 'zh'
              ? `已启动下一棒 AI 会话 ${res.conversationId.slice(0, 8)}`
              : `Dispatched next baton ${res.conversationId.slice(0, 8)}`,
          )
        })
        return
      }
      case 'verify_session':
      case 'open_session': {
        const current = askingExecution(task)?.conversationId ?? running.findLast((e) => e.conversationId)?.conversationId
        const target = primaryCta.action === 'verify_session' ? inspectionTarget
          : current ?? (!openExecution && (primaryConv?.role === 'worker' || primaryConv?.role === 'primary') ? primaryConv.conversationId : undefined)
        if (target) {
          void jumpFromTask(target).then((r) => onToast(r.message))
        } else {
          onToast(locale === 'zh' ? '当前没有可打开的会话' : 'No session is available yet.')
        }
        return
      }
      case 'approve_review':
        if (isRecurringReview) {
          handleAcceptRecurringRound()
        } else {
          void runAction(
            () => boardApi.transitionTask(task.id, 'closed', { subPhase: 'done' }, task),
            tr(locale, 'approvePass'),
            makeTransitionUndo('验收通过', 'Approve review'),
          )
        }
        return
      case 'dispatch':
      default:
        void runAction(async () => {
          const res = await handleDispatchFromDetail({ mode: 'new' })
          onToast(`Started conversation ${res.conversationId.slice(0, 8)}`)
        })
    }
  }

  const pane = useDetailLayout()
  const resolvedBackLabel = backLabel ?? (locale === 'zh' ? '返回' : 'Back')
  const titleCharCap = Math.max(30, initialTask.title.length)

  return (
    <div
      className={`detail-surface is-${variant}`}
      ref={surface}
      data-detail-id={task.id}
      tabIndex={-1}
      data-testid="task-detail-drawer"
    >
      {/* 1. CLEAN 44px DETAIL TOPBAR — ZERO '✕' CLOSE BUTTON, LEFT `← 返回...` + Esc */}
      <header className="detail-topbar" data-role="detail-topbar">
        {showBackButton ? (
          <button
            type="button"
            data-role="detail-back-btn"
            className="detail-back-btn"
            title={locale === 'zh' ? '按 Esc 返回' : 'Press Esc to go back'}
            disabled={busy}
            onClick={requestClose}
          >
            <ArrowLeft size={13} />
            <span>{resolvedBackLabel}</span>
          </button>
        ) : (
          <div />
        )}

        <div className="detail-topbar-right">
          {isCurrentConversation && (
            <span className="current-session-pill" data-testid="detail-current-session-pill">
              {tr(locale, 'currentSessionBadge')}
            </span>
          )}

          {taskKind !== 'human' ? (
            <div className="seg-track" data-role="detail-mode-seg" role="tablist" aria-label="Task detail sections">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'human'}
                className={`seg-btn seg-btn-compact${activeTab === 'human' ? ' active' : ''}`}
                onClick={() => setActiveTab('human')}
              >
                <span>{tr(locale, 'tabMyView')}</span>
                <span className="tabular-nums" style={{ opacity: 0.75 }}>
                  {task.subgoalRollup.done}/{task.subgoalRollup.total}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'agent'}
                className={`seg-btn seg-btn-compact${activeTab === 'agent' ? ' active' : ''}`}
                onClick={() => setActiveTab('agent')}
              >
                <span>{tr(locale, 'tabAgentControl')}</span>
              </button>
            </div>
          ) : (
            <span
              className="pill"
              style={{
                background: 'var(--human-bg)',
                color: 'var(--human-ink, var(--agy-primary))',
              }}
            >
              {locale === 'zh' ? '本人日程与提醒' : 'Human Schedule'}
            </span>
          )}

          {pane && (
            <button
              type="button"
              data-role="detail-pin-btn"
              className={`icon-btn icon-btn-sm${pane.expanded ? '' : ' is-active'}`}
              aria-pressed={!pane.expanded}
              aria-label={locale === 'zh' ? '并排显示任务和详情' : 'Show tasks and details side by side'}
              title={pane.expanded
                ? locale === 'zh' ? '并排显示任务和详情' : 'Show tasks and details side by side'
                : locale === 'zh' ? '展开详情' : 'Expand details'}
              onClick={pane.toggle}
            >
              <Columns2 size={13} />
            </button>
          )}

          <div style={{ position: 'relative' }}>
            <button
              type="button"
              data-role="detail-more-btn"
              aria-label={locale === 'zh' ? '更多操作' : 'More actions'}
              title={locale === 'zh' ? '更多操作' : 'More actions'}
              className="icon-btn icon-btn-sm"
              onClick={() => setShowMorePopover((v) => !v)}
            >
              <MoreHorizontal size={14} />
            </button>

            {showMorePopover && (
              <>
                <div className="popover-backdrop" onClick={() => setShowMorePopover(false)} />
                <div
                  className="popover-menu-list"
                  style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, width: 170 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="popover-menu-option"
                    onClick={() => {
                      setShowMorePopover(false)
                      void runAction(
                        () => boardApi.setMarks(task.id, { ignore: !task.userMarks?.ignoredAt }),
                        task.userMarks?.ignoredAt ? tr(locale, 'unignoreTask') : tr(locale, 'ignoreTask'),
                      )
                    }}
                  >
                    <span className="row-wrap">
                      {task.userMarks?.ignoredAt ? <Eye size={12} /> : <EyeOff size={12} />}
                      <span>{task.userMarks?.ignoredAt ? tr(locale, 'unignoreTask') : tr(locale, 'ignoreTask')}</span>
                    </span>
                  </button>
                  {task.archivedAt === undefined ? (
                    <button
                      type="button"
                      className="popover-menu-option"
                      disabled={busy || openExecution || detailIsDirty}
                      onClick={() => {
                        setShowMorePopover(false)
                        void runAction(() => boardApi.archiveTask(task.id, task.planReceipt), tr(locale, 'archiveCards'),
                          result => undoArchive([(result as { task: TaskRecord }).task]))
                      }}
                    >
                      <span className="row-wrap">
                        <Archive size={12} />
                        <span>{tr(locale, 'archive')}</span>
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="popover-menu-option"
                      disabled={busy || detailIsDirty}
                      onClick={() => {
                        setShowMorePopover(false)
                        void runAction(() => boardApi.restoreTask(task.id, task.planReceipt), 'Restored')
                      }}
                    >
                      <span className="row-wrap">
                        <Archive size={12} />
                        <span>{tr(locale, 'restore')}</span>
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="popover-menu-option"
                    style={{ color: 'var(--danger-ink, var(--agy-danger-fg))' }}
                    disabled={busy || openExecution || detailIsDirty}
                    onClick={() => void handleDelete()}
                  >
                    <span className="row-wrap">
                      <Trash2 size={12} />
                      <span>{confirmDelete ? tr(locale, 'confirmDelete') : tr(locale, 'delete')}</span>
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {leaving && detailIsDirty && (
        <div className="detail-unsaved" role="alert">
          <span>{locale === 'zh' ? '有未保存的修改' : 'Unsaved changes'}</span>
          <button type="button" className="btn btn-xs" onClick={() => setLeaving(false)}>
            {locale === 'zh' ? '继续编辑' : 'Keep editing'}
          </button>
          <button type="button" className="btn btn-xs btn-ghost" disabled={busy} onClick={onClose}>
            {locale === 'zh' ? '放弃修改并返回' : 'Discard and return'}
          </button>
        </div>
      )}

      {/* 2. SCROLLABLE WORKBENCH BODY */}
      <div className="detail-scroll-body" data-role="detail-scroll">
        {/* Title + Inline Property Token Strip */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
            <button
              type="button"
              className="status-icon-btn"
              style={{ marginTop: 3 }}
              disabled={inactive || !canManualToggle || detailIsDirty}
              onClick={() => {
                if (personalRound) return handleAcceptRecurringRound()
                const nextPhase = task.phase === 'closed' ? 'todo' : 'closed'
                const nextSub = task.phase === 'closed' ? 'ready' : 'done'
                void runAction(
                  () =>
                    boardApi.transitionTask(task.id, nextPhase, {
                      subPhase: nextSub,
                    }, task),
                  nextPhase === 'closed' ? tr(locale, 'approvePass') : tr(locale, 'restore'),
                  makeTransitionUndo(
                    nextPhase === 'closed' ? '标记完成' : '恢复未完成',
                    nextPhase === 'closed' ? 'Mark complete' : 'Reopen',
                  ),
                )
              }}
              aria-label={task.phase === 'closed' ? tr(locale, 'restore') : tr(locale, personalRound ? 'completeRound' : 'approvePass')}
            >
              <StatusGlyph phase={task.phase} subPhase={task.subPhase} size={17} />
            </button>

            <div style={{ flex: 1, minWidth: 0 }}>
              <textarea
                ref={titleInputRef}
                rows={1}
                className="frameless-title-input"
                aria-label={tr(locale, 'title')}
                value={titleDraft}
                maxLength={titleCharCap}
                onFocus={() => setTitleFocused(true)}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => {
                  setTitleFocused(false)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void commitInlineField('title', titleDraft)
                    e.currentTarget.blur()
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    setTitleDraft(task.title)
                    setTitleFocused(false)
                    e.currentTarget.blur()
                  }
                }}
              />
              <DraftConflict field="title" conflict={titleConflict} busy={busy} locale={locale} />
              {(titleFocused || titleDirty) && (
                <div
                  className="row-wrap"
                  style={{
                    justifyContent: 'space-between',
                    fontSize: 'var(--t-micro)',
                    color: titleDraft.length > 25 ? 'var(--warn-ink, var(--agy-warn-fg))' : 'var(--fg-subtle)',
                    marginTop: 3,
                  }}
                >
                  <span className="mono tabular-nums" data-testid="detail-title-counter">
                    {locale === 'zh' ? '建议 ~15 字 · ' : 'Target ~15 · '}
                    {titleDraft.length}/25
                  </span>
                  {titleDirty && (
                    <div className="detail-dirty-actions" style={{ marginTop: 0 }}>
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost"
                        data-testid="cancel-title-btn"
                        disabled={busy}
                        onClick={() => {
                          setTitleDraft(task.title)
                          setTitleFocused(false)
                        }}
                      >
                        {tr(locale, 'cancel')} Esc
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        data-testid="save-title-btn"
                        disabled={busy || !!titleConflict || !titleDraft.trim()}
                        onClick={() => void commitInlineField('title', titleDraft)}
                      >
                        {tr(locale, 'save')}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Inline Property Tokens (Status, SubPhase, Priority, DueAt, Kind, Workspace, Slot) */}
          <div className="row-wrap" style={{ paddingLeft: 26, gap: 6 }}>
            <PopoverMenu
              compact
              disabled={inactive}
              ariaLabel={tr(locale, 'status')}
              value={
                task.phase === 'todo' && task.subPhase === 'backlog'
                  ? 'todo:backlog'
                  : task.phase === 'todo' && task.subPhase === 'draft'
                    ? 'todo:draft'
                    : task.phase
              }
              options={[
                { value: 'needs_you', label: formatPhaseLabel('needs_you', locale) },
                { value: 'active', label: formatPhaseLabel('active', locale) },
                { value: 'on_hold', label: formatPhaseLabel('on_hold', locale) },
                { value: 'todo', label: formatPhaseLabel('todo', locale) },
                ...(task.createdBy === 'ai' || isDraft
                  ? [
                      {
                        value: 'todo:draft',
                        label: isDraft
                          ? formatPhaseSubPhaseLabel('todo', 'draft', locale)
                          : tr(locale, 'returnToDraft'),
                      },
                    ]
                  : []),
                { value: 'todo:backlog', label: formatPhaseSubPhaseLabel('todo', 'backlog', locale) },
                { value: 'closed', label: isRecurringActiveSchedule(task) || task.schedule?.deferredDispatch || task.schedule?.deferredReminder
                  ? tr(locale, 'endSeries') : formatPhaseLabel('closed', locale) },
              ]}
              onChange={(nextVal) => {
                if (detailIsDirty) return onToast(editHint)
                const undoEntry = makeTransitionUndo(
                  '变更状态',
                  'Status change',
                )
                if (nextVal === 'todo:backlog') {
                  void runAction(
                    () => boardApi.transitionTask(task.id, 'todo', { subPhase: 'backlog' }, task),
                    tr(locale, 'saveSuccess'),
                    undoEntry,
                  )
                  return
                }
                if (nextVal === 'todo:draft') {
                  void runAction(
                    () => boardApi.transitionTask(task.id, 'todo', { subPhase: 'draft' }, task),
                    tr(locale, 'returnToDraft'),
                    undoEntry,
                  )
                  return
                }
                void runAction(
                  () => boardApi.transitionTask(task.id, nextVal as TaskPhase, {}, task),
                  tr(locale, 'saveSuccess'),
                  undoEntry,
                )
              }}
            />

            {taskKind !== 'human' &&
              !isDraft && !(task.phase === 'todo' && task.subPhase === 'backlog') &&
              formatPhaseLabel(task.phase, locale) !== formatPhaseSubPhaseLabel(task.phase, task.subPhase, locale) && (
                <PopoverMenu
                  compact
                  ariaLabel={tr(locale, 'subPhase')}
                  value={task.subPhase}
                  options={SUBPHASES_BY_PHASE[task.phase].map((sp) => ({
                    value: sp,
                    label: formatPhaseSubPhaseLabel(task.phase, sp, locale),
                  }))}
                  onChange={(nextSp) => {
                    if (detailIsDirty) return onToast(editHint)
                    void runAction(
                      () => boardApi.transitionTask(task.id, task.phase, { subPhase: nextSp as TaskSubPhase }, task),
                      tr(locale, 'saveSuccess'),
                    )
                  }}
                />
              )}

            <PopoverMenu
              compact
              ariaLabel={tr(locale, 'priority')}
              value={priorityDraft}
              options={(['urgent', 'high', 'normal', 'low'] as const).map((p) => ({
                value: p,
                label: formatPriorityLabel(p, locale),
              }))}
              onChange={(nextP) => {
                setPriorityDraft(nextP as TaskPriority)
                void runAction(() => boardApi.updateTask(task.id, { priority: nextP }), tr(locale, 'saveSuccess'))
              }}
            />

            <DateTimePopover
              locale={locale}
              disabled={inactive}
              ariaLabel={tr(locale, 'dueAt')}
              placeholder={locale === 'zh' ? '设置截止时间' : 'Set due date'}
              value={dueAtDraft}
              onChange={(nextDueStr) => {
                setDueAtDraft(nextDueStr)
                const dueEpoch = dateTimeLocalToEpoch(nextDueStr)
                void runAction(() => boardApi.updateTask(task.id, { dueAt: dueEpoch ?? null }), tr(locale, 'saveSuccess'))
              }}
            />

            <PopoverMenu
              compact
              ariaLabel={locale === 'zh' ? '执行模式' : 'Task Mode'}
              value={taskKind}
              disabled={Boolean(task.research || task.runScope)}
              options={[
                { value: 'agent', label: locale === 'zh' ? 'AI 任务' : 'AI Task' },
                { value: 'human', label: locale === 'zh' ? '本人事项' : 'Human' },
                { value: 'relay', label: locale === 'zh' ? '人机接力' : 'Relay' },
              ]}
              onChange={(nextKind) => {
                if (nextKind === taskKind) return
                void runAction(
                  () => boardApi.updateTask(task.id, { taskKind: nextKind as TaskKind }),
                  locale === 'zh' ? '已切换任务模式' : 'Updated task mode',
                )
              }}
            />

            {wsShortName && (
              <span className="pill">
                <FolderGit2 size={10} />
                <span>{wsShortName}</span>
              </span>
            )}

            {(activeStepReminder || task.timeSlot) && (
              <span
                className="pill mono"
                data-role="task-header-slot-chip"
                style={{
                  background: 'var(--human-bg)',
                  color: 'var(--human-ink, var(--agy-primary))',
                }}
              >
                <Clock size={10} />
                <span>{activeStepReminder ?? task.timeSlot}</span>
              </span>
            )}

            <span
              className="tabular-nums"
              style={{ fontSize: 'var(--t-micro)', color: 'var(--fg-subtle)', marginLeft: 'auto' }}
              title={formatCreatedStamp(task.createdAt, Date.now(), locale).full}
              data-testid="detail-created-at"
            >
              {locale === 'zh'
                ? `加入于 ${formatCreatedStamp(task.createdAt, Date.now(), locale).full}`
                : `Added ${formatCreatedStamp(task.createdAt, Date.now(), locale).full}`}
            </span>
          </div>

          <ResearchBrief task={task} locale={locale} onToast={onToast} onSelect={detailIsDirty ? undefined : onSelectTaskId} />
          {/* Bidirectional Lineage Strip (Predecessor <-> Follow-up Cards) */}
          {(task.discoveredFromTaskId || derivedTasks.length > 0) && (
            <div className="detail-lineage-strip" style={{ paddingLeft: 26 }} data-testid="detail-lineage-strip">
              {task.discoveredFromTaskId && (
                <button
                  type="button"
                  className="lineage-pill"
                  data-testid="lineage-parent-link"
                  disabled={!parentTask || !onSelectTaskId}
                  title={parentTask?.title ?? task.discoveredFromTaskId}
                  onClick={() => {
                    if (parentTask && onSelectTaskId) onSelectTaskId(parentTask.id)
                  }}
                >
                  <span>← {tr(locale, 'predecessorTask')}：</span>
                  <span className="lineage-pill-title">
                    {parentTask?.title ?? task.discoveredFromTaskId.slice(0, 8)}
                  </span>
                </button>
              )}
              {derivedTasks.map((child) => (
                <button
                  key={child.id}
                  type="button"
                  className="lineage-pill"
                  data-testid={`lineage-child-link-${child.id}`}
                  disabled={!onSelectTaskId}
                  title={child.title}
                  onClick={() => onSelectTaskId?.(child.id)}
                >
                  <span>{tr(locale, 'followupTask')}：</span>
                  <span className="lineage-pill-title">{child.title}</span>
                  <span>→</span>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Contextual Status Slot (Draft / Perm / Blocked / Running / Review / Reminder) */}
        {hasUnifiedStatusBanner && !inactive && (
          <div className="detail-status-slot" data-testid="detail-status-slot">
            {plannerNotice && (
              <div className="detail-status-banner is-warn" role="status" data-testid="planner-stop">
                <AlertTriangle size={13} /><span>{plannerNotice}</span>
              </div>
            )}
            {isDraft && (
              <div className="detail-status-banner is-warn detail-draft-bar" data-testid="draft-banner">
                <span className="row-wrap text-warn" style={{ fontSize: 12, fontWeight: 600, gap: 5 }}>
                  <Sparkles size={13} />
                  <span>{locale === 'zh' ? 'AI 草稿 · 待审' : 'AI Draft · Review'}</span>
                </span>
                <div className="row-wrap" style={{ gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn btn-xs btn-ok"
                    disabled={busy || detailIsDirty}
                    onClick={() =>
                      void runAction(
                        () => boardApi.transitionTask(task.id, 'todo', { subPhase: 'ready' }, task),
                        locale === 'zh' ? '已审校，移入 Ready' : 'Approved to Ready',
                        makeTransitionUndo('移入 Ready', 'Move to Ready'),
                      )
                    }
                  >
                    <Check size={11} />
                    <span>{tr(locale, 'approveDraft')}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={busy || detailIsDirty}
                    onClick={() =>
                      void runAction(
                        () => boardApi.transitionTask(task.id, 'todo', { subPhase: 'backlog' }, task),
                        locale === 'zh' ? '已移入备选池' : 'Moved to Backlog',
                        makeTransitionUndo('移入备选池', 'Move to backlog'),
                      )
                    }
                  >
                    {tr(locale, 'sendDraftBacklog')}
                  </button>
                </div>
              </div>
            )}

            {needsPerm && (
              <div className="detail-status-banner is-warn">
                <span className="row-wrap text-warn" style={{ fontSize: 12 }}>
                  <ShieldAlert size={14} />
                  <span>{tr(locale, 'permissionPendingBanner')}</span>
                </span>
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  disabled={busy || detailIsDirty}
                  onClick={() => void runAction(() => boardApi.confirmPermission(task), 'Permission confirmed')}
                >
                  <Check size={11} />
                  <span>{tr(locale, 'confirmPermission')}</span>
                </button>
              </div>
            )}

            {modelsChanged.map((label) => <div key={label} className="gate-receipt" data-result="attention">{label}</div>)}
            {mergeable && (
              <div className="step-chip-wrap">
                <button type="button" data-role="merge-accepted" className="btn btn-xs" disabled={busy || detailIsDirty}
                  onClick={() => {
                    const msg = locale === 'zh'
                      ? '合回已验收分支？分支中尚未提交的改动也会在本地提交。请先核对改动。'
                      : 'Merge accepted branches? This also commits pending changes on those branches locally. Review the changes first.'
                    if (window.confirm(msg)) void runAction(() => boardApi.mergeAcceptedWork(task.id, true, task.planReceipt),
                      locale === 'zh' ? '已合回本地主线' : 'Merged locally')
                  }}>{locale === 'zh' ? '合回已验收分支' : 'Merge accepted branches'}</button>
              </div>
            )}

            {showBlockedCallout && (
              <div className="callout-blocked">
                <div className="callout-blocked-title">
                  <AlertTriangle size={13} />
                  <span>{tr(locale, 'blockedReason')}</span>
                </div>
                <MarkdownText content={rawBlocked} />
              </div>
            )}

            {!needsPerm && !openExecution && task.phase !== 'active' && isReminderDue && (
              <div className="detail-status-banner is-warn">
                <span className="row-wrap text-warn" style={{ fontWeight: 600 }}>
                  <Bell size={13} />
                  <span className="tabular-nums">{tr(locale, 'reminderDueNow')}</span>
                </span>
                <div className="row-wrap">
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={busy}
                    onClick={() =>
                      void runAction(
                        () => boardApi.respondToReminder(task, 'snooze'),
                        tr(locale, 'reminderSnoozed'),
                      )
                    }
                  >
                    {tr(locale, 'snooze4h')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() => boardApi.respondToReminder(task, 'ack'), tr(locale, 'reminderAcknowledged'))
                    }
                  >
                    {tr(locale, 'ackDismiss')}
                  </button>
                </div>
              </div>
            )}

            {(openExecution || task.phase === 'active') && (
              <div className={`detail-status-banner ${questions ? 'is-warn' : 'is-active'}`}>
                <span className="row-wrap" style={{ color: questions ? 'var(--agy-warn-fg)' : 'var(--agy-active-fg)', fontWeight: 600 }}>
                  <StatusGlyph phase={questions ? 'needs_you' : 'active'} size={13} />
                  <span>{questions || tr(locale, 'agentRunningNow')}</span>
                </span>
                <div className="row-wrap">
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => {
                      setActiveTab('agent')
                      setShowReworkBox(true)
                    }}
                  >
                    {tr(locale, 'interveneAgent')}
                  </button>
                  {primaryConv && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => void jumpFromTask(primaryConv.conversationId).then((r) => onToast(r.message))}
                    >
                      <ExternalLink size={11} />
                      <span>{tr(locale, 'openSession')}</span>
                    </button>
                  )}
                  {running.length > 1 ? (
                    <PopoverMenu
                      compact
                      value=""
                      testId="settle-branch"
                      menuWidth={304}
                      placeholder={locale === 'zh' ? '选择结算步骤' : 'Settle a step'}
                      ariaLabel={tr(locale, 'settleTurn')}
                      disabled={busy}
                      options={running.map((ex) => ({
                        value: ex.id,
                        label: task.subgoals.find((s) => s.id === ex.subgoalId)?.title ?? ex.subgoalId ?? ex.id,
                        hint: ex.subgoalId,
                        disabled: !ex.conversationId,
                      }))}
                      onChange={settleTurn}
                    />
                  ) : running.length === 1 && (
                    <button
                      type="button"
                      className="btn btn-xs btn-ok"
                      data-testid="settle-turn"
                      disabled={busy || !running[0].conversationId}
                      onClick={() => settleTurn(running[0].id)}
                    >
                      {tr(locale, 'settleTurn')}
                    </button>
                  )}
                </div>
              </div>
            )}

            {!needsPerm && !openExecution && task.phase === 'needs_you' && task.subPhase === 'review' && (
              <div className={`detail-status-banner ${!canApproveReview || inspectReview ? 'is-warn' : 'is-ok'}`}>
                {inspectReview ? (
                  <span className="row-wrap text-warn">
                    <ShieldAlert size={14} />
                    <span>{review?.stale
                      ? (locale === 'zh' ? '复核已过期，请重新核对' : 'Review out of date')
                      : (locale === 'zh' ? '复核尚未通过，请查看意见' : 'Review pending or flagged')}</span>
                  </span>
                ) : needsRangeRelease(task) ? (
                  <span className="text-warn">
                    {locale === 'zh' ? '检查并解除选步范围后再验收本轮' : 'Review and release the selection before accepting this round.'}
                  </span>
                ) : !canApproveReview ? (
                  <span className="row-wrap text-warn">
                    <ShieldAlert size={14} />
                    <span>{locale === 'zh' ? '还有步骤需要确认' : 'Check remaining steps'}</span>
                  </span>
                ) : (
                  <span className="row-wrap" style={{ color: 'var(--agy-ok-fg)', fontWeight: 600 }}>
                    <CheckCircle2 size={13} />
                    <span>{tr(locale, 'reviewSubmitted')}</span>
                  </span>
                )}
                <div className="row-wrap">
                  {task.worktreePath && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      disabled={busy}
                      data-testid="review-worktree-diff-btn"
                      onClick={() => void handleLoadDiff()}
                    >
                      <GitBranch size={11} />
                      <span>{tr(locale, 'worktreeDiff')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={busy || detailIsDirty}
                    title={detailIsDirty ? editHint : undefined}
                    data-testid="adversarial-review-btn"
                    onClick={() =>
                      void runAction(async () => {
                        const res = await boardApi.dispatchAdversarialReview(task.id, { planReceipt: task.planReceipt })
                        if (autoOpenSession && res.conversationId) {
                          void jumpFromTask(res.conversationId).catch(() => {})
                        }
                      }, tr(locale, 'adversarialReviewDispatched'))
                    }
                  >
                    <ShieldAlert size={11} />
                    <span>{tr(locale, 'adversarialReview')}</span>
                  </button>
                  {latestReviewerConv && (
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      data-testid="open-reviewer-session-btn"
                      onClick={() => void jumpFromTask(latestReviewerConv.conversationId).then((r) => onToast(r.message))}
                    >
                      <ExternalLink size={11} />
                      <span>{tr(locale, 'openReviewerSession')}</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {worktreeDiff && (
              <div className="detail-status-banner" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                  <span className="row-wrap" style={{ fontWeight: 600, fontSize: 11.5 }}>
                    <GitBranch size={12} />
                    <span>{worktreeDiff.branch ? `Worktree (${worktreeDiff.branch})` : 'Worktree Diff'}</span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={() => setWorktreeDiff(null)}
                    aria-label={tr(locale, 'close')}
                  >
                    <X size={11} />
                  </button>
                </div>
                {renderWorktreeDiffBox(worktreeDiff, 'quick-worktree-diff-box')}
              </div>
            )}
          </div>
        )}

        {activeTab === 'human' || taskKind === 'human' ? (
          <>
            {/* Review Receipt Dossier */}
            {reviewReceipt && (
              <div className="detail-receipt-card" data-testid="detail-review-receipt">
                <div className="section-title">
                  <span className="row-wrap" style={{ gap: 6 }}>
                    <Bot size={13} className="receipt-bot-icon" />
                    <span>
                      {reviewReceipt.source === 'error'
                        ? tr(locale, 'errorReceiptTitle')
                        : reviewReceipt.source === 'ai'
                          ? tr(locale, 'reviewReceiptTitle')
                          : tr(locale, 'objectiveReceiptTitle')}
                    </span>
                  </span>
                  <div className="row-wrap" style={{ gap: 5 }}>
                    {reviewReceipt.subgoalTotal > 0 && (
                      <span className="badge tabular-nums">
                        {reviewReceipt.subgoalDone}/{reviewReceipt.subgoalTotal} {tr(locale, 'subgoalsLabel')}
                      </span>
                    )}
                    <button
                      type="button"
                      className="badge tabular-nums"
                      style={{ cursor: 'pointer' }}
                      data-testid="detail-receipt-files-badge"
                      onClick={() => {
                        if (taskKind !== 'human') setActiveTab('agent')
                      }}
                    >
                      <FileText size={10} />
                      <span>
                        {reviewReceipt.fileRefCount} {tr(locale, 'fileChangesCount')}
                      </span>
                    </button>
                  </div>
                </div>

                {(() => {
                  const receiptText =
                    reviewReceipt.source === 'objective'
                      ? showBlockedCallout
                        ? rawBlocked
                        : formatObjectiveReceipt(reviewReceipt, locale)
                      : reviewReceipt.fullSummary
                  const isLongReceipt = receiptText.length > 110
                  return (
                    <>
                      <div
                        className={`detail-receipt-body${!showFullReceipt && isLongReceipt ? ' is-compact' : ''}${
                          reviewReceipt.source === 'error' ? ' text-danger' : ''
                        }`}
                      >
                        {receiptText}
                      </div>
                      {isLongReceipt && (
                        <div className="detail-memo-footer">
                          <button
                            type="button"
                            className="btn btn-xs btn-ghost"
                            onClick={() => setShowFullReceipt((v) => !v)}
                          >
                            {showFullReceipt ? `${tr(locale, 'collapseReceipt')} ▴` : `${tr(locale, 'expandReceipt')} ▾`}
                          </button>
                        </div>
                      )}
                      {latestReviewerConv?.summary?.trim() && (
                        <div className="detail-reviewer-note" data-testid="detail-reviewer-summary">
                          <span className="badge">{tr(locale, 'roleReviewer')}</span>{' '}
                          <span>{latestReviewerConv.summary.trim()}</span>
                        </div>
                      )}
                    </>
                  )
                })()}
              </div>
            )}

            {/* Frameless Click-to-Edit Task Brief (auto 1-line collapsed during active / review) */}
            <section data-testid="detail-memo-card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                <span className="popover-label">{tr(locale, 'taskBrief')}</span>
                {!descEditing && !briefDirty && memoSourceText.trim() && (
                  isCompactBriefPhase ? (
                    briefExpanded ? (
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost"
                        data-testid="toggle-brief-collapse-btn"
                        onClick={() => setBriefExpanded(false)}
                      >
                        {`${tr(locale, 'collapseFullNotes')} ▴`}
                      </button>
                    ) : null
                  ) : memoInfo.hasMore ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      onClick={() => setShowFullNotes((v) => !v)}
                    >
                      {showFullNotes ? `${tr(locale, 'collapseFullNotes')} ▴` : `${tr(locale, 'expandFullNotes')} ▾`}
                    </button>
                  ) : null
                )}
              </div>

              {descEditing || briefDirty ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <textarea
                    className="editable-textarea"
                    aria-label={tr(locale, 'taskBrief')}
                    rows={3}
                    autoFocus={descEditing}
                    value={descDraft}
                    onChange={(e) => setDescDraft(e.target.value)}
                    placeholder={tr(locale, 'briefPlaceholder')}
                    onBlur={() => {
                      if (!briefDirty) setDescEditing(false)
                    }}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                        e.preventDefault()
                        void commitInlineField('description', descDraft)
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        setDescDraft(task.description)
                        setDescEditing(false)
                      }
                    }}
                  />
                  <DraftConflict field="description" conflict={descConflict} busy={busy} locale={locale} />
                  {briefDirty && (
                    <div className="detail-dirty-actions">
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost"
                        data-testid="cancel-brief-btn"
                        disabled={busy}
                        onClick={() => {
                          setDescDraft(task.description)
                          setDescEditing(false)
                        }}
                      >
                        {tr(locale, 'cancel')} Esc
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        data-testid="save-brief-btn"
                        disabled={busy || !!descConflict}
                        onClick={() => void commitInlineField('description', descDraft)}
                      >
                        {tr(locale, 'save')}
                      </button>
                    </div>
                  )}
                </div>
              ) : memoSourceText.trim() ? (
                isCompactBriefPhase && !briefExpanded ? (
                  <button
                    type="button"
                    className="brief-single-line"
                    data-testid="brief-collapsed-summary"
                    title={memoSourceText}
                    onClick={() => setBriefExpanded(true)}
                  >
                    <span ref={briefLineRef} className="brief-single-line-text">
                      {memoInfo.memo.replace(/\s+/g, ' ')}
                    </span>
                    {isBriefTruncated && (
                      <ChevronDown size={12} style={{ flexShrink: 0, color: 'var(--fg-subtle)' }} />
                    )}
                  </button>
                ) : (
                  <div
                    role="button"
                    tabIndex={0}
                    className="editable-prose"
                    title={locale === 'zh' ? '点击编辑任务简述' : 'Click to edit brief'}
                    onClick={() => setDescEditing(true)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setDescEditing(true)
                      }
                    }}
                  >
                    {memoInfo.hasMore && !showFullNotes && !isCompactBriefPhase ? (
                      <div style={{ fontSize: 'var(--t-body)', lineHeight: 1.55, color: 'var(--fg)' }}>{memoInfo.memo}</div>
                    ) : (
                      <MarkdownText content={memoSourceText} />
                    )}
                  </div>
                )
              ) : (
                <button
                  type="button"
                  className="note-callout-empty"
                  onClick={() => setDescEditing(true)}
                >
                  {locale === 'zh' ? '+ 添加任务简述…' : '+ Add task brief…'}
                </button>
              )}

              {task.originSummary?.trim() && (
                <div className="detail-origin-note" data-testid="detail-origin-note">
                  <span style={{ fontWeight: 600 }}>{tr(locale, 'originSummary')}:</span> {task.originSummary.trim()}
                </div>
              )}
            </section>

            {/* Frameless Human-Exclusive Notes */}
            <section data-testid="human-notes-card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {openExecution && (
                <div className="detail-nonblocking-hint" data-testid="human-notes-running-hint">
                  {tr(locale, 'editingWhileRunningHint')}
                </div>
              )}

              {notesEditing || notesDirty ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span className="popover-label">{tr(locale, 'humanNotesTitle')}</span>
                  <textarea
                    className="editable-textarea"
                    data-testid="human-notes-input"
                    aria-label={tr(locale, 'humanNotesTitle')}
                    rows={2}
                    autoFocus={notesEditing}
                    value={userNotesDraft}
                    onChange={(e) => setUserNotesDraft(e.target.value)}
                    placeholder={tr(locale, 'humanNotesPlaceholder')}
                    onBlur={() => {
                      if (!notesDirty) setNotesEditing(false)
                    }}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                        e.preventDefault()
                        void commitInlineField('userNotes', userNotesDraft)
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        setUserNotesDraft(task.userNotes ?? '')
                        setNotesEditing(false)
                      }
                    }}
                  />
                  <DraftConflict field="userNotes" conflict={userNotesConflict} busy={busy} locale={locale} />
                  {notesDirty && (
                    <div className="detail-dirty-actions">
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost"
                        data-testid="cancel-notes-btn"
                        disabled={busy}
                        onClick={() => {
                          setUserNotesDraft(task.userNotes ?? '')
                          setNotesEditing(false)
                        }}
                      >
                        {tr(locale, 'cancel')} Esc
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        data-testid="save-notes-btn"
                        disabled={busy || !!userNotesConflict}
                        onClick={() => void commitInlineField('userNotes', userNotesDraft)}
                      >
                        {tr(locale, 'save')}
                      </button>
                    </div>
                  )}
                </div>
              ) : userNotesDraft.trim() ? (
                <div
                  role="button"
                  tabIndex={0}
                  className="note-callout"
                  title={locale === 'zh' ? '点击编辑我的备注' : 'Click to edit human note'}
                  onClick={() => setNotesEditing(true)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setNotesEditing(true)
                    }
                  }}
                >
                  <div className="popover-label" style={{ color: 'var(--active-ink, var(--agy-active-fg))' }}>
                    {tr(locale, 'humanNotesTitle')}
                  </div>
                  <div style={{ fontSize: 'var(--t-body)', whiteSpace: 'pre-line', color: 'var(--fg)' }}>
                    {userNotesDraft}
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  data-role="notes-empty-trigger"
                  className="note-callout-empty"
                  onClick={() => setNotesEditing(true)}
                >
                  {locale === 'zh' ? '+ 添加我的备注…' : '+ Add note…'}
                </button>
              )}
            </section>

            {/* Human Task Supplementary Details / Follow-up Steps (surfaces non-empty prompt when Tab 2 is hidden) */}
            {taskKind === 'human' && (Boolean(task.prompt.trim()) || contractEditing || contractDirty) && (
              <section className="detail-capsule" data-testid="human-prompt-fold">
                <button
                  type="button"
                  className="human-prompt-fold-toggle"
                  aria-expanded={humanPromptOpen}
                  data-testid="human-prompt-toggle"
                  onClick={() => setHumanPromptOpen((v) => !v)}
                >
                  <span className="row-wrap" style={{ gap: 6, minWidth: 0 }}>
                    <FileText size={12} aria-hidden="true" />
                    <span style={{ fontWeight: 600 }}>
                      {locale === 'zh' ? '补充细则 / 后续步骤' : 'Supplementary Details / Steps'}
                    </span>
                    {contractDirty && (
                      <span className="badge badge-warn" data-testid="human-prompt-dirty-badge">
                        {locale === 'zh' ? '未保存' : 'Unsaved'}
                      </span>
                    )}
                  </span>
                  <span className="row-wrap" style={{ gap: 6, flexShrink: 0 }}>
                    {!humanPromptOpen && promptDraft.trim() && (
                      <span className="human-prompt-fold-preview">{firstLinePreview(promptDraft)}</span>
                    )}
                    <ChevronDown
                      size={13}
                      style={{
                        color: 'var(--fg-subtle)',
                        transform: humanPromptOpen ? 'rotate(180deg)' : 'none',
                        transition: 'transform 140ms ease',
                      }}
                    />
                  </span>
                </button>
                {humanPromptOpen && (
                  <div className="detail-capsule-body" data-testid="human-prompt-body">
                    {contractEditing && (
                      <div className="row-wrap" style={{ justifyContent: 'flex-end', gap: 4 }}>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={() => setContractExpanded((v) => !v)}
                        >
                          {contractExpanded ? tr(locale, 'collapseEditor') : tr(locale, 'expandEditor')}
                        </button>
                      </div>
                    )}
                    {renderPromptEditor({
                      inputTestId: 'human-prompt-input',
                      saveTestId: 'save-human-prompt-btn',
                      cancelTestId: 'cancel-human-prompt-btn',
                      ariaLabel: locale === 'zh' ? '补充细则 / 后续步骤' : 'Supplementary Details / Steps',
                      placeholder:
                        locale === 'zh'
                          ? '补充细则或后续复算步骤 (Markdown)…'
                          : 'Supplementary details or follow-up steps (Markdown)…',
                      emptyLabel: locale === 'zh' ? '+ 添加补充细则…' : '+ Add supplementary details…',
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Human Task Schedule + AI Prep Card (role: 'prep') */}
            {taskKind === 'human' && (
              <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {!inactive && !hideHumanReminderDedup && (
                  <div data-role="human-task-reminder-card" className="fold-subpanel">
                    <TaskScheduleBar
                      task={task}
                      locale={locale}
                      defaultTimeZone={defaultTimeZone}
                      sessionDefaultPermission={sessionDefaultPermission}
                      busy={busy}
                      onRunAction={runAction}
                    />
                  </div>
                )}

                <div className="fold-subpanel" data-testid="human-prep-card">
                  <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                    <span className="row-wrap" style={{ fontWeight: 600, fontSize: 'var(--t-label)' }}>
                      <MessageSquare size={12} />
                      <span>{locale === 'zh' ? '开工前 AI 准备 / 方案讨论' : 'Pre-work AI Prep (Optional)'}</span>
                    </span>
                    <button
                      type="button"
                      className="choice-chip"
                      disabled={busy || Boolean(preparationHint)}
                      title={preparationHint}
                      onClick={() => setShowPrepComposer((v) => !v)}
                    >
                      {locale === 'zh' ? '+ 让 AI 准备方案' : '+ AI Prep'}
                    </button>
                  </div>

                  {preparationHint && <span className="card-meta-line">{preparationHint}</span>}
                  {showPrepComposer && !preparationHint && (
                    <div className="row-wrap" style={{ gap: 6 }}>
                      <input
                        className="input-field"
                        style={{ flex: 1, fontSize: 'var(--t-label)' }}
                        value={prepPromptInput}
                        onChange={(e) => setPrepPromptInput(e.target.value)}
                        placeholder={
                          locale === 'zh'
                            ? '输入想让 AI 整理的方案或核对清单（不抢占本人执行权）…'
                            : 'Ask AI for prep notes or protocol check…'
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        disabled={busy || detailIsDirty || !prepPromptInput.trim()}
                        title={detailIsDirty ? editHint : undefined}
                        onClick={() =>
                          void runAction(async () => {
                            const res = await boardApi.dispatchPrepConversation(task.id, {
                              planReceipt: task.planReceipt, prompt: prepPromptInput.trim(),
                            })
                            setPrepPromptInput('')
                            setShowPrepComposer(false)
                            onToast(
                              locale === 'zh'
                                ? `已创建 AI 准备会话 ${res.conversationId.slice(0, 8)}`
                                : `Prep session started (${res.conversationId.slice(0, 8)})`,
                            )
                          })
                        }
                      >
                        <Send size={11} />
                        <span>{locale === 'zh' ? '开始准备' : 'Start Prep'}</span>
                      </button>
                    </div>
                  )}

                  {prepConvs.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {prepConvs.map((c) => (
                        <div key={c.conversationId} className="comment-card" style={{ padding: 8 }}>
                          <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                            <strong style={{ fontSize: 'var(--t-label)' }}>
                              {c.title || c.conversationId.slice(0, 8)}
                            </strong>
                            <button
                              type="button"
                              className="btn btn-xs btn-ghost"
                              onClick={() => void jumpFromTask(c.conversationId).then((r) => onToast(r.message))}
                            >
                              <ExternalLink size={11} />
                              <span>{locale === 'zh' ? '查看会话' : 'Open'}</span>
                            </button>
                          </div>
                          {c.summary && (
                            <div style={{ fontSize: 'var(--t-micro)', color: 'var(--fg-muted)', marginTop: 3 }}>
                              {c.summary}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Active Schedule / Reminder Bar promoted in Tab 1 */}
            {taskKind !== 'human' && (task.schedule || task.reminderAt !== undefined) && (
              <TaskScheduleBar
                task={task}
                locale={locale}
                defaultTimeZone={defaultTimeZone}
                sessionDefaultPermission={sessionDefaultPermission}
                busy={busy}
                onRunAction={runAction}
              />
            )}

            {/* Complete Subgoals / Relay Batons Section + Anti-Misfire Dual Hotspots */}
            <section data-role="subgoals-section" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                <div className="row-wrap" style={{ gap: 8 }}>
                  <span style={{ fontSize: 'var(--t-label)', fontWeight: 600 }}>
                    {taskKind === 'relay'
                      ? locale === 'zh'
                        ? '人机接力'
                        : 'Human + AI'
                      : taskKind === 'human'
                        ? locale === 'zh'
                          ? '人工执行的步骤'
                          : 'Human steps'
                        : tr(locale, 'subgoals')}
                  </span>
                  {task.subgoalRollup.total > 0 && (
                    <span className="mono tabular-nums" style={{ fontSize: 'var(--t-micro)', color: 'var(--fg-muted)' }}>
                      {task.subgoalRollup.done}/{task.subgoalRollup.total}
                    </span>
                  )}
                  {turnHint && <span className="sg-turn-hint">{turnHint}</span>}
                </div>

                <div className="row-wrap">
                  {!staleInputs && task.phase !== 'closed' && task.subgoalRollup.readyForReview && (
                    <span className="badge badge-ok">{tr(locale, 'readyForReview')}</span>
                  )}
                  <button
                    type="button"
                    data-role="subgoal-bulk-btn"
                    disabled={inactive || Boolean(task.runScope)}
                    className={`btn btn-xs btn-ghost${showBulkPlan ? ' is-active' : ''}`}
                    onClick={() => setShowBulkPlan((v) => !v)}
                  >
                    <ListPlus size={12} />
                    <span>{locale === 'zh' ? '+ 快捷拆解' : '+ Bulk Split'}</span>
                  </button>
                </div>
              </div>

              <RunScopeControl
                key={task.id}
                task={task}
                locale={locale}
                busy={inactive || busy || needsPerm || detailIsDirty}
                onStart={(selection) => void runAction(() => boardApi.startRunScope(task.id, selection),
                  locale === 'zh' ? '已设置本次执行范围' : 'Selection started')}
                onRelease={(scopeId) => void runAction(() => boardApi.releaseRunScope(task.id, scopeId),
                  locale === 'zh' ? '已解除范围，未启动后续步骤' : 'Selection released. No new steps started.')}
              />

              {task.subgoalRollup.total > 0 && (
                <div className="detail-progress-track">
                  <div
                    className="detail-progress-fill"
                    style={{
                      background: staleInputs ? 'var(--agy-amber)' : undefined,
                      width: `${Math.round((task.subgoalRollup.done / task.subgoalRollup.total) * 100)}%`,
                    }}
                  />
                </div>
              )}

              {showBulkPlan && (
                <div className="fold-subpanel" data-role="subgoal-bulk-panel">
                  <div className="step-hint-subtle">
                    {locale === 'zh'
                      ? '每行一步。行首 [人工] 表示人工执行，[AI] 表示 AI 执行，[可选] 表示可以跳过。'
                      : 'One step per line. Use [human] for you, [AI] for the agent and [optional] for optional steps.'}
                  </div>
                  <textarea
                    data-role="subgoal-bulk-input"
                    className="textarea-field"
                    rows={3}
                    value={bulkPlanText}
                    onChange={(e) => setBulkPlanText(e.target.value)}
                    placeholder={
                      locale === 'zh'
                        ? '[AI] 提取实验组原始收敛误差\n[人工] 目视核对异常样本点\n[可选] 导出补充材料对比表'
                        : '[agent] Generate baseline table\n[human] Review chart labels\n[optional] Export SVG'
                    }
                  />
                  <div className="row-wrap" style={{ justifyContent: 'flex-end' }}>
                    <button type="button" className="btn btn-xs btn-ghost" onClick={() => setShowBulkPlan(false)}>
                      {tr(locale, 'cancel')}
                    </button>
                    <button
                      type="button"
                      data-role="subgoal-bulk-submit"
                      className="btn btn-xs btn-primary"
                      disabled={busy || !bulkPlanText.trim()}
                      onClick={() =>
                        void runAction(async () => {
                          await boardApi.planBreakdown({ taskId: task.id, linesText: bulkPlanText })
                          setBulkPlanText('')
                          setShowBulkPlan(false)
                        }, locale === 'zh' ? '已批量拆解步骤' : 'Bulk steps added')
                      }
                    >
                      {locale === 'zh' ? '批量拆解添加' : 'Add Steps'}
                    </button>
                  </div>
                </div>
              )}

              {task.subgoals.length > 0 && (
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  onDragEnd={(e) => void handleSubgoalDragEnd(e)}
                >
                  <SortableContext items={task.subgoals.map((s) => s.id)} strategy={verticalListSortingStrategy}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      {task.subgoals.map((sg, idx) => (
                        <SortableSubgoalItem
                          key={sg.id}
                          taskId={task.id}
                          taskKind={taskKind}
                          subgoal={sg}
                          steps={task.subgoals}
                          maxAttempts={task.maxSubgoalAttempts}
                          onVerdict={(pass, summary) => runAction(() => boardApi.confirmStepReview(task.id, sg.id, pass, summary, task.planReceipt),
                            locale === 'zh' ? '已记录人工复核' : 'Review recorded')}
                          index={idx}
                          total={task.subgoals.length}
                          refs={task.refs}
                          linkedConv={latestSubgoalConversation(task, sg)}
                          locale={locale}
                          busy={busy || inactive || Boolean(task.runScope && (task.runScope.finishedAt !== undefined || !task.runScope.subgoalIds.includes(sg.id)))}
                          selectionLocked={Boolean(task.runScope)}
                          paused={task.phase === 'on_hold'}
                          preparationHint={detailIsDirty ? editHint : preparationHint}
                          assignedWorker={task.executions.some((e) => e.subgoalId === sg.id && e.endedAt === undefined)}
                          expanded={expandedStepId === sg.id}
                          onDirtyChange={setStepDirty}
                          pendingEdit={detailIsDirty}
                          disabledDispatch={inactive || detailIsDirty || needsPerm || openExecution || isDraft || task.phase === 'closed' ||
                            task.subPhase === 'idea' || task.subPhase === 'backlog' || !availableSteps(task).some((s) => s.id === sg.id)}
                          onToggleDone={(item, next) =>
                            void runAction(
                              () => boardApi.updateSubgoal(task.id, item.id, { status: next }, task.planReceipt),
                              next === 'done'
                                ? item.gateMode === 'review'
                                  ? (locale === 'zh' ? '已提交独立复核' : 'Submitted for review')
                                  : (locale === 'zh' ? `已完成：${item.title}` : `Done: ${item.title}`)
                                : locale === 'zh'
                                  ? `已重开：${item.title}`
                                  : `Reopened: ${item.title}`,
                              result => ({
                                labelZh: '步骤状态',
                                labelEn: 'Step status',
                                ...undoPlanChange(task, (result as { task?: TaskRecord })?.task ?? task,
                                  displayed => boardApi.updateSubgoal(task.id, item.id, { status: item.status }, displayed.planReceipt)),
                              }),
                            )
                          }
                          onToggleExpand={(id) => setExpandedStepId((cur) => (cur === id ? null : id))}
                          onUpdateSubgoal={(sgId, patch, toastMsg) =>
                            runAction(() => boardApi.updateSubgoal(task.id, sgId, patch, patch.status ? task.planReceipt : undefined), toastMsg)
                          }
                          onMove={handleMoveSubgoal}
                          onDelete={(id) =>
                            runAction(async () => {
                              await boardApi.deleteSubgoal(task.id, id)
                              if (expandedStepId === id) setExpandedStepId(null)
                            })
                          }
                          onDispatchSubgoal={(item) =>
                            runAction(async () => {
                              const res = await handleDispatchFromDetail({ subgoalId: item.id, mode: 'new' })
                              onToast(`Dispatched step -> ${res.conversationId.slice(0, 8)}`)
                            })
                          }
                          onPrepStep={(item, prompt) =>
                            runAction(async () => {
                              const res = await boardApi.dispatchPrepConversation(task.id, {
                                planReceipt: task.planReceipt, subgoalId: item.id, prompt,
                              })
                              onToast(
                                locale === 'zh'
                                  ? `已创建本步 AI 准备会话 ${res.conversationId.slice(0, 8)}`
                                  : `Prep session started (${res.conversationId.slice(0, 8)})`,
                              )
                            })
                          }
                          onPreviewRef={(refId) =>
                            void boardApi.previewRef(task.id, refId).then((res) => setPreview(res))
                          }
                          onJump={(convId) => void jumpFromTask(convId).then((r) => onToast(r.message))}
                        />
                      ))}
                    </div>
                  </SortableContext>
                </DndContext>
              )}

              {/* ALWAYS-VISIBLE BOTTOM INLINE ADD COMPOSER */}
              {!inactive && !task.runScope && (
                <div className="subgoal-add-bar" data-role="subgoal-add-bar">
                  <Plus size={13} style={{ color: 'var(--fg-subtle)', flexShrink: 0 }} />
                  <button
                    type="button"
                    data-role="new-subgoal-assignee"
                    className={`choice-chip${newSgAssignee === 'human' ? ' is-on' : ''}`}
                    title={locale === 'zh' ? '切换新步骤的执行方（你或 AI）' : 'Toggle assignee'}
                    onClick={() => setNewSgAssignee((cur) => (cur === 'human' ? 'agent' : 'human'))}
                  >
                    {newSgAssignee === 'human' ? (
                      <>
                        <User size={10} />
                        <span>{ownerLabel('human', locale === 'zh')}</span>
                      </>
                    ) : (
                      <>
                        <Bot size={10} />
                        <span>{ownerLabel('agent', locale === 'zh')}</span>
                      </>
                    )}
                  </button>
                  <input
                    data-role="new-subgoal-input"
                    className="subgoal-add-input"
                    value={subgoalInput}
                    onChange={(e) => setSubgoalInput(e.target.value)}
                    placeholder={locale === 'zh' ? '添加步骤，回车确认…' : tr(locale, 'addSubgoal')}
                    aria-label={tr(locale, 'addSubgoal')}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && subgoalInput.trim()) {
                        e.preventDefault()
                        void runAction(async () => {
                          await boardApi.addSubgoal(task.id, {
                            title: subgoalInput.trim(),
                            required: subgoalRequired,
                            assignee: newSgAssignee,
                          })
                          setSubgoalInput('')
                        })
                      }
                    }}
                  />
                  <button
                    type="button"
                    data-role="new-subgoal-req"
                    className={`choice-chip${subgoalRequired ? ' is-on' : ''}`}
                    onClick={() => setSubgoalRequired((v) => !v)}
                  >
                    {subgoalRequired ? tr(locale, 'required') : tr(locale, 'optional')}
                  </button>
                  <button
                    type="button"
                    data-role="new-subgoal-submit"
                    className="btn btn-xs"
                    style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                    disabled={!subgoalInput.trim() || busy}
                    onClick={() =>
                      void runAction(async () => {
                        await boardApi.addSubgoal(task.id, {
                          title: subgoalInput.trim(),
                          required: subgoalRequired,
                          assignee: newSgAssignee,
                        })
                        setSubgoalInput('')
                      })
                    }
                  >
                    {locale === 'zh' ? '添加' : 'Add'}
                  </button>
                </div>
              )}
            </section>
          </>
        ) : (
          /* ==================== TAB 2: AGENT CONTROL PLANE ==================== */
          <>
            {/* Rework Box if active */}
            {primaryConv && showReworkBox && (
              <div className="detail-inline-rework">
                <input
                  className="input-field"
                  style={{ flex: 1, fontSize: 12 }}
                  value={reworkText}
                  onChange={(e) => setReworkText(e.target.value)}
                  placeholder={tr(locale, 'reworkPlaceholder')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && reworkText.trim() && !needsPerm && !busy) {
                      e.preventDefault()
                      void runAction(async () => {
                        await handleDispatchFromDetail({
                          mode: 'rework',
                          conversationId: primaryConv.conversationId,
                          reworkInstructions: reworkText.trim(),
                        })
                        setReworkText('')
                        setShowReworkBox(false)
                      }, 'Sent rework instructions')
                    }
                  }}
                  autoFocus
                />
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  disabled={busy || needsPerm || !reworkText.trim()}
                  onClick={() =>
                    void runAction(async () => {
                      await handleDispatchFromDetail({
                        mode: 'rework',
                        conversationId: primaryConv.conversationId,
                        reworkInstructions: reworkText.trim(),
                      })
                      setReworkText('')
                      setShowReworkBox(false)
                    }, 'Sent rework instructions')
                  }
                >
                  <Send size={11} />
                  <span>{tr(locale, 'sendRework')}</span>
                </button>
              </div>
            )}

            {/* Handoff Capsule */}
            <details className="detail-capsule" data-testid="handoff-capsule">
              <summary>
                <span className="row-wrap" style={{ gap: 6 }}>
                  <Sparkles size={12} />
                  <span style={{ fontWeight: 600 }}>{tr(locale, 'handoffCapsule')}</span>
                  <span className="badge">
                    {task.conversations.filter((c) => c.includeInHandoff && c.summary?.trim()).length}
                  </span>
                </span>
              </summary>
              <div className="detail-capsule-body">
                {task.userNotes?.trim() && (
                  <div>
                    <strong>{tr(locale, 'capsuleHumanNotes')}:</strong> {task.userNotes.trim()}
                  </div>
                )}
                <div>
                  <strong>{tr(locale, 'capsuleGoal')}:</strong> {task.title}
                </div>
                <div>
                  <strong>{tr(locale, 'capsuleNext')}:</strong>{' '}
                  {task.nextAction?.trim() || task.prompt.trim().slice(0, 200) || '—'}
                </div>
              </div>
            </details>

            {/* Agent Execution Contract (Markdown Preview + Click-to-Edit Auto-Save) */}
            <div className="detail-contract-card" data-testid="agent-contract-card">
              <div className="section-title">
                <span className="row-wrap" style={{ gap: 6 }}>
                  <FileText size={13} style={{ color: 'var(--agy-primary-text)' }} />
                  <span>{tr(locale, 'agentContractTitle')}</span>
                  <span className="badge tabular-nums">rev #{task.planRevision}</span>
                  {userNotesDraft.trim() && (
                    <span className="detail-ownership-pill">{tr(locale, 'humanNotesActiveBadge')}</span>
                  )}
                </span>
                <div className="row-wrap">
                  {contractEditing && (
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      onClick={() => setContractExpanded((v) => !v)}
                    >
                      {contractExpanded ? tr(locale, 'collapseEditor') : tr(locale, 'expandEditor')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={() =>
                      void runAction(
                        () =>
                          boardApi.updateTask(task.id, {
                            writeGate: task.writeGate === 'locked' ? 'unlocked' : 'locked',
                          }),
                        task.writeGate === 'locked' ? 'Write Gate unlocked' : 'Write Gate locked',
                      )
                    }
                  >
                    {task.writeGate === 'locked' ? <Lock size={11} /> : <Unlock size={11} />}
                    <span>{task.writeGate === 'locked' ? tr(locale, 'writeGateLocked') : tr(locale, 'writeGateUnlocked')}</span>
                  </button>
                </div>
              </div>

              {openExecution && (
                <div className="detail-nonblocking-hint" data-testid="contract-running-hint">
                  {tr(locale, 'editingWhileRunningHint')}
                </div>
              )}

              {renderPromptEditor({
                inputTestId: 'agent-contract-input',
                saveTestId: 'save-contract-btn',
                cancelTestId: 'cancel-contract-btn',
                ariaLabel: tr(locale, 'agentContractTitle'),
                placeholder: tr(locale, 'agentContractPlaceholder'),
                emptyLabel: locale === 'zh' ? '+ 添加执行指令…' : '+ Add contract…',
              })}
            </div>

            {!inactive && !(task.schedule || task.reminderAt !== undefined) && (
              <TaskScheduleBar
                task={task}
                locale={locale}
                defaultTimeZone={defaultTimeZone}
                sessionDefaultPermission={sessionDefaultPermission}
                busy={busy}
                onRunAction={runAction}
              />
            )}

            {/* Workspace Binding */}
            <div className="form-label">
              <span>{tr(locale, 'workspace')}</span>
              <PopoverMenu
                compact
                ariaLabel={tr(locale, 'workspace')}
                value={selectedFolderChoiceKey}
                options={[
                  { value: '', label: `-- ${tr(locale, 'unboundBadge')} --` },
                  ...(selectedFolderChoiceKey === '__custom_path__' && task.workspacePath
                    ? [
                        {
                          value: '__custom_path__',
                          label: `${task.workspaceLabel ? `${task.workspaceLabel} — ` : ''}${task.workspacePath}`,
                        },
                      ]
                    : []),
                  ...folderChoices.map((c) => ({
                    value: c.key,
                    label: `${c.pinned ? '★ ' : ''}${c.label}`,
                    hint: c.folderPath,
                  })),
                ]}
                onChange={(val) => {
                  if (!val) {
                    void runAction(
                      () => boardApi.updateTask(task.id, { workspaceId: null, workspacePath: null }),
                      'Workspace unbound',
                    )
                    return
                  }
                  const decoded = decodeWorkspaceFolderValue(val)
                  if (decoded) {
                    void runAction(
                      () =>
                        boardApi.updateTask(task.id, {
                          workspaceId: decoded.workspaceId,
                          workspacePath: decoded.folderPath,
                        }),
                      'Workspace updated',
                    )
                  }
                }}
              />
            </div>

            {/* Linked Conversations & TaskSpace Deliverables */}
            <div className="detail-aux-zone">
              <div className="detail-aux-section">
                <div className="section-title">
                  <span>{tr(locale, 'conversations')}</span>
                  <div className="row-wrap">
                    {task.workspacePath && (
                      <label className="row-wrap" style={{ fontSize: 11, fontWeight: 400 }}>
                        <input
                          type="checkbox"
                          checked={showAllConvs}
                          onChange={(e) => setShowAllConvs(e.target.checked)}
                        />
                        <span>{tr(locale, 'allWorkspaces')}</span>
                      </label>
                    )}
                    <span className="badge">{task.conversations.length}</span>
                    {!openExecution && (
                      <button
                        type="button"
                        className="btn btn-xs"
                        disabled={busy || needsPerm}
                        onClick={() =>
                          void runAction(async () => {
                            const res = await handleDispatchFromDetail({ mode: 'new' })
                            onToast(`Started conversation ${res.conversationId.slice(0, 8)}`)
                          })
                        }
                      >
                        <Play size={10} />
                        <span>{primaryConv ? tr(locale, 'relayNew') : tr(locale, 'startSession')}</span>
                      </button>
                    )}
                  </div>
                </div>

                {task.conversations.map((c) => {
                  const requiredForReview = reviewInUse(task, c)
                  const unlinkLabel = requiredForReview
                    ? (locale === 'zh' ? '本步骤复核完成后才能解除关联' : 'Finish the step review before unlinking')
                    : (locale === 'zh' ? '解除会话关联' : 'Unlink conversation')
                  const linkedSg = c.subgoalId ? task.subgoals.find((s) => s.id === c.subgoalId) : undefined
                  return (
                    <div key={`${c.subgoalId ?? ''}:${c.conversationId}`} className="row-wrap" style={{ justifyContent: 'space-between' }}>
                      <span className="card-meta-line" style={{ flex: 1, minWidth: 0 }}>
                        <span className="badge">{formatConversationRole(c.role, locale)}</span>{' '}
                        <FolderGit2 size={11} /> {c.title || c.conversationId.slice(0, 8)}
                        {linkedSg ? ` · ${linkedSg.title}` : ''}
                      </span>
                      <div className="row-wrap">
                        <button
                          type="button"
                          className={`btn btn-xs ${c.includeInHandoff ? 'btn-ok' : 'btn-ghost'}`}
                          title={tr(locale, 'includeInHandoff')}
                          disabled={busy}
                          onClick={() =>
                            void runAction(() =>
                              boardApi.updateConversationMeta(task.id, {
                                conversationId: c.conversationId,
                                subgoalId: c.subgoalId,
                                includeInHandoff: !c.includeInHandoff,
                              }),
                            )
                          }
                        >
                          <Star size={11} fill={c.includeInHandoff ? 'currentColor' : 'none'} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={() => void jumpFromTask(c.conversationId).then((r) => onToast(r.message))}
                        >
                          <ExternalLink size={11} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={() =>
                            void jumpFromTask(c.conversationId, { split: 'right' }).then((r) => onToast(r.message))
                          }
                          title={tr(locale, 'splitRight')}
                        >
                          <Columns2 size={11} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          disabled={busy || requiredForReview}
                          aria-label={unlinkLabel}
                          title={unlinkLabel}
                          onClick={() =>
                            void runAction(() => boardApi.unlinkConversation(task.id, c.conversationId, c.subgoalId ?? ''))
                          }
                        >
                          <X size={11} />
                        </button>
                      </div>
                    </div>
                  )
                })}

                <div className="row-wrap" style={{ marginBottom: 6 }}>
                  <input
                    className="input-field"
                    style={{ flex: '1 1 160px', fontSize: 11.5 }}
                    value={convSearch}
                    onChange={(e) => {
                      setConvSearch(e.target.value)
                      setConvLimit(100)
                    }}
                    placeholder={tr(locale, 'searchConversationsPlaceholder')}
                    data-testid="conv-search-input"
                  />
                  {convLoading && <span className="card-meta-line">{tr(locale, 'loadingConversations')}</span>}
                  {convHasMore && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      disabled={convLoading}
                      data-testid="conv-load-more-btn"
                      onClick={() => setConvLimit((n) => n + 100)}
                    >
                      {tr(locale, 'loadMoreConversations')}
                    </button>
                  )}
                </div>

                <div className="row-wrap">
                  <PopoverMenu
                    compact
                    ariaLabel={tr(locale, 'bindConversation')}
                    value={bindConvId}
                    options={[
                      { value: '', label: tr(locale, 'bindConversation') },
                      ...workspaceConvs.map((c) => ({
                        value: c.conversationId,
                        label: `${c.title || c.conversationId.slice(0, 8)} (${c.conversationId.slice(0, 8)})`,
                      })),
                    ]}
                    onChange={(val) => setBindConvId(val)}
                  />
                  <PopoverMenu
                    compact
                    ariaLabel="Conversation role"
                    value={bindRole}
                    options={[
                      { value: 'primary', label: locale === 'zh' ? '主会话' : 'primary' },
                      { value: 'origin', label: locale === 'zh' ? '来源' : 'origin' },
                      { value: 'worker', label: locale === 'zh' ? '协作' : 'worker' },
                      { value: 'reviewer', label: locale === 'zh' ? '审阅' : 'reviewer' },
                      { value: 'prep', label: locale === 'zh' ? '准备' : 'prep' },
                      { value: 'reference', label: locale === 'zh' ? '参考' : 'reference' },
                    ]}
                    onChange={(val) => setBindRole(val as ConversationRole)}
                  />
                  {task.subgoals.length > 0 && (
                    <PopoverMenu
                      compact
                      ariaLabel="Subgoal target"
                      value={bindSubgoalId}
                      options={[
                        { value: '', label: tr(locale, 'taskLevel') },
                        ...task.subgoals.map((sg) => ({ value: sg.id, label: sg.title })),
                      ]}
                      onChange={(nextSg) => {
                        setBindSubgoalId(nextSg)
                        if (nextSg && bindRole === 'primary') setBindRole('worker')
                      }}
                    />
                  )}
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={!bindConvId}
                    onClick={() =>
                      void runAction(async () => {
                        await boardApi.linkConversation(task.id, {
                          conversationId: bindConvId,
                          role: bindRole,
                          ...(bindSubgoalId ? { subgoalId: bindSubgoalId } : {}),
                        })
                        setBindConvId('')
                      }, 'Conversation linked')
                    }
                    aria-label={tr(locale, 'bindConversation')}
                  >
                    <Link2 size={11} />
                  </button>
                </div>
              </div>

              <div className="detail-aux-section">
                <div className="section-title">
                  <span>{tr(locale, 'deliverables')}</span>
                  <span className="badge">{task.refs.length}</span>
                </div>

                {task.refs.map((ref) => {
                  const trimmedTarget = ref.target.trim()
                  const hasNonFileUriScheme =
                    /^[a-zA-Z][a-zA-Z0-9+.-]{1,}:/.test(trimmedTarget) &&
                    !trimmedTarget.toLowerCase().startsWith('file://')
                  const canFileView =
                    Boolean(sidecar?.ui?.toggleAuxPane) &&
                    (ref.kind === 'file' || ref.kind === 'artifact' || ref.kind === 'doc') &&
                    !hasNonFileUriScheme
                  const safeUrl = isSafeExternalUrl(trimmedTarget)
                  return (
                    <div key={ref.id} className="row-wrap" style={{ justifyContent: 'space-between' }}>
                      <span className="card-meta-line" style={{ flex: 1, minWidth: 0 }} title={ref.target}>
                        <span className="badge">{ref.kind}</span>{' '}
                        {ref.label ? <strong>{ref.label}: </strong> : null}
                        {safeUrl ? (
                          <a href={ref.target} target="_blank" rel="noopener noreferrer" className="md-link">
                            {ref.target}
                          </a>
                        ) : (
                          ref.target
                        )}
                      </span>
                      <div className="row-wrap">
                        {canFileView && (
                          <button
                            type="button"
                            className="btn btn-xs btn-ghost"
                            onClick={() => void handleOpenRefInFileView(ref)}
                            title={tr(locale, 'openInAuxFileView')}
                          >
                            <ExternalLink size={11} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => void boardApi.previewRef(task.id, ref.id).then((res) => setPreview(res))}
                        >
                          <Eye size={11} />
                          <span>{tr(locale, 'preview')}</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={() => void runAction(() => boardApi.removeRef(task.id, ref.id))}
                          aria-label={tr(locale, 'delete')}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  )
                })}

                <div className="row-wrap">
                  <PopoverMenu
                    compact
                    ariaLabel="Ref kind"
                    value={refKind}
                    options={[
                      { value: 'file', label: locale === 'zh' ? '文件' : 'file' },
                      { value: 'url', label: locale === 'zh' ? '链接' : 'url' },
                      { value: 'artifact', label: locale === 'zh' ? '产物' : 'artifact' },
                      { value: 'command', label: locale === 'zh' ? '命令' : 'command' },
                      { value: 'doc', label: locale === 'zh' ? '文档' : 'doc' },
                    ]}
                    onChange={(val) => setRefKind(val as TaskRefKind)}
                  />
                  <input
                    className="input-field"
                    style={{ flex: '1 1 130px' }}
                    value={refTarget}
                    onChange={(e) => setRefTarget(e.target.value)}
                    placeholder={tr(locale, 'addRefPlaceholder')}
                  />
                  <input
                    className="input-field"
                    style={{ width: 95 }}
                    value={refLabel}
                    onChange={(e) => setRefLabel(e.target.value)}
                    placeholder={tr(locale, 'refLabelPlaceholder')}
                  />
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={!refTarget.trim()}
                    onClick={() =>
                      void runAction(async () => {
                        await boardApi.addRef(task.id, {
                          kind: refKind,
                          target: refTarget.trim(),
                          ...(refLabel.trim() ? { label: refLabel.trim() } : {}),
                        })
                        setRefTarget('')
                        setRefLabel('')
                      })
                    }
                    aria-label={tr(locale, 'deliverables')}
                  >
                    <Plus size={12} />
                  </button>
                </div>
              </div>

              {/* Collapsed Advanced Settings */}
              <details className="fold-section" data-testid="advanced-settings-fold">
                <summary className="fold-summary">
                  <span className="row-wrap">
                    <Sliders size={12} />
                    <span>{tr(locale, 'advancedSettings')}</span>
                    {advancedBadges.length > 0 && (
                      <span className="text-muted" style={{ fontWeight: 400, fontSize: 11 }}>
                        · {advancedBadges.join(' · ')}
                      </span>
                    )}
                  </span>
                  <ChevronRight size={13} />
                </summary>

                <div className="fold-body">
                  <details className="fold-subitem">
                    <summary className="fold-summary">
                      <span className="row-wrap">
                        <GitBranch size={12} />
                        <span>{tr(locale, 'execAndWorktree')}</span>
                      </span>
                      <ChevronRight size={12} />
                    </summary>
                    <div className="fold-body">
                      <label className="form-label">
                        <span>{tr(locale, 'nextAction')}</span>
                        <input
                          className="input-field"
                          value={nextActionDraft}
                          onChange={(e) => setNextActionDraft(e.target.value)}
                          onKeyDown={handleExecMetaKeyDown}
                        />
                      </label>
                      <DraftConflict field="nextAction" conflict={nextActionConflict} busy={busy} locale={locale} />
                      <div className="row-wrap">
                        <input
                          className="input-field"
                          style={{ flex: 1, fontSize: 11.5 }}
                          value={workspacePathDraft}
                          onChange={(e) => setWorkspacePathDraft(e.target.value)}
                          placeholder="Workspace subfolder path (optional)"
                          onKeyDown={(e) => {
                            if (e.key !== 'Escape') return
                            e.preventDefault()
                            e.stopPropagation()
                            setWorkspacePathDraft(task.workspacePath ?? '')
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={busy || !folderDirty}
                          onClick={() =>
                            void runAction(
                              () => boardApi.updateTask(task.id, resolveWorkspacePatchForDraft(workspacePathDraft)),
                              'Workspace path saved',
                            )
                          }
                        >
                          {tr(locale, 'applyPath')}
                        </button>
                      </div>
                      <label className="form-label">
                        <span>{tr(locale, 'tags')}</span>
                        <input
                          className="input-field"
                          value={tagsDraft}
                          onChange={(e) => setTagsDraft(e.target.value)}
                          onKeyDown={handleExecMetaKeyDown}
                        />
                        <div className="row-wrap" style={{ marginTop: 4, gap: 4 }}>
                          {CURATED_BOARD_TAGS.map((preset) => {
                            const activeList = tagsDraft
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean)
                            const isSelected = activeList.some((s) => s.toLowerCase() === preset)
                            return (
                              <button
                                key={preset}
                                type="button"
                                className={`btn btn-xs btn-pill${isSelected ? ' is-active' : ''}`}
                                onClick={() => {
                                  const next = isSelected
                                    ? activeList.filter((s) => s.toLowerCase() !== preset)
                                    : [...activeList, preset]
                                  setTagsDraft(next.join(', '))
                                }}
                              >
                                #{preset}
                              </button>
                            )
                          })}
                        </div>
                      </label>
                      <div className="row-wrap">
                        <label className="form-label" style={{ flex: '1 1 95px' }}>
                          <span>{tr(locale, 'modeLabel')}</span>
                          <input
                            className="input-field"
                            value={modeDraft}
                            onChange={(e) => setModeDraft(e.target.value)}
                            onKeyDown={handleExecMetaKeyDown}
                          />
                        </label>
                        <label className="form-label" style={{ flex: '1 1 110px' }}>
                          <span>{tr(locale, 'modelLabel')}</span>
                          <input
                            className="input-field"
                            value={modelDraft}
                            onChange={(e) => setModelDraft(e.target.value)}
                            onKeyDown={handleExecMetaKeyDown}
                          />
                        </label>
                        <label className="form-label" style={{ flex: '1 1 105px' }}>
                          <span>{tr(locale, 'reasoningEffortLabel')}</span>
                          <input
                            className="input-field"
                            value={effortDraft}
                            onChange={(e) => setEffortDraft(e.target.value)}
                            onKeyDown={handleExecMetaKeyDown}
                          />
                        </label>
                      </div>
                      <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                        <div className="row-wrap">
                          <label className="row-wrap" style={{ fontSize: 11.5 }}>
                            <input
                              type="checkbox"
                              checked={task.reuseSession}
                              disabled={busy}
                              onChange={(e) => {
                                const next = e.target.checked
                                void runAction(() => boardApi.updateTask(task.id, { reuseSession: next }), tr(locale, 'saveSuccess'))
                              }}
                            />
                            <span>{tr(locale, 'reuseSession')}</span>
                          </label>
                          <label className="row-wrap" style={{ fontSize: 11.5 }}>
                            <input
                              type="checkbox"
                              checked={Boolean(task.useWorktree)}
                              disabled={busy}
                              onChange={(e) => {
                                const next = e.target.checked
                                void runAction(() => boardApi.updateTask(task.id, { useWorktree: next }), tr(locale, 'saveSuccess'))
                              }}
                            />
                            <span>{tr(locale, 'useWorktree')}</span>
                          </label>
                        </div>
                        {execMetaDirty && (
                          <div className="detail-dirty-actions" style={{ marginTop: 0 }}>
                            <button type="button" className="btn btn-xs btn-ghost" disabled={busy} onClick={handleCancelExecMeta}>
                              {tr(locale, 'cancel')} Esc
                            </button>
                            <button type="button" className="btn btn-xs btn-primary" disabled={busy || !!nextActionConflict} onClick={handleSaveExecMeta}>
                              {tr(locale, 'save')}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </details>

                  <details className="fold-subitem">
                    <summary className="fold-summary">
                      <span className="row-wrap">
                        <Lock size={12} />
                        <span>{tr(locale, 'gateAndHandover')}</span>
                      </span>
                      <ChevronRight size={12} />
                    </summary>
                    <div className="fold-body">
                      <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                        <PopoverMenu
                          compact
                          ariaLabel={tr(locale, 'permission')}
                          value={task.permission ?? ''}
                          options={[
                            { value: '', label: 'inherit' },
                            { value: 'read-only', label: 'read-only' },
                            { value: 'workspace-write', label: 'workspace-write' },
                            { value: 'danger-full-access', label: 'danger-full-access' },
                          ]}
                          onChange={(val) => {
                            const nextPerm = val as TaskPermission | ''
                            void runAction(
                              () => boardApi.updateTask(task.id, { permission: nextPerm || null }),
                              tr(locale, 'saveSuccess'),
                            )
                          }}
                        />
                      </div>

                      <div className="fold-subpanel">
                        <div className="section-title">
                          <span>{tr(locale, 'handoverBundle')}</span>
                        </div>
                        <div className="row-wrap">
                          <PopoverMenu
                            compact
                            ariaLabel={tr(locale, 'workspace')}
                            value={handoverWsId}
                            options={[
                              { value: '', label: '-- Inherit task workspace --' },
                              ...workspaces.map((ws) => ({ value: ws.id, label: `${ws.name} (${ws.id})` })),
                            ]}
                            onChange={(val) => setHandoverWsId(val)}
                          />
                          <input
                            className="input-field"
                            style={{ width: 95 }}
                            value={handoverMode}
                            onChange={(e) => setHandoverMode(e.target.value)}
                            placeholder="code / plan"
                          />
                          <PopoverMenu
                            compact
                            ariaLabel={tr(locale, 'permission')}
                            value={handoverPerm}
                            options={[
                              { value: '', label: 'inherit' },
                              { value: 'read-only', label: 'read-only' },
                              { value: 'workspace-write', label: 'workspace-write' },
                              { value: 'danger-full-access', label: 'danger-full-access' },
                            ]}
                            onChange={(val) => setHandoverPerm(val as TaskPermission | '')}
                          />
                        </div>
                        <textarea
                          className="textarea-field"
                          rows={2}
                          value={handoverRefsRaw}
                          onChange={(e) => setHandoverRefsRaw(e.target.value)}
                          placeholder="src/client/App.tsx"
                        />
                        <div className="row-wrap" style={{ justifyContent: 'flex-end' }}>
                          {handoverDirty && (
                            <button type="button" className="btn btn-xs btn-ghost" disabled={busy} onClick={() => {
                              setHandoverWsId(task.handover?.workspaceId ?? '')
                              setHandoverMode(task.handover?.mode ?? '')
                              setHandoverPerm(task.handover?.permission ?? '')
                              setHandoverRefsRaw((task.handover?.references ?? []).join('\n'))
                            }}>{tr(locale, 'cancel')}</button>
                          )}
                          {task.handover && (
                            <button
                              type="button"
                              className="btn btn-xs btn-danger"
                              disabled={busy}
                              onClick={() => void runAction(() => boardApi.updateTask(task.id, { handover: null }), 'Handover cleared')}
                            >
                              {tr(locale, 'clearHandover')}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-xs"
                            disabled={busy}
                            onClick={() => {
                              const refs = handoverRefsRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
                              void runAction(
                                () =>
                                  boardApi.updateTask(task.id, {
                                    handover: {
                                      ...(handoverWsId.trim() ? { workspaceId: handoverWsId.trim() } : {}),
                                      ...(handoverMode.trim() ? { mode: handoverMode.trim() } : {}),
                                      ...(handoverPerm ? { permission: handoverPerm } : {}),
                                      references: refs,
                                    },
                                  }),
                                'Handover saved',
                              )
                            }}
                          >
                            {tr(locale, 'saveHandover')}
                          </button>
                        </div>
                      </div>
                    </div>
                  </details>

                  <details className="fold-subitem">
                    <summary className="fold-summary">
                      <span>{tr(locale, 'freezeSnapshot')}</span>
                      <ChevronRight size={12} />
                    </summary>
                    <div className="fold-body">
                      <button type="button" className="btn btn-xs" onClick={() => setShowPasteBox((v) => !v)}>
                        {tr(locale, 'pasteFreeze')}
                      </button>
                      {showPasteBox && (
                        <div className="form-label">
                          <textarea
                            className="textarea-field"
                            rows={3}
                            value={freezePaste}
                            onChange={(e) => setFreezePaste(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => {
                              const parsed = parseFreezeRequest(freezePaste)
                              if (!parsed.ok) {
                                onToast(parsed.error.message)
                                return
                              }
                              setFreezeGoal(parsed.snapshot.goal)
                              setFreezeProgress(parsed.snapshot.progress)
                              setFreezeNext(parsed.snapshot.next)
                              setShowPasteBox(false)
                            }}
                          >
                            {tr(locale, 'applyParsedFreeze')}
                          </button>
                        </div>
                      )}
                      <input className="input-field" value={freezeGoal} onChange={(e) => setFreezeGoal(e.target.value)} placeholder={tr(locale, 'goal')} />
                      <input className="input-field" value={freezeProgress} onChange={(e) => setFreezeProgress(e.target.value)} placeholder={tr(locale, 'progress')} />
                      <input className="input-field" value={freezeNext} onChange={(e) => setFreezeNext(e.target.value)} placeholder={tr(locale, 'next')} />
                      {freezeDirty && (
                        <button type="button" className="btn btn-xs btn-ghost" disabled={busy} onClick={() => {
                          setFreezeGoal(task.freeze?.goal ?? '')
                          setFreezeProgress(task.freeze?.progress ?? '')
                          setFreezeNext(task.freeze?.next ?? '')
                        }}>{tr(locale, 'cancel')}</button>
                      )}
                      <button
                        type="button"
                        className="btn btn-xs"
                        data-testid="save-freeze-btn"
                        onClick={() => {
                          const hasAny = Boolean(freezeGoal.trim() || freezeProgress.trim() || freezeNext.trim())
                          void runAction(
                            () =>
                              boardApi.updateTask(task.id, {
                                freeze: hasAny
                                  ? { goal: freezeGoal.trim(), progress: freezeProgress.trim(), next: freezeNext.trim() }
                                  : null,
                              }),
                            hasAny ? 'Freeze snapshot saved' : 'Freeze snapshot cleared',
                          )
                        }}
                      >
                        {tr(locale, 'save')}
                      </button>
                    </div>
                  </details>

                  <details className="fold-subitem">
                    <summary className="fold-summary">
                      <span className="row-wrap">
                        <MessageSquare size={12} />
                        <span>{tr(locale, 'commentsAndHistory')}</span>
                      </span>
                      <ChevronRight size={12} />
                    </summary>
                    <div className="fold-body">
                      {comments.map((c) => (
                        <div key={c.id} className="comment-card">
                          <div className="comment-meta">
                            <strong>{c.author || 'user'}</strong>
                            <span>{new Date(c.createdAt).toLocaleString()}</span>
                          </div>
                          <MarkdownText content={c.bodyMd} />
                        </div>
                      ))}
                      <div className="form-label">
                        <textarea
                          className="textarea-field"
                          rows={2}
                          value={commentBodyDraft}
                          onChange={(e) => setCommentBodyDraft(e.target.value)}
                          placeholder={tr(locale, 'commentPlaceholder')}
                        />
                        <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                          <input
                            className="input-field"
                            style={{ width: 95 }}
                            value={commentAuthorDraft}
                            onChange={(e) => setCommentAuthorDraft(e.target.value)}
                          />
                          <button type="button" className="btn btn-xs btn-primary" disabled={busy || !commentBodyDraft.trim()} onClick={handleAddComment}>
                            <Send size={11} />
                            <span>{tr(locale, 'addComment')}</span>
                          </button>
                        </div>
                      </div>
                      {task.executions.length > 0 && (
                        <div className="exec-list">
                          {[...task.executions].reverse().slice(0, 6).map((ex) => (
                            <div key={ex.id} className="exec-card">
                              <div className="exec-header">
                                <span className="badge">{ex.result ?? 'running'} · rev #{ex.planRevision ?? 1}</span>
                                <span>{new Date(ex.startedAt).toLocaleString()}</span>
                              </div>
                              {ex.contractSnapshot && (
                                <details className="exec-subblock" style={{ marginTop: 4 }}>
                                  <summary style={{ cursor: 'pointer', fontSize: 11, color: 'var(--agy-muted-fg)' }}>
                                    {tr(locale, 'contractSnapshot')} (rev #{ex.contractSnapshot.planRevision})
                                  </summary>
                                  <div style={{ marginTop: 4, fontSize: 11.5 }}>
                                    {ex.contractSnapshot.userNotes.trim() && (
                                      <div>
                                        <strong>{tr(locale, 'humanNotesTitle')}:</strong> {ex.contractSnapshot.userNotes}
                                      </div>
                                    )}
                                    {ex.contractSnapshot.prompt.trim() && (
                                      <pre className="code-preview" style={{ maxHeight: 110, margin: 0 }}>
                                        {ex.contractSnapshot.prompt}
                                      </pre>
                                    )}
                                  </div>
                                </details>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {events.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          {events.slice(0, 8).map((ev) => (
                            <div key={ev.id} className="card-meta-line">
                              [{new Date(ev.createdAt).toLocaleTimeString()}] <strong>{ev.kind}</strong> ({ev.source})
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </details>
                </div>
              </details>
            </div>
          </>
        )}
      </div>

      {/* 3. FLOATING GLASS BOTTOM ACTION ISLAND (Unique Solid Primary CTA Guardrail) */}
      {needsSavedPlan && (
        <div className="detail-nonblocking-hint" role="status" data-testid="approval-edit-hint">{editHint}</div>
      )}
      {inactive ? (
        <footer className="detail-bottom-dock" data-role="detail-bottom-dock" data-testid="detail-sticky-footer">
          <span className="text-muted">{task.archivedAt !== undefined ? (locale === 'zh' ? '已归档' : 'Archived')
            : locale === 'zh' ? '远期 · 移回后可排期和执行' : 'Later · Move back to schedule or run'}</span>
          {task.archivedAt !== undefined ? (
            <button type="button" className="btn btn-xs" disabled={busy || detailIsDirty}
              onClick={() => void runAction(() => boardApi.restoreTask(task.id, task.planReceipt), tr(locale, 'restore'))}>
              {tr(locale, 'restore')}
            </button>
          ) : (
            <button type="button" className="btn btn-xs" disabled={busy || detailIsDirty}
              onClick={() => void runAction(() => boardApi.batchTasks({ action: 'return_to_queue', taskIds: [task.id],
                planReceipts: { [task.id]: task.planReceipt } }), tr(locale, 'returnQueue'))}>
              {tr(locale, 'returnQueue')}
            </button>
          )}
        </footer>
      ) : (
      <footer className="detail-bottom-dock" data-role="detail-bottom-dock" data-testid="detail-sticky-footer">
        <div className="detail-dock-left">
          {taskKind !== 'human' && task.phase !== 'closed' && task.subPhase !== 'idea' && (
            <RunnerSelect compact mode={task.runnerMode} locale={locale} disabled={busy || Boolean(task.runScope) || openExecution || task.subPhase === 'verifying'}
              onChange={(runnerMode) => void runAction(() => boardApi.updateTask(task.id, { runnerMode }), tr(locale, 'saveSuccess'))} />
          )}
          {canChooseToday(task, Date.now()) && <button
            type="button"
            className={`icon-btn icon-btn-sm focus-pin-btn${task.userMarks?.pinnedAt ? ' is-pinned' : ''}`}
            title={`${task.userMarks?.pinnedAt ? tr(locale, 'unpinFromFocus') : tr(locale, 'pinToFocus')} (F)`}
            aria-label={tr(locale, task.userMarks?.pinnedAt !== undefined ? 'unpinFromFocus' : 'pinToFocus')}
            aria-pressed={task.userMarks?.pinnedAt !== undefined}
            onClick={() => {
              const wasPinned = task.userMarks?.pinnedAt !== undefined
              void runAction(
                () => boardApi.setMarks(task.id, { pin: !wasPinned }),
                wasPinned ? tr(locale, 'unpinFromFocus') : tr(locale, 'pinToFocus'),
                {
                  labelZh: wasPinned ? '移出今日聚焦' : '加入今日聚焦',
                  labelEn: wasPinned ? 'Remove from Today' : 'Add to Today',
                  undo: async () => {
                    await boardApi.setMarks(task.id, { pin: wasPinned })
                  },
                },
              )
            }}
          >
            <Target size={14} />
          </button>}

          {task.phase !== 'closed' && (
            <button
              type="button"
              className={`icon-btn icon-btn-sm detail-snooze-btn${isSnoozed ? ' is-snoozed' : ''}`}
              data-testid="detail-snooze-btn"
              disabled={busy}
              title={`${isSnoozed ? tr(locale, 'unsnooze') : `${tr(locale, 'snooze')} (+2h)`} (S)`}
              aria-label={isSnoozed ? tr(locale, 'unsnooze') : tr(locale, 'snooze')}
              onClick={() => {
                const prevSnoozed = task.userMarks?.snoozedUntil ?? null
                void runAction(
                  () =>
                    boardApi.setMarks(task.id, {
                      snoozeUntil: isSnoozed ? null : computeSnoozeTarget('2h', Date.now()),
                    }),
                  isSnoozed ? tr(locale, 'unsnooze') : locale === 'zh' ? '已延后 2 小时' : 'Snoozed +2h',
                  {
                    labelZh: isSnoozed ? '解除延后' : '延后提醒',
                    labelEn: isSnoozed ? 'Unsnooze' : 'Snooze',
                    undo: async () => {
                      await boardApi.setMarks(task.id, { snoozeUntil: prevSnoozed })
                    },
                  },
                )
              }}
            >
              <Clock size={13} />
            </button>
          )}

          {task.phase === 'todo' && task.subPhase === 'ready' && task.createdBy === 'ai' && !openExecution && (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              data-testid="return-to-draft-btn"
              disabled={busy || detailIsDirty}
              onClick={() =>
                void runAction(
                  () => boardApi.transitionTask(task.id, 'todo', { subPhase: 'draft' }, task),
                  tr(locale, 'returnToDraft'),
                  makeTransitionUndo('退回 AI 草稿', 'Return to draft'),
                )
              }
            >
              <RotateCcw size={11} />
              <span>{tr(locale, 'returnToDraft')}</span>
            </button>
          )}

          {onDeriveFollowUp && (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              data-testid="derive-next-step-btn"
              disabled={busy}
              onClick={() => onDeriveFollowUp(task)}
            >
              <CornerDownRight size={11} />
              <span>{tr(locale, 'deriveNextStep')}</span>
            </button>
          )}

          {task.phase === 'needs_you' && task.subPhase === 'review' && primaryConv && !openExecution && taskKind !== 'human' && (
            <button
              type="button"
              className="btn btn-xs"
              disabled={busy || needsPerm}
              onClick={() => {
                setActiveTab('agent')
                setShowReworkBox(true)
              }}
            >
              <MessageSquareReply size={11} />
              <span>{tr(locale, 'rework')}</span>
            </button>
          )}
        </div>

        <div className="detail-dock-right">
          {/* Optional non-competing secondary action during Earned Primary verify */}
          {primaryCta.earnedVerifyPending && canApproveReview && (
            <button
              type="button"
              className="btn btn-xs"
              disabled={busy || detailIsDirty}
              onClick={() =>
                isRecurringReview
                  ? handleAcceptRecurringRound()
                  : void runAction(
                      () => boardApi.transitionTask(task.id, 'closed', { subPhase: 'done' }, task),
                      tr(locale, 'approvePass'),
                      makeTransitionUndo('直接验收', 'Pass directly'),
                    )
              }
            >
              {locale === 'zh' ? '直接验收' : 'Pass directly'}
            </button>
          )}

          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || primaryCta.disabled || needsSavedPlan}
            data-testid={primaryCta.action === 'approve_draft' ? 'footer-approve-draft-btn' : 'detail-primary-cta'}
            data-session-shortcut={primaryCta.action === 'verify_session' || primaryCta.action === 'open_session' ? task.id : undefined}
            title={needsSavedPlan ? editHint : primaryCta.kbd ? `(${primaryCta.kbd})` : undefined}
            onClick={handleTriggerPrimaryCta}
          >
            {primaryCta.icon === 'check' ? (
              <Check size={12} />
            ) : primaryCta.icon === 'shield' ? (
              <ShieldAlert size={12} />
            ) : primaryCta.icon === 'chat' ? (
              <ExternalLink size={12} />
            ) : (
              <Play size={12} />
            )}
            <span>{primaryCta.action === 'approve_review' && isRecurringReview
              ? tr(locale, 'acceptRound')
              : locale === 'zh' ? primaryCta.labelZh : primaryCta.labelEn}</span>
          </button>
        </div>
      </footer>
      )}

      {preview && (
        <RefPreviewModal
          locale={locale}
          preview={preview}
          onClose={() => setPreview(null)}
          onToast={onToast}
        />
      )}
    </div>
  )
}

export function TaskDetailDrawer(props: Omit<TaskDetailViewProps, 'variant' | 'showBackButton'>) {
  return (
    <div className="drawer-backdrop" onClick={props.onClose}>
      <div className="drawer-panel" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <TaskDetailView {...props} variant="drawer" showBackButton={true} />
      </div>
    </div>
  )
}
