import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  allBranchesAccepted, RESEARCH_ROLES, RESEARCH_TAGS, type ResearchLocale, type ResearchRequest, type ResearchTemplate, type TemplateCatalog,
} from '../core/research.ts'
import { builtinTemplates, historyTemplate, templateCatalog, type TemplateEntry } from '../core/research-templates.ts'
import { researchNeedsCheck } from '../core/subgoals.ts'
import type { TaskRecord } from '../core/types.ts'
import type { BoardDatabase } from './db.ts'
import { DomainError } from './domain-error.ts'

const briefText = (n: number) => z.string().trim().min(1).max(n).regex(/^[^\0\r\n\u202a-\u202e\u2066-\u2069]+$/)
const path = briefText(200).refine((s) => !/[:*?"<>|\\]/.test(s) && !s.split('/').some((p) =>
  !p || p === '.' || p === '..' || /[ .]$/.test(p) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p)),
'Use a relative file path with forward slashes.')
const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
const revision = z.number().int().nonnegative().safe()
const stage = z.object({
  role: z.enum(RESEARCH_ROLES), title: briefText(100), detail: z.string().trim().max(900),
  output: path.optional(), reminderTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  minWidth: z.number().int().min(1).max(32000).optional(), minHeight: z.number().int().min(1).max(32000).optional(),
}).strict().superRefine((s, ctx) => {
  if (s.role === 'figure' && (!s.output?.toLowerCase().endsWith('.png') || !s.minWidth || !s.minHeight)) {
    ctx.addIssue({ code: 'custom', message: 'A figure needs a PNG file and minimum dimensions.' })
  }
  if (s.role === 'writing' && !s.output) ctx.addIssue({ code: 'custom', message: 'Choose a file for the written review.' })
  if (s.role === 'appointment' && s.output) ctx.addIssue({ code: 'custom', message: 'An offline checkpoint has no output files.' })
})
const schema = z.object({
  id, revision, name: briefText(100), tags: z.array(z.enum(RESEARCH_TAGS)).min(1).max(RESEARCH_TAGS.length),
  stages: z.array(stage).min(1).max(32), guards: z.array(briefText(180)).max(10),
}).strict()
const request = z.object({
  title: briefText(120), locale: z.enum(['zh', 'en']), group: z.boolean(),
  workspaceIds: z.array(briefText(200)).min(1).max(12), template: schema,
  claim: briefText(220), baseline: briefText(220), constraints: z.string().trim().max(420),
  inputs: z.array(z.object({ path, units: briefText(48) }).strict()).min(1).max(6),
}).strict()

function parse<T>(result: z.SafeParseReturnType<unknown, T>): T {
  if (result.success) return result.data
  const issue = result.error.issues[0]
  throw new DomainError('invalid-research', issue.path.join('.') + ' · ' + issue.message)
}

export function validateResearchRequest(raw: unknown): ResearchRequest {
  const data = parse(request.safeParse(raw))
  if ((!data.group && data.workspaceIds.length !== 1) || new Set(data.workspaceIds).size !== data.workspaceIds.length) {
    throw new DomainError('invalid-research', 'Choose one workspace per branch.')
  }
  if (data.template.stages.every((s) => s.role === 'appointment')) {
    throw new DomainError('invalid-research', 'Include at least one AI step.')
  }
  return data
}

const prefix = 'research-template/'
const key = (templateId: string) => prefix + templateId
const stale = () => new DomainError('template-changed', 'Refresh the template library. Another window changed this template.')

const presetState = z.object({ state: z.enum(['deleted', 'restored']), revision }).strict()

export function listResearchTemplates(db: BoardDatabase, locale: ResearchLocale): TemplateCatalog {
  const entries = new Map<string, TemplateEntry>()
  for (const row of db.db.prepare("SELECT key, value FROM board_meta WHERE key GLOB 'research-template/*' ORDER BY rowid").all()) {
    const templateId = String(row.key).slice(prefix.length)
    if (row.value === 'deleted') {
      entries.set(templateId, { state: 'deleted', revision: 0 })
      continue
    }
    try {
      const data = JSON.parse(String(row.value))
      const result = (data?.state ? presetState : schema).safeParse(data)
      if (result.success) entries.set(templateId, result.data)
    } catch { /* A damaged local entry must not hide other templates. */ }
  }
  return templateCatalog(locale, entries)
}

export function saveResearchTemplate(db: BoardDatabase, raw: unknown): ResearchTemplate {
  const next = parse(schema.safeParse(raw))
  const prior = listResearchTemplates(db, 'en').items.find((t) => t.id === next.id)
  if (!prior || prior.revision !== next.revision) throw stale()
  return put(db, next)
}

function put(db: BoardDatabase, template: ResearchTemplate): ResearchTemplate {
  const updated = { ...template, revision: template.revision + 1 }
  db.db.prepare('INSERT INTO board_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key(updated.id), JSON.stringify(updated))
  return updated
}

export function changeResearchTemplate(db: BoardDatabase, raw: unknown): void {
  const data = parse(z.object({ id, revision, restore: z.boolean() }).strict().safeParse(raw))
  const catalog = listResearchTemplates(db, 'en')
  const prior = catalog.items.find((t) => t.id === data.id)
  const builtin = builtinTemplates('en').some((t) => t.id === data.id)
  if (data.restore) {
    if (!builtin || catalog.deletedRevisions?.[data.id] !== data.revision) throw stale()
  } else if (!prior || prior.revision !== data.revision) throw stale()
  if (!builtin) {
    db.db.prepare('DELETE FROM board_meta WHERE key=?').run(key(data.id))
    return
  }
  // Old unversioned deletions use zero. Skip past earlier edits on restore so
  // an old editor can never overwrite a newly customized copy at revision one.
  const next = data.restore && !data.revision ? Math.max(2, db.getRevision() + 1) : data.revision + 1
  db.db.prepare('INSERT OR REPLACE INTO board_meta(key,value) VALUES(?,?)')
    .run(key(data.id), JSON.stringify({ state: data.restore ? 'restored' : 'deleted', revision: next }))
}

export function reuseResearchTask(db: BoardDatabase, taskId: string, locale: ResearchLocale): ResearchTemplate {
  const task = db.getTask(taskId)
  if (!task) throw new DomainError('task-not-found', 'Choose a task to reuse.')
  const branches = (task.researchBranches ?? []).map(b => db.getTask(b.id)).filter((t): t is TaskRecord => !!t)
  return put(db, historyTemplate(task, locale, randomUUID(), branches))
}

/** Keep the native relay's default linear dependencies aligned after inserting an appointment.
 * A user-defined graph is left alone. All new AI steps still get a private directory. */
export function updateResearchPlan(db: BoardDatabase, previous: TaskRecord): void {
  if (!previous.research || previous.research.group) return
  const current = db.getTask(previous.id)!
  const linear = previous.subgoals.every((s, i, all) => i === 0
    ? s.dependencies.length === 0
    : s.dependencies.length === 1 && s.dependencies[0] === all[i - 1].id)
  const oldIds = new Set(previous.subgoals.map((s) => s.id))
  const simple = linear && current.subgoals.every((s) => oldIds.has(s.id) || !s.dependencies.length)
  const assign = db.db.prepare(`UPDATE task_subgoals SET research_json=?, sandbox_dir=?, dependencies_json=?,
    handoff_trigger=COALESCE(handoff_trigger, 'auto') WHERE task_id=? AND id=?`)
  const root = 'runs/' + previous.research.runId + '/'
  current.subgoals.forEach((step, i, all) => {
    const human = step.assignee === 'human' || step.gateMode === 'manual'
    const role = human ? 'appointment' : 'custom'
    const deps = simple ? (i ? [all[i - 1].id] : []) : step.dependencies
    const sandbox = step.sandboxDir?.startsWith(root) ? step.sandboxDir : human ? null : root + randomUUID()
    assign.run(JSON.stringify(step.research ?? { role }), sandbox, JSON.stringify(deps), previous.id, step.id)
  })
}

export function checkResearchGroup(task: TaskRecord, force: boolean): void {
  if (!force && researchNeedsCheck(task)) {
    throw new DomainError('stale-inputs', 'Review the changed inputs and rerun the affected steps before accepting.')
  }
  if (task.research?.group && !force && !allBranchesAccepted(task.researchBranches)) {
    throw new DomainError('required-subgoals-open', 'Review each branch before accepting the main task.')
  }
}
