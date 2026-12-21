import type { TaskRecord, SubgoalRecord } from './types.ts'
import type { ResearchLocale, ResearchRole, ResearchStage, ResearchTag, ResearchTemplate, TemplateCatalog } from './research.ts'

export const TAG_NAMES: Record<ResearchTag, [string, string]> = {
  experiment: ['实验', 'Experiment'], simulation: ['仿真', 'Simulation'], computation: ['计算', 'Computation'],
  clinical: ['临床', 'Clinical'], metrology: ['计量', 'Metrology'], external: ['外部采集等待', 'External collection'],
  qualitative: ['定性', 'Qualitative'], theory: ['理论', 'Theory'], mixed: ['混合', 'Mixed'],
}

export const ROLE_NAMES: Record<ResearchRole, [string, string]> = {
  baseline: ['基线', 'Baseline'], analysis: ['数据与计算', 'Analysis'], figure: ['绘图与看图', 'Figure review'],
  writing: ['撰写与互审', 'Writing review'], appointment: ['线下预约', 'Appointment'], custom: ['自定义', 'Custom'],
}

export function defaultStage(role: ResearchRole, locale: ResearchLocale): ResearchStage {
  const zh = locale === 'zh'
  switch (role) {
    case 'baseline': return {
      role, output: 'baseline.md', title: zh ? '列出参数和对照基线' : 'Record parameters and baseline',
      detail: zh ? '以 {{baseline}} 为对照。列出参数、单位、来源、固定项和变化项，标明缺失信息。'
        : 'Compare against {{baseline}}. List parameters, units, sources, fixed and varying factors. Flag gaps.',
    }
    case 'analysis': return {
      role, output: 'summary.csv', title: zh ? '清洗 CSV 并统计' : 'Clean and summarize the CSV',
      detail: zh ? '只读 {{input}}。核对 {{units}}，记录缺失、重复和排除规则，导出样本量和统计摘要。保留原始数据。'
        : 'Read {{input}} without changing it. Check {{units}}, document exclusions, duplicates and gaps. Export counts and summary statistics.',
    }
    case 'figure': return {
      role, output: 'figure.png', minWidth: 1200, minHeight: 800,
      title: zh ? '绘制对比图并核验图面' : 'Plot comparisons and inspect the image',
      detail: zh ? '按 {{baseline}} 对齐坐标与 {{units}}。导出 PNG，对照源表检查数值、图例、字号和标注，交给独立会话看图。'
        : 'Align axes and {{units}} with {{baseline}}. Export a PNG. Check labels, legend, scale and values against the source before independent visual review.',
    }
    case 'writing': return {
      role, output: 'discussion.md', title: zh ? '撰写结果与讨论，逐条互审' : 'Draft results and discussion for review',
      detail: zh ? '检验论点「{{claim}}」。每条结论指向图表或数据，区分观察与推测。删掉空泛辩解，保留局限和反例，逐项答复上轮意见。'
        : 'Test the claim “{{claim}}”. Cite evidence for each conclusion. Separate observations from inference. Cut defensive filler, preserve limits and counterexamples, and answer prior issues.',
    }
    case 'appointment': return {
      role, reminderTime: '09:00', title: zh ? '等我完成线下预约并确认资料' : 'Wait for my appointment and records',
      detail: zh ? '停在这里。由我安排线下事项，确认已有记录可以使用后，手动勾选交棒。'
        : 'Pause here. I will handle the appointment and confirm the records are available before handing off.',
    }
    case 'custom': return {
      role, title: zh ? '检查补充证据' : 'Check supporting evidence',
      detail: zh ? '依据 {{constraints}} 核查 {{claim}} 的证据，记录疑点。'
        : 'Check evidence for {{claim}} against {{constraints}} and record open questions.',
    }
  }
}

export function builtinTemplates(locale: ResearchLocale): ResearchTemplate[] {
  const zh = locale === 'zh'
  const step = (role: ResearchRole, options: Partial<ResearchStage> = {}) => ({ ...defaultStage(role, locale), ...options })
  const units = zh ? '核对单位和来源，缺少数据时停下说明。' : 'Check units and sources. Stop and report missing data.'
  const evidence = zh ? '结论须能回溯到图表和原始输入。' : 'Trace each conclusion back to a figure or original input.'
  return [
    {
      id: 'comparison', revision: 0, name: zh ? '仿真与算法对比' : 'Simulation and algorithm comparison',
      tags: ['simulation', 'computation'], guards: [units, evidence],
      stages: [
        step('baseline'),
        step('analysis', {
          title: zh ? '准备分组脚本与对照表' : 'Prepare group scripts and comparison table',
          detail: zh ? '按基线在本步目录分组保存可复现脚本与参数表。从 {{input}} 汇总各组已有结果。需要运行脚本时，先交由人审校验证命令，不得编造输出。'
            : 'Save reproducible scripts and settings per group in this step’s directory. Summarize existing results from {{input}}. Ask for approval of any verification command needed to run scripts. Never invent output.',
        }),
        step('figure'), step('writing', { title: zh ? '撰写对比分析并互审' : 'Write and review the comparison' }),
      ],
    },
    {
      id: 'existing-data', revision: 0, name: zh ? '现成实验数据成文' : 'Report from existing data',
      tags: ['experiment', 'metrology'], guards: [units, evidence],
      stages: [step('analysis'), step('figure'), step('writing')],
    },
    {
      id: 'literature', revision: 0, name: zh ? '文献复现与线下测样接力' : 'Literature review and offline handoff',
      tags: ['external', 'mixed'], guards: [evidence, zh ? '只用获准的既有记录，缺项留空。' : 'Use approved records only. Mark gaps explicitly.'],
      stages: [
        step('baseline', {
          title: zh ? '精读文献并提取指标' : 'Extract reported metrics from the paper',
          detail: zh ? '从 {{input}} 提取公开指标、量纲、出处与可比范围。记录无法复核的项目。'
            : 'Extract published metrics, units, citations and comparison limits from {{input}}. List unverifiable items.',
        }),
        step('analysis', {
          title: zh ? '整理资料核对方案' : 'Plan a records comparison', output: 'comparison.md',
          detail: zh ? '对照 {{baseline}} 列出已有资料、要核对的字段和缺口，给出数据对比表结构与交接清单。'
            : 'Compare available records with {{baseline}}. List fields and gaps, then outline the comparison table and handoff checklist.',
        }),
        step('appointment'), step('figure'), step('writing'),
      ],
    },
  ]
}

/** Restoring a preset changes its version, while the localized definition
 * continues to come from the built-in library. */
export type TemplateEntry = ResearchTemplate | { state: 'deleted' | 'restored'; revision: number }

export function templateCatalog(locale: ResearchLocale, entries: ReadonlyMap<string, TemplateEntry>): TemplateCatalog {
  const items = new Map(builtinTemplates(locale).map(t => [t.id, t]))
  const deleted: string[] = []
  const revisions: Record<string, number> = {}
  for (const [id, item] of entries) {
    if ('state' in item) {
      const preset = items.get(id)
      if (!preset) continue
      if (item.state === 'deleted') {
        items.delete(id)
        deleted.push(id)
        revisions[id] = item.revision
      } else items.set(id, { ...preset, revision: item.revision })
    } else if (item.id === id) items.set(id, item)
  }
  return { items: [...items.values()], deleted, ...(deleted.length ? { deletedRevisions: revisions } : {}) }
}

function inferRole(step: SubgoalRecord): ResearchRole {
  if (step.assignee === 'human' || step.gateMode === 'manual') return 'appointment'
  if (step.research) return step.research.role
  const text = [step.title, step.detail, ...(step.expectedRefs ?? [])].join(' ')
  if (/作图|画图|组图|绘制|绘图|图表|figure|plot|chart|\.png\b/i.test(text)) return 'figure'
  if (/撰写|写作|成文|结论|讨论|报告|discussion|report|manuscript|draft/i.test(text)) return 'writing'
  if (/基线|文献|baseline|literature/i.test(text)) return 'baseline'
  if (/数据|统计|分析|csv|analysis|data|summary/i.test(text)) return 'analysis'
  return step.gateMode === 'review' ? 'writing' : 'custom'
}

// Derive a checklist from known themes. Never copy a substring of the original notes.
const checks: Array<[RegExp, string, string]> = [
  [/单位|量纲|unit|scale/i, '表头、坐标与正文的单位须一致。', 'Reconcile units across tables, axes and prose.'],
  [/图例|字号|颜色|遮挡|legend|font|overlap|colour|color/i, '看图确认图例、字号和标注清晰无遮挡。', 'Inspect the image for legible labels, legends and overlap.'],
  [/基线|对照|baseline|control/i, '写明对照基线，比较时保持口径一致。', 'Define the baseline and apply it consistently.'],
  [/重复|样本|缺失|误差|uncertainty|sample|duplicate|missing/i, '说明样本数、重复、缺失和不确定性。', 'Account for counts, duplicates, gaps and uncertainty.'],
  [/引用|出处|来源|证据|cite|source|reference/i, '核对每项引用的原始出处。', 'Verify the source behind each reference.'],
  [/隐私|脱敏|姓名|匿名|personal|privacy|anonym/i, '交付前检查可识别信息并脱敏。', 'Check for and remove identifying details before handoff.'],
  [/因果|夸大|空话|水话|causal|claim|overstate/i, '逐句核对结论，去掉无证据的因果推断。', 'Remove causal claims unsupported by evidence.'],
  [/覆盖|原始|改动|overwrite|original/i, '保留原始输入，输出另存。', 'Preserve originals and write separate outputs.'],
]

/** Build a fresh definition from structural roles and controlled vocabulary only. */
export function historyTemplate(task: TaskRecord, locale: ResearchLocale, id: string, branches: TaskRecord[] = []): ResearchTemplate {
  const zh = locale === 'zh'
  // One reusable workflow, with checks learned from the main card and every branch.
  const source = branches[0] ?? task
  const notes = [task, ...branches].map(t => t.userNotes?.trim()).filter(Boolean).join('\n')
  const guards = checks.filter(([test]) => test.test(notes)).map((entry) => entry[zh ? 1 : 2])
  if (notes && !guards.length) guards.push(zh ? '交付前逐项核对 {{constraints}} 并标明未解决的问题。'
    : 'Check {{constraints}} before handoff and list unresolved issues.')
  const stages = source.subgoals.slice(0, 32).map((step) => defaultStage(inferRole(step), locale))
  if (!stages.length) stages.push(defaultStage('custom', locale))
  return {
    id, revision: 0, name: zh ? '复用计划 · {{claim}}' : 'Reusable plan · {{claim}}',
    tags: source.research?.tags.slice() ?? ['mixed'], stages, guards,
  }
}
