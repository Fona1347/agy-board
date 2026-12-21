import { randomUUID } from 'node:crypto'
import { checkSubgoalDependencies, type TaskRecord } from '../core/index.ts'
import type { CreateTaskInput } from './board-service.ts'
import { DomainError } from './domain-error.ts'
import { normalizeGate } from './subgoal-gate-verifier.ts'

export type PlanInput = Omit<CreateTaskInput, 'title'> & { taskId?: string; title?: string; replace?: boolean }

function validateBrief(title: string, description: string, nextAction: string): void {
  if (!title || Array.from(title).length > 25 || /^(?:\[|【)(?:todo|reminder|待办|提醒)/i.test(title) ||
      !/(?:\p{Script=Han}.*\p{Script=Han}|[\p{L}\p{N}]+\s+[\p{L}\p{N}]+)/u.test(title) ||
      /^(?:任务|计划|待办|处理一下|新建任务|新任务|todo|new task|test task)$/i.test(title)) {
    throw new DomainError('plan-title', 'Use a title of at most 25 characters naming the object and purpose.')
  }
  const parts = description.split(/(?:→|->|[。！？；，,;!?]|\.\s+|\n+)/u).map((part) => part.trim()).filter(Boolean)
  const labels = /(?:为什么|原因|背景|why).+(?:做什么|行动|任务|what).+(?:完成|验收|done)/is
  if (!description || Array.from(description).length > 200 ||
      (parts.length < 3 && !labels.test(description)) || parts.some((part) => /^(?:why|what|done|为什么|做什么|怎么算完)[:：]?$/i.test(part))) {
    throw new DomainError('plan-brief', 'Explain why, what to do and how to verify completion in at most 200 characters. Separate the three clauses with →.')
  }
  if (!nextAction) throw new DomainError('plan-next-action', 'Provide an immediate nextAction.')
}

/** Compile and validate in memory before creating a card or replacing a previous draft. */
export function compilePlan(input: PlanInput, existing?: TaskRecord): CreateTaskInput {
  const title = (input.title ?? existing?.title ?? '').trim()
  const description = (input.description ?? existing?.description ?? '').trim()
  const nextAction = (input.nextAction ?? existing?.nextAction ?? '').trim()
  validateBrief(title, description, nextAction)
  const incoming = input.subgoals ?? []
  const previous = existing?.subgoals ?? []
  const keep = !input.replace && existing?.subPhase === 'draft'
  const prior = keep ? previous.slice() : []
  const priorReview = prior.at(-1)?.gateMode === 'review' ? prior.pop() : undefined
  const steps: NonNullable<CreateTaskInput['subgoals']> = [...prior, ...incoming].map((s) => ({
    ...s, title: s.title.trim(), id: s.id?.trim() || randomUUID(), dependencies: [...new Set(s.dependencies ?? [])],
  }))
  const tail = steps.at(-1)
  const review = tail && (tail.gateMode === 'review' || tail.kind === 'review' || tail.kind === 'acceptance')
    ? steps.pop()! : priorReview ?? { title: '独立复核全部交付物', id: randomUUID() }
  if (!steps.length || !steps.some((s) => s.required !== false)) {
    throw new DomainError('plan-steps', 'Include at least one required work step before final review.')
  }
  for (const step of steps) {
    const gate = normalizeGate(step, step.kind ?? 'custom', false)
    if (step.assignee !== 'human' && gate.gateMode === 'auto' && !gate.verifyCmd && !gate.expectedRefs.length) {
      throw new DomainError('plan-proof', 'Provide verifyCmd or expectedRefs for ' + step.title)
    }
  }
  steps.push({
    ...review, kind: 'review', gateMode: 'review', assignee: 'agent', required: true,
    dependencies: [...new Set([...(review.dependencies ?? []), ...steps.filter((s) => s.required !== false).map((s) => s.id!)])],
  })
  const graph = steps.map((s) => ({ id: s.id!, dependencies: s.dependencies ?? [] }))
  if (new Set(graph.map((s) => s.id)).size !== graph.length) throw new DomainError('duplicate-subgoal-id', 'Step IDs must be unique.')
  const check = checkSubgoalDependencies(graph)
  if (!check.ok) throw new DomainError('invalid-subgoal-deps', check.error)
  return {
    ...input, title, description, nextAction, subgoals: steps, phase: 'todo', subPhase: 'draft', createdBy: 'ai',
    taskKind: steps.some((s) => s.assignee === 'human') ? 'relay' : 'agent',
  }
}

export function plannerPrompt(task: TaskRecord): string {
  return [
    '# Read-only planner', 'Task ID ' + task.id, 'Idea: ' + task.title, task.description, task.prompt,
    task.userNotes ? 'Human constraints: ' + task.userNotes : '',
    task.workspacePath ? 'Workspace: ' + task.workspacePath : '',
    'Inspect existing sources with read-only search and viewing tools. Do not run shell commands or change any files.',
    'Publish exactly one draft with plan_to_board using the taskId above. Do not execute the draft.',
    'Use title (object + purpose, ≤25 characters), description (why → what → done, ≤200 characters), and nextAction.',
    'Use only existing curated tags. Include ordered steps with stable ids, dependencies, detail, stepPrompt, verifyCmd and/or relative expectedRefs.',
    'Finish with a required independent review of every required deliverable. Leave approval to the human.',
  ].filter(Boolean).join('\n')
}
