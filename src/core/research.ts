import type { TaskRecord } from './types.ts'

export const RESEARCH_TAGS = [
  'experiment', 'simulation', 'computation', 'clinical', 'metrology', 'external', 'qualitative', 'theory', 'mixed',
] as const
export type ResearchTag = (typeof RESEARCH_TAGS)[number]
export const RESEARCH_ROLES = ['baseline', 'analysis', 'figure', 'writing', 'appointment', 'custom'] as const
export type ResearchRole = (typeof RESEARCH_ROLES)[number]
export type ResearchLocale = 'zh' | 'en'

/** Reusable definitions contain no workspace, run, permission or executable command. */
export interface ResearchStage {
  role: ResearchRole
  title: string
  detail: string
  output?: string
  reminderTime?: string
  minWidth?: number
  minHeight?: number
}

export interface ResearchTemplate {
  id: string
  revision: number
  name: string
  tags: ResearchTag[]
  stages: ResearchStage[]
  guards: string[]
}

export interface ResearchInput {
  path: string
  units: string
}

export interface ResearchFields {
  claim: string
  baseline: string
  constraints: string
  inputs: ResearchInput[]
}

export interface ResearchRequest extends ResearchFields {
  template: ResearchTemplate
  title: string
  locale: ResearchLocale
  workspaceIds: string[]
  group: boolean
}

export interface ResearchBrief extends ResearchFields {
  templateId: string
  tags: ResearchTag[]
  guards: string[]
  runId: string
  group: boolean
  locale: ResearchLocale
}

export interface EvidenceFile {
  path: string
  hash: string
  mtime: number
  bytes: number
}

export interface StepInput extends EvidenceFile {
  /** A dependency's execution directory, or the task workspace for an original input. */
  sourceStepId?: string
}

export interface StaleInput {
  path: string
  sourceStepId?: string
  reason: 'changed' | 'unavailable'
}

export interface SubmittedFigure extends EvidenceFile {
  width: number
  height: number
  viewedAt?: number
}

export const VISUAL_CHECKS = ['occlusion', 'typeSize', 'units', 'legend', 'consistency'] as const
export type VisualChecks = Record<(typeof VISUAL_CHECKS)[number], string> & { index: number }

export interface ReviewIssue {
  id: string
  text: string
  raised: number
  resolved?: number
  evidence?: string
}

export interface IssueCheck {
  id: string
  resolved: boolean
  evidence: string
}

export interface ReviewLedger {
  round: number
  stalled: number
  items: ReviewIssue[]
}

export interface StepEvidence {
  role: ResearchRole
  minWidth?: number
  minHeight?: number
}

export interface ResearchBranch {
  /** Opaque identity of the checkout, approval cycle and linked references. */
  evidenceKey?: string
  stale?: boolean
  id: string
  title: string
  workspace?: string
  phase: TaskRecord['phase']
  subPhase: TaskRecord['subPhase']
  refs: Array<{ target: string; label?: string }>
}

export function allBranchesAccepted(branches?: Array<{ phase?: string; subPhase?: string }>): boolean {
  return Boolean(branches?.length && branches.every(b => b.phase === 'closed' && b.subPhase === 'done'))
}

export interface TemplateCatalog {
  items: ResearchTemplate[]
  deleted: string[]
  deletedRevisions?: Record<string, number>
}

/** A bounded handoff, with paths treated as references rather than file contents. */
export function researchHandoff(task: TaskRecord): string {
  const brief = task.research
  if (!brief) return ''
  const compact = (s: string, n = 220) => s.replace(/\s+/g, ' ').trim().slice(0, n)
  const refs = [
    ...task.refs.filter((r) => r.kind !== 'command').map((r) => r.target),
    ...(task.researchBranches ?? []).flatMap((b) => b.refs.map((r) => (b.workspace ?? b.id) + ' · ' + r.target)),
  ]
  const lines = [
    '## One-page research brief',
    'Claim to test: ' + compact(brief.claim), 'Baseline: ' + compact(brief.baseline),
    'Read-only inputs in the workspace (path and units):',
    ...brief.inputs.map((input) => '- ' + input.path + ' · ' + input.units),
    'Constraints: ' + (compact(brief.constraints, 420) || '—'),
    ...(brief.guards.length ? ['Acceptance checks:', ...brief.guards.map((g) => '- ' + compact(g, 180))] : []),
    ...(task.userNotes?.trim() ? ['Owner requirements: ' + compact(task.userNotes, 400)] : []),
    'TaskSpace Refs (evidence only):',
    ...[...new Set(refs)].slice(-10).map((ref) => '- ' + compact(ref, 256)),
  ]
  return lines.join('\n').slice(0, 4800)
}

export function fillSlots(value: string, fields: ResearchFields): string {
  const slots: Record<string, string> = {
    claim: fields.claim, baseline: fields.baseline, constraints: fields.constraints || '—',
    input: fields.inputs.map((i) => i.path).join(', '), units: fields.inputs.map((i) => i.units).join(', '),
  }
  return value.replace(/\{\{(claim|baseline|constraints|input|units)\}\}/g, (_, key: string) => slots[key])
}
