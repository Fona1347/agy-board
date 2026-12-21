import { z } from 'zod/v4'
import { GATE_MODES, HANDOFF_TRIGGERS, REMIND_CYCLES, STEP_ASSIGNEES, TASK_PRIORITIES } from '../core/index.ts'
import { PLAN_SUBGOALS_HINT } from '../host/plan-compiler.ts'
import { DomainError } from '../host/domain-error.ts'
import { submissionDigest, type PlannerFailure } from '../host/planner-assignment.ts'

const step = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  detail: z.string().optional(),
  stepPrompt: z.string().optional(),
  dependencies: z.array(z.string()).optional().describe('IDs of earlier steps this step needs.'),
  expectedRefs: z.array(z.string().min(1)).max(64).optional().describe('Deliverable files relative to the execution directory.'),
  verifyCmd: z.string().max(4096).optional().describe('One command for later human approval. Never run it while planning.'),
  gateMode: z.enum(GATE_MODES).optional(),
  kind: z.enum(['acceptance', 'implementation', 'review', 'custom']).optional(),
  required: z.boolean().optional(),
  assignee: z.enum(STEP_ASSIGNEES).optional(),
  reminderTime: z.string().optional(),
  remindCycle: z.enum(REMIND_CYCLES).optional(),
  timeSlot: z.string().optional(),
  stepNote: z.string().optional(),
  handoffTrigger: z.enum(HANDOFF_TRIGGERS).optional(),
  sandboxDir: z.string().optional(),
}, { error: 'Replace the placeholder with a step object including title and, for automatic checks, expectedRefs or verifyCmd' })
  .meta({ additionalProperties: false })

// Retain the full input accepted by existing clients, including draft metadata edits.
// Only compilePlan can retain an existing draft's steps.
export const planSubmissionSchema = z.object({
  subgoals: z.array(step, { error: PLAN_SUBGOALS_HINT }).min(1, PLAN_SUBGOALS_HINT).optional(),
  taskId: z.string().optional().describe('For draft edits. An assigned planner is already bound to its idea.'),
  title: z.string().optional().describe('Object and purpose, up to 25 characters.'),
  description: z.string().optional().describe('Why → what → done, up to 200 characters.'),
  nextAction: z.string().optional(),
  prompt: z.string().optional().describe('Optional shared constraints. Put each action and its checks in subgoals.'),
  workspaceId: z.string().optional(),
  workspacePath: z.string().optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  dueAt: z.number().int().optional(),
  replace: z.boolean().optional(),
  tags: z.array(z.union([
    z.string().min(1),
    z.object({ name: z.string().min(1), promptPrefix: z.string().optional() }).meta({ additionalProperties: false }),
  ])).optional(),
  refs: z.array(z.object({
    kind: z.enum(['file', 'url', 'artifact', 'command', 'doc']).default('file'),
    target: z.string().min(1),
    label: z.string().optional(),
  }).meta({ additionalProperties: false })).optional(),
  freeze: z.union([
    z.string(),
    z.object({ goal: z.string(), progress: z.string(), next: z.string() }).meta({ additionalProperties: false }),
  ]).optional(),
})

// Keep the shared tool focused on work. Advanced metadata and scheduling still belong
// to the full parser above and the ordinary board editing tools.
const workStep = step.pick({
  title: true, detail: true, expectedRefs: true, verifyCmd: true, id: true, dependencies: true,
  assignee: true, gateMode: true, required: true,
}).meta({ additionalProperties: false })
const planForm = z.object({
  subgoals: z.array(workStep).min(1).describe(
    'Write real work here. Each automatic step needs expectedRefs or verifyCmd. The board adds final review.',
  ),
  ...planSubmissionSchema.pick({
    taskId: true, title: true, description: true, nextAction: true, prompt: true,
    workspaceId: true, workspacePath: true, replace: true,
  }).shape,
}).meta({ additionalProperties: false })

// Parse inside the authorized handler so even malformed attempts count against the planner.
export const planToolInput = z.looseObject({}).meta(z.toJSONSchema(planForm, { target: 'draft-7', io: 'input' }))

// A real action can double as its own label. Copy only an intact short clause from
// the step itself. Never manufacture work from an ID, a file name or the card brief.
function labelWork(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || 'title' in value) return value
  const item = value as Record<string, unknown>
  const files = Array.isArray(item.expectedRefs) ? item.expectedRefs : []
  const command = typeof item.verifyCmd === 'string' ? item.verifyCmd.trim() : ''
  if (typeof item.detail !== 'string' || (!files.length && !command)) return value
  const title = item.detail.trim().split(/[。！？；，,;\r\n]|\.\s+/u, 1)[0].trim()
  if (Array.from(title).length > 48 || !/(?:\p{Script=Han}.*\p{Script=Han}|\p{L}+\s+\p{L}+)/u.test(title) ||
      command === title || files.includes(title)) return value
  return { ...item, title }
}

export function parsePlanSubmission(input: Record<string, unknown>, assigned: boolean) {
  const raw = assigned && Array.isArray(input.subgoals)
    ? { ...input, subgoals: input.subgoals.map(labelWork) } : input
  return planSubmissionSchema.parse(raw)
}

export function rejectedSubmission(input: Record<string, unknown>, err: unknown): { error: string; failure: PlannerFailure } {
  let error = err instanceof Error ? err.message : String(err)
  let code = err instanceof DomainError ? err.code : 'plan-input'
  let steps: number[] | undefined
  if (err instanceof z.ZodError) {
    const [first] = err.issues
    const [field, index, key] = first.path
    if (field === 'subgoals') {
      if (typeof index === 'number') {
        steps = [...new Set(err.issues.flatMap(({ path }) =>
          path[0] === field && typeof path[1] === 'number' && path[2] === key ? [path[1] + 1] : []))].slice(0, 8)
        code = key === 'title' ? 'step-title' : 'step-input'
        error = 'Fix subgoals at step(s) ' + steps.join(', ') + ' (numbered from 1). ' +
          (key === 'title' ? 'Give each step a non-empty title.' : first.message)
      } else {
        code = 'plan-steps'
        error = PLAN_SUBGOALS_HINT
      }
    } else {
      error = first.path.join('.') + ': ' + first.message
    }
  }
  const stepsOnly = ['step-title', 'step-input', 'plan-steps', 'plan-proof', 'duplicate-subgoal-id', 'invalid-subgoal-deps'].includes(code)
  return { error, failure: { code, steps, fingerprint: submissionDigest(input, stepsOnly) } }
}
