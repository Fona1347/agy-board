/**
 * Pure review receipt sanitization, objective telemetry extraction,
 * system boilerplate detection, and adversarial review prompt builder.
 * Zero Node/DOM dependencies.
 */
import { researchHandoff } from './research.ts'
import { executionBrief } from './planning-context.ts'
import { stepRequirements } from './subgoals.ts'
import type { ConversationLink, ExecutionOutcome, GateReceipt, TaskRecord } from './types.ts'

type ReviewVerdict = 'PASS' | 'CONCERNS' | 'BLOCKING'

/** Decide on the unabridged response. A later explicit objection must survive preview truncation. */
export function reviewConclusion(summary: string): { verdict?: ReviewVerdict; objection?: string } {
  const lines = summary.trim().split(/\r?\n/)
  let verdict: ReviewVerdict | undefined
  let objection: string | undefined
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/[*#`]/g, '').trim()
      .replace(/^(?:[-+]\s+|\d+[.)、]\s*)?(?:(?:final verdict|verdict|最终结论|复核结论|结论)\s*[:：]\s*)?/i, '')
    const signal = line.match(/^(PASS|CONCERNS|BLOCKING)(?=$|[\s.,:：，。!！—-])/i)?.[1].toUpperCase()
    if (signal === 'BLOCKING' || signal === 'CONCERNS') {
      if (index > 0 && !/^(BLOCKING|CONCERNS)(?:$|\s*[:：—-])/i.test(line)) continue
      verdict = signal
      if (index > 0) objection = line
      if (signal === 'BLOCKING') break
    } else if (index === 0 && signal === 'PASS' && !/\b(?:BLOCKING|CONCERNS|FAILED)\b/i.test(line)) {
      verdict = 'PASS'
    }
  }
  return { verdict, objection }
}

export function parseReviewVerdict(summary?: string): ReviewVerdict | undefined {
  return summary ? reviewConclusion(summary).verdict : undefined
}

/** A live gate needs its reviewer link for model confirmation, late Stop and human adjudication. */
export function reviewInUse(task: Pick<TaskRecord, 'subgoals'>, link: ConversationLink): boolean {
  if (link.role !== 'reviewer' || !link.subgoalId || !link.review) return false
  const step = task.subgoals.find((s) => s.id === link.subgoalId)
  return !!step && step.lastGateReceipt?.reviewConversationId === link.conversationId &&
    (step.status === 'verifying' || (link.inspectionState === 'open' && step.lastGateReceipt.passed && !link.review.humanVerdict))
}

export function latestReviewState(task: {
  subgoals?: Array<{ id: string; lastGateReceipt?: GateReceipt }>
  conversations?: Array<{ conversationId: string; subgoalId?: string; role?: string; linkedAt?: number; summary?: string; inspectionState?: ConversationLink['inspectionState']; review?: TaskRecord['conversations'][number]['review'] }>
  executions?: Array<{ startedAt?: number }>
  planRevision?: number
}) {
  const link = task.conversations?.filter((c) => c.role === 'reviewer' && c.inspectionState !== 'manual').sort((a, b) => (a.linkedAt ?? 0) - (b.linkedAt ?? 0)).at(-1)
  if (!link) return undefined
  // Old links only have a preview. Newly recorded verdicts come from the full response.
  const verdict = link.review?.humanVerdict ?? link.review?.verdict ??
    (link.review?.inputDigest || link.review?.exit ? undefined : parseReviewVerdict(link.summary))
  const samePlan = link.review ? link.review.planRevision === task.planRevision : (link.linkedAt ?? 0) >= (task.executions?.at(-1)?.startedAt ?? 0)
  const confirmed = link.review?.humanVerdict === 'PASS' || (!link.review?.modelDowngraded && link.review?.exit !== 'interrupted')
  const receipt = link.subgoalId ? task.subgoals?.find((s) => s.id === link.subgoalId)?.lastGateReceipt : undefined
  const stale = samePlan && link.review?.stale === true
  const current = samePlan && !stale && (!link.subgoalId || receipt?.reviewConversationId === link.conversationId)
  const passed = current && verdict === 'PASS' && confirmed && (!link.subgoalId || receipt?.passed === true)
  return { link, verdict, current, stale, passed, needsInspection: stale || (current && !passed) }
}

export interface ReviewReceipt {
  active: boolean
  /** Single-line sanitized receipt (<=240 chars) for card hover / triage. Empty when none/stale/boilerplate. */
  summary: string
  /** Sanitized receipt (<=300 chars) for Drawer Tab 1 display. */
  fullSummary: string
  /** Origin of the receipt text: AI summary, execution error, or pure objective counters fallback. */
  source: 'ai' | 'error' | 'objective'
  /** Whether latest execution is settled and matches current task.planRevision. */
  isFresh: boolean
  subgoalDone: number
  subgoalTotal: number
  fileRefCount: number
  hasWorktree: boolean
  hasCodeChanges: boolean
  executionId?: string
  executionResult?: ExecutionOutcome
}

const EXACT_BOILERPLATE_LOWER = new Set([
  'all required subgoals completed',
  'all required subgoals complete — ready for review',
  'all required subgoals complete - ready for review',
  'execution settled — ready for review',
  'execution settled - ready for review',
  'execution settled — awaiting next instruction',
  'execution settled - awaiting next instruction',
  'turn completed — awaiting review or next instruction',
  'turn completed - awaiting review or next instruction',
  'settled from ui',
])

/**
 * Returns true if the text is a known legacy or system-generated placeholder
 * sentence that carries zero real progress/verification information.
 */
export function isSystemReviewBoilerplate(text?: string | null): boolean {
  const normalized = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!normalized) return false
  if (EXACT_BOILERPLATE_LOWER.has(normalized.toLowerCase())) return true
  if (/^turn stopped at limit \([^)]+\)\s*[—–-]+\s*awaiting instruction$/i.test(normalized)) return true
  if (/^task closed \((?:done|cancelled)\)$/i.test(normalized)) return true
  return false
}

/**
 * Sanitize an execution summary or error into a single plain-text line.
 * Strips fenced code blocks, Markdown tables, headings, sidecar:// links,
 * polite filler openings, and collapses whitespace, truncating to maxChars (default 240).
 */
export function sanitizeExecutionSummary(raw: string | undefined | null, maxChars = 240): string {
  if (typeof raw !== 'string' || !raw.trim()) return ''

  let text = raw
    // Strip fenced code blocks (closed and unclosed trailing)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/```[\s\S]*$/g, ' ')
    .replace(/~~~[\s\S]*$/g, ' ')
    // Strip sidecar:// navigation pills and bare URIs completely
    .replace(/\[[^\]]*\]\(\s*sidecar:\/\/[^)\s]*\s*\)/gi, ' ')
    .replace(/sidecar:\/\/[^\s)>]+/gi, ' ')

  // Drop Markdown table lines and separator rows
  const keptLines = text.split(/\r?\n/).filter((line) => {
    const trimmed = line.trim()
    if (!trimmed) return false
    if (/^\|.*\|$/.test(trimmed)) return false
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) return false
    return true
  })

  text = keptLines
    .map((line) =>
      line
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/^\s*>\s?/, '')
        .replace(/^\s*[-*+]\s+/, '')
        .replace(/^\s*\d+\.\s+/, '')
        .replace(/^\s*(?:[-*_]\s*){3,}$/, ' '),
    )
    .join(' ')
    // Unwrap Markdown images & standard links -> keep label
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Strip inline code and emphasis markers without mangling snake_case identifiers
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()

  // Strip polite/filler openings iteratively (e.g., "好的，已完成：...")
  for (let pass = 0; pass < 3; pass += 1) {
    const next = text
      .replace(/^(?:好的|没问题|收到|明白了|了解|太好了|非常感谢)(?:[，,：:。！!\s]+|$)/u, '')
      .replace(/^(?:已完成|已经完成|已搞定)(?:[，,：:。！!\s]+|$)/u, '')
      .replace(/^(?:sure|okay|ok|got it|great|understood|certainly|absolutely)(?:[.,:!?\s—–-]+|$)/i, '')
      .replace(/^(?:all done|completed|done)(?:[.,:!?\s—–-]+|$)/i, '')
      .trim()
    if (next === text) break
    text = next
  }

  if (!text) return ''
  if (maxChars > 0 && text.length > maxChars) {
    return maxChars > 1 ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text.slice(0, maxChars)
  }
  return text
}

export function countChangedFileRefs(task: Pick<TaskRecord, 'refs'>): number {
  return task.refs.filter((ref) => ref.kind === 'file').length
}

/**
 * Resolve the review receipt & objective telemetry for a task.
 * Only active when task is in needs_you (review/needs_input/blocked) or latest execution failed.
 * Enforces planRevision freshness and excludes task_comments fallback.
 */
export function resolveReviewReceipt(
  task: Pick<TaskRecord, 'phase' | 'subPhase' | 'planRevision' | 'executions' | 'subgoalRollup' | 'refs' | 'worktreePath'>,
): ReviewReceipt | null {
  const latestExec = task.executions.at(-1)
  const isFresh = Boolean(
    latestExec &&
      latestExec.endedAt !== undefined &&
      (latestExec.planRevision === undefined || latestExec.planRevision === task.planRevision),
  )

  const isNeedsYouReceiptState =
    task.phase === 'needs_you' &&
    (task.subPhase === 'review' || task.subPhase === 'needs_input' || task.subPhase === 'blocked')
  const isFreshFailedState =
    task.phase !== 'active' &&
    task.phase !== 'closed' &&
    isFresh &&
    latestExec?.result === 'failed'

  if (!isNeedsYouReceiptState && !isFreshFailedState) {
    return null
  }

  const subgoalDone = task.subgoalRollup.done
  const subgoalTotal = task.subgoalRollup.total
  const fileRefCount = countChangedFileRefs(task)
  const hasWorktree = Boolean(task.worktreePath?.trim())
  const hasCodeChanges = fileRefCount > 0 || hasWorktree

  let summary = ''
  let fullSummary = ''
  let source: ReviewReceipt['source'] = 'objective'

  if (isFresh && latestExec) {
    if (latestExec.result === 'failed') {
      const rawErr = latestExec.error?.trim() || latestExec.summary?.trim() || ''
      const cleanShort = sanitizeExecutionSummary(rawErr, 240)
      const cleanFull = sanitizeExecutionSummary(rawErr, 300)
      if (cleanShort && !isSystemReviewBoilerplate(cleanShort)) {
        summary = cleanShort
        fullSummary = cleanFull
        source = 'error'
      }
    } else if (latestExec.result === 'succeeded' || latestExec.result === 'cancelled') {
      const rawSummary = latestExec.summary?.trim() || ''
      const cleanShort = sanitizeExecutionSummary(rawSummary, 240)
      const cleanFull = sanitizeExecutionSummary(rawSummary, 300)
      if (cleanShort && !isSystemReviewBoilerplate(cleanShort)) {
        summary = cleanShort
        fullSummary = cleanFull
        source = 'ai'
      }
    }
  }

  return {
    active: true,
    summary,
    fullSummary,
    source,
    isFresh,
    subgoalDone,
    subgoalTotal,
    fileRefCount,
    hasWorktree,
    hasCodeChanges,
    ...(isFresh && latestExec ? { executionId: latestExec.id, executionResult: latestExec.result } : {}),
  }
}

export function formatObjectiveReceipt(
  receipt: Pick<ReviewReceipt, 'subgoalDone' | 'subgoalTotal' | 'fileRefCount' | 'hasWorktree'>,
  locale: 'zh' | 'en' = 'zh',
): string {
  const parts: string[] = []
  if (receipt.subgoalTotal > 0) {
    parts.push(`${receipt.subgoalDone}/${receipt.subgoalTotal} ${locale === 'zh' ? '子目标' : 'subgoals'}`)
  }
  if (receipt.fileRefCount > 0) {
    parts.push(
      `${receipt.fileRefCount} ${locale === 'zh' ? '个文件' : receipt.fileRefCount === 1 ? 'file' : 'files'}`,
    )
  }
  if (receipt.hasWorktree) {
    parts.push('Worktree')
  }
  if (parts.length === 0) {
    return locale === 'zh' ? '0 个文件改动' : '0 file changes'
  }
  return parts.join(' · ')
}

export function buildAdversarialReviewPrompt(
  task: TaskRecord,
  options: {
    worktreeStatus?: string
    worktreeDiff?: string
    extraInstruction?: string
  } = {},
): string {
  const sections: string[] = []
  const targetDir = task.worktreePath?.trim() || task.workspacePath?.trim()

  sections.push(
    [
      `# Independent Adversarial Review (Read-Only): ${task.title}`,
      `Task ID: ${task.id}`,
      ...(task.workspacePath ? [`Workspace: ${task.workspacePath}`] : []),
      ...(task.worktreePath
        ? [`Worktree: ${task.worktreePath}${task.worktreeBranch ? ` (branch: ${task.worktreeBranch})` : ''}`]
        : []),
      ...(targetDir ? [`Inspect target directory (read-only): ${targetDir}`] : []),
    ].join('\n'),
  )

  sections.push(
    [
      '## Strict Read-Only Reviewer Mandate',
      '- You are an **independent hostile / adversarial reviewer** verifying this task on behalf of the human owner.',
      '- **STRICTLY READ-ONLY**: Do NOT edit, create, or delete any files. Do NOT run mutating commands (`git commit`, package installs, build scripts that mutate tracked files, etc.).',
      '- Do NOT call `board_subgoal_update`, `board_transition`, or `board_update` to change task phase or mark anything passed.',
      '- Treat the previous agent’s self-reported summary as an unverified claim until you confirm it directly against code, diffs, and tests.',
    ].join('\n'),
  )

  if (task.research) {
    sections.push(researchHandoff(task))
    sections.push(options.extraInstruction?.trim() || 'Inspect the referenced evidence. Report PASS, CONCERNS or BLOCKING with reasons.')
    return sections.join('\n\n')
  }

  if (task.userNotes?.trim()) {
    sections.push(`## Human Notes & Alignment Overrides (Highest Priority)\n${task.userNotes.trim()}`)
  }

  const brief = executionBrief(task)
  if (brief.description.trim()) {
    sections.push(`## Description\n${brief.description.trim()}`)
  }

  if (brief.prompt.trim()) {
    sections.push(`## Execution Contract\n${brief.prompt.trim()}`)
  }

  if (task.subgoals.length > 0) {
    const lines = task.subgoals.map((sg) => {
      const mark = sg.status === 'done' ? 'x' : sg.status === 'skipped' ? '-' : sg.status === 'in_progress' ? '~' : ' '
      const label = `- [${mark}] ${sg.title}${sg.required ? ' [required]' : ' [optional]'}`
      // A generated review step already summarizes the work. Check the original
      // requirements, without replaying a separate reviewer's instructions.
      return sg.gateMode === 'review' ? label : [label, ...stepRequirements(sg)].join('\n  ')
    })
    sections.push(`## Subgoals\nVerify these requirements without performing the work.\n${lines.join('\n')}`)
  }

  const latestExec = task.executions.at(-1)
  if (latestExec?.summary?.trim() && !isSystemReviewBoilerplate(latestExec.summary)) {
    sections.push(`## Claimed Execution Receipt (Verify Skeptically)\n${sanitizeExecutionSummary(latestExec.summary, 300)}`)
  }

  const fileRefs = task.refs.filter((r) => r.kind === 'file')
  if (fileRefs.length > 0) {
    sections.push(`## Captured File Deliverables (${fileRefs.length})\n${fileRefs.map((r) => `- ${r.target}`).join('\n')}`)
  }

  if (options.worktreeStatus?.trim() || options.worktreeDiff?.trim()) {
    const diffParts: string[] = ['## Worktree Git Status & Diff']
    if (options.worktreeStatus?.trim()) {
      diffParts.push(`\`\`\`\n${options.worktreeStatus.trim().slice(0, 2000)}\n\`\`\``)
    }
    if (options.worktreeDiff?.trim()) {
      diffParts.push(`\`\`\`diff\n${options.worktreeDiff.trim().slice(0, 6000)}\n\`\`\``)
    }
    sections.push(diffParts.join('\n'))
  }

  if (options.extraInstruction?.trim()) {
    sections.push(`## Additional Review Focus\n${options.extraInstruction.trim()}`)
  }

  sections.push(
    [
      '## Required Output Format',
      '1. **Verdict**: `PASS` | `CONCERNS` | `BLOCKING`',
      '2. **Verified Claims vs. Gaps**: Cite exact file paths, symbols, or missing tests/checks.',
      '3. **Bugs / Edge Cases / Regressions**: List concrete issues found (or state "None found" with scope checked).',
    ].join('\n'),
  )

  return sections.join('\n\n')
}
