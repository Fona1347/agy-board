import { useState } from 'react'
import { BookPlus } from 'lucide-react'
import type { TaskRecord } from '../../core/types.ts'
import { TAG_NAMES } from '../../core/research-templates.ts'
import { boardApi } from '../api.ts'
import { formatPhaseSubPhaseLabel, type Locale } from '../i18n.ts'

type Props = { task: TaskRecord; locale: Locale; onToast: (message: string) => void }

export function SaveAsTemplate({ task, locale, onToast, compact }: Props & { compact?: boolean }) {
  const [busy, setBusy] = useState(false)
  const zh = locale === 'zh'
  const label = zh ? '另存为活模板' : 'Save as research template'
  const save = async () => {
    setBusy(true)
    try {
      const { template } = await boardApi.saveTaskAsTemplate(task.id, locale)
      onToast(zh ? '已将 ' + template.stages.length + ' 步脱敏保存。可在「新建 → 科研活模板」中编辑。'
        : 'Saved ' + template.stages.length + ' anonymized steps. Edit them under New task → Research templates.')
    } catch (err) { onToast(err instanceof Error ? err.message : String(err)) }
    finally { setBusy(false) }
  }
  return <button type="button" className={compact ? 'focus-pin-btn' : 'btn btn-xs'} disabled={busy} title={label}
    aria-label={label} data-testid={'save-template-' + task.id} onClick={() => void save()}>
    <BookPlus size={13} />{!compact && label}
  </button>
}

export function ResearchBrief({ task, locale, onToast, onSelect }: Props & { onSelect?: (id: string) => void }) {
  const zh = locale === 'zh'
  const info = task.research
  if (!info) {
    return task.phase === 'closed' ? <div className="row-wrap"><SaveAsTemplate {...{ task, locale, onToast }} /></div> : null
  }
  return <div className="research-brief" data-testid="research-brief">
    <div className="row-wrap">
      {task.parentTaskId && <button type="button" className="btn btn-xs" disabled={!onSelect}
        onClick={() => onSelect?.(task.parentTaskId!)}>{zh ? '↑ 查看主线' : '↑ Open main task'}</button>}
      {info.tags.map((tag) => <span className="badge" key={tag}>{TAG_NAMES[tag][zh ? 0 : 1]}</span>)}
    </div>
    <details open={info.group || task.subPhase === 'draft'}>
      <summary>{zh ? '一页任务书' : 'One-page brief'}</summary>
      <dl>
        <dt>{zh ? '论点' : 'Claim'}</dt><dd>{info.claim}</dd>
        <dt>{zh ? '对照' : 'Baseline'}</dt><dd>{info.baseline}</dd>
        <dt>{zh ? '输入' : 'Inputs'}</dt>
        <dd>{info.inputs.map((row, i) => <div key={i}><code>{row.path}</code> · {row.units}</div>)}</dd>
        {info.constraints && <><dt>{zh ? '约束' : 'Constraints'}</dt><dd>{info.constraints}</dd></>}
        {info.guards.length > 0 && <><dt>{zh ? '验收' : 'Checks'}</dt>
          <dd>{info.guards.map((s, i) => <div key={i}>{s}</div>)}</dd></>}
      </dl>
    </details>
    {info.group && <div className="research-branches">
      <strong>{zh ? '支线与证据引用' : 'Branches and evidence'} · {task.researchBranches?.length ?? 0}</strong>
      {task.researchBranches?.map((b) => <div key={b.id}>
        <button type="button" className="btn btn-xs" disabled={!onSelect} onClick={() => onSelect?.(b.id)}>
          {b.workspace || b.title} · {formatPhaseSubPhaseLabel(b.phase, b.subPhase, locale)} ↗
        </button>
        {b.stale && <span className="input-warning-pill">{zh ? '输入已变化' : 'Inputs changed'}</span>}
        {!!b.refs.length && <details>
          <summary>TaskSpace Refs · {b.refs.length}</summary>
          {b.refs.map((r, i) => <div key={i}><code>{r.target}</code>{r.label && ' · ' + r.label}</div>)}
        </details>}
      </div>)}
    </div>}
    <SaveAsTemplate task={task} locale={locale} onToast={onToast} />
  </div>
}
