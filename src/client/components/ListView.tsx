import { TaskWorkspace } from './TaskWorkspace.tsx'
import { useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ChevronRight,
  Circle,
  Clock,
  FolderGit2,
  Layers,
  PauseCircle,
  Plus,
  Repeat,
} from 'lucide-react'
import { isSystemReviewBoilerplate } from '../../core/review-receipt.ts'
import {
  type DiscoveredConversation,
  type TaskPermission,
  type TaskRecord,
  type WorkspaceRecord,
} from '../../core/types.ts'
import { isPathEqualOrInside, pathComparisonKey } from '../../core/workspace.ts'
import { taskLocked } from '../organization.ts'
import { CardOrganizer, ReturnToQueue, useOrganizer } from './CardOrganizer.tsx'
import { boardApi } from '../api.ts'
import { tr, type Locale } from '../i18n.ts'
import { isEditableElement, type UndoActionEntry } from '../shortcuts.ts'
import { collectWorkspaceFolders, firstLinePreview, formatWorkspaceBadge } from '../utils.ts'
import {
  classifyScheduleBucket,
  classifyStatusBucket,
  sortListTasks,
  type ListSortBy,
  type ScheduleBucketKey,
  type StatusBucketKey,
} from '../viewFilters.ts'
import { TaskCard } from './TaskCard.tsx'
import { Fold } from './CollectionMotion.tsx'
import { useGroupChoices } from './TaskGroup.tsx'
import { StatusGlyph } from './StatusGlyph.tsx'
import { SaveAsTemplate } from './ResearchBrief.tsx'
import { PopoverMenu } from './PopoverMenu.tsx'
import { TaskDetailView } from './TaskDetailDrawer.tsx'

export type ListGroupBy = 'workspace' | 'track' | 'status' | 'schedule' | 'tag'

interface ListViewProps {
  boardRevision?: number
  tasks: TaskRecord[]
  allTasks?: readonly TaskRecord[]
  workspaces: WorkspaceRecord[]
  recentConversations: DiscoveredConversation[]
  activeWorkspacePaths: string[]
  hasActiveFilter: boolean
  searching?: boolean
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

// Standalone panes use the same selection, shortcuts and receipt guards as the full board.
export function ListView(props: ListViewProps) {
  const organizer = useOrganizer()
  const ref = useRef<HTMLDivElement>(null)
  if (organizer) return <ListPane {...props} />
  return <div ref={ref} className="list-host" tabIndex={-1}>
    <CardOrganizer boardRef={ref} detail={props.selectedTask} locale={props.locale} tasks={props.tasks}
      now={props.now} scope={String(props.showArchived)} list archived={props.showArchived}
      workspaces={props.workspaces} onUndo={props.onPushUndo} onToast={props.onToast} onChanged={props.onTaskUpdated}
      hasPendingEdit={id => {
        if (!props.detailDirty || id !== props.selectedTask?.id) return false
        props.onToast(tr(props.locale, 'savePlanFirst'))
        return true
      }}>
      <ListPane {...props} />
    </CardOrganizer>
  </div>
}
function ListPane({
  boardRevision,
  tasks,
  allTasks,
  workspaces,
  recentConversations,
  activeWorkspacePaths,
  hasActiveFilter,
  searching,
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
  onDirtyChange,
  onPushUndo,
  onTaskUpdated,
  onToast,
}: ListViewProps) {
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
  const currentGroups = useGroupChoices(searching, { closed: true, unscheduled: true, ignored: true })
  const archiveGroups = useGroupChoices(searching)
  const [collapsedGroups, setCollapsedGroups] = showArchived ? archiveGroups : currentGroups
  const [showOtherWorkspaces, setShowOtherWorkspaces] = useState(false)
  const organizer = useOrganizer()!
  const selectedPlans = organizer.selection
  const eligible = tasks.filter(t => !taskLocked(t))
  const countSelected = (items: TaskRecord[]) => items.filter(task => selectedPlans?.has(task.id)).length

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

  const handleMasterKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (selectedPlans || isEditableElement(e.target)) return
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
    const isSelected = !selectedPlans && selectedTask?.id === task.id
    const isCurrentChat = Boolean(currentConversationTaskIds?.has(task.id))
    const schedMeta = groupBy === 'schedule' ? formatScheduleMeta(task, locale) : ''
    const subtitleParts: string[] = []
    if (task.research?.group) subtitleParts.push((locale === 'zh' ? '主线' : 'Main task') + ' · ' +
      (task.researchBranches?.filter((b) => b.subPhase === 'done').length ?? 0) + '/' + (task.researchBranches?.length ?? 0))
    if (task.parentTaskId) subtitleParts.push(locale === 'zh' ? '支线' : 'Branch')
    if (schedMeta) subtitleParts.push(schedMeta)
    if (task.subgoalRollup.total > 0) subtitleParts.push(`${task.subgoalRollup.done}/${task.subgoalRollup.total}`)
    const cleanBlocked =
      task.blockedReason && !isSystemReviewBoilerplate(task.blockedReason) ? task.blockedReason : ''
    const cleanNext = task.nextAction && !isSystemReviewBoilerplate(task.nextAction) ? task.nextAction : ''
    const cleanDesc = firstLinePreview(task.description)
    if (cleanBlocked || cleanNext || cleanDesc) subtitleParts.push(cleanBlocked || cleanNext || cleanDesc)

    return (
      <TaskCard key={keyPrefix + task.id} task={task} surface="list" selected={isSelected}
        isCurrentConversation={isCurrentChat} sessionDefaultPermission={sessionDefaultPermission}
        showWorkspaceTag={groupBy !== 'workspace'} groupedByStatus={groupBy === 'status'}
        locale={locale} now={now} onOpen={onSelectTask} onToggleManualComplete={onToggleManualComplete}
        onTogglePin={onTogglePin} ledger={subtitleParts.join(' · ')} suppressSchedule={!!schedMeta}
        utilities={<>
          {inLater && !showArchived && <ReturnToQueue task={task} />}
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
        </>} />
    )
  }

  return (
    <TaskWorkspace taskId={selectedTask?.id} list narrow={isNarrow} detail={selectedTask ? (
      <TaskDetailView
        key={selectedTask.id}
        boardRevision={boardRevision}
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
    ) : <span>{tr(locale, 'selectTaskHint')}</span>}>
      <div
        className="list-master-pane"
        tabIndex={0}
        onKeyDown={handleMasterKeyDown}
        data-testid="list-master-pane"
      >
        <div className="list-pane-toolbar">
          <div className="list-toolbar-top">
            <div className="list-count-actions">
              {!selectedPlans && eligible.length > 0 && <button type="button" className="list-select-all"
                title={locale === 'zh' ? '选择当前筛选结果，含折叠的分组' : 'Select all filtered tasks, including collapsed groups'}
                disabled={organizer.busy} onClick={e => { e.currentTarget.closest<HTMLElement>('.list-master-pane')?.focus({ preventScroll: true }); organizer.toggleGroup(tasks) }}>
                {locale === 'zh' ? '全选 ' + eligible.length + ' 项' : 'Select all ' + eligible.length}
              </button>}
              <span className="list-count-text">{selectedPlans
                ? (locale === 'zh' ? '可跨组勾选，折叠后保留选择' : 'Select across groups. Folding keeps your selection.')
                : cardCount}</span>
            </div>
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
            const checkedCount = countSelected(group.items)
            const selectableCount = group.items.filter(t => !taskLocked(t)).length
            const allGroupSelected = checkedCount === selectableCount
            return (
              <div key={group.key} className="list-group">
                <div className="list-group-header">
                  <button type="button" className="list-group-title-wrap" aria-expanded={!isCollapsed}
                    onClick={() => toggleGroup(group.key)}>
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
                    <span className="kanban-count-pill tabular-nums">{checkedCount > 0 && <>{checkedCount}/</>}{group.items.length}</span>
                    <ChevronRight className="group-caret" size={14} />
                  </button>

                  <div className="row-wrap" style={{ gap: 4, flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                    {selectableCount > 0 && (
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost list-group-select-btn"
                        disabled={organizer.busy}
                        title={group.label}
                        aria-pressed={checkedCount && !allGroupSelected ? 'mixed' : allGroupSelected}
                        onClick={() => organizer.toggleGroup(group.items)}
                      >
                        {allGroupSelected ? tr(locale, 'deselectAllGroup') : tr(locale, 'selectAllGroup')}
                      </button>
                    )}
                    {group.kind === 'workspace' && !showArchived && !selectedPlans && (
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

                <Fold open={!isCollapsed}>
                  <div className="list-group-items">
                    {group.items.length === 0 ? (
                      <div className="text-muted" style={{ padding: '4px 10px', fontSize: 11.5 }}>
                        {tr(locale, 'emptyNone')}
                      </div>
                    ) : (
                      group.items.map((t) => renderTaskRow(t, `${group.key}::`))
                    )}
                  </div>
                </Fold>
              </div>
            )
          })}

          {!showArchived && !selectedPlans && groupBy === 'workspace' && emptyWorkspaces.length > 0 && (
            <div className="list-group">
              <div className="list-group-header">
                <button type="button" className="list-group-title-wrap" aria-expanded={showOtherWorkspaces}
                  onClick={() => setShowOtherWorkspaces(v => !v)}>
                  <FolderGit2 size={12} />
                  <span>{tr(locale, 'otherWorkspaces')}</span>
                  <span className="kanban-count-pill tabular-nums">{emptyWorkspaces.length}</span>
                  <ChevronRight className="group-caret" size={14} />
                </button>
              </div>
              <Fold open={showOtherWorkspaces}>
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
              </Fold>
            </div>
          )}
        </div>

      </div>

    </TaskWorkspace>
  )
}
