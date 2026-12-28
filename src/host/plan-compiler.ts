import { randomUUID } from 'node:crypto'
import { checkSubgoalDependencies, stepRequirements, type TaskRecord } from '../core/index.ts'
import { afterPlanning } from '../core/planning-context.ts'
import type { CreateTaskInput } from './board-service.ts'
import { DomainError } from './domain-error.ts'
import { normalizeGate } from './subgoal-gate-verifier.ts'

export type PlanInput = Omit<CreateTaskInput, 'title'> & { taskId?: string; title?: string; replace?: boolean }

type PlanStep = NonNullable<PlanInput['subgoals']>[number]
type CompiledPlan = CreateTaskInput & Required<Pick<CreateTaskInput, 'description' | 'prompt' | 'nextAction' | 'taskKind' | 'subgoals'>>
const exampleWork = { title: 'Index documents', detail: 'List each source and its purpose in index.md.', expectedRefs: ['index.md'] }
export const PLAN_SUBGOALS_HINT = 'Build a non-empty subgoals array first. Include required work with expectedRefs or verifyCmd, e.g. ' + JSON.stringify([exampleWork])

function validTitle(title: string): boolean {
  return Array.from(title).length <= 25 && !/^(?:\[|【)(?:todo|reminder|待办|提醒)/i.test(title) &&
    /(?:\p{Script=Han}.*\p{Script=Han}|[\p{L}\p{N}]+\s+[\p{L}\p{N}]+)/u.test(title) &&
    !/^(?:任务|计划|待办|处理一下|新建任务|新任务|todo|new task|test task)$/i.test(title)
}

function completeBrief(description: string): boolean {
  const parts = description.split(/(?:→|->|[。！？；，,;!?]|\.\s+|\n+)/u).map((part) => part.trim()).filter(Boolean)
  const labels = /(?:为什么|原因|背景|why).+(?:做什么|行动|任务|what).+(?:完成|验收|done)/is
  return Array.from(description).length <= 200 && (parts.length >= 3 || labels.test(description)) &&
    !parts.some((part) => /^(?:why|what|done|为什么|做什么|怎么算完)[:：]?$/i.test(part))
}

function validateBrief(title: string, description: string, nextAction: string): void {
  if (!validTitle(title)) {
    throw new DomainError('plan-title', 'Use a title of at most 25 characters naming the object and purpose.')
  }
  if (!completeBrief(description)) {
    throw new DomainError('plan-brief', 'Explain why, what to do and how to verify completion in at most 200 characters. Separate the three clauses with →.')
  }
  if (!nextAction) throw new DomainError('plan-next-action', 'Provide an immediate nextAction.')
}

// Preserve the entire original idea. If it cannot fit alongside action and review,
// ask for a concise brief up front instead of silently cutting the owner's constraints.
function needsSummary(text: string): boolean {
  return !completeBrief(text) && Array.from(text).length > 100
}

function ideaBrief(text: string, title: string, work: PlanStep[], review: PlanStep): string {
  if (completeBrief(text) || needsSummary(text)) return text
  const short = (s: string) => Array.from(s).length <= 47 ? s : Array.from(s).slice(0, 46).join('') + '…'
  const actions = work.map(s => s.title).join(' / ')
  const evidence = [review.title, ...(review.expectedRefs ?? [])].join(' · ')
  return [text || title, short(actions), short(evidence)].join(' → ')
}

function independentReview(title: string, work: PlanStep[]): PlanStep {
  const refs = [...new Set(work.flatMap(s => s.expectedRefs ?? []))]
  const zh = /\p{Script=Han}/u.test(title)
  const checks = work.map(s => [s.title, ...stepRequirements(s)].join(' — '))
  return {
    id: randomUUID(), title: zh ? '独立复核全部交付物' : 'Independently verify all deliverables',
    detail: [title, ...checks].join('\n'), expectedRefs: refs,
  }
}

/** Compile and validate in memory before creating a card or replacing a previous draft. */
export function compilePlan(input: PlanInput, existing?: TaskRecord): CompiledPlan {
  // Omitting steps only makes sense for an edit that keeps an existing draft.
  const prior = !input.replace && existing?.subPhase === 'draft' ? existing.subgoals.slice() : []
  const reuseSteps = input.subgoals === undefined && prior.length > 0
  if (!reuseSteps && !input.subgoals?.length) {
    throw new DomainError('plan-steps', PLAN_SUBGOALS_HINT)
  }
  const title = (input.title ?? existing?.title ?? '').trim()
  const assigned = existing?.subPhase === 'idea'
  const incoming = input.subgoals ?? []
  const priorReview = prior.at(-1)?.gateMode === 'review' ? prior.pop() : undefined
  const steps: NonNullable<CreateTaskInput['subgoals']> = [...prior, ...incoming].map((s) => ({
    ...s, title: s.title.trim(), id: s.id?.trim() || randomUUID(), dependencies: [...new Set(s.dependencies ?? [])],
  }))
  const tail = steps.at(-1)
  const customReview = tail && (tail.gateMode === 'review' || tail.kind === 'review' || tail.kind === 'acceptance')
    ? steps.pop() : priorReview
  const work = steps.filter(s => s.required !== false)
  if (!work.length) {
    throw new DomainError('plan-steps', 'Include at least one required work step before final review. ' + PLAN_SUBGOALS_HINT)
  }
  const review = customReview ?? (assigned ? independentReview(title, work) : { title: '独立复核全部交付物', id: randomUUID() })
  // Both a compact submission and a planner echoing the idea go through the same
  // boundary. A deliberately empty/invalid explicit brief must still fail validation.
  const rawDescription = (input.description ?? existing?.description ?? '').trim()
  const rawAction = input.nextAction?.trim() ?? (existing?.nextAction?.trim() || (assigned ? work[0].title : ''))
  const rawPrompt = input.prompt ?? existing?.prompt ?? ''
  const prompt = assigned ? afterPlanning(rawPrompt) : rawPrompt
  const brief = assigned ? afterPlanning(rawDescription) : rawDescription
  const description = assigned && (input.description === undefined || brief !== rawDescription)
    ? ideaBrief(brief, title, work, review) : brief
  const nextAction = assigned && rawAction ? afterPlanning(rawAction) || work[0].title : rawAction
  validateBrief(title, description, nextAction)
  for (const step of steps) {
    const gate = normalizeGate(step, step.kind ?? 'custom', false)
    if (step.assignee !== 'human' && gate.gateMode === 'auto' && !gate.verifyCmd && !gate.expectedRefs.length) {
      throw new DomainError('plan-proof', 'Provide verifyCmd or expectedRefs for ' + step.title)
    }
  }
  steps.push({
    ...review, kind: 'review', gateMode: 'review', assignee: 'agent', required: true,
    dependencies: [...new Set([...(review.dependencies ?? []), ...work.map((s) => s.id!)])],
  })
  const graph = steps.map((s) => ({ id: s.id!, dependencies: s.dependencies ?? [] }))
  if (new Set(graph.map((s) => s.id)).size !== graph.length) throw new DomainError('duplicate-subgoal-id', 'Step IDs must be unique.')
  const check = checkSubgoalDependencies(graph)
  if (!check.ok) throw new DomainError('invalid-subgoal-deps', check.error)
  return {
    ...input, title, description, prompt, nextAction, subgoals: steps, phase: 'todo', subPhase: 'draft', createdBy: 'ai',
    taskKind: steps.some((s) => s.assignee === 'human') ? 'relay' : 'agent',
  }
}

export function plannerPrompt(task: TaskRecord): string {
  return [
    '# Read-only planner',
    'Inspect only the assigned sources with read-only tools. Do not run commands, edit files, approve or execute the draft.',
    'Work in this conversation only. Never create or invoke subagents, schedule retries, or delegate submission.',
    'Task ID ' + task.id, 'Idea: ' + task.title, task.description, task.prompt,
    task.userNotes ? 'Human constraints: ' + task.userNotes : '',
    task.workspacePath ? 'Workspace: ' + task.workspacePath : '',
    task.nextAction ? 'Suggested next action: ' + task.nextAction : '',
    task.refs.length ? 'Existing references: ' + JSON.stringify(task.refs.map((r) => [r.kind, r.target, r.label])) : '',
    task.subgoals.length ? 'Respect the existing steps and their constraints: ' + JSON.stringify(task.subgoals.map((s) => ({
      id: s.id, title: s.title, detail: s.detail, stepNote: s.stepNote, stepPrompt: s.stepPrompt, assignee: s.assignee,
      required: s.required, dependencies: s.dependencies, gateMode: s.gateMode, verifyCmd: s.verifyCmd, expectedRefs: s.expectedRefs,
    }))) : '',
    '# Call plan_to_board once for this idea',
    'Write for the worker after approval. Leave planning-only limits in this chat. Preserve permanent restrictions, read-only inputs and human checkpoints.',
    'Send subgoals. The board already knows the card and workspace. Example for a different task:',
    JSON.stringify({ subgoals: [exampleWork] }),
    'Write a title and the actual instructions in detail for each step. Include relative expectedRefs or verifyCmd for automatic checks.',
    'Preserve requested IDs, checks and filenames. For ordered work give each step an id and list earlier IDs in dependencies. Use assignee "human" for human work.',
    'The board adds independent review. Only add a final gateMode "review" step for specific review instructions, inputs or checks.',
    !validTitle(task.title.trim()) ? 'Also supply title naming object and purpose (≤25 characters).' : '',
    needsSummary(afterPlanning(task.description.trim())) ? 'Also supply a concise description (why → what → done, ≤200 characters).' : '',
    task.prompt.trim() ? 'If prompt includes planning-only instructions, replace it with just the shared execution constraints.' : '',
    'Check that subgoals contains real step objects, each with a title, before calling.',
    'If rejected, fix the listed errors before resubmitting. Never repeat an invalid submission. Stop immediately on stop=true or success and leave approval to the owner.',
  ].filter(Boolean).join('\n')
}
