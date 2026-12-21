import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Bell,
  Bot,
  Clock,
  ExternalLink,
  FileText,
  MessageSquare,
  Play,
  Trash2,
  User,
  UserCheck,
} from 'lucide-react'
import type {
  ConversationLink,
  HandoffTrigger,
  RemindCycle,
  StepAssignee,
  SubgoalRecord,
  TaskRecord,
} from '../../core/types.ts'
import { ownerLabel, stepOwner } from '../runner-display.ts'
import { appointmentStart, BEFORE_SLOT } from '../../core/schedule.ts'
import type { Locale } from '../i18n.ts'
import { useDraftField, useReportDirty } from '../useDraftField.ts'
import { GateControls, type GateControlProps, type StepGatePatch } from './RunnerControls.tsx'

export interface StepInspectorProps extends GateControlProps {
  taskKind?: TaskRecord['taskKind']
  taskId: string
  subgoal: SubgoalRecord
  index: number
  total: number
  refs: TaskRecord['refs']
  linkedConv?: ConversationLink
  locale: Locale
  busy?: boolean
  disabledDispatch?: boolean
  preparationHint?: string
  removalLock?: 'assigned' | 'selection'
  onUpdateSubgoal: (
    patch: StepGatePatch & {
      title?: string
      required?: boolean
      assignee?: StepAssignee
      reminderTime?: string | null
      remindCycle?: RemindCycle | null
      timeSlot?: string | null
      stepNote?: string | null
      stepPrompt?: string | null
      handoffTrigger?: HandoffTrigger | null
      sandboxDir?: string | null
    },
    toastMsg?: string,
  ) => Promise<void>
  onMove: (delta: -1 | 1) => Promise<void>
  onDelete: () => Promise<void>
  onDispatchSubgoal: () => Promise<void>
  onPrepStep: (prompt: string) => Promise<void>
  onPreviewRef: (refId: string) => void
  onJumpSession: (conversationId: string) => void
}

const REMINDER_PRESETS: ReadonlyArray<{ labelZh: string; labelEn: string; value: string }> = [
  { labelZh: '不提醒', labelEn: 'None', value: '' },
  { labelZh: '提前 30 分钟', labelEn: '30 min before', value: BEFORE_SLOT },
  { labelZh: '14:00', labelEn: '14:00', value: '14:00' },
  { labelZh: '15:30', labelEn: '15:30', value: '15:30' },
  { labelZh: '19:00', labelEn: '19:00', value: '19:00' },
  { labelZh: '09:00', labelEn: '09:00', value: '09:00' },
]

const CYCLE_OPTIONS: ReadonlyArray<{ value: RemindCycle; zh: string; en: string }> = [
  { value: 'once', zh: '仅本次', en: 'Once' },
  { value: 'daily', zh: '每天', en: 'Daily' },
  { value: 'weekdays', zh: '工作日', en: 'Weekdays' },
  { value: 'weekly', zh: '每周', en: 'Weekly' },
]

const SLOT_PRESETS = ['09:00-11:00', '14:30-16:30', '19:00-20:30']

const HANDOFF_TRIGGER_OPTIONS: ReadonlyArray<{ value: HandoffTrigger; zh: string; en: string }> = [
  { value: 'manual', zh: '人工确认交棒', en: 'Manual handoff' },
  { value: 'auto', zh: '完成后自动开下一棒', en: 'Auto dispatch next' },
  { value: 'scheduled', zh: '按预约时段唤醒', en: 'Scheduled trigger' },
]

export function StepInspector({
  steps,
  maxAttempts,
  onVerdict,
  onDirtyChange,
  taskId,
  taskKind,
  subgoal,
  index,
  total,
  refs,
  linkedConv,
  locale,
  busy = false,
  disabledDispatch = false,
  preparationHint,
  removalLock,
  onUpdateSubgoal,
  onMove,
  onDelete,
  onDispatchSubgoal,
  onPrepStep,
  onPreviewRef,
  onJumpSession,
}: StepInspectorProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const owner = taskId + '/' + subgoal.id
  const [titleDraft, setTitleDraft] = useDraftField(owner, subgoal.title)
  const [stepNoteDraft, setStepNoteDraft] = useDraftField(owner, subgoal.stepNote ?? '')
  const [stepPromptDraft, setStepPromptDraft] = useDraftField(owner, subgoal.stepPrompt ?? '')
  const [timeSlotDraft, setTimeSlotDraft] = useDraftField(owner, subgoal.timeSlot ?? '')
  const [sandboxDraft, setSandboxDraft] = useDraftField(owner, subgoal.sandboxDir ?? '')
  const [gateDirty, setGateDirty] = useState(false)
  const dirty = gateDirty || titleDraft.trim() !== subgoal.title ||
    stepNoteDraft.trim() !== (subgoal.stepNote ?? '') || stepPromptDraft.trim() !== (subgoal.stepPrompt ?? '') ||
    timeSlotDraft.trim() !== (subgoal.timeSlot ?? '') || sandboxDraft.trim() !== (subgoal.sandboxDir ?? '')
  useReportDirty(dirty, onDirtyChange)

  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof el.scrollIntoView !== 'function') return
    const timer = setTimeout(() => {
      try {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      } catch {
        // jsdom fallback
      }
    }, 40)
    return () => clearTimeout(timer)
  }, [subgoal.id])

  const isZh = locale === 'zh'
  const editingDisabled = busy || subgoal.status === 'verifying'
  const deleteHint = removalLock === 'assigned'
    ? (isZh ? '请等当前步骤结束或先停止执行' : 'Finish or stop this worker before deleting the step')
    : removalLock === 'selection'
      ? (isZh ? '请先解除选步范围' : 'Release the selected range before deleting a step')
      : (isZh ? '删除步骤' : 'Delete step')
  const responsibility = stepOwner(subgoal, taskKind)
  const confirmOnly = responsibility === 'confirm'
  const assignee: StepAssignee = responsibility === 'human' ? 'human' : 'agent'
  const AgentSettings = confirmOnly ? 'details' : 'div'
  const curReminder = subgoal.reminderTime ?? ''
  const validSlot = appointmentStart(timeSlotDraft) !== undefined
  const slotHint = isZh ? '先填写预约开始时间，例如 14:30-16:30' : 'Set the start time first, e.g. 14:30-16:30'
  const invalidOffset = curReminder === BEFORE_SLOT && Boolean(timeSlotDraft.trim()) && !validSlot
  const curCycle: RemindCycle = subgoal.remindCycle ?? 'once'
  const curTrigger: HandoffTrigger = subgoal.handoffTrigger ?? 'manual'

  const commitTitle = () => {
    const next = titleDraft.trim()
    if (!next) {
      setTitleDraft(subgoal.title)
      return
    }
    if (next !== subgoal.title) {
      void onUpdateSubgoal({ title: next })
    }
  }

  return (
    <div
      ref={containerRef}
      data-role="step-inspector"
      data-inspector-kind={responsibility}
      data-sub-id={subgoal.id}
      className="step-inspector-panel"
      style={{ scrollMarginBottom: 96 }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Top Adjustment Bar: Rename + Assignee + Required + Move Up/Down + Delete */}
      <div className="step-inspector-top">
        <input
          type="text"
          data-role="subgoal-title-input"
          disabled={editingDisabled}
          aria-label={isZh ? '编辑子目标标题' : 'Edit step title'}
          className="step-title-input"
          value={titleDraft}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              e.currentTarget.blur()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              setTitleDraft(subgoal.title)
              e.currentTarget.blur()
            }
          }}
        />

        <div className="step-adjustment-row">
          <div className="step-adjustment-left">
            <div
              className="seg-track"
              data-role="subgoal-assignee-toggle"
              role="group"
              aria-label={isZh ? '切换本步执行方' : 'Switch step assignee'}
            >
              <button
                type="button"
                data-assignee-opt={confirmOnly ? 'confirm' : 'agent'}
                aria-pressed={assignee === 'agent'}
                className={`seg-btn seg-btn-compact${assignee === 'agent' ? ' active' : ''}`}
                disabled={editingDisabled}
                onClick={() => {
                  if (assignee !== 'agent') void onUpdateSubgoal({ assignee: 'agent' })
                }}
              >
                {confirmOnly ? <UserCheck size={11} /> : <Bot size={11} />}
                <span>{ownerLabel(confirmOnly ? 'confirm' : 'agent', isZh)}</span>
              </button>
              <button
                type="button"
                data-assignee-opt="human"
                aria-pressed={assignee === 'human'}
                className={`seg-btn seg-btn-compact${assignee === 'human' ? ' active' : ''}`}
                disabled={editingDisabled}
                onClick={() => {
                  if (assignee !== 'human') void onUpdateSubgoal({ assignee: 'human' })
                }}
              >
                <User size={11} />
                <span>{ownerLabel('human', isZh)}</span>
              </button>
            </div>

            <button
              type="button"
              data-role="subgoal-req-toggle"
              className={`choice-chip${subgoal.required ? ' is-on' : ''}`}
              disabled={editingDisabled}
              onClick={() => void onUpdateSubgoal({ required: !subgoal.required })}
            >
              <span>{subgoal.required ? (isZh ? '必达项' : 'Required') : isZh ? '可选项' : 'Optional'}</span>
            </button>
          </div>

          <div className="step-adjustment-right">
            <button
              type="button"
              data-role="subgoal-up"
              className="choice-chip"
              title={isZh ? '上移步骤' : 'Move up'}
              aria-label={isZh ? '上移步骤' : 'Move up'}
              disabled={busy || removalLock === 'selection' || index <= 0}
              onClick={() => void onMove(-1)}
            >
              <ArrowUp size={11} />
            </button>
            <button
              type="button"
              data-role="subgoal-down"
              className="choice-chip"
              title={isZh ? '下移步骤' : 'Move down'}
              aria-label={isZh ? '下移步骤' : 'Move down'}
              disabled={busy || removalLock === 'selection' || index >= total - 1}
              onClick={() => void onMove(1)}
            >
              <ArrowDown size={11} />
            </button>
            <button
              type="button"
              data-role="subgoal-delete"
              className="choice-chip is-danger"
              title={deleteHint}
              aria-label={deleteHint}
              disabled={busy || Boolean(removalLock)}
              onClick={() => void onDelete()}
            >
              <Trash2 size={11} />
              <span>{isZh ? '删除' : 'Delete'}</span>
            </button>
          </div>
        </div>
      </div>

      <GateControls step={subgoal} steps={steps} locale={locale} busy={busy} save={onUpdateSubgoal}
        maxAttempts={maxAttempts} onVerdict={onVerdict} onDirtyChange={setGateDirty} />

      {confirmOnly && (
        <div className="step-hint-subtle">{isZh
          ? '这一步等你确认。要交给 AI 执行，需先修改上方的「验收关卡」。'
          : 'This step needs your confirmation. Change Verification above before assigning it to the AI agent.'}</div>
      )}
      {assignee === 'human' ? (
        <div className="step-inspector-body">
          {/* Reminder Presets + Custom Time Input */}
          <div className="step-field-group">
            <div className="step-field-label">
              <span className="step-label-with-icon">
                <Bell size={11} />
                <span>{isZh ? '本步提醒（修改自动同步到日程规则）' : 'Step reminder (syncs with schedule)'}</span>
              </span>
              {curReminder && curReminder !== BEFORE_SLOT && <span className="mono">{curReminder}</span>}
            </div>
            <div className="step-chip-wrap">
              {REMINDER_PRESETS.map((p) => {
                const isActive = p.value === curReminder
                const needsTime = p.value === BEFORE_SLOT && !validSlot
                return (
                  <button
                    key={p.labelEn}
                    type="button"
                    data-reminder-preset={p.value}
                    title={needsTime ? slotHint : undefined}
                    aria-pressed={isActive}
                    className={`choice-chip${isActive ? ' is-on' : ''}`}
                    disabled={editingDisabled || needsTime}
                    onClick={() =>
                      void onUpdateSubgoal(
                        { reminderTime: p.value ? p.value : null },
                        p.value ? (isZh ? '已更新步骤提醒' : 'Step reminder updated') : isZh ? '已清除提醒' : 'Reminder cleared',
                      )
                    }
                  >
                    {isZh ? p.labelZh : p.labelEn}
                  </button>
                )
              })}
              <input
                type="time"
                aria-label={isZh ? '自定义提醒时间' : 'Custom reminder time'}
                className="step-time-input"
                value={/^\d{2}:\d{2}$/.test(curReminder) ? curReminder : ''}
                onChange={(e) => {
                  const val = e.target.value.trim()
                  void onUpdateSubgoal(
                    { reminderTime: val || null },
                    val ? (isZh ? `提醒已设为 ${val}` : `Reminder set to ${val}`) : undefined,
                  )
                }}
              />
            </div>
          </div>

          {/* Repeat Cycle + Time Slot */}
          <div className="step-grid-2">
            <div className="step-field-group">
              <div className="step-field-label">{isZh ? '重复周期' : 'Repeat cycle'}</div>
              <div className="step-chip-wrap">
                {CYCLE_OPTIONS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    data-cycle-opt={c.value}
                    className={`choice-chip${curCycle === c.value ? ' is-on' : ''}`}
                    disabled={editingDisabled}
                    onClick={() => void onUpdateSubgoal({ remindCycle: c.value })}
                  >
                    {isZh ? c.zh : c.en}
                  </button>
                ))}
              </div>
            </div>

            <div className="step-field-group">
              <div className="step-field-label">
                <span className="step-label-with-icon">
                  <Clock size={11} />
                  <span>{isZh ? '预约时段' : 'Time slot'}</span>
                </span>
              </div>
              <div className="step-chip-wrap">
                {SLOT_PRESETS.map((slot) => (
                  <button
                    key={slot}
                    type="button"
                    className={`choice-chip mono${timeSlotDraft === slot ? ' is-on' : ''}`}
                    disabled={editingDisabled}
                    onClick={() => {
                      const nextSlot = timeSlotDraft === slot ? '' : slot
                      setTimeSlotDraft(nextSlot)
                      void onUpdateSubgoal({ timeSlot: nextSlot || null })
                    }}
                  >
                    {slot}
                  </button>
                ))}
                <input
                  type="text"
                  className="step-slot-input mono"
                  style={{ width: 108, flexShrink: 0 }}
                  placeholder="14:30-16:30"
                  aria-label={isZh ? '自定义时段' : 'Custom time slot'}
                  aria-invalid={invalidOffset}
                  value={timeSlotDraft}
                  onChange={(e) => setTimeSlotDraft(e.target.value)}
                  onBlur={(e) => {
                    const clean = e.currentTarget.value.trim()
                    if (curReminder === BEFORE_SLOT && clean && appointmentStart(clean) === undefined) return
                    if (clean !== (subgoal.timeSlot ?? '')) {
                      void onUpdateSubgoal({ timeSlot: clean || null })
                    }
                  }}
                />
              </div>
              {invalidOffset && <span role="alert" className="text-warn">{slotHint}</span>}
            </div>
          </div>

          {/* Step Note (Auto-save on blur) */}
          <div className="step-field-group">
            <div className="step-field-label">
              <span>{isZh ? '本步执行要点 / 实验室地点备注' : 'Step notes / location'}</span>
              <span className="step-hint-subtle">{isZh ? '失焦自动保存' : 'Saves on blur'}</span>
            </div>
            <textarea
              data-role="step-note-input"
              rows={2}
              className="step-textarea"
              value={stepNoteDraft}
              onChange={(e) => setStepNoteDraft(e.target.value)}
              onBlur={() => {
                if (stepNoteDraft.trim() !== (subgoal.stepNote ?? '')) {
                  void onUpdateSubgoal({ stepNote: stepNoteDraft.trim() || null })
                }
              }}
              placeholder={isZh ? '记录实验室房间号、试剂注意或数据存放目录…' : 'Room number, safety constraints, output folder…'}
            />
          </div>

          {/* Upstream Deliverables Preview + Prep AI */}
          <div className="step-prep-row">
            <div className="step-chip-wrap">
              <span className="step-hint-subtle">{isZh ? '前序产出:' : 'Artifacts:'}</span>
              {refs.length > 0 ? (
                refs.slice(0, 5).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className="choice-chip mono"
                    onClick={() => onPreviewRef(r.id)}
                  >
                    <FileText size={10} />
                    <span>{r.label || r.target.split(/[\\/]/).pop() || r.target}</span>
                  </button>
                ))
              ) : (
                <span className="step-hint-subtle">{isZh ? '暂无前序文件' : 'None yet'}</span>
              )}
            </div>
            <button
              type="button"
              data-role="step-prep-btn"
              className="btn btn-xs"
              title={preparationHint}
              disabled={editingDisabled || Boolean(preparationHint)}
              onClick={() =>
                void onPrepStep(
                  isZh
                    ? `请围绕步骤「${subgoal.title}」整理前置核对清单、注意事项与准备方案（不代办该人工步骤本身）。`
                    : `Prepare a checklist and preparation brief for step "${subgoal.title}" without claiming human ownership.`,
                )
              }
            >
              <MessageSquare size={11} />
              <span>{isZh ? '+ 让 AI 准备本步方案' : '+ AI Prep Brief'}</span>
            </button>
          </div>
        </div>
      ) : (
        <AgentSettings className="step-inspector-body">
          {confirmOnly && (
            <summary className="step-field-label">{isZh ? '查看暂未生效的 AI 设置' : 'Show inactive AI settings'}</summary>
          )}
          <div className="step-field-group">
            <div className="step-field-label">
              <span className="step-label-with-icon">
                <Bot size={11} />
                <span>{isZh ? '本步补充指令（选填）' : 'Additional instructions (optional)'}</span>
              </span>
              <span className="step-hint-subtle">{isZh ? '失焦自动保存' : 'Saves on blur'}</span>
            </div>
            <textarea
              data-role="step-prompt-input"
              aria-label={isZh ? '本步补充指令' : 'Additional instructions for this step'}
              disabled={editingDisabled}
              rows={2}
              className="step-textarea mono"
              value={stepPromptDraft}
              onChange={(e) => setStepPromptDraft(e.target.value)}
              onBlur={() => {
                if (stepPromptDraft.trim() !== (subgoal.stepPrompt ?? '')) {
                  void onUpdateSubgoal({ stepPrompt: stepPromptDraft.trim() || null })
                }
              }}
              placeholder={subgoal.detail?.trim()
                ? (isZh ? '留空时，AI 会按本步的「完成要求」执行。' : 'Leave blank to use the step requirements.')
                : (isZh ? '未填写「完成要求」时，AI 会使用本步标题。' : 'Without requirements, the step title is used.')}
            />
          </div>

          <div className="step-field-group">
            <div className="step-field-label">{isZh ? '交棒触发方式' : 'Handoff trigger'}</div>
            <div className="step-chip-wrap">
              {HANDOFF_TRIGGER_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  data-handoff-trigger={opt.value}
                  className={`choice-chip${curTrigger === opt.value ? ' is-on' : ''}`}
                  disabled={editingDisabled}
                  onClick={() => void onUpdateSubgoal({ handoffTrigger: opt.value })}
                >
                  {isZh ? opt.zh : opt.en}
                </button>
              ))}
            </div>
          </div>

          <div className="step-grid-2">
            <label className="step-field-group">
              <span className="step-field-label">{isZh ? '隔离沙盒目录 (runs/... 或 wt/...)' : 'Sandbox dir'}</span>
              <input
                type="text"
                data-role="step-sandbox-input"
                disabled={editingDisabled}
                className="step-input mono"
                readOnly={Boolean(subgoal.research)}
                value={sandboxDraft}
                onChange={(e) => setSandboxDraft(e.target.value)}
                onBlur={() => {
                  if (sandboxDraft.trim() !== (subgoal.sandboxDir ?? '')) {
                    void onUpdateSubgoal({ sandboxDir: sandboxDraft.trim() || null })
                  }
                }}
                placeholder="runs/step-1"
              />
            </label>

            <div className="step-field-group">
              <span className="step-field-label">{isZh ? '子目标会话派发' : 'Step session'}</span>
              <div className="step-dispatch-row">
                {linkedConv ? (
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    style={{ flex: 1, justifyContent: 'flex-start', overflow: 'hidden' }}
                    onClick={() => onJumpSession(linkedConv.conversationId)}
                  >
                    <ExternalLink size={11} />
                    <span className="truncate">{linkedConv.title || linkedConv.conversationId.slice(0, 8)}</span>
                  </button>
                ) : (
                  <span className="step-hint-subtle" style={{ flex: 1 }}>
                    {isZh ? '未派发会话' : 'No linked session'}
                  </span>
                )}
                {!confirmOnly && <button
                  type="button"
                  data-role="subgoal-dispatch-btn"
                  className="btn btn-xs"
                  disabled={busy || disabledDispatch}
                  onClick={() => void onDispatchSubgoal()}
                >
                  <Play size={11} />
                  <span>{isZh ? '派发此步' : 'Run step'}</span>
                </button>}
              </div>
            </div>
          </div>
        </AgentSettings>
      )}
    </div>
  )
}
