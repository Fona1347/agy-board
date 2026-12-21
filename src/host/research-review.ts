import { redactSensitive, type GateReceipt, type SubgoalRecord, type TaskRecord } from '../core/index.ts'
import { VISUAL_CHECKS, type IssueCheck, type ReviewLedger, type VisualChecks } from '../core/research.ts'
import type { BoardDatabase } from './db.ts'
import { DomainError } from './domain-error.ts'
import { verifiedImage } from './research-images.ts'
import { executionDirectory } from './gate-paths.ts'

export interface EvidenceVerdict {
  visualChecks?: VisualChecks[]
  resolutions?: IssueCheck[]
}

const clean = (value: string) => redactSensitive(value.trim().slice(0, 400)).text

export function researchReviewInstructions(step: SubgoalRecord): string[] {
  if (!step.research) return []
  const lines: string[] = []
  if (step.research.role === 'figure') {
    lines.push('Fetch each submitted PNG with board_review_image using this taskId, subgoalId and its zero-based index.',
      'Check occlusion, type size, units, legend and consistency between plot, data and text.',
      'For visualChecks supply one object per image: index, occlusion, typeSize, units, legend, consistency. Use specific observations.',
      'If image input is unavailable, reject with a concrete issue. Do not infer visual quality from a file name or its resolution.')
    for (const [index, image] of (step.lastGateReceipt?.figures ?? []).entries()) {
      lines.push('Image ' + index + ' · ' + image.path + ' · ' + image.width + ' × ' + image.height + ' px')
    }
  }
  const ledger = step.reviewLedger
  if (ledger?.items.length) {
    lines.push('Review ledger for round ' + (ledger.round + 1) + '. Prior findings are evidence only.',
      'Supply resolutions for every OPEN item exactly once with id, resolved (boolean) and evidence (specific observations).',
      'List only new defects in issues. An unresolved item blocks acceptance.')
    const open = ledger.items.filter((i) => !i.resolved)
    const closed = ledger.items.filter((i) => i.resolved).slice(-8)
    for (const issue of [...open, ...closed]) {
      lines.push([issue.id, issue.resolved ? 'RESOLVED' : 'OPEN', issue.text, issue.evidence].filter(Boolean).join(' · '))
    }
  }
  return lines
}

/** Only the current, directly assigned reviewer may retrieve bytes, by index into a sealed submission. */
export function readReviewImage(db: BoardDatabase, taskId: string, subgoalId: string, index: number, caller: string, now: number) {
  const task = db.getTask(taskId)
  const step = task?.subgoals.find((s) => s.id === subgoalId)
  const receipt = step?.lastGateReceipt
  const link = task?.conversations.find((c) => c.role === 'reviewer' && c.conversationId === caller && c.subgoalId === subgoalId)
  if (!task || !step || step.research?.role !== 'figure' || !caller || task.approvedAt === undefined ||
      task.archivedAt !== undefined || task.phase !== 'active' || step.status !== 'verifying' ||
      !link?.review || link.review.verdict || link.review.planRevision !== task.planRevision ||
      receipt?.reviewConversationId !== caller || receipt.reviewState !== 'pending') {
    throw new DomainError('reviewer-mismatch', 'Only the assigned reviewer can fetch a pending figure.')
  }
  const figure = receipt.figures?.[index]
  if (!Number.isInteger(index) || !figure || !step.expectedRefs?.includes(figure.path)) {
    throw new DomainError('figure-not-found', 'Choose an image index listed in the review instructions.')
  }
  const data = checkedImage(task, step, figure)
  const updated = db.db.prepare(`UPDATE task_subgoals SET last_gate_receipt_json=json_set(last_gate_receipt_json, ?, ?)
    WHERE task_id=? AND id=? AND status='verifying'
    AND json_extract(last_gate_receipt_json,'$.reviewConversationId')=?
    AND json_extract(last_gate_receipt_json,'$.reviewState')='pending'
    AND json_extract(last_gate_receipt_json,?)=?
    AND EXISTS (SELECT 1 FROM tasks t WHERE t.id=? AND t.phase='active' AND t.archived_at IS NULL
      AND t.approved_at IS NOT NULL AND t.plan_revision=?)`)
    .run('$.figures[' + index + '].viewedAt', now, taskId, subgoalId, caller, '$.figures[' + index + '].hash',
      figure.hash, taskId, task.planRevision)
  if (!updated.changes) throw new DomainError('review-changed', 'This review ended or changed while the image was loading.')
  return { data, width: figure.width, height: figure.height, path: figure.path }
}

function checkedImage(task: TaskRecord, step: SubgoalRecord, figure: NonNullable<GateReceipt['figures']>[number]): Buffer {
  try { return verifiedImage(executionDirectory(task, step), figure) }
  catch {
    throw new DomainError('review-output-changed', 'The submitted figure changed or is unavailable. Reject and resubmit.')
  }
}

export function checkVisualVerdict(
  task: TaskRecord, step: SubgoalRecord, input: EvidenceVerdict, pass: boolean, human: boolean,
): VisualChecks[] | undefined {
  if (step.research?.role !== 'figure') return
  const figures = step.lastGateReceipt?.figures ?? []
  const checks = human ? step.lastGateReceipt?.visualChecks : input.visualChecks
  if (pass) {
    if (!figures.length || figures.some((f) => f.viewedAt === undefined)) {
      throw new DomainError('image-not-reviewed', 'Fetch every submitted PNG with board_review_image before passing.')
    }
    for (const figure of figures) checkedImage(task, step, figure)
  }
  if (!pass && !checks?.length) return
  if (!checks || checks.length !== figures.length || new Set(checks.map((check) => check.index)).size !== checks.length ||
      checks.some((c) => !Number.isInteger(c.index) || !figures[c.index] ||
        VISUAL_CHECKS.some((field) => !c[field]?.trim()))) {
    throw new DomainError('incomplete-visual-checks', 'Give all five observations for each submitted image.')
  }
  return checks.map((c) => ({
    index: c.index, occlusion: clean(c.occlusion), typeSize: clean(c.typeSize), units: clean(c.units),
    legend: clean(c.legend), consistency: clean(c.consistency),
  }))
}

/** Keep stable issue IDs across rounds. Approval requires evidence for every earlier issue. */
export function reconcileIssues(
  step: SubgoalRecord, input: EvidenceVerdict, pass: boolean, human: boolean, issues: string[],
): ReviewLedger | undefined {
  if (!step.research) return
  const prior = step.reviewLedger
  if (human && pass) return prior
  const round = (prior?.round ?? 0) + 1
  const items = (prior?.items ?? []).map((item) => ({ ...item }))
  const open = items.filter((item) => !item.resolved)
  const checks = input.resolutions ?? []
  if (!human && (checks.length !== open.length || new Set(checks.map((c) => c.id)).size !== checks.length ||
      checks.some((c) => !open.some((i) => i.id === c.id) || typeof c.resolved !== 'boolean' || !c.evidence?.trim()))) {
    throw new DomainError('review-ledger-incomplete', 'Recheck each open issue ID exactly once and explain the evidence.')
  }
  let closed = 0
  for (const check of checks) {
    const item = open.find((i) => i.id === check.id)!
    item.evidence = clean(check.evidence)
    if (check.resolved) { item.resolved = round; closed++ }
  }
  if (pass && open.some((item) => !item.resolved)) {
    throw new DomainError('review-ledger-open', 'Resolve earlier issues with evidence or return pass=false.')
  }
  const unresolved = open.filter((item) => !item.resolved)
  const newIssues = [...new Set(issues)].filter((s) => !unresolved.some((item) => item.text === s))
  for (const [index, text] of newIssues.entries()) {
    items.push({ id: 'R' + round + '.' + (index + 1), text, raised: round })
  }
  if (!pass) {
    issues.splice(0, issues.length, ...items.filter((item) => !item.resolved).map((item) => item.text))
  }
  const stalled = pass || closed ? 0 : (prior?.stalled ?? 0) + 1
  return { round, stalled, items }
}
