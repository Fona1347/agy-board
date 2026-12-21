import { useEffect, useState, type FormEvent } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, Trash2 } from 'lucide-react'
import {
  RESEARCH_ROLES, RESEARCH_TAGS, fillSlots, type ResearchInput, type ResearchRole,
  type ResearchStage, type ResearchTemplate, type TemplateCatalog,
} from '../../core/research.ts'
import { builtinTemplates, defaultStage, ROLE_NAMES, TAG_NAMES } from '../../core/research-templates.ts'
import type { WorkspaceRecord } from '../../core/types.ts'
import { boardApi } from '../api.ts'
import type { Locale } from '../i18n.ts'

type Props = {
  locale: Locale
  workspaces: WorkspaceRecord[]
  defaultWorkspaceId?: string
  defaultTitle?: string
  onBack: () => void
  onCreated: (taskId: string) => Promise<void>
}

function StageEditor({ stage, index, count, locale, change, move, remove }: {
  stage: ResearchStage; index: number; count: number; locale: Locale
  change: (stage: ResearchStage) => void; move: (to: number) => void; remove: () => void
}) {
  const zh = locale === 'zh'
  const p = zh ? 0 : 1
  const patch = (value: Partial<ResearchStage>) => change({ ...stage, ...value })
  return <details className="research-stage" data-testid="research-stage">
    <summary><span>{index + 1}</span>{stage.title}
      <small>{stage.role === 'appointment' ? (zh ? '我' : 'Me') :
        stage.role === 'figure' || stage.role === 'writing' ? (zh ? 'AI · 互审' : 'AI · Review') : 'AI'}</small>
    </summary>
    <div className="research-fields">
      <div className="research-pair">
        <label className="form-label">{zh ? '步骤类型' : 'Step type'}
          <select className="input-field" value={stage.role} onChange={(e) => {
            const role = e.target.value as ResearchRole
            change(defaultStage(role, locale))
          }}>
            {RESEARCH_ROLES.map((r) => <option key={r} value={r}>{ROLE_NAMES[r][p]}</option>)}
          </select>
        </label>
        {stage.role === 'appointment'
          ? <label className="form-label">{zh ? '到这步时提醒我' : 'Reminder on handoff'}
            <input type="time" className="input-field" value={stage.reminderTime ?? ''}
              onChange={(e) => patch({ reminderTime: e.target.value || undefined })} />
          </label>
          : <label className="form-label">{zh ? '本步输出文件' : 'Step output file'}
            <input className="input-field" value={stage.output ?? ''} maxLength={200}
              required={stage.role === 'writing' || stage.role === 'figure'}
              onChange={(e) => patch({ output: e.target.value || undefined })} />
          </label>}
      </div>
      {stage.role === 'figure' && <div className="research-pair">
        <label className="form-label">{zh ? 'PNG 最小宽度 (px)' : 'Minimum PNG width (px)'}
          <input className="input-field" type="number" required min={1} max={32000} value={stage.minWidth ?? ''}
            onChange={(e) => patch({ minWidth: Number(e.target.value) || undefined })} />
        </label>
        <label className="form-label">{zh ? '最小高度 (px)' : 'Minimum height (px)'}
          <input className="input-field" type="number" required min={1} max={32000} value={stage.minHeight ?? ''}
            onChange={(e) => patch({ minHeight: Number(e.target.value) || undefined })} />
        </label>
      </div>}
      <label className="form-label">{zh ? '步骤标题' : 'Step title'}
        <input required className="input-field" maxLength={100} value={stage.title} onChange={(e) => patch({ title: e.target.value })} />
      </label>
      <label className="form-label">{zh ? '要求与验收方式' : 'Instructions and acceptance checks'}
        <textarea className="textarea-field" maxLength={900} rows={3} value={stage.detail} onChange={(e) => patch({ detail: e.target.value })} />
      </label>
      <div className="row-wrap">
        <button type="button" className="btn btn-xs" disabled={!index} onClick={() => move(index - 1)}>
          <ArrowUp size={12} />{zh ? '上移' : 'Move up'}
        </button>
        <button type="button" className="btn btn-xs" disabled={index + 1 === count} onClick={() => move(index + 1)}>
          <ArrowDown size={12} />{zh ? '下移' : 'Move down'}
        </button>
        <button type="button" className="btn btn-xs" disabled={count === 1} onClick={remove}>
          <Trash2 size={12} />{zh ? '移除' : 'Remove'}
        </button>
      </div>
    </div>
  </details>
}

export function ResearchTemplates({ locale, workspaces, defaultWorkspaceId, defaultTitle, onBack, onCreated }: Props) {
  const zh = locale === 'zh'
  const [catalog, setCatalog] = useState<TemplateCatalog>()
  const [active, setActive] = useState<ResearchTemplate>()
  const [workspaceIds, setWorkspaceIds] = useState<string[]>(() => {
    const id = workspaces.find((w) => w.id === defaultWorkspaceId)?.id ?? workspaces[0]?.id
    return id ? [id] : []
  })
  const [group, setGroup] = useState(false)
  const [title, setTitle] = useState(defaultTitle ?? '')
  const [claim, setClaim] = useState('')
  const [baseline, setBaseline] = useState('')
  const [constraints, setConstraints] = useState('')
  const [inputs, setInputs] = useState<ResearchInput[]>([{ path: '', units: '' }])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let disposed = false
    setBusy(true)
    boardApi.researchTemplates(locale).then((items) => {
      if (disposed) return
      setCatalog(items)
      setActive(current => items.items.find(t => t.id === current?.id) ?? items.items[0])
      setError('')
      setMessage('')
    }).catch((err) => { if (!disposed) setError(String(err)) })
      .finally(() => { if (!disposed) setBusy(false) })
    return () => { disposed = true }
  }, [locale, reload])

  const dirty = Boolean(active && active !== catalog?.items.find((t) => t.id === active.id))
  const mayLeave = () => !dirty || window.confirm(zh ? '放弃这次对模板步骤的修改？' : 'Discard your edits to this template?')
  const update = (patch: Partial<ResearchTemplate>) => { if (active) setActive({ ...active, ...patch }); setMessage('') }
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setMessage('')
    setError('')
    try { await action() }
    catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setBusy(false) }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!active || !workspaceIds.length || busy) return
    const fields = { inputs, claim, baseline, constraints }
    const template = { ...active, guards: active.guards.map((s) => s.trim()).filter(Boolean) }
    void run(async () => {
      const { task } = await boardApi.instantiateResearch({
        ...fields, title: title.trim() || fillSlots(active.name, fields).slice(0, 120), template,
        locale, workspaceIds, group,
      })
      await onCreated(task.id)
    })
  }
  const change = (t: ResearchTemplate, restore: boolean) => {
    if (!restore && !window.confirm(zh ? '删除此模板？已创建的卡片会保留。' : 'Delete this template? Existing cards will be kept.')) return
    void run(async () => {
      const version = restore ? catalog?.deletedRevisions?.[t.id] ?? 0 : t.revision
      await boardApi.changeTemplate(t.id, version, restore)
      const result = await boardApi.researchTemplates(locale)
      setCatalog(result)
      if (!restore || !active) setActive(result.items.find((s) => s.id === t.id) ?? result.items[0])
      else if (!dirty) setActive(result.items.find((s) => s.id === active.id))
    })
  }
  const save = () => {
    if (!active || !catalog) return
    void run(async () => {
      const { template } = await boardApi.saveTemplate({ ...active, guards: active.guards.map((s) => s.trim()).filter(Boolean) })
      setActive(template)
      setCatalog({ ...catalog, items: catalog.items.map((s) => s.id === template.id ? template : s) })
      setMessage(zh ? '模板已更新。本次任务书只用于建卡。' : 'Template saved. The brief stays with this task.')
    })
  }
  const addStep = (role: ResearchRole) => {
    if (!active) return
    const stages = active.stages.slice()
    const beforeFigure = stages.findIndex((s) => s.role === 'figure')
    stages.splice(role === 'appointment' && beforeFigure >= 0 ? beforeFigure : stages.length, 0, defaultStage(role, locale))
    update({ stages })
  }
  const setInput = (i: number, patch: Partial<ResearchInput>) =>
    setInputs(inputs.map((item, j) => j === i ? { ...item, ...patch } : item))
  return <form className="modal-body research-editor" data-testid="research-editor" onSubmit={submit}>
    <div className="row-wrap">
      <button type="button" className="btn btn-xs" disabled={busy} onClick={() => { if (mayLeave()) onBack() }}>
        <ChevronLeft size={12} />{zh ? '返回普通建卡' : 'Back to task'}
      </button>
      <strong>{zh ? '科研活模板' : 'Research templates'}</strong>
    </div>
    {!catalog && (!error ? <span>{zh ? '正在读取…' : 'Loading…'}</span> :
      <button type="button" className="btn btn-xs" onClick={() => setReload((n) => n + 1)}>{zh ? '重试' : 'Retry'}</button>)}
    {catalog && <fieldset disabled={busy}>
      {active && <>
        <label className="form-label">{zh ? '从模板开始' : 'Start from a template'}
          <select className="input-field" data-testid="research-preset" value={active.id} onChange={(e) => {
            if (!mayLeave()) return
            setActive(catalog.items.find((t) => t.id === e.target.value))
            setError(''); setMessage('')
          }}>
            {catalog.items.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <div className="row-wrap">
          {active.tags.map((t) => <span className="badge" key={t}>{TAG_NAMES[t][zh ? 0 : 1]}</span>)}
        </div>
        <div className="research-stages">
          {active.stages.map((stage, i) => <StageEditor key={active.id + '-' + i} stage={stage} index={i}
            count={active.stages.length} locale={locale}
            change={(s) => update({ stages: active.stages.map((item, j) => j === i ? s : item) })}
            move={(to) => {
              const copy = active.stages.slice()
              copy.splice(i, 1)
              copy.splice(to, 0, stage)
              update({ stages: copy })
            }}
            remove={() => update({ stages: active.stages.filter((_, j) => j !== i) })} />)}
        </div>
        <div className="row-wrap">
          <button type="button" className="btn btn-xs" disabled={active.stages.length >= 32}
            onClick={() => addStep('custom')}>{zh ? '+ AI 步骤' : '+ AI step'}</button>
          <button type="button" className="btn btn-xs" disabled={active.stages.length >= 32} data-testid="research-appointment"
            onClick={() => addStep('appointment')}>{zh ? '+ 线下预约' : '+ Appointment'}</button>
        </div>
        <details className="research-defaults">
          <summary>{zh ? '模板设置与验收要求' : 'Template settings and checks'}</summary>
          <div className="research-fields">
            <label className="form-label">{zh ? '模板名称' : 'Template name'}
              <input className="input-field" value={active.name} maxLength={100} required
                onChange={(e) => update({ name: e.target.value })} />
            </label>
            <div className="row-wrap">{RESEARCH_TAGS.map((key) => {
              const picked = active.tags.includes(key)
              return <button type="button" key={key} className={'choice-chip' + (picked ? ' is-on' : '')}
                aria-pressed={picked} disabled={picked && active.tags.length === 1}
                onClick={() => update({ tags: picked ? active.tags.filter((t) => t !== key) : [...active.tags, key] })}>
                {TAG_NAMES[key][zh ? 0 : 1]}
              </button>
            })}</div>
            <label className="form-label">{zh ? '默认验收要求，每行一条' : 'Default checks, one per line'}
              <textarea className="textarea-field" rows={3} value={active.guards.join('\n')}
                onChange={(e) => update({ guards: e.target.value.split('\n') })} />
            </label>
            <small>{zh ? '步骤要求中可填入变量' : 'Available placeholders'} · {'{{claim}} {{baseline}} {{input}} {{units}} {{constraints}}'}</small>
            <button type="button" className="btn btn-xs" data-testid="research-delete"
              onClick={() => change(active, false)}>{zh ? '删除模板' : 'Delete template'}</button>
          </div>
        </details>
        {dirty && <div className="row-wrap">
          <small>{zh ? '修改只用于本次建卡，保存后才会更改模板。' : 'Edits apply to this draft. Save to update the template.'}</small>
          <button type="button" className="btn btn-xs" data-testid="research-save" onClick={save}>{zh ? '保存模板' : 'Save template'}</button>
        </div>}
        {message && <span role="status">{message}</span>}
      </>}
      {catalog.deleted.length > 0 && <div className="row-wrap">
        {builtinTemplates(locale).filter((t) => catalog.deleted.includes(t.id)).map((t) => (
          <button key={t.id} type="button" className="btn btn-xs" onClick={() => change(t, true)}>
            {zh ? '恢复' : 'Restore'} · {t.name}
          </button>
        ))}
      </div>}
      {active && <>
        <strong>{zh ? '本次任务书' : 'Task brief'}</strong>
        <label className="form-label">{zh ? '任务名称' : 'Task title'}
          <input className="input-field" placeholder={active.name} value={title} maxLength={120}
            onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="research-check">
          <input type="checkbox" checked={group} data-testid="research-group" onChange={(e) => {
            setGroup(e.target.checked)
            if (!e.target.checked) setWorkspaceIds(workspaceIds.slice(0, 1))
          }} />
          {zh ? '大课题，每个工作区一张支线卡' : 'Group one branch per workspace'}
        </label>
        {group ? <div className="research-workspaces">
          {workspaces.map((w) => <label key={w.id} className="research-check" title={w.rootPath}>
            <input type="checkbox" checked={workspaceIds.includes(w.id)}
              disabled={workspaceIds.length >= 12 && !workspaceIds.includes(w.id)}
              onChange={(e) => setWorkspaceIds(e.target.checked ? [...workspaceIds, w.id] : workspaceIds.filter((s) => s !== w.id))} />
            {w.name}
          </label>)}
          <small>{zh ? '各支线按相同的相对路径读取本仓库文件，主卡汇总引用。'
            : 'Use the same relative input paths in each workspace. The main task collects references.'}</small>
        </div> : <label className="form-label">{zh ? '工作区' : 'Workspace'}
          <select className="input-field" value={workspaceIds[0] ?? ''} required
            onChange={(e) => setWorkspaceIds(e.target.value ? [e.target.value] : [])}>
            <option value="">{zh ? '选择工作区' : 'Choose a workspace'}</option>
            {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>}
        <label className="form-label">{zh ? '待核实的核心论点' : 'Claim to test'}
          <input className="input-field" data-testid="research-claim" required maxLength={220} value={claim}
            onChange={(e) => setClaim(e.target.value)} />
        </label>
        <label className="form-label">{zh ? '对照基线' : 'Comparison baseline'}
          <input className="input-field" data-testid="research-baseline" required maxLength={220} value={baseline}
            onChange={(e) => setBaseline(e.target.value)} />
        </label>
        {inputs.map((row, i) => <div className="research-input" key={i}>
          <label className="form-label">{zh ? '输入文件相对路径' : 'Relative input path'}
            <input className="input-field" data-testid="research-path" placeholder="data/trial.csv" maxLength={200}
              value={row.path} required onChange={(e) => setInput(i, { path: e.target.value })} />
          </label>
          <label className="form-label">{zh ? '量纲单位' : 'Units'}
            <input className="input-field" data-testid="research-units" maxLength={48} value={row.units} required
              placeholder={zh ? '次、秒、无量纲' : 'Count, s, ratio'} onChange={(e) => setInput(i, { units: e.target.value })} />
          </label>
          {inputs.length > 1 && <button type="button" className="btn btn-xs" aria-label={zh ? '移除输入文件' : 'Remove input'}
            onClick={() => setInputs(inputs.filter((_, j) => j !== i))}><Trash2 size={12} /></button>}
        </div>)}
        {inputs.length < 6 && <button className="btn btn-xs" type="button" onClick={() => setInputs([...inputs, { path: '', units: '' }])}>
          {zh ? '+ 输入文件' : '+ Input file'}
        </button>}
        <label className="form-label">{zh ? '关键约束（选填）' : 'Constraints (optional)'}
          <textarea className="textarea-field" rows={2} maxLength={420} value={constraints}
            onChange={(e) => setConstraints(e.target.value)} />
        </label>
        <small>{!workspaceIds.length ? (zh ? '请先选择工作区。' : 'Choose a workspace first.')
          : (zh ? '审校通过后才能执行。原始输入保持只读，产出放入 runs/ 的分步目录。'
            : 'Approve before execution. Inputs stay read-only. Each step writes to its own directory under runs/.')}</small>
      </>}
    </fieldset>}
    {error.includes('template-changed') ? <div className="row-wrap">
      <small role="alert" className="text-danger">
        {zh ? '模板已在其他窗口更改。刷新后会保留本次任务书。' : 'This template changed in another window. Reloading keeps your brief.'}
      </small>
      <button type="button" className="btn btn-xs" disabled={busy} data-testid="research-reload"
        onClick={() => { if (mayLeave()) setReload(n => n + 1) }}>
        {zh ? '刷新模板库' : 'Reload library'}
      </button>
    </div> : error && <div role="alert" className="badge badge-danger">{error}</div>}
    {active && <div className="row-wrap">
      <button type="submit" className="btn btn-primary" disabled={busy || !workspaceIds.length} data-testid="research-create">
        {group ? (zh ? '创建主线和支线草稿' : 'Create group and branch drafts') : (zh ? '创建接力草稿' : 'Create relay draft')}
      </button>
    </div>}
  </form>
}
