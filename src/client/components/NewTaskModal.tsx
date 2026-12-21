import { useMemo, useState } from 'react'
import { CalendarClock, ChevronRight, Clock, GitCommitHorizontal, Repeat, X } from 'lucide-react'
import { parseFreezeRequest } from '../../core/freeze.ts'
import { parseSubgoalLines } from '../../core/subgoals.ts'
import type { SchedulePatch } from '../../core/schedule.ts'
import {
  CURATED_BOARD_TAGS,
  type DiscoveredConversation,
  type HumanSubKind,
  type RunnerMode,
  type TaskKind,
  type TaskPermission,
  type TaskPriority,
  type TaskRefKind,
  type WorkspaceRecord,
  type WriteGateMode,
} from '../../core/types.ts'
import { isPathEqualOrInside, matchWorkspaceForPath, pathComparisonKey } from '../../core/workspace.ts'
import { ResearchTemplates } from './ResearchTemplates.tsx'
import { RunnerSelect } from './RunnerControls.tsx'
import type { ScheduleMutationPatch } from '../api.ts'
import { formatPriorityLabel, tr, type Locale } from '../i18n.ts'
import {
  buildWorkspaceFolderChoices,
  dateTimeLocalToEpoch,
  decodeWorkspaceFolderValue,
} from '../utils.ts'
import { DateTimePopover, PopoverMenu } from './PopoverMenu.tsx'
import { computeQuickOnceTimestamp, quickEveningLabel, ScheduleComposer } from './ScheduleComposer.tsx'

export interface NewTaskPayload {
  title: string
  description?: string
  prompt?: string
  priority: TaskPriority
  taskKind?: TaskKind
  subPhase?: 'idea'
  runnerMode?: RunnerMode
  humanSubKind?: HumanSubKind
  timeSlot?: string
  trackName?: string
  linesText?: string
  workspaceId?: string
  workspacePath?: string
  nextAction?: string
  dueAt?: number
  pin?: boolean
  permission?: TaskPermission
  writeGate?: WriteGateMode
  mode?: string
  model?: string
  useWorktree?: boolean
  tags?: Array<{ name: string }>
  freeze?: { goal: string; progress: string; next: string }
  subgoals?: Array<{ title: string; required: boolean; assignee?: 'agent' | 'human' }>
  refs?: Array<{ kind: TaskRefKind; target: string; label?: string }>
  discoveredFromTaskId?: string
  originSummary?: string
  reminderAt?: number
  schedule?: ScheduleMutationPatch & { enabled: boolean }
}

interface NewTaskModalProps {
  locale: Locale
  workspaces: WorkspaceRecord[]
  recentConversations?: DiscoveredConversation[]
  defaultWorkspaceId?: string
  defaultWorkspacePath?: string
  defaultTitle?: string
  defaultDescription?: string
  defaultTrackName?: string
  defaultDiscoveredFromTaskId?: string
  defaultDiscoveredFromTitle?: string
  defaultOriginSummary?: string
  defaultRefs?: Array<{ kind: TaskRefKind; target: string; label?: string }>
  defaultConversationId?: string
  defaultPinToFocus?: boolean
  onClose: () => void
  onResearchCreated?: (taskId: string) => Promise<void>
  onCreate: (input: NewTaskPayload, linkConversationId?: string) => Promise<void>
}

export function NewTaskModal({
  locale,
  workspaces,
  recentConversations = [],
  defaultWorkspaceId,
  defaultWorkspacePath,
  defaultTitle,
  defaultDescription,
  defaultTrackName,
  defaultDiscoveredFromTaskId,
  defaultDiscoveredFromTitle,
  defaultOriginSummary,
  defaultRefs,
  defaultConversationId,
  defaultPinToFocus = false,
  onClose,
  onResearchCreated,
  onCreate,
}: NewTaskModalProps) {
  const folderChoices = useMemo(() => buildWorkspaceFolderChoices(workspaces), [workspaces])

  const initialSelection = useMemo(() => {
    if (defaultWorkspacePath) {
      const targetKey = pathComparisonKey(defaultWorkspacePath)
      const exact =
        folderChoices.find(
          (c) =>
            pathComparisonKey(c.folderPath) === targetKey &&
            (!defaultWorkspaceId || c.workspaceId === defaultWorkspaceId),
        ) ?? folderChoices.find((c) => pathComparisonKey(c.folderPath) === targetKey)
      if (exact) {
        return { choiceKey: exact.key, workspaceId: exact.workspaceId, workspacePath: defaultWorkspacePath }
      }
      const containing =
        folderChoices.find(
          (c) =>
            isPathEqualOrInside(defaultWorkspacePath, c.folderPath) &&
            (!defaultWorkspaceId || c.workspaceId === defaultWorkspaceId),
        ) ?? folderChoices.find((c) => isPathEqualOrInside(defaultWorkspacePath, c.folderPath))
      if (containing) {
        return {
          choiceKey: containing.key,
          workspaceId: containing.workspaceId,
          workspacePath: defaultWorkspacePath,
        }
      }
      return {
        choiceKey: '',
        workspaceId: defaultWorkspaceId ?? '',
        workspacePath: defaultWorkspacePath,
      }
    }
    if (defaultWorkspaceId) {
      const match = folderChoices.find((c) => c.workspaceId === defaultWorkspaceId)
      if (match) {
        return { choiceKey: match.key, workspaceId: match.workspaceId, workspacePath: match.folderPath }
      }
      return { choiceKey: '', workspaceId: defaultWorkspaceId, workspacePath: '' }
    }
    return { choiceKey: '', workspaceId: '', workspacePath: '' }
  }, [defaultWorkspaceId, defaultWorkspacePath, folderChoices])

  const [title, setTitle] = useState(defaultTitle ?? '')
  const [taskKind, setTaskKind] = useState<TaskKind>('agent')
  const [research, setResearch] = useState(false)
  const [idea, setIdea] = useState(false)
  const [runnerMode, setRunnerMode] = useState<RunnerMode>('goal_continuous')
  const [timeSlot, setTimeSlot] = useState('')
  const [trackName, setTrackName] = useState(defaultTrackName ?? '')
  const [dueAtRaw, setDueAtRaw] = useState('')
  const [selectedChoiceKey, setSelectedChoiceKey] = useState(initialSelection.choiceKey)
  const [workspaceId, setWorkspaceId] = useState(initialSelection.workspaceId)
  const [customPath, setCustomPath] = useState(initialSelection.workspacePath)
  const [priority, setPriority] = useState<TaskPriority>('normal')
  const [pinToFocus, setPinToFocus] = useState(Boolean(defaultPinToFocus))
  const [description, setDescription] = useState(defaultDescription ?? '')
  const [subgoalsRaw, setSubgoalsRaw] = useState('')

  // Advanced / More options (kept mounted even while collapsed so defaults submit cleanly)
  const [prompt, setPrompt] = useState('')
  const [nextAction, setNextAction] = useState('')
  const [tagsRaw, setTagsRaw] = useState('')
  const [freezeGoal, setFreezeGoal] = useState('')
  const [freezeProgress, setFreezeProgress] = useState('')
  const [freezeNext, setFreezeNext] = useState('')
  const [showPasteFreeze, setShowPasteFreeze] = useState(false)
  const [freezePaste, setFreezePaste] = useState('')
  const [permission, setPermission] = useState<TaskPermission | ''>('')
  const [writeGate, setWriteGate] = useState<WriteGateMode>('unlocked')
  const [mode, setMode] = useState('')
  const [model, setModel] = useState('')
  const [useWorktree, setUseWorktree] = useState(false)
  const [scheduleModeChoice, setScheduleModeChoice] = useState<'none' | 'tonight' | 'tomorrow9' | 'custom'>('none')
  const [customSchedulePatch, setCustomSchedulePatch] = useState<SchedulePatch | null>(null)
  const [customScheduleValid, setCustomScheduleValid] = useState(true)
  const [selectedConvId, setSelectedConvId] = useState(defaultConversationId ?? '')
  const [linkConv, setLinkConv] = useState(Boolean(defaultConversationId))
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const parsedSubgoals = useMemo(() => idea ? [] :
    parseSubgoalLines(subgoalsRaw, taskKind === 'human' ? 'human' : 'agent'), [idea, subgoalsRaw, taskKind])
  const remindOnly = taskKind === 'human' || (parsedSubgoals[0]?.assignee === 'human' &&
    (runnerMode !== 'parallel' || !parsedSubgoals.some(step => step.assignee === 'agent')))

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) {
      setError(locale === 'zh' ? '请输入待办标题' : 'Title is required')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const tags = tagsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => ({ name }))
      const freeze =
        freezeGoal.trim() || freezeProgress.trim() || freezeNext.trim()
          ? { goal: freezeGoal.trim(), progress: freezeProgress.trim(), next: freezeNext.trim() }
          : undefined
      const dueAt = dateTimeLocalToEpoch(dueAtRaw)
      const hasBoundWorkspace = Boolean(customPath.trim() || workspaceId)
      let schedule: NewTaskPayload['schedule']
      if (idea) {
        schedule = undefined
      } else if (scheduleModeChoice === 'tonight') {
        schedule = {
          enabled: true,
          mode: 'once',
          at: computeQuickOnceTimestamp('tonight'),
          action: remindOnly || !hasBoundWorkspace ? 'remind' : 'dispatch',
          sessionMode: 'auto',
        }
      } else if (scheduleModeChoice === 'tomorrow9') {
        schedule = {
          enabled: true,
          mode: 'once',
          at: computeQuickOnceTimestamp('tomorrow9'),
          action: remindOnly || !hasBoundWorkspace ? 'remind' : 'dispatch',
          sessionMode: 'auto',
        }
      } else if (scheduleModeChoice === 'custom') {
        if (!customSchedulePatch || !customScheduleValid) {
          setError(locale === 'zh' ? '请先完善定时计划设置' : 'Complete schedule configuration before saving')
          setSubmitting(false)
          return
        }
        schedule = remindOnly ? { ...customSchedulePatch, action: 'remind' } : customSchedulePatch
      }

      const payload: NewTaskPayload = {
        title: title.trim(),
        taskKind,
        ...(idea ? { subPhase: 'idea' as const } : {}),
        ...(taskKind !== 'human' ? { runnerMode } : {}),
        ...(timeSlot.trim() ? { timeSlot: timeSlot.trim() } : {}),
        ...(trackName.trim() ? { trackName: trackName.trim() } : {}),
        description: description.trim() || undefined,
        prompt: taskKind === 'human' ? undefined : prompt.trim() || undefined,
        priority,
        workspaceId: workspaceId || undefined,
        workspacePath: customPath.trim() || undefined,
        nextAction: nextAction.trim() || undefined,
        ...(dueAt !== undefined ? { dueAt } : {}),
        ...(pinToFocus ? { pin: true } : {}),
        permission: permission || undefined,
        ...(writeGate !== 'unlocked' ? { writeGate } : {}),
        ...(mode.trim() ? { mode: mode.trim() } : {}),
        ...(model.trim() ? { model: model.trim() } : {}),
        ...(useWorktree && runnerMode !== 'parallel' ? { useWorktree: true } : {}),
        tags: tags.length > 0 ? tags : undefined,
        ...(parsedSubgoals.length > 0 ? { subgoals: parsedSubgoals.map(({ title, required, assignee }) => ({
          title, required, ...(assignee !== 'agent' ? { assignee } : {}),
        })) } : {}),
        ...(defaultRefs && defaultRefs.length > 0 ? { refs: defaultRefs } : {}),
        ...(defaultDiscoveredFromTaskId ? { discoveredFromTaskId: defaultDiscoveredFromTaskId } : {}),
        ...(defaultOriginSummary?.trim() ? { originSummary: defaultOriginSummary.trim() } : {}),
        freeze,
        ...(schedule ? { schedule } : {}),
      }

      const convToLink = selectedConvId && (defaultConversationId ? linkConv : true) ? selectedConvId : undefined
      await onCreate(payload, convToLink)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        role="dialog"
        aria-modal="true"
        aria-label={tr(locale, 'newTask')}
        onClick={(e) => e.stopPropagation()}
        data-testid="new-task-modal"
      >
        <div className="drawer-header">
          <strong style={{ fontSize: 14 }}>{tr(locale, 'newTask')}</strong>
          <button type="button" className="btn btn-xs btn-ghost" onClick={onClose} aria-label={tr(locale, 'close')}>
            <X size={14} />
          </button>
        </div>

        {research && onResearchCreated ? (
          <ResearchTemplates locale={locale} workspaces={workspaces} defaultWorkspaceId={workspaceId}
            defaultTitle={title} onBack={() => setResearch(false)} onCreated={onResearchCreated} />
        ) : <form className="modal-body" onSubmit={handleSubmit}>
          {error && <div className="badge badge-danger">{error}</div>}
          {defaultDiscoveredFromTaskId && (
            <div className="detail-lineage-strip" data-testid="new-task-lineage-banner">
              <span className="badge">
                <GitCommitHorizontal size={11} />
                <span>
                  {tr(locale, 'predecessorTask')}: {defaultDiscoveredFromTitle ?? defaultDiscoveredFromTaskId.slice(0, 8)}
                </span>
              </span>
              {defaultRefs && defaultRefs.length > 0 && (
                <span className="badge">
                  {locale === 'zh' ? `已带入 ${defaultRefs.length} 个产出引用` : `${defaultRefs.length} ref(s) carried`}
                </span>
              )}
            </div>
          )}

          <div className="form-label">
            <span>{locale === 'zh' ? '执行模式' : 'Task Mode'}</span>
            <div className="seg-track" role="group" aria-label={locale === 'zh' ? '执行模式' : 'Task Mode'}>
              {(
                [
                  { id: 'agent', zh: 'AI 任务', en: 'AI Task' },
                  { id: 'human', zh: '本人事项', en: 'Human Reminder' },
                  { id: 'relay', zh: '人机接力', en: 'Human-AI Relay' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`seg-btn seg-btn-compact${!idea && taskKind === opt.id ? ' active' : ''}`}
                  onClick={() => { setTaskKind(opt.id); setIdea(false) }}
                >
                  {locale === 'zh' ? opt.zh : opt.en}
                </button>
              ))}
            </div>
            <div className="row-wrap runner-create">
              <button type="button" data-role="new-idea" aria-pressed={idea}
                className={'choice-chip' + (idea ? ' is-on' : '')}
                onClick={() => { setIdea(!idea); setTaskKind('agent') }}>
                {locale === 'zh' ? '💡 记个想法' : '💡 Capture idea'}
              </button>
              {onResearchCreated && <button type="button" className="choice-chip" data-testid="research-open"
                onClick={() => setResearch(true)}>{locale === 'zh' ? '科研活模板' : 'Research templates'}</button>}
              {taskKind !== 'human' && <RunnerSelect mode={runnerMode} locale={locale} onChange={setRunnerMode} />}
            </div>
            {idea && <span className="step-hint-subtle">
              {locale === 'zh' ? '写下目标和执行时要遵守的限制。拆计划时 AI 自动只读，审校后才能执行。'
                : 'Describe the goal and any limits on execution. Planning is read-only. Work requires your approval.'}
            </span>}
          </div>

          <label className="form-label">
            <span className="row-wrap" style={{ justifyContent: 'space-between', width: '100%' }}>
              <span>{tr(locale, 'title')} *</span>
              <span
                className="mono tabular-nums"
                data-testid="new-task-title-counter"
                style={{
                  fontSize: 'var(--t-micro)',
                  color: title.length > 25 ? 'var(--warn-ink, var(--agy-warn-fg))' : 'var(--fg-subtle)',
                }}
              >
                {locale === 'zh' ? '建议 ~15 字 · ' : 'Target ~15 · '}
                {title.length}/25
              </span>
            </span>
            <input
              className="input-field"
              value={title}
              maxLength={30}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tr(locale, 'titlePlaceholder')}
              autoFocus
            />
          </label>

          {/* First-class DDL + Workspace row */}
          <div className="detail-prop-grid">
            <label className="form-label">
              <span className="row-wrap">
                <CalendarClock size={11} />
                <span>{tr(locale, 'dueAt')}</span>
              </span>
              <DateTimePopover
                locale={locale}
                ariaLabel={tr(locale, 'dueAt')}
                value={dueAtRaw}
                onChange={(val) => setDueAtRaw(val)}
              />
            </label>

            <label className="form-label">
              <span>{tr(locale, 'workspaceFolder')}</span>
              <PopoverMenu
                compact
                ariaLabel={tr(locale, 'workspaceFolder')}
                value={selectedChoiceKey}
                options={[
                  { value: '', label: `-- ${tr(locale, 'unboundBadge')} --` },
                  ...folderChoices.map((c) => ({
                    value: c.key,
                    label: `${c.pinned ? '★ ' : ''}${c.label}`,
                    hint: c.folderPath,
                  })),
                ]}
                onChange={(val) => {
                  setSelectedChoiceKey(val)
                  if (!val) {
                    setWorkspaceId('')
                    setCustomPath('')
                    return
                  }
                  const decoded = decodeWorkspaceFolderValue(val)
                  if (decoded) {
                    setWorkspaceId(decoded.workspaceId)
                    setCustomPath(decoded.folderPath)
                  }
                }}
              />
            </label>
          </div>

          {(taskKind === 'human' || taskKind === 'relay') && (
            <div className="detail-prop-grid">
              <label className="form-label">
                <span>{locale === 'zh' ? '预约时段' : 'Time slot'}</span>
                <input
                  className="input-field mono"
                  value={timeSlot}
                  onChange={(e) => setTimeSlot(e.target.value)}
                  placeholder="14:30 - 16:30"
                />
              </label>
              <label className="form-label">
                <span>{locale === 'zh' ? '所属主线' : 'Mainline Track'}</span>
                <input
                  className="input-field"
                  value={trackName}
                  onChange={(e) => setTrackName(e.target.value)}
                  placeholder={locale === 'zh' ? '如：BTO 单晶制备与测试' : 'Track name'}
                />
              </label>
            </div>
          )}

          <div className="form-label">
            <span>{tr(locale, 'priority')}</span>
            <div className="prio-pill-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="row-wrap">
                {(['low', 'normal', 'high', 'urgent'] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    className={`btn btn-xs btn-pill${priority === p ? ' is-active' : ''}`}
                    onClick={() => setPriority(p)}
                  >
                    {formatPriorityLabel(p, locale)}
                  </button>
                ))}
              </div>
              <label className="row-wrap" style={{ fontSize: 12, color: 'var(--agy-fg)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={pinToFocus}
                  onChange={(e) => setPinToFocus(e.target.checked)}
                />
                <span>★ {tr(locale, 'addToTodayFocus')}</span>
              </label>
            </div>
          </div>

          <label className="form-label">
            <span>{tr(locale, 'description')}</span>
            <textarea
              className="textarea-field"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={tr(locale, 'notesPlaceholder')}
            />
          </label>

          {!idea && <>
          <label className="form-label">
            <span>{tr(locale, 'subgoals')}</span>
            <textarea
              className="textarea-field"
              rows={2}
              value={subgoalsRaw}
              onChange={(e) => setSubgoalsRaw(e.target.value)}
              placeholder={tr(locale, 'subgoalsPlaceholder')}
            />
          </label>

          {/* 1-Line Quick Schedule Row */}
          <div className="sched-quick-modal-row" data-testid="new-task-schedule-row">
            <div className="row-wrap">
              <span className="row-wrap" style={{ fontSize: 11.5, color: 'var(--agy-muted-fg)' }}>
                <Clock size={11} />
                <span>{tr(locale, 'schedulePlan')}:</span>
              </span>
              <button
                type="button"
                className={`btn btn-xs btn-pill${scheduleModeChoice === 'none' ? ' is-active' : ''}`}
                onClick={() => setScheduleModeChoice('none')}
              >
                {tr(locale, 'scheduleNone')}
              </button>
              <button
                type="button"
                className={`btn btn-xs btn-pill${scheduleModeChoice === 'tonight' ? ' is-active' : ''}`}
                onClick={() => setScheduleModeChoice('tonight')}
              >
                {quickEveningLabel(locale)}
              </button>
              <button
                type="button"
                className={`btn btn-xs btn-pill${scheduleModeChoice === 'tomorrow9' ? ' is-active' : ''}`}
                onClick={() => setScheduleModeChoice('tomorrow9')}
              >
                {locale === 'zh' ? '明早 09:00' : 'Tmrw 09:00'}
              </button>
              <button
                type="button"
                className={`btn btn-xs btn-pill${scheduleModeChoice === 'custom' ? ' is-active' : ''}`}
                onClick={() => setScheduleModeChoice((cur) => (cur === 'custom' ? 'none' : 'custom'))}
              >
                <Repeat size={10} />
                <span>{locale === 'zh' ? '周期例行…' : 'Recurring…'}</span>
              </button>
            </div>
            {scheduleModeChoice === 'custom' && (
              <ScheduleComposer
                locale={locale}
                compact
                workspacePath={customPath.trim() || workspaces.find(ws => ws.id === workspaceId)?.rootPath}
                remindOnly={remindOnly}
                onChange={(patch, valid) => {
                  setCustomSchedulePatch(patch)
                  setCustomScheduleValid(valid)
                }}
              />
            )}
          </div>

          {/* Collapsed More Options */}
          </>}
          <details className="fold-section" data-testid="new-task-more-options">
            <summary className="fold-summary">
              <span>{tr(locale, 'moreOptions')}</span>
              <ChevronRight size={12} />
            </summary>

            <div className="fold-body">
              {defaultConversationId ? (
                <label className="row-wrap" style={{ fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={linkConv}
                    onChange={(e) => setLinkConv(e.target.checked)}
                  />
                  <span>Link session {defaultConversationId.slice(0, 8)}</span>
                </label>
              ) : (
                recentConversations.length > 0 && (
                  <label className="form-label">
                    <span>{tr(locale, 'linkExistingSessionOptional')}</span>
                    <PopoverMenu
                      compact
                      ariaLabel={tr(locale, 'linkExistingSessionOptional')}
                      value={selectedConvId}
                      options={[
                        { value: '', label: tr(locale, 'noneStartFresh') },
                        ...recentConversations.map((c) => ({
                          value: c.conversationId,
                          label: `[${c.isIdle ? 'idle' : 'running'}] ${c.title || c.conversationId.slice(0, 8)}`,
                          hint: c.workspacePaths[0]
                            ? c.workspacePaths[0].split(/[\\/]/).filter(Boolean).pop()
                            : undefined,
                        })),
                      ]}
                      onChange={(convId) => {
                        setSelectedConvId(convId)
                        setLinkConv(Boolean(convId))
                        const conv = recentConversations.find((c) => c.conversationId === convId)
                        if (!conv) return
                        if (!title.trim() && conv.title) setTitle(conv.title)
                        const firstPath = conv.workspacePaths[0]
                        if (!customPath.trim() && firstPath) {
                          setCustomPath(firstPath)
                          const targetKey = pathComparisonKey(firstPath)
                          const exact = folderChoices.find((c) => pathComparisonKey(c.folderPath) === targetKey)
                          if (exact) {
                            setSelectedChoiceKey(exact.key)
                            setWorkspaceId(exact.workspaceId)
                          } else {
                            const matchedWs = matchWorkspaceForPath(firstPath, workspaces)
                            setWorkspaceId(matchedWs?.id ?? (conv.projectId || ''))
                            const containing = folderChoices.find((c) => isPathEqualOrInside(firstPath, c.folderPath))
                            setSelectedChoiceKey(containing?.key ?? '')
                          }
                        }
                      }}
                    />
                  </label>
                )
              )}

              <label className="form-label">
                <span>Workspace Folder Path (optional sub-repo override)</span>
                <input
                  className="input-field"
                  value={customPath}
                  onChange={(e) => {
                    const nextPath = e.target.value
                    setCustomPath(nextPath)
                    const trimmed = nextPath.trim()
                    if (!trimmed) {
                      setSelectedChoiceKey('')
                      setWorkspaceId('')
                      return
                    }
                    const targetKey = pathComparisonKey(trimmed)
                    const exact = folderChoices.find((c) => pathComparisonKey(c.folderPath) === targetKey)
                    if (exact) {
                      setSelectedChoiceKey(exact.key)
                      setWorkspaceId(exact.workspaceId)
                    } else {
                      const matchedWs = matchWorkspaceForPath(trimmed, workspaces)
                      setWorkspaceId(matchedWs?.id ?? '')
                      const containing = folderChoices.find((c) => isPathEqualOrInside(trimmed, c.folderPath))
                      setSelectedChoiceKey(containing?.key ?? '')
                    }
                  }}
                  placeholder="/path/to/my-repo"
                />
              </label>

              <label className="form-label">
                <span>{tr(locale, 'prompt')}</span>
                <textarea
                  className="textarea-field"
                  rows={2}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="What should the Antigravity session execute when dispatched?"
                />
              </label>

              <label className="form-label">
                <span>{tr(locale, 'nextAction')}</span>
                <input
                  className="input-field"
                  value={nextAction}
                  onChange={(e) => setNextAction(e.target.value)}
                  placeholder="Short 1-line next step"
                />
              </label>

              <div className="row-wrap">
                <label className="form-label" style={{ flex: '1 1 180px' }}>
                  <span>{tr(locale, 'tags')}</span>
                  <input
                    className="input-field"
                    value={tagsRaw}
                    onChange={(e) => setTagsRaw(e.target.value)}
                    placeholder="research, dev, idea"
                  />
                  <div className="row-wrap" style={{ marginTop: 4, gap: 4 }}>
                    {CURATED_BOARD_TAGS.map((preset) => {
                      const activeList = tagsRaw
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
                            setTagsRaw(next.join(', '))
                          }}
                        >
                          #{preset}
                        </button>
                      )
                    })}
                  </div>
                </label>
                <label className="form-label" style={{ width: 150 }}>
                  <span>{tr(locale, 'permission')}</span>
                  <PopoverMenu
                    compact
                    ariaLabel={tr(locale, 'permission')}
                    value={permission}
                    options={[
                      { value: '', label: 'Default (inherit)' },
                      { value: 'read-only', label: 'read-only' },
                      { value: 'workspace-write', label: 'workspace-write' },
                      { value: 'danger-full-access', label: 'danger-full-access' },
                    ]}
                    onChange={(val) => setPermission(val as TaskPermission | '')}
                  />
                </label>
                <label className="form-label" style={{ width: 130 }}>
                  <span>Write Gate</span>
                  <PopoverMenu
                    compact
                    ariaLabel="Write Gate"
                    value={writeGate}
                    options={[
                      { value: 'unlocked', label: tr(locale, 'writeGateUnlocked') },
                      { value: 'locked', label: tr(locale, 'writeGateLocked') },
                    ]}
                    onChange={(val) => setWriteGate(val as WriteGateMode)}
                  />
                </label>
              </div>

              <div className="row-wrap">
                <label className="form-label" style={{ flex: '1 1 90px' }}>
                  <span>{tr(locale, 'modeLabel')}</span>
                  <input
                    className="input-field"
                    value={mode}
                    onChange={(e) => setMode(e.target.value)}
                    placeholder="code / plan"
                  />
                </label>
                <label className="form-label" style={{ flex: '1 1 100px' }}>
                  <span>{tr(locale, 'modelLabel')}</span>
                  <input
                    className="input-field"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="optional"
                  />
                </label>
              </div>

              <label className="row-wrap" style={{ fontSize: 12 }}>
                <input
                  type="checkbox"
                  disabled={runnerMode === 'parallel'}
                  checked={runnerMode === 'parallel' || useWorktree}
                  onChange={(e) => setUseWorktree(e.target.checked)}
                />
                <span>{tr(locale, 'useWorktree')}</span>
              </label>

              <details className="fold-section">
                <summary className="fold-summary">
                  <span>{tr(locale, 'freezeSnapshot')}</span>
                  <ChevronRight size={11} />
                </summary>
                <div className="fold-body" style={{ marginTop: 6 }}>
                  <div className="row-wrap" style={{ justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => setShowPasteFreeze((v) => !v)}
                    >
                      {tr(locale, 'pasteFreeze')}
                    </button>
                  </div>
                  {showPasteFreeze && (
                    <div className="form-label">
                      <textarea
                        className="textarea-field"
                        rows={3}
                        value={freezePaste}
                        onChange={(e) => setFreezePaste(e.target.value)}
                        placeholder={'<<<FREEZE\nGoal:\n...\nProgress:\n...\nNext:\n...\n>>>FREEZE'}
                      />
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => {
                          const parsed = parseFreezeRequest(freezePaste)
                          if (!parsed.ok) {
                            setError(parsed.error.message)
                            return
                          }
                          setError(null)
                          setFreezeGoal(parsed.snapshot.goal)
                          setFreezeProgress(parsed.snapshot.progress)
                          setFreezeNext(parsed.snapshot.next)
                          setShowPasteFreeze(false)
                        }}
                      >
                        {tr(locale, 'applyParsedFreeze')}
                      </button>
                    </div>
                  )}
                  <input
                    className="input-field"
                    value={freezeGoal}
                    onChange={(e) => setFreezeGoal(e.target.value)}
                    placeholder={tr(locale, 'goal')}
                  />
                  <input
                    className="input-field"
                    value={freezeProgress}
                    onChange={(e) => setFreezeProgress(e.target.value)}
                    placeholder={tr(locale, 'progress')}
                  />
                  <input
                    className="input-field"
                    value={freezeNext}
                    onChange={(e) => setFreezeNext(e.target.value)}
                    placeholder={tr(locale, 'next')}
                  />
                </div>
              </details>
            </div>
          </details>

          <div className="row-wrap" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
            <button type="button" className="btn" onClick={onClose}>
              {tr(locale, 'cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {idea ? (locale === 'zh' ? '保存想法' : 'Save idea') : tr(locale, 'save')}
            </button>
          </div>
        </form>}
      </div>
    </div>
  )
}
