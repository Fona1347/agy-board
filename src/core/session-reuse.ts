/**
 * Session reuse resolution and sanitized dispatch/rework prompt assembly.
 */
import { researchHandoff } from './research.ts'
import { executionBrief } from './planning-context.ts'
import { isSystemReviewBoilerplate, sanitizeExecutionSummary } from './review-receipt.ts'
import { availableSteps, nextExecutableStep, runBoundary, selectedSteps, stepRequirements } from './subgoals.ts'
import type { ExecutionRecord, SubgoalRecord, TaskRecord } from './types.ts'

/**
 * Decide which existing conversationId a task run may automatically continue in,
 * or undefined to open a fresh conversation.
 *
 * Fail-closed when `idleSessionIds === undefined` (roster unknown -> mint fresh).
 */
export function reusableSessionId(
  task: Pick<TaskRecord, 'reuseSession' | 'executions' | 'conversations'>,
  idleSessionIds: ReadonlySet<string> | undefined,
  options: { force?: boolean; subgoalId?: string } = {},
): string | undefined {
  if (options.force !== true && task.reuseSession !== true) return undefined
  if (idleSessionIds === undefined) return undefined

  // 1. Check subgoal-specific conversation link first if scoped to a subgoal
  if (options.subgoalId) {
    const subLinks = task.conversations.filter((c) => c.subgoalId === options.subgoalId && (c.role === 'primary' || c.role === 'worker'))
    for (let i = subLinks.length - 1; i >= 0; i -= 1) {
      if (idleSessionIds.has(subLinks[i].conversationId)) {
        return subLinks[i].conversationId
      }
    }
  }

  // 2. Check newest settled execution carrying a conversationId
  let lastSettled: ExecutionRecord | undefined
  for (let index = task.executions.length - 1; index >= 0; index -= 1) {
    const candidate = task.executions[index]
    if (
      candidate.conversationId !== undefined &&
      candidate.endedAt !== undefined &&
      (!options.subgoalId || candidate.subgoalId === options.subgoalId)
    ) {
      lastSettled = candidate
      break
    }
  }
  if (lastSettled?.conversationId && idleSessionIds.has(lastSettled.conversationId)) {
    return lastSettled.conversationId
  }

  // 3. Check primary bound conversation if force rework or reuseSession (never reuse prep/reviewer sessions)
  const primary =
    task.conversations.find((c) => c.role === 'primary') ??
    task.conversations.find((c) => c.role === 'worker')
  if (primary && idleSessionIds.has(primary.conversationId)) {
    return primary.conversationId
  }
  return undefined
}

export function stepInstruction(step: SubgoalRecord, alreadyShown?: string): string {
  const lines = [
    '## Current step (' + step.id + ') ' + step.title,
    ...stepRequirements(step, alreadyShown),
    step.sandboxDir ? 'Step directory: ' + step.sandboxDir : undefined,
    step.expectedRefs?.length ? 'Expected files: ' + step.expectedRefs.join(', ') : undefined,
    step.verifyCmd ? 'Verification command (the board runs this after approval): ' + step.verifyCmd : undefined,
    'Gate: ' + (step.gateMode ?? 'auto'),
    step.assignee === 'human' || step.gateMode === 'manual'
      ? 'Wait for the human. Do not complete this step on their behalf.'
      : 'Submit this step with board_subgoal_update, status=done. Follow the returned instructions. Stop on a human handoff or review.',
  ]
  return lines.filter(Boolean).join('\n')
}

export function nextStepInstruction(task: TaskRecord, scopeId?: string): string | undefined {
  if (task.phase !== 'active' || task.subPhase === 'verifying' || task.approvedAt === undefined) return undefined
  const step = scopeId ? availableSteps(task).find((sg) => sg.id === scopeId) : nextExecutableStep(task)
  if (!step) return undefined
  return task.runScope ? runBoundary(task.runScope) + '\n' + stepInstruction(step) : stepInstruction(step)
}

export function buildDispatchPrompt(
  task: TaskRecord,
  options: { subgoal?: SubgoalRecord; extraInstruction?: string } = {},
): string {
  const sections: string[] = []

  // Tag prompt prefixes
  const tagPrefixes = task.tags
    .map((tag) => tag.promptPrefix?.trim())
    .filter((v): v is string => Boolean(v))
  if (tagPrefixes.length > 0) {
    sections.push(tagPrefixes.join('\n'))
  }

  const headerParts = [`# Task: ${task.title}`, `Task ID: ${task.id}`]
  const brief = executionBrief(task)
  if (brief.planned && task.approvedAt !== undefined) {
    headerParts.push('The owner approved this plan. Work on the assigned step. Instructions limited to drafting have ended. Respect all standing constraints, permissions and human checkpoints.')
  }
  if (task.runScope) headerParts.push(runBoundary(task.runScope))
  if (task.workspacePath) headerParts.push(`Workspace: ${task.workspacePath}`)
  if (options.subgoal) {
    headerParts.push(`Scoped Subgoal (${options.subgoal.id}): ${options.subgoal.title}`)
    if (options.subgoal.sandboxDir?.trim()) {
      headerParts.push(`Step Sandbox Dir: ${options.subgoal.sandboxDir.trim()}`)
    }
  }
  sections.push(headerParts.join('\n'))

  if (task.research) {
    const step = options.subgoal ?? nextExecutableStep(task)
    return [headerParts.join('\n'), researchHandoff(task), step && stepInstruction(step),
      options.extraInstruction?.trim()].filter(Boolean).join('\n\n')
  }

  // 1. Human-exclusive alignment notes / override requirements (highest priority)
  const humanNotes = task.userNotes?.trim()
  if (humanNotes) {
    sections.push(
      [
        '## Human Notes & Alignment Overrides (Highest Priority)',
        '> Written directly by the human owner. Follow these requirements first if anything below conflicts.',
        '',
        humanNotes,
      ].join('\n'),
    )
  }

  // 2. Concise task brief
  if (brief.description.trim()) {
    sections.push(`## Description\n${brief.description.trim()}`)
  }

  // 3. Execution Contract / Prompt
  const bodyPrompt = options.subgoal
    ? options.subgoal.stepPrompt?.trim() || options.subgoal.detail.trim() || options.subgoal.title
    : brief.prompt.trim() || task.title
  sections.push(`## Execution Instruction\n${bodyPrompt}`)
  const first = options.subgoal ?? nextExecutableStep(task)
  if (first) sections.push(stepInstruction(first, bodyPrompt))
  if (options.subgoal && brief.prompt.trim() && brief.prompt.trim() !== bodyPrompt) {
    sections.push('## Overall task context\n' + brief.prompt.trim())
  }

  if (brief.nextAction?.trim()) {
    sections.push(`## Next Action\n${brief.nextAction.trim()}`)
  }

  if (task.blockedReason?.trim() && !isSystemReviewBoilerplate(task.blockedReason)) {
    sections.push(`## Blocked / Status Note\n${task.blockedReason.trim()}`)
  }

  // 4. Subgoals & Handoff Capsule
  if (task.subgoals.length > 0) {
    const lines = selectedSteps(task).map((sg) => {
      const mark =
        sg.status === 'done'
          ? 'x'
          : sg.status === 'in_progress'
            ? '~'
            : sg.status === 'skipped'
              ? '-'
              : ' '
      const req = sg.required ? ' [required]' : ' [optional]'
      return `- [${mark}] (${sg.id}) ${sg.title}${req}`
    })
    sections.push(`## Subgoals\n${lines.join('\n')}`)
  }

  // ★ conversations explicitly promoted into the handoff capsule.
  const handoffConvs = task.conversations.filter((c) => c.includeInHandoff && c.summary?.trim())
  if (handoffConvs.length > 0) {
    const lines = handoffConvs.map((c) => `- (${c.role}) ${c.conversationId}: ${c.summary!.trim()}`)
    sections.push(`## Handoff Conclusions (★ included)\n${lines.join('\n')}`)
  }

  if (task.freeze) {
    sections.push(
      [
        '## Context Freeze Snapshot',
        `Goal: ${task.freeze.goal}`,
        `Progress: ${task.freeze.progress}`,
        `Next: ${task.freeze.next}`,
      ].join('\n'),
    )
  }

  // Provenance from the conversation that spawned this card.
  const provenance: string[] = []
  if (task.originSummary?.trim()) provenance.push(`Why captured: ${task.originSummary.trim()}`)
  if (task.originConversationId) provenance.push(`Origin conversation: ${task.originConversationId}`)
  if (task.discoveredFromTaskId) provenance.push(`Discovered from task: ${task.discoveredFromTaskId}`)
  if (provenance.length > 0) {
    sections.push(`## Origin / Discovered From\n${provenance.join('\n')}`)
  }

  const settledHistory = task.executions
    .filter((e) => {
      if (e.endedAt === undefined) return false
      const cleanSummary = sanitizeExecutionSummary(e.summary, 240)
      const hasUsefulSummary = Boolean(cleanSummary && !isSystemReviewBoilerplate(cleanSummary))
      return Boolean(hasUsefulSummary || e.error?.trim() || e.reworkInstructions?.trim())
    })
    .slice(-5)
  if (settledHistory.length > 0) {
    const histLines = settledHistory.map((e, index) => {
      const parts = [`#${index + 1} (${e.result ?? 'settled'})`]
      if (e.reworkInstructions?.trim()) parts.push(`Rework: ${e.reworkInstructions.trim()}`)
      const cleanSummary = sanitizeExecutionSummary(e.summary, 240)
      if (cleanSummary && !isSystemReviewBoilerplate(cleanSummary)) parts.push(`Summary: ${cleanSummary}`)
      if (e.error?.trim()) parts.push(`Error: ${sanitizeExecutionSummary(e.error, 240) || e.error.trim().slice(0, 240)}`)
      return `- ${parts.join(' | ')}`
    })
    sections.push(`## Prior Executions\n${histLines.join('\n')}`)
  }

  if (task.comments && task.comments.length > 0) {
    const recentComments = task.comments.slice(-5)
    const commentLines = recentComments.map((c) => `- [${c.author}] ${c.bodyMd.trim()}`)
    sections.push(`## Comments\n${commentLines.join('\n')}`)
  }

  const refLines: string[] = []
  for (const ref of task.refs) {
    refLines.push(`- [${ref.kind}] ${ref.target}${ref.label ? ` (${ref.label})` : ''}`)
  }
  for (const href of task.handover?.references ?? []) {
    if (!task.refs.some((r) => r.target === href)) {
      refLines.push(`- [handover] ${href}`)
    }
  }
  if (refLines.length > 0) {
    sections.push(`## Registered TaskSpace References\n${refLines.join('\n')}`)
  }

  sections.push(
    [
      '## Completion Receipt Guideline',
      'When completing the final required subgoal via `board_subgoal_update` (or moving a no-subgoal task to `needs_you/review` via `board_transition`), pass a concise 1-sentence factual `summary` (target <=40 Chinese chars, max 240 chars): state what was done + verification status + any unverified risks (no code blocks, tables, or filler).',
    ].join('\n'),
  )

  if (options.extraInstruction?.trim()) {
    sections.push(`## Additional Instructions\n${options.extraInstruction.trim()}`)
  }

  return sections.join('\n\n')
}

export function buildReworkPrompt(
  task: TaskRecord,
  instructions: string,
  subgoal?: SubgoalRecord,
): string {
  const humanNotes = task.userNotes?.trim()
  const lines = [
    `[Rework Request for Task ${task.id}: ${task.title}]`,
    ...(task.worktreePath
      ? [
          `Worktree: ${task.worktreePath}${task.worktreeBranch ? ` (branch: ${task.worktreeBranch})` : ''}`,
        ]
      : []),
    ...(subgoal ? [`Subgoal (${subgoal.id}): ${subgoal.title}`] : []),
    ...(subgoal ? stepRequirements(subgoal, instructions.trim()) : []),
    ...(humanNotes
      ? ['', '## Human Notes & Alignment Overrides (Highest Priority)', humanNotes]
      : []),
    '',
    instructions.trim(),
  ]
  if (task.refs.length > 0) {
    lines.push('', 'Registered references:')
    for (const ref of task.refs.slice(0, 12)) {
      lines.push(`- [${ref.kind}] ${ref.target}`)
    }
  }
  return lines.join('\n')
}
