import { useState } from 'react'
import { hasOpenExecution, type RunScopeRequest, type TaskRecord } from '../../core/types.ts'
import { hasStaleInputs, rerunSelection } from '../../core/subgoals.ts'
import type { Locale } from '../i18n.ts'

type Props = {
  task: TaskRecord
  locale: Locale
  busy: boolean
  onStart: (request: RunScopeRequest) => void
  onRelease: (scopeId: string) => void
}

function startRange({ task, locale, onStart }: Props, selected: TaskRecord['subgoals'], rerun: boolean) {
  if (rerun) {
    const zh = locale === 'zh'
    const refs = [...new Set(selected.flatMap((s) => (s.expectedRefs ?? []).map((file) =>
      s.sandboxDir ? s.sandboxDir + '/' + file : file)))]
    const warning = zh ? '重跑以下步骤？可能更新所列输出文件。' : 'Rerun these steps? This may update the listed outputs.'
    const extra = refs.length > 8 ? [zh ? '另有 ' + (refs.length - 8) + ' 个文件' : '+' + (refs.length - 8) + ' more files'] : []
    if (!window.confirm([warning, ...selected.map((s) => s.title), ...refs.slice(0, 8), ...extra].join('\n'))) return
  }
  onStart({
    startSubgoalId: selected[0].id, endSubgoalId: selected.at(-1)!.id, expectedStepIds: selected.map((s) => s.id),
    ...(rerun ? { expectedRerun: rerunSelection(selected) } : {}),
    rerun, approvalDigest: task.approvalDigest ?? null, planReceipt: task.planReceipt ?? null,
  })
}

function ChangedInputs(props: Props & { waiting: boolean }) {
  const { task, locale, busy, waiting } = props
  const zh = locale === 'zh'
  const steps = task.subgoals
  const affected = steps.filter(hasStaleInputs)
  if (!affected.length) return null
  const from = steps.indexOf(affected[0])
  let end = from
  // Never reopen a human checkpoint or an unaffected step just to join two ranges.
  while (end + 1 < steps.length && hasStaleInputs(steps[end + 1]) && steps[end + 1].assignee !== 'human') end++
  const range = steps.slice(from, end + 1)
  const files = new Set(affected.flatMap((step) => step.staleInputs!.map((file) => {
    const source = steps.find((s) => s.id === file.sourceStepId)
    const path = source?.sandboxDir ? source.sandboxDir + '/' + file.path : file.path
    return file.reason === 'unavailable' ? path + (zh ? '（无法读取）' : ' (unavailable)') : path
  })))
  const needsFile = range[0].staleInputs!.some((f) => f.reason === 'unavailable')
  const locked = (task.runScope && task.runScope.finishedAt === undefined) || task.phase === 'on_hold' ||
    task.approvedAt === undefined || waiting || needsFile
  const label = from === end ? String(from + 1) : (from + 1) + '–' + (end + 1)
  return <div className="run-scope input-warning" role="status" data-testid="stale-inputs">
    <strong>{zh ? '上游数据有变化' : 'Input data changed'}</strong>
    {[...files].map((file) => <code key={file}>{file}</code>)}
    <span>{zh ? '受影响的步骤' : 'Affected steps'} · {affected.map((s) => (steps.indexOf(s) + 1) + ' ' + s.title).join(' · ')}</span>
    <small>{needsFile ? (zh ? '请先恢复输入文件，原有产物已保留。' : 'Restore the input files first. Existing outputs are unchanged.')
      : (zh ? '原有产物已保留，确认后才会重跑。' : 'Outputs are unchanged. Rerunning requires your confirmation.')}</small>
    <button type="button" className="btn btn-xs" data-testid="rerun-affected"
      disabled={busy || locked || (!task.workspaceId && !task.workspacePath)}
      onClick={() => startRange(props, range, true)}>
      {zh ? '重跑第 ' + label + ' 步' : (from === end ? 'Rerun step ' : 'Rerun steps ') + label}
    </button>
  </div>
}

export function RunScopeControl(props: Props) {
  const { task } = props
  if (!task.subgoals.length || task.taskKind === 'human' || task.archivedAt !== undefined ||
      task.subPhase === 'idea' || task.subPhase === 'cancelled') return null
  const waiting = hasOpenExecution(task) || task.subgoals.some((s) => s.status === 'verifying')
  return <>
    <ChangedInputs {...props} waiting={waiting} />
    <ScopePicker {...props} waiting={waiting} />
  </>
}

function ScopePicker(props: Props & { waiting: boolean }) {
  const { task, locale, busy, waiting, onRelease } = props
  const zh = locale === 'zh'
  const steps = task.subgoals
  const scope = task.runScope
  const [fromId, setFromId] = useState('')
  const [toId, setToId] = useState('')
  if (scope) {
    const from = steps.findIndex((s) => s.id === scope.startSubgoalId)
    const end = steps.findIndex((s) => s.id === scope.endSubgoalId)
    const ended = scope.finishedAt !== undefined
    return <div className="run-scope" role="status" data-testid="scope-status">
      <strong>{ended ? (zh ? '选中步骤已停靠，等待检查' : 'Selection stopped for inspection')
        : (zh ? '仅执行选中步骤' : 'Running selected steps only')}</strong>
      {from >= 0 && end >= 0 && <span>{from + 1} – {end + 1} · {steps[end].title}</span>}
      <small>{zh ? '解除范围不会自动启动后续步骤。' : 'Releasing this range does not start the next step.'}</small>
      <button type="button" className="btn btn-xs" disabled={busy || waiting} data-testid="scope-release"
        onClick={() => onRelease(scope.id)}>{zh ? '解除范围' : 'Release selection'}</button>
    </div>
  }
  if (task.subPhase === 'draft' || task.subPhase === 'backlog' || task.phase === 'on_hold' || waiting) return null
  const fallback = Math.max(0, steps.findIndex((s) => s.status === 'open' || s.status === 'in_progress'))
  const from = steps.some((s) => s.id === fromId) ? steps.findIndex((s) => s.id === fromId) : fallback
  const to = Math.max(from, steps.findIndex((s) => s.id === toId))
  const selected = steps.slice(from, to + 1)
  const rerun = selected.some((s) => s.status === 'done' || s.status === 'skipped')
  return <details className="run-scope" data-testid="scope-control">
    <summary>{zh ? '只跑选中步骤' : 'Run selected steps'}</summary>
    <div className="scope-fields">
      <label>{zh ? '从' : 'From'}
        <select value={steps[from].id} className="step-input" data-testid="scope-from" disabled={busy}
          onChange={(e) => { setFromId(e.currentTarget.value); setToId(e.currentTarget.value) }}>
          {steps.map((s, i) => <option key={s.id} value={s.id}>{i + 1} · {s.title}</option>)}
        </select>
      </label>
      <label>{zh ? '到（含）' : 'Through'}
        <select value={steps[to].id} className="step-input" data-testid="scope-to" disabled={busy}
          onChange={(e) => setToId(e.currentTarget.value)}>
          {steps.slice(from).map((s, i) => <option key={s.id} value={s.id}>{i + from + 1} · {s.title}</option>)}
        </select>
      </label>
      <small>{zh ? '完成后停在第 ' + (to + 1) + ' 步，等你检查。' : 'Stop after step ' + (to + 1) + ' for your review.'}</small>
      <button type="button" className="btn btn-xs" data-testid="scope-start" disabled={busy || (!task.workspaceId && !task.workspacePath)}
        onClick={() => startRange(props, selected, rerun)}>{rerun ? (zh ? '重跑选中步骤' : 'Rerun selection') : (zh ? '启动选中步骤' : 'Start selection')}</button>
      {!task.workspaceId && !task.workspacePath && <small>{zh ? '请先绑定工作区。' : 'Link a workspace first.'}</small>}
    </div>
  </details>
}
