import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Archive,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ChevronsUp,
  Circle,
  Clock,
  FolderGit2,
  Layers,
  PauseCircle,
  Plus,
  Repeat,
  Star,
  Trash2,
} from 'lucide-react'
import { requiresPermissionConfirmation } from '../../core/handover.ts'
import { isSystemReviewBoilerplate } from '../../core/review-receipt.ts'
import {
  hasOpenExecution,
  canMoveToLater,
  type BatchTaskAction,
  type DiscoveredConversation,
  type TaskPermission,
  type TaskPriority,
  type TaskRecord,
  type WorkspaceRecord,
} from '../../core/types.ts'
import { isPathEqualOrInside, pathComparisonKey } from '../../core/workspace.ts'
import { undoArchive } from '../plan-undo.ts'
import { CardTools, ReturnToQueue, useCardRows } from './CardOrganizer.tsx'
import { boardApi } from '../api.ts'
import { hasPendingPersonalWork, isPersonalRound } from '../cta.ts'
import { formatPhaseLabel, formatPhaseSubPhaseLabel, formatPriorityLabel, tr, type Locale } from '../i18n.ts'
import { isEditableElement, keepBoardFocus, type UndoActionEntry } from '../shortcuts.ts'
import { collectWorkspaceFolders, firstLinePreview, formatShortDue, formatWorkspaceBadge } from '../utils.ts'
import { ScheduleMicroBadge } from './ScheduleComposer.tsx'
import {
  classifyScheduleBucket,
  classifyStatusBucket,
  sortListTasks,
  type ListSortBy,
  type ScheduleBucketKey,
  type StatusBucketKey,
} from '../viewFilters.ts'
import { StatusGlyph } from './StatusGlyph.tsx'
import { researchNeedsCheck } from '../../core/subgoals.ts'
import { SaveAsTemplate } from './ResearchBrief.tsx'
import { PopoverMenu } from './PopoverMenu.tsx'
import { TaskDetailView } from './TaskDetailDrawer.tsx'

export type ListGroupBy = 'workspace' | 'track' | 'status' | 'schedule' | 'tag'

interface ListViewProps {
  tasks: TaskRecord[]
  allTasks?: readonly TaskRecord[]
  workspaces: WorkspaceRecord[]
  recentConversations: DiscoveredConversation[]
  activeWorkspacePaths: string[]
  hasActiveFilter: boolean
  showArchived?: boolean
  locale: Locale
  now: number
  groupBy: ListGroupBy
  isNarrow: boolean
  selectedTask: TaskRecord | null
  currentConversationTaskIds?: ReadonlySet<string>
  sessionDefaultPermission: TaskPermission
  autoOpenSession?: boolean
  defaultTimeZone?: string
  onChangeGroupBy: (next: ListGroupBy) => void
  onSelectTask: (taskId: string | null) => void
  onCreateInWorkspace: (
    workspacePath?: string,
    workspaceId?: string,
    conversation?: DiscoveredConversation,
  ) => void
  onDeriveFollowUp?: (task: TaskRecord) => void
  onToggleManualComplete: (task: TaskRecord) => void
  onTogglePin?: (taskId: string, pin: boolean) => void
  onToggleTodoSubPhase?: (task: TaskRecord) => void
  detailDirty?: boolean
  onDirtyChange?: (dirty: boolean) => void
  onPushUndo?: (entry: UndoActionEntry) => void
  onTaskUpdated: () => Promise<void>
  onToast: (msg: string, opts?: { canUndo?: boolean }) => void
}

const STATUS_GROUPS: ReadonlyArray<{
  key: StatusBucketKey
  phase: TaskRecord['phase']
  subPhase?: TaskRecord['subPhase']
  labelEn: string
  labelZh: string
}> = [
  { key: 'needs_you', phase: 'needs_you', labelEn: 'Needs Attention', labelZh: '需要你确认' },
  { key: 'active', phase: 'active', labelEn: 'In Progress', labelZh: '在做' },
  { key: 'on_hold', phase: 'on_hold', labelEn: 'Paused', labelZh: '停住了' },
  { key: 'todo_idea', phase: 'todo', subPhase: 'idea', labelEn: 'Ideas', labelZh: '待拆计划' },
  { key: 'todo_draft', phase: 'todo', subPhase: 'draft', labelEn: 'Drafts', labelZh: '待审校' },
  { key: 'todo_ready', phase: 'todo', subPhase: 'ready', labelEn: 'Ready', labelZh: '待启动 Ready' },
  { key: 'todo_backlog', phase: 'todo', subPhase: 'backlog', labelEn: 'Backlog', labelZh: '想法池 Backlog' },
  { key: 'later', phase: 'todo', labelEn: 'Later', labelZh: '远期' },
  { key: 'closed', phase: 'closed', labelEn: 'Completed', labelZh: '已收尾' },
]

const SCHEDULE_GROUPS: ReadonlyArray<{
  key: ScheduleBucketKey
  labelKey: 'schedAnomaly' | 'schedCronActive' | 'schedOnceOrReminder' | 'schedPaused' | 'schedUnscheduled'
}> = [
  { key: 'anomaly', labelKey: 'schedAnomaly' },
  { key: 'cron_active', labelKey: 'schedCronActive' },
  { key: 'once_or_reminder', labelKey: 'schedOnceOrReminder' },
  { key: 'paused', labelKey: 'schedPaused' },
  { key: 'unscheduled', labelKey: 'schedUnscheduled' },
]

function renderScheduleBucketIcon(key?: ScheduleBucketKey) {
  switch (key) {
    case 'anomaly':
      return <AlertTriangle size={12} style={{ color: 'var(--agy-warn-fg)', flexShrink: 0 }} />
    case 'cron_active':
      return <Repeat size={12} style={{ color: 'var(--agy-active-fg)', flexShrink: 0 }} />
    case 'once_or_reminder':
      return <Clock size={12} style={{ color: 'var(--agy-muted-fg)', flexShrink: 0 }} />
    case 'paused':
      return <PauseCircle size={12} style={{ color: 'var(--agy-muted-fg)', flexShrink: 0 }} />
    default:
      return <Circle size={11} style={{ color: 'var(--agy-muted-fg)', flexShrink: 0 }} />
  }
}

interface RenderedGroup {
  key: string
  label: string
  kind: 'workspace' | 'track' | 'status' | 'schedule' | 'tag'
  phase?: TaskRecord['phase']
  subPhase?: TaskRecord['subPhase']
  scheduleKey?: ScheduleBucketKey
  workspacePath?: string
  workspaceId?: string
  items: TaskRecord[]
}

function resolveListStatusMeta(
  task: TaskRecord,
  locale: Locale,
): { cls: string; label: string } | null {
  if (task.phase === 'active') {
    return { cls: 'is-active', label: task.subPhase === 'verifying' ? formatPhaseSubPhaseLabel(task.phase, task.subPhase, locale)
      : locale === 'zh' ? '运行中' : 'Running' }
  }
  if (task.phase === 'needs_you') {
    if (task.subPhase === 'review') {
      return { cls: 'is-ok', label: formatPhaseSubPhaseLabel('needs_you', 'review', locale) }
    }
    if (task.subPhase === 'human_turn') {
      return { cls: 'is-human', label: formatPhaseSubPhaseLabel('needs_you', 'human_turn', locale) }
    }
    if (task.subPhase === 'blocked') {
      return { cls: 'is-danger', label: formatPhaseSubPhaseLabel('needs_you', 'blocked', locale) }
    }
    return { cls: 'is-warn', label: formatPhaseSubPhaseLabel('needs_you', task.subPhase, locale) }
  }
  if (task.phase === 'on_hold') {
    return { cls: 'is-danger', label: formatPhaseSubPhaseLabel('on_hold', task.subPhase, locale) }
  }
  if (task.phase === 'closed') {
    return { cls: 'is-closed', label: formatPhaseSubPhaseLabel('closed', task.subPhase, locale) }
  }
  return null
}

function formatScheduleMeta(task: TaskRecord, locale: Locale): string {
  const parts: string[] = []
  const sched = task.schedule
  if (sched) {
    if (sched.cron) parts.push(sched.cron)
    if (sched.nextRunAt) {
      const d = new Date(sched.nextRunAt)
      const pad = (n: number) => String(n).padStart(2, '0')
      parts.push(
        `${locale === 'zh' ? '下次' : 'Next'} ${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
      )
    }
    if (sched.skippedReason) parts.push(`skip:${sched.skippedReason}`)
    else if (sched.endedReason && sched.endedReason !== 'fired') parts.push(`end:${sched.endedReason}`)
  } else if (task.reminderAt !== undefined && task.phase !== 'closed') {
    const d = new Date(task.reminderAt)
    const pad = (n: number) => String(n).padStart(2, '0')
    parts.push(
      `${locale === 'zh' ? '提醒' : 'Remind'} ${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
    )
  }
  return parts.join(' · ')
}

export function ListView({
  tasks,
  allTasks,
  workspaces,
  recentConversations,
  activeWorkspacePaths,
  hasActiveFilter,
  showArchived = false,
  locale,
  now,
  groupBy,
  isNarrow,
  selectedTask,
  currentConversationTaskIds,
  sessionDefaultPermission,
  autoOpenSession = false,
  defaultTimeZone,
  onChangeGroupBy,
  onSelectTask,
  onCreateInWorkspace,
  onDeriveFollowUp,
  onToggleManualComplete,
  onTogglePin,
  onToggleTodoSubPhase,
  detailDirty,
  onDirtyChange,
  onPushUndo,
  onTaskUpdated,
  onToast,
}: ListViewProps) {
  const row = useCardRows()
  const closedCount = tasks.filter(t => t.phase === 'closed').length
  const laterCount = tasks.filter(t => t.phase === 'todo' && t.userMarks?.laterAt !== undefined).length
  const openCount = tasks.length - closedCount - laterCount
  const cardCount = showArchived
    ? locale === 'zh' ? `已归档 ${tasks.length} 张` : `${tasks.length} archived`
    : [
        locale === 'zh' ? `${openCount} 条待办` : `${openCount} open`,
        laterCount ? locale === 'zh' ? `${laterCount} 条远期` : `${laterCount} later` : '',
        closedCount ? locale === 'zh' ? `${closedCount} 条已完成` : `${closedCount} completed` : '',
      ].filter(Boolean).join(' · ')
  // Switching to history should not discard the current list's sort and disclosure choices.
  const currentSort = useState<ListSortBy>('due')
  const archiveSort = useState<ListSortBy>('updated')
  const [sortBy, setSortBy] = showArchived ? archiveSort : currentSort
  const currentGroups = useState<Record<string, boolean>>({ closed: true, unscheduled: true, ignored: true })
  const archiveGroups = useState<Record<string, boolean>>({})
  const [collapsedGroups, setCollapsedGroups] = showArchived ? archiveGroups : currentGroups
  const [showOtherWorkspaces, setShowOtherWorkspaces] = useState(false)
  // Capture the displayed plan once per selection. A live refresh, Shift-click
  // or selecting the rest of the group must not adopt edits made elsewhere.
  const plans = useMemo(() => new Map(tasks.map(t => [t.id, t.planReceipt])), [tasks])
  const [selectedPlans, setSelectedPlans] = useState<Map<string, string | undefined>>(() => new Map())
  const [lastAnchorId, setLastAnchorId] = useState<string | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const batchBar = useRef<HTMLDivElement>(null)
  const [deleteSelection, setDeleteSelection] = useState<typeof selectedPlans>()
  const confirmBatchDelete = deleteSelection === selectedPlans
  const [batchWsVal, setBatchWsVal] = useState('')
  const [batchPrioVal, setBatchPrioVal] = useState('')

  useEffect(() => {
    if (selectedPlans.size === 0) setLastAnchorId(null)
    setDeleteSelection(undefined)
  }, [selectedPlans])

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const isPathActive = (wsPath?: string) =>
    Boolean(
      wsPath &&
        activeWorkspacePaths.some(
          (ap) => isPathEqualOrInside(wsPath, ap) || isPathEqualOrInside(ap, wsPath),
        ),
    )

  const sortedTasks = useMemo(() => sortListTasks(tasks, sortBy), [tasks, sortBy])

  const groups: RenderedGroup[] = useMemo(() => {
    if (groupBy === 'status') {
      return STATUS_GROUPS.filter(g => g.key !== 'later' || laterCount > 0).map((g) => ({
        key: g.key,
        label: locale === 'zh' ? g.labelZh : g.labelEn,
        kind: 'status' as const,
        phase: g.phase,
        subPhase: g.subPhase,
        items: sortedTasks.filter((t) => classifyStatusBucket(t) === g.key),
      }))
    }

    if (groupBy === 'schedule') {
      return SCHEDULE_GROUPS.map((g) => ({
        key: g.key,
        label: tr(locale, g.labelKey),
        kind: 'schedule' as const,
        scheduleKey: g.key,
        items: sortedTasks.filter((t) => classifyScheduleBucket(t) === g.key),
      }))
    }

    if (groupBy === 'track') {
      const byTrack = new Map<string, TaskRecord[]>()
      const unassigned: TaskRecord[] = []
      const closedItems: TaskRecord[] = []
      for (const task of sortedTasks) {
        if (!showArchived && task.phase === 'closed') {
          closedItems.push(task)
          continue
        }
        const track = task.trackName?.trim()
        if (!track) {
          unassigned.push(task)
          continue
        }
        const arr = byTrack.get(track) ?? []
        arr.push(task)
        byTrack.set(track, arr)
      }
      const trackGroups: RenderedGroup[] = [...byTrack.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([trackName, items]) => ({
          key: `track:${trackName}`,
          label: trackName,
          kind: 'track' as const,
          items,
        }))
      if (unassigned.length > 0) {
        trackGroups.push({
          key: '__unassigned_track__',
          label: locale === 'zh' ? '未归入主线' : 'Unassigned Track',
          kind: 'track' as const,
          items: unassigned,
        })
      }
      if (closedItems.length > 0) {
        trackGroups.push({
          key: 'closed',
          label: locale === 'zh' ? '已收尾' : 'Completed',
          kind: 'status' as const,
          phase: 'closed',
          items: closedItems,
        })
      }
      return trackGroups
    }

    if (groupBy === 'tag') {
      const byTag = new Map<string, TaskRecord[]>()
      const untagged: TaskRecord[] = []
      const closedItems: TaskRecord[] = []
      const ignoredItems: TaskRecord[] = []
      for (const task of sortedTasks) {
        if (!showArchived && task.userMarks?.ignoredAt !== undefined) {
          ignoredItems.push(task)
          continue
        }
        if (!showArchived && task.phase === 'closed') {
          closedItems.push(task)
          continue
        }
        let addedTag = false
        for (const tag of task.tags) {
          const clean = tag.name.trim()
          if (!clean) continue
          const arr = byTag.get(clean) ?? []
          arr.push(task)
          byTag.set(clean, arr)
          addedTag = true
        }
        if (!addedTag) {
          untagged.push(task)
        }
      }
      const tagGroups: RenderedGroup[] = [...byTag.entries()]
        .sort(([a, itemsA], [b, itemsB]) => (itemsB.length !== itemsA.length ? itemsB.length - itemsA.length : a.localeCompare(b)))
        .map(([tagName, items]) => ({
          key: `tag:${tagName}`,
          label: `#${tagName}`,
          kind: 'tag' as const,
          items,
        }))
      if (untagged.length > 0) {
        tagGroups.push({
          key: '__untagged__',
          label: tr(locale, 'untagged'),
          kind: 'tag' as const,
          items: untagged,
        })
      }
      if (closedItems.length > 0) {
        tagGroups.push({
          key: 'closed',
          label: locale === 'zh' ? '已收尾' : 'Completed',
          kind: 'status' as const,
          phase: 'closed',
          items: closedItems,
        })
      }
      if (ignoredItems.length > 0) {
        tagGroups.push({
          key: 'ignored',
          label: tr(locale, 'ignoredSection'),
          kind: 'tag' as const,
          items: ignoredItems,
        })
      }
      return tagGroups
    }

    // groupBy === 'workspace'
    const workspaceGroups = new Map<
      string,
      { key: string; label: string; path?: string; workspaceId?: string; isActive: boolean; items: TaskRecord[] }
    >()
    for (const task of sortedTasks) {
      const pathKey = task.workspacePath ? pathComparisonKey(task.workspacePath) : ''
      const key = pathKey ? `path:${pathKey}` : task.workspaceId || '__unbound__'
      const existing = workspaceGroups.get(key)
      const isActive = isPathActive(task.workspacePath)
      if (existing) {
        existing.items.push(task)
        if (!existing.workspaceId && task.workspaceId) existing.workspaceId = task.workspaceId
      } else {
        const badge = formatWorkspaceBadge(task, tr(locale, 'noWorkspace'))
        workspaceGroups.set(key, {
          key,
          label: badge.isUnbound ? tr(locale, 'noWorkspace') : badge.label,
          path: task.workspacePath,
          workspaceId: task.workspaceId,
          isActive,
          items: [task],
        })
      }
    }
    return [...workspaceGroups.values()]
      .sort((a, b) => {
        if (a.isActive !== b.isActive) return a.isActive ? -1 : 1
        if (a.key === '__unbound__') return 1
        if (b.key === '__unbound__') return -1
        return a.label.localeCompare(b.label)
      })
      .map((g) => ({
        key: g.key,
        label: g.label,
        kind: 'workspace' as const,
        workspacePath: g.path,
        workspaceId: g.workspaceId,
        items: g.items,
      }))
  }, [groupBy, locale, sortedTasks, activeWorkspacePaths, showArchived, laterCount])

  const visibleOrderedIds = useMemo(() => {
    const out: string[] = []
    const seen = new Set<string>()
    for (const group of groups) {
      if (collapsedGroups[group.key]) continue
      for (const item of group.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id)
          out.push(item.id)
        }
      }
    }
    return out
  }, [groups, collapsedGroups])

  useEffect(() => {
    const visible = new Set(visibleOrderedIds)
    setSelectedPlans((prev) => {
      if (prev.size === 0) return prev
      const next = new Map([...prev].filter(([id]) => visible.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [visibleOrderedIds])

  const chosen = tasks.filter(t => selectedPlans.has(t.id))
  const hasLater = chosen.some(t => t.userMarks?.laterAt !== undefined)
  const allLater = hasLater && chosen.every(t => t.userMarks?.laterAt !== undefined)
  const batchLocked = chosen.some(t => hasOpenExecution(t) || t.subgoals.some(step => step.status === 'verifying'))

  const emptyWorkspaces = useMemo(() => {
    if (groupBy !== 'workspace' || hasActiveFilter) return []
    const coveredWsIds = new Set(groups.map((g) => g.workspaceId).filter(Boolean))
    const coveredPathKeys = new Set(
      groups.map((g) => (g.workspacePath ? pathComparisonKey(g.workspacePath) : '')).filter(Boolean),
    )
    return workspaces.filter((ws) => {
      if (coveredWsIds.has(ws.id)) return false
      const folders = collectWorkspaceFolders(ws)
      if (folders.length === 0) return true
      return !folders.some((fp) => coveredPathKeys.has(pathComparisonKey(fp)))
    })
  }, [groupBy, hasActiveFilter, groups, workspaces])

  const handleRowCheckClick = (e: React.MouseEvent, taskId: string) => {
    e.stopPropagation()
    if (e.shiftKey && lastAnchorId) {
      const a = visibleOrderedIds.indexOf(lastAnchorId)
      const b = visibleOrderedIds.indexOf(taskId)
      if (a !== -1 && b !== -1) {
        const start = Math.min(a, b)
        const end = Math.max(a, b)
        setSelectedPlans((prev) => {
          const next = new Map(prev)
          for (let i = start; i <= end; i += 1) {
            const id = visibleOrderedIds[i]
            if (!next.has(id)) next.set(id, plans.get(id))
          }
          return next
        })
        setLastAnchorId(taskId)
        return
      }
    }
    setSelectedPlans((prev) => {
      const next = new Map(prev)
      if (next.has(taskId)) next.delete(taskId)
      else next.set(taskId, plans.get(taskId))
      return next
    })
    setLastAnchorId(taskId)
  }

  const handleToggleSelectGroup = (items: TaskRecord[]) => {
    if (items.length === 0) return
    const allSelected = items.every((t) => selectedPlans.has(t.id))
    setSelectedPlans((prev) => {
      const next = new Map(prev)
      for (const item of items) {
        if (allSelected) next.delete(item.id)
        else if (!next.has(item.id)) next.set(item.id, plans.get(item.id))
      }
      return next
    })
  }

  const runBatch = async (
    action: BatchTaskAction,
    extra: {
      subPhase?: 'ready' | 'backlog'
      priority?: TaskPriority
      workspaceId?: string | null
      workspacePath?: string | null
    } = {},
  ) => {
    const taskIds = [...selectedPlans.keys()]
    if (taskIds.length === 0) return
    const approving = action === 'set_sub_phase' && extra.subPhase === 'ready'
    const changesPlan = action !== 'pin' && action !== 'unpin' && action !== 'set_priority'
    setDeleteSelection(undefined)
    if (changesPlan && detailDirty && selectedTask && selectedPlans.has(selectedTask.id)) {
      onToast(tr(locale, 'savePlanFirst'))
      return
    }
    if (action === 'archive' || action === 'unarchive' || action === 'delete') {
      keepBoardFocus(batchBar.current?.closest<HTMLElement>('.board-shell') ?? null)
    }
    setBatchBusy(true)
    try {
      const res = await boardApi.batchTasks({
        taskIds, action, ...extra,
        ...(changesPlan ? { planReceipts: Object.fromEntries(selectedPlans) } : {}),
      })
      await onTaskUpdated()
      if (changesPlan) setSelectedPlans(new Map())
      if (action === 'archive' && res.tasks?.length && onPushUndo) {
        onPushUndo(undoArchive(res.tasks))
        onToast(tr(locale, 'archiveCards'), { canUndo: true })
        return
      }
      if (approving && res.skippedIds.length) {
        onToast(locale === 'zh'
          ? `已批准 ${res.affectedIds.length} 项，另有 ${res.skippedIds.length} 项请逐张审校`
          : `Approved ${res.affectedIds.length}. Review ${res.skippedIds.length} individually.`)
        return
      }
      onToast(
        locale === 'zh'
          ? `批量操作已更新 ${res.affectedIds.length} 项`
          : `Updated ${res.affectedIds.length} item(s)`,
      )
    } catch (err) {
      if (err instanceof Error && /approval-changed|task-not-found/.test(err.message)) {
        setSelectedPlans(new Map())
        onToast(locale === 'zh' ? '已选任务有变化，本次未修改。请重新勾选。'
          : 'Selected tasks have changed. Nothing was updated. Select the tasks again.')
        await onTaskUpdated()
      } else onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setBatchBusy(false)
    }
  }

  const handleMasterKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isEditableElement(e.target)) return
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    if (visibleOrderedIds.length === 0) return
    e.preventDefault()
    const idx = selectedTask ? visibleOrderedIds.indexOf(selectedTask.id) : -1
    if (e.key === 'ArrowDown') {
      const nextIdx = idx === -1 ? 0 : Math.min(visibleOrderedIds.length - 1, idx + 1)
      onSelectTask(visibleOrderedIds[nextIdx])
    } else {
      const nextIdx = idx === -1 ? visibleOrderedIds.length - 1 : Math.max(0, idx - 1)
      onSelectTask(visibleOrderedIds[nextIdx])
    }
  }

  const renderTaskRow = (task: TaskRecord, keyPrefix = '') => {
    const inLater = task.userMarks?.laterAt !== undefined
    const isSelected = selectedTask?.id === task.id
    const isChecked = selectedPlans.has(task.id)
    const isPinned = Boolean(task.userMarks?.pinnedAt)
    const isCurrentChat = Boolean(currentConversationTaskIds?.has(task.id))
    const needsPerm = requiresPermissionConfirmation(task, sessionDefaultPermission)
    const staleInputs = researchNeedsCheck(task)
    const canToggle = !showArchived && !inLater && !hasPendingPersonalWork(task) && (!staleInputs || task.phase === 'closed') && !needsPerm && !hasOpenExecution(task) && task.phase !== 'active'
    const dueInfo = task.dueAt !== undefined && task.phase !== 'closed' ? formatShortDue(task.dueAt, now, locale) : null
    const wsBadge = formatWorkspaceBadge(task, '')
    const schedMeta = groupBy === 'schedule' ? formatScheduleMeta(task, locale) : ''
    const subtitleParts: string[] = []
    if (task.research?.group) subtitleParts.push((locale === 'zh' ? '主线' : 'Main task') + ' · ' +
      (task.researchBranches?.filter((b) => b.subPhase === 'done').length ?? 0) + '/' + (task.researchBranches?.length ?? 0))
    if (task.parentTaskId) subtitleParts.push(locale === 'zh' ? '支线' : 'Branch')
    if (schedMeta) subtitleParts.push(schedMeta)
    if (dueInfo) subtitleParts.push(dueInfo.text)
    if (task.subgoalRollup.total > 0) subtitleParts.push(`${task.subgoalRollup.done}/${task.subgoalRollup.total}`)
    if (groupBy !== 'workspace' && wsBadge.label) subtitleParts.push(wsBadge.label)
    if (groupBy !== 'status' && task.phase === 'todo' && !onToggleTodoSubPhase) {
      subtitleParts.push(formatPhaseLabel(task.phase, locale))
    }
    const listStatusMeta = resolveListStatusMeta(task, locale)
    const cleanBlocked =
      task.blockedReason && !isSystemReviewBoilerplate(task.blockedReason) ? task.blockedReason : ''
    const cleanNext = task.nextAction && !isSystemReviewBoilerplate(task.nextAction) ? task.nextAction : ''
    const cleanDesc = firstLinePreview(task.description)
    if (cleanBlocked || cleanNext || cleanDesc) subtitleParts.push(cleanBlocked || cleanNext || cleanDesc)

    return (
      <div
        key={`${keyPrefix}${task.id}`}
        className={`list-row${isSelected ? ' is-selected' : ''}${isChecked ? ' is-checked' : ''}${isCurrentChat ? ' is-current-session' : ''}`}
        {...row(task)}
        onClick={() => onSelectTask(task.id)}
        data-testid={`task-card-${task.id}`}
      >
        <div className="list-row-body">
          <input
            type="checkbox"
            className={`list-row-check${selectedPlans.size > 0 || isChecked ? ' is-visible' : ''}`}
            checked={isChecked}
            onChange={() => {}}
            onClick={(e) => handleRowCheckClick(e, task.id)}
            aria-label={`Select ${task.title}`}
          />
          <button
            type="button"
            className="status-icon-btn"
            disabled={!canToggle}
            aria-label={task.phase === 'closed' ? tr(locale, 'restore') : tr(locale, isPersonalRound(task) ? 'completeRound' : 'approvePass')}
            onClick={(e) => {
              e.stopPropagation()
              if (canToggle) onToggleManualComplete(task)
            }}
            style={{ marginTop: 1 }}
          >
            <StatusGlyph phase={task.phase} subPhase={task.subPhase} size={14} />
          </button>

          <div className="list-row-text">
            <div className="list-row-title row-wrap" style={{ gap: 6 }}>
              <span>{task.title}</span>
              {staleInputs && <span className="input-warning-pill">{locale === 'zh' ? '输入已变化' : 'Inputs changed'}</span>}
              {isCurrentChat && (
                <span className="current-session-pill" data-testid={`current-session-pill-${task.id}`}>
                  {tr(locale, 'currentSessionBadge')}
                </span>
              )}
            </div>
            {(subtitleParts.length > 0 || task.schedule || task.reminderAt !== undefined) && (
              <div className="list-row-meta">
                <ScheduleMicroBadge task={task} locale={locale} now={now} />
                {subtitleParts.length > 0 && (
                  <span className="subtitle-ellipsis" title={subtitleParts.join(' · ')}>
                    {subtitleParts.join(' · ')}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="list-row-actions" onClick={(e) => e.stopPropagation()}>
          {selectedPlans.size === 0 && <CardTools task={task} />}
          {inLater && !showArchived && <><span className="list-subphase-pill is-backlog">{tr(locale, 'laterPool')}</span><ReturnToQueue task={task} /></>}
          {!inLater && !showArchived && groupBy === 'schedule' && task.schedule && (
            <button
              type="button"
              role="switch"
              aria-checked={task.schedule.enabled}
              aria-label={
                locale === 'zh'
                  ? task.schedule.enabled
                    ? '暂停定时调度'
                    : '启用定时调度'
                  : task.schedule.enabled
                    ? 'Pause schedule'
                    : 'Enable schedule'
              }
              className={`list-schedule-switch${task.schedule.enabled ? ' is-on' : ''}`}
              onClick={() => {
                void boardApi
                  .setSchedule(task.id, { enabled: !task.schedule!.enabled }, task.scheduleReceipt)
                  .then(() => onTaskUpdated())
                  .catch((err: unknown) => {
                    if (err instanceof Error && err.message.includes('schedule-changed')) {
                      onToast(tr(locale, 'scheduleChanged'))
                      void onTaskUpdated()
                    } else onToast(err instanceof Error ? err.message : String(err))
                  })
              }}
            >
              <span className="list-schedule-knob" />
            </button>
          )}
          {listStatusMeta && (
            <span
              className={`list-status-pill ${listStatusMeta.cls}`}
              data-testid={`list-status-pill-${task.id}`}
            >
              {listStatusMeta.label}
            </span>
          )}
          {!inLater && !showArchived && task.phase === 'todo' && task.subPhase === 'idea' && (
            <button type="button" className="list-subphase-pill is-draft" onClick={() => onSelectTask(task.id)}>
              {locale === 'zh' ? '💡 想法' : '💡 Idea'}
            </button>
          )}
          {!inLater && !showArchived && task.phase === 'todo' && task.subPhase !== 'idea' && onToggleTodoSubPhase && (
            <button
              type="button"
              className={`list-subphase-pill${
                task.subPhase === 'backlog' ? ' is-backlog' : task.subPhase === 'draft' ? ' is-draft' : ' is-ready'
              }`}
              onClick={() => onToggleTodoSubPhase(task)}
              title={
                task.subPhase === 'draft'
                  ? locale === 'zh'
                    ? '审校通过，移入 Ready'
                    : 'Approve draft to Ready'
                  : task.subPhase === 'backlog'
                    ? 'Switch to Ready'
                    : 'Move to Backlog'
              }
              data-testid={`toggle-subphase-${task.id}`}
            >
              {task.subPhase === 'backlog'
                ? 'Backlog'
                : task.subPhase === 'draft'
                  ? tr(locale, 'draftBadge')
                  : locale === 'zh'
                    ? '就绪'
                    : 'Ready'}
            </button>
          )}
          {!showArchived && <SaveAsTemplate task={task} locale={locale} onToast={onToast} compact />}
          {!inLater && !showArchived && onTogglePin && (
            <button
              type="button"
              className={`focus-pin-btn${isPinned ? ' is-pinned' : ''}`}
              aria-label={isPinned ? (locale === 'zh' ? '取消星标' : 'Unstar') : (locale === 'zh' ? '星标置顶' : 'Star')}
              title={isPinned ? tr(locale, 'unpinFromFocus') : tr(locale, 'pinToFocus')}
              onClick={() => onTogglePin(task.id, !isPinned)}
            >
              <Star size={12} fill={isPinned ? 'currentColor' : 'none'} />
            </button>
          )}
          {task.priority === 'urgent' && (
            <span className="prio-chip is-urgent" title={locale === 'zh' ? '紧急' : 'Urgent'}>
              <ChevronsUp size={13} aria-hidden="true" />
            </span>
          )}
          {task.priority === 'high' && (
            <span className="prio-chip" title={locale === 'zh' ? '高优先级' : 'High priority'}>
              <ChevronUp size={13} aria-hidden="true" />
            </span>
          )}
        </div>
      </div>
    )
  }

  // Narrow viewport drill-down: show inline detail when selected
  if (isNarrow && selectedTask) {
    return (
      <div className="list-master-detail is-narrow" data-testid="list-view">
        <div className="list-detail-pane">
          <TaskDetailView
            key={selectedTask.id}
            task={selectedTask}
            allTasks={allTasks ?? tasks}
            locale={locale}
            workspaces={workspaces}
            recentConversations={recentConversations}
            sessionDefaultPermission={sessionDefaultPermission}
            autoOpenSession={autoOpenSession}
            defaultTimeZone={defaultTimeZone}
            isCurrentConversation={Boolean(currentConversationTaskIds?.has(selectedTask.id))}
            variant="inline"
            showBackButton
            backLabel={locale === 'zh' ? '返回列表' : 'Back to List'}
            onSelectTaskId={(id) => onSelectTask(id)}
            onDeriveFollowUp={onDeriveFollowUp}
            onDirtyChange={onDirtyChange}
            onPushUndo={onPushUndo}
            onClose={() => onSelectTask(null)}
            onTaskUpdated={onTaskUpdated}
            onToast={onToast}
          />
        </div>
      </div>
    )
  }

  return (
    <div
      className={`list-master-detail${isNarrow ? ' is-narrow' : ''}${!isNarrow && !selectedTask ? ' has-no-selection' : ''}`}
      data-testid="list-view"
    >
      <div
        className="list-master-pane"
        tabIndex={0}
        onKeyDown={handleMasterKeyDown}
        data-testid="list-master-pane"
      >
        <div className="list-pane-toolbar">
          <div className="list-toolbar-top">
            <span className="text-muted tabular-nums" style={{ fontSize: 11.5 }}>
              {cardCount}
            </span>
            <PopoverMenu
              compact
              testId="list-sort-select"
              ariaLabel={locale === 'zh' ? '排序方式' : 'Sort by'}
              value={sortBy}
              options={[
                { value: 'updated', label: tr(locale, 'sortUpdated') },
                { value: 'due', label: tr(locale, 'sortDue') },
                { value: 'priority', label: tr(locale, 'sortPriority') },
                { value: 'created', label: tr(locale, 'sortCreated') },
              ]}
              onChange={(val) => setSortBy(val as ListSortBy)}
            />
          </div>
          <div className="list-group-switch">
            <button
              type="button"
              className={`list-switch-btn${groupBy === 'workspace' ? ' is-active' : ''}`}
              onClick={() => onChangeGroupBy('workspace')}
            >
              {tr(locale, 'groupByWorkspace')}
            </button>
            <button
              type="button"
              className={`list-switch-btn${groupBy === 'track' ? ' is-active' : ''}`}
              onClick={() => onChangeGroupBy('track')}
            >
              {tr(locale, 'groupByTrack')}
            </button>
            <button
              type="button"
              className={`list-switch-btn${groupBy === 'status' ? ' is-active' : ''}`}
              onClick={() => onChangeGroupBy('status')}
            >
              {tr(locale, 'groupByStatus')}
            </button>
            <button
              type="button"
              className={`list-switch-btn${groupBy === 'schedule' ? ' is-active' : ''}`}
              onClick={() => onChangeGroupBy('schedule')}
            >
              {tr(locale, 'groupBySchedule')}
            </button>
            <button
              type="button"
              className={`list-switch-btn${groupBy === 'tag' ? ' is-active' : ''}`}
              onClick={() => onChangeGroupBy('tag')}
            >
              {tr(locale, 'groupByTag')}
            </button>
          </div>
        </div>

        <div className="list-groups-scroll">
          {groups.length === 0 && emptyWorkspaces.length === 0 && (
            <div className="empty-hint">{tr(locale, 'emptyNone')}</div>
          )}

          {groups.map((group) => {
            const isCollapsed = Boolean(collapsedGroups[group.key])
            const allGroupSelected = group.items.length > 0 && group.items.every((t) => selectedPlans.has(t.id))
            return (
              <div key={group.key} className="list-group">
                <div
                  className="list-group-header"
                  style={{ cursor: 'pointer' }}
                  onClick={() => toggleGroup(group.key)}
                >
                  <span className="list-group-title-wrap">
                    {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    {group.kind === 'workspace' && (
                      <FolderGit2 size={12} style={{ color: 'var(--agy-muted-fg)' }} />
                    )}
                    {group.kind === 'track' && (
                      <Layers size={12} style={{ color: 'var(--agy-muted-fg)' }} />
                    )}
                    {group.kind === 'status' && group.phase && (
                      <StatusGlyph
                        phase={group.phase}
                        subPhase={group.subPhase}
                        size={13}
                        animate={group.items.length > 0}
                      />
                    )}
                    {group.kind === 'schedule' && group.scheduleKey && (
                      <span aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center' }}>
                        {renderScheduleBucketIcon(group.scheduleKey)}
                      </span>
                    )}
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {group.label}
                    </span>
                    <span className="kanban-count-pill tabular-nums">{group.items.length}</span>
                  </span>

                  <div className="row-wrap" style={{ gap: 4, flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                    {group.items.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost list-group-select-btn"
                        onClick={() => {
                          if (isCollapsed) toggleGroup(group.key)
                          handleToggleSelectGroup(group.items)
                        }}
                      >
                        {allGroupSelected ? tr(locale, 'deselectAllGroup') : tr(locale, 'selectAllGroup')}
                      </button>
                    )}
                    {group.kind === 'workspace' && (
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost"
                        title={tr(locale, 'newTask')}
                        onClick={() => onCreateInWorkspace(group.workspacePath, group.workspaceId)}
                      >
                        <Plus size={11} />
                      </button>
                    )}
                  </div>
                </div>

                {!isCollapsed && (
                  <div className="list-group-items">
                    {group.items.length === 0 ? (
                      <div className="text-muted" style={{ padding: '4px 10px', fontSize: 11.5 }}>
                        {tr(locale, 'emptyNone')}
                      </div>
                    ) : (
                      group.items.map((t) => renderTaskRow(t, `${group.key}::`))
                    )}
                  </div>
                )}
              </div>
            )
          })}

          {groupBy === 'workspace' && emptyWorkspaces.length > 0 && (
            <div className="list-group">
              <button
                type="button"
                className="list-group-header"
                onClick={() => setShowOtherWorkspaces((v) => !v)}
              >
                <span className="row-wrap">
                  {showOtherWorkspaces ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <span>{tr(locale, 'otherWorkspaces')}</span>
                  <span className="kanban-section-count">{emptyWorkspaces.length}</span>
                </span>
              </button>
              {showOtherWorkspaces && (
                <div className="list-group-items">
                  {emptyWorkspaces.map((ws) => {
                    const folders = collectWorkspaceFolders(ws)
                    return (
                      <div key={ws.id} className="list-row" style={{ cursor: 'default' }}>
                        <div className="list-row-body">
                          <FolderGit2 size={13} style={{ color: 'var(--agy-muted-fg)', marginTop: 2 }} />
                          <div className="list-row-text">
                            <div className="list-row-title">{ws.name}</div>
                            {ws.rootPath && <div className="list-row-meta">{ws.rootPath}</div>}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={() => onCreateInWorkspace(folders[0] || ws.rootPath, ws.id)}
                        >
                          <Plus size={11} />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky Bottom Batch Action Bar */}
        {selectedPlans.size > 0 && (
          <div ref={batchBar} className="list-batch-bar" data-testid="list-batch-bar" data-confirming-delete={confirmBatchDelete || undefined}>
            <div className="list-batch-summary">
              <strong className="tabular-nums">
                {locale === 'zh' ? `已选 ${selectedPlans.size} 项` : `${selectedPlans.size} selected`}
              </strong>
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                onClick={() => {
                  setSelectedPlans(new Map())
                }}
              >
                {tr(locale, 'cancel')}
              </button>
            </div>
            <div className="list-batch-actions">
              {!showArchived && (allLater || chosen.every(t => canMoveToLater(t, now))) && (
                <button type="button" className="btn btn-xs" disabled={batchBusy || batchLocked} aria-keyshortcuts="L"
                  onClick={() => void runBatch(allLater ? 'return_to_queue' : 'move_later')}>
                  {tr(locale, allLater ? 'returnQueue' : 'moveLater')}
                </button>
              )}
              {!showArchived && !hasLater && <>
              <button
                type="button"
                className="btn btn-xs"
                disabled={batchBusy}
                onClick={() => void runBatch('pin')}
              >
                <Star size={11} />
                <span>{locale === 'zh' ? '★ 聚焦' : '★ Pin'}</span>
              </button>
              <button
                type="button"
                className="btn btn-xs"
                disabled={batchBusy}
                onClick={() => void runBatch('set_sub_phase', { subPhase: 'ready' })}
              >
                {locale === 'zh' ? '设 Ready' : 'Set Ready'}
              </button>
              <button
                type="button"
                className="btn btn-xs"
                disabled={batchBusy}
                onClick={() => void runBatch('set_sub_phase', { subPhase: 'backlog' })}
              >
                {locale === 'zh' ? '设 Backlog' : 'Set Backlog'}
              </button>
              <PopoverMenu
                compact
                ariaLabel={locale === 'zh' ? '批量工作区' : 'Batch workspace'}
                value={batchWsVal}
                disabled={batchBusy}
                options={[
                  { value: '', label: locale === 'zh' ? '工作区 ▾' : 'Workspace ▾' },
                  { value: '__unbound__', label: tr(locale, 'unboundBadge') },
                  ...workspaces.map((ws) => ({ value: ws.id, label: ws.name })),
                ]}
                onChange={(val) => {
                  setBatchWsVal('')
                  if (!val) return
                  if (val === '__unbound__') {
                    void runBatch('set_workspace', { workspaceId: null, workspacePath: null })
                  } else {
                    const ws = workspaces.find((w) => w.id === val)
                    void runBatch('set_workspace', {
                      workspaceId: val,
                      workspacePath: ws?.rootPath ?? null,
                    })
                  }
                }}
              />
              <PopoverMenu
                compact
                ariaLabel={locale === 'zh' ? '批量优先级' : 'Batch priority'}
                value={batchPrioVal}
                disabled={batchBusy}
                options={[
                  { value: '', label: locale === 'zh' ? '优先级 ▾' : 'Priority ▾' },
                  ...(['urgent', 'high', 'normal', 'low'] as const).map((p) => ({
                    value: p,
                    label: formatPriorityLabel(p, locale),
                  })),
                ]}
                onChange={(val) => {
                  setBatchPrioVal('')
                  if (!val) return
                  void runBatch('set_priority', { priority: val as TaskPriority })
                }}
              />
              </>}
              <button
                type="button"
                className="btn btn-xs"
                disabled={batchBusy || batchLocked}
                aria-keyshortcuts="E"
                onClick={() => void runBatch(showArchived ? 'unarchive' : 'archive')}
              >
                <Archive size={11} />
                <span>{tr(locale, showArchived ? 'restore' : 'archive')}</span>
              </button>
              <button
                type="button"
                className={`btn btn-xs ${confirmBatchDelete ? 'btn-danger' : ''}`}
                disabled={batchBusy || batchLocked}
                onClick={() => {
                  if (!confirmBatchDelete) {
                    setDeleteSelection(selectedPlans)
                    return
                  }
                  void runBatch('delete')
                }}
              >
                <Trash2 size={11} />
                <span>
                  {confirmBatchDelete
                    ? locale === 'zh'
                      ? '确认删除'
                      : 'Confirm Delete'
                    : tr(locale, 'delete')}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Right Master-Detail Pane on Wide / Medium (hidden cleanly via CSS when no task selected) */}
      {!isNarrow && (
        <div className="list-detail-pane">
          {selectedTask ? (
            <TaskDetailView
              key={selectedTask.id}
              task={selectedTask}
              allTasks={allTasks ?? tasks}
              locale={locale}
              workspaces={workspaces}
              recentConversations={recentConversations}
              sessionDefaultPermission={sessionDefaultPermission}
              autoOpenSession={autoOpenSession}
              defaultTimeZone={defaultTimeZone}
              isCurrentConversation={Boolean(currentConversationTaskIds?.has(selectedTask.id))}
              variant="inline"
              showBackButton={false}
              onSelectTaskId={(id) => onSelectTask(id)}
              onDeriveFollowUp={onDeriveFollowUp}
              onDirtyChange={onDirtyChange}
              onPushUndo={onPushUndo}
              onClose={() => onSelectTask(null)}
              onTaskUpdated={onTaskUpdated}
              onToast={onToast}
            />
          ) : (
            <div className="list-detail-empty">
              <span>{tr(locale, 'selectTaskHint')}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
