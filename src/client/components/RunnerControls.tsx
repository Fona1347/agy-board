import { useDraftField, useReportDirty } from '../useDraftField.ts'
import { RUNNER_MODES, type GateMode, type GateSpec, type RunnerMode, type SubgoalRecord } from '../../core/types.ts'
import { ResearchEvidence } from './ResearchEvidence.tsx'
import { gateLabel, modelLabel, runnerLabel } from '../runner-display.ts'
import type { Locale } from '../i18n.ts'

export function RunnerSelect({ mode = 'goal_continuous', locale, compact, disabled, onChange }: {
  mode?: RunnerMode
  locale: Locale
  compact?: boolean
  disabled?: boolean
  onChange: (value: RunnerMode) => void
}) {
  const zh = locale === 'zh'
  return (
    <label className={compact ? 'runner-select is-compact' : 'runner-select'} title={runnerLabel(mode, zh)}>
      {compact && <span aria-hidden="true">{mode === 'parallel' ? (zh ? '并发' : 'Parallel') : mode === 'manual' ? (zh ? '手动' : 'Manual') : (zh ? '⚡ 连续' : '⚡ Auto')}</span>}
      <select
        aria-label={zh ? '推进方式' : 'Execution mode'}
        data-role="runner-mode"
        disabled={disabled}
        value={mode}
        onChange={(e) => onChange(e.currentTarget.value as RunnerMode)}
      >
        {RUNNER_MODES.map((id) => <option key={id} value={id}>{runnerLabel(id, zh)}</option>)}
      </select>
    </label>
  )
}

export type StepGatePatch = GateSpec & { detail?: string; dependencies?: string[]; status?: 'open' }
export interface GateControlProps {
  onDirtyChange?: (dirty: boolean) => void
  steps?: readonly SubgoalRecord[]
  maxAttempts?: number
  onVerdict?: (pass: boolean, summary?: string) => Promise<void>
}

export function GateControls({ step, steps, locale, busy, maxAttempts = 3, save, onVerdict, onDirtyChange }: GateControlProps & {
  step: SubgoalRecord
  locale: Locale
  busy?: boolean
  save: (patch: StepGatePatch) => Promise<void>
}) {
  const zh = locale === 'zh'
  const receipt = step.lastGateReceipt
  const reviewId = [step.id, receipt?.attempt, receipt?.reviewConversationId, receipt?.reviewState].join('/')
  const [reason, setReason] = useDraftField<string>(reviewId, '')
  const pending = step.status === 'verifying'
  const researchReview = step.research?.role === 'figure' || step.research?.role === 'writing'
  const held = receipt?.reviewState === 'needs_human'
  const refs = (step.expectedRefs ?? []).join('\n')
  const [detailDraft, setDetailDraft] = useDraftField(step.id, step.detail ?? '')
  const [commandDraft, setCommandDraft] = useDraftField(step.id, step.verifyCmd ?? '')
  const [refsDraft, setRefsDraft] = useDraftField(step.id, refs)
  const parseRefs = (value: string) => [...new Set(value.split('\n').map(line => line.trim()).filter(Boolean))]
  useReportDirty(detailDraft.trim() !== (step.detail ?? '').trim() ||
    commandDraft.trim() !== (step.verifyCmd ?? '') || parseRefs(refsDraft).join('\n') !== refs, onDirtyChange)
  const model = modelLabel(receipt, zh)
  return (
    <div className="step-inspector-body" data-role="gate-controls">
      {receipt && (
        <div className="gate-receipt" data-result={receipt.passed ? 'pass' : 'attention'}>
          <strong>{gateLabel(step, zh)} · {receipt.attempt}/{maxAttempts}</strong>
          {model && <div>{model}</div>}
          <div>{receipt.summary}</div>
          {!step.reviewLedger?.items.length && receipt.issues?.map((issue, i) => <div key={i}>• {issue}</div>)}
          {receipt.outputTail && (
            <details><summary>{zh ? '验证日志' : 'Check output'}</summary><pre>{receipt.outputTail}</pre></details>
          )}
          {held && onVerdict && (
            <div className="step-field-group">
              <input className="step-input" aria-label={zh ? '复核意见' : 'Review note'} value={reason}
                placeholder={zh ? '退回时填写要改的问题' : 'Give a reason to send back'} onChange={(e) => setReason(e.target.value)} />
              <div className="step-chip-wrap">
                <button type="button" className="btn btn-xs" disabled={busy || !reason.trim()}
                  onClick={() => void onVerdict(false, reason.trim())}>{zh ? '退回重修' : 'Send back'}</button>
                <button type="button" className="btn btn-xs" disabled={busy}
                  onClick={() => void onVerdict(true, reason.trim() || undefined)}>{zh ? '人工确认通过' : 'Confirm pass'}</button>
              </div>
            </div>
          )}
          {pending && !held && (
            <button type="button" className="btn btn-xs" disabled={busy} onClick={() => void save({ status: 'open' })}>
              {zh ? '撤回复核并重开' : 'Withdraw review and reopen'}
            </button>
          )}
          {!pending && !receipt.passed && receipt.attempt >= maxAttempts && (
            <button type="button" className="btn btn-xs" disabled={busy} onClick={() => void save({ status: 'open' })}>
              {zh ? '重开此步并清零次数' : 'Reopen and reset attempts'}
            </button>
          )}
        </div>
      )}
      <ResearchEvidence step={step} locale={locale} />
      <label className="step-field-group">
        <span className="step-field-label">{zh ? '完成要求' : 'Requirements'}</span>
        <textarea className="step-textarea" rows={2} value={detailDraft} disabled={pending}
          onChange={e => setDetailDraft(e.target.value)}
          onBlur={(e) => {
            const detail = e.target.value.trim()
            if (detail !== (step.detail || '')) void save({ detail })
          }} />
      </label>
      <label className="step-field-group">
        <span className="step-field-label">{zh ? '验收关卡' : 'Verification'}
          {step.research?.role === 'figure' && ' · PNG ≥ ' + step.research.minWidth + ' × ' + step.research.minHeight + ' px'}
        </span>
        <select className="step-input" data-role="gate-mode" disabled={busy || pending || researchReview} value={step.gateMode ?? 'auto'}
          onChange={(e) => void save({ gateMode: e.target.value as GateMode })}>
          <option value="auto">{zh ? '自动检查文件和命令' : 'Check files and command'}</option>
          <option value="review">{zh ? '检查后独立 AI 复核' : 'Checks + independent review'}</option>
          <option value="manual">{zh ? '人工确认' : 'Human confirmation'}</option>
        </select>
      </label>
      <label className="step-field-group">
        <span className="step-field-label">{zh ? '验证命令 · 修改后需重新审校' : 'Command · changes require approval'}</span>
        <textarea rows={2} className="step-textarea mono" data-role="verify-cmd" dir="ltr" spellCheck={false}
          value={commandDraft} disabled={pending} maxLength={4096}
          onChange={e => setCommandDraft(e.target.value)}
          onBlur={(e) => {
            const verifyCmd = e.target.value.trim()
            if (verifyCmd !== (step.verifyCmd ?? '')) void save({ verifyCmd })
          }} />
      </label>
      <label className="step-field-group">
        <span className="step-field-label">{zh ? '必交文件 · 每行一个相对路径' : 'Required files · one relative path per line'}</span>
        <textarea rows={2} className="step-textarea mono" data-role="expected-refs" value={refsDraft}
          onChange={e => setRefsDraft(e.target.value)}
          disabled={pending} onBlur={(e) => {
            const expectedRefs = parseRefs(e.target.value)
            if (expectedRefs.join('\n') !== refs) void save({ expectedRefs })
          }} />
      </label>
      {steps && steps.length > 1 && (
        <details>
          <summary className="step-field-label">{zh ? '前置步骤' : 'Prerequisites'} ({step.dependencies.length})</summary>
          <div className="step-chip-wrap">
            {steps.map((prev, index) => {
              if (prev.id === step.id) return null
              const selected = step.dependencies.includes(prev.id)
              return (
                <button key={prev.id} type="button" className={'choice-chip gate-dependency' + (selected ? ' is-on' : '')}
                  disabled={busy || pending} aria-pressed={selected}
                  onClick={() => void save({ dependencies: selected
                    ? step.dependencies.filter((id) => id !== prev.id) : [...step.dependencies, prev.id] })}>
                  {index + 1} · {prev.title}
                </button>
              )
            })}
          </div>
        </details>
      )}
    </div>
  )
}
