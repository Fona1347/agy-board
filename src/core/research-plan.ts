import { fillSlots, type ResearchBrief, type ResearchRequest, type StepEvidence } from './research.ts'
import type { GateMode, StepAssignee, TaskKind } from './types.ts'

/** Compile into task fields shared by the real board and the in-memory demo. */
export function compileResearchTask(request: ResearchRequest, runId: string, workspaceId?: string) {
  const zh = request.locale === 'zh'
  const group = !workspaceId
  const { template, claim, baseline, constraints, inputs } = request
  const research: ResearchBrief = {
    templateId: template.id, tags: template.tags, runId, locale: request.locale, group,
    claim, baseline, constraints, inputs, guards: template.guards.map((value) => fillSlots(value, request)),
  }
  const subgoals = group ? [] : template.stages.map((stage, i) => {
    const human = stage.role === 'appointment'
    const review = stage.role === 'figure' || stage.role === 'writing'
    const evidence: StepEvidence = {
      role: stage.role,
      ...(stage.role === 'figure' ? { minWidth: stage.minWidth, minHeight: stage.minHeight } : {}),
    }
    return {
      id: 's' + (i + 1), title: fillSlots(stage.title, request), detail: fillSlots(stage.detail, request),
      assignee: (human ? 'human' : 'agent') as StepAssignee, required: true,
      kind: review ? 'review' as const : 'implementation' as const,
      gateMode: (human ? 'manual' : review ? 'review' : 'auto') as GateMode,
      handoffTrigger: 'auto' as const, dependencies: i ? ['s' + i] : [],
      expectedRefs: !human && stage.output ? [stage.output] : [],
      reminderTime: human ? stage.reminderTime : undefined,
      sandboxDir: human ? undefined : 'runs/' + runId + '/s' + (i + 1),
      research: evidence,
    }
  })
  const first = subgoals[0]
  return {
    research, title: request.title, workspaceId, taskKind: (group ? 'human' : 'relay') as TaskKind,
    phase: group ? 'needs_you' as const : 'todo' as const, subPhase: group ? 'human_turn' as const : 'draft' as const,
    runnerMode: 'goal_continuous' as const, subgoals,
    description: (group
      ? (zh ? '逐一核查各工作区的证据，确认所有支线结论后验收主线。' : 'Review the evidence in each workspace and accept the main task after its branches.')
      : (zh ? '按对照基线核验论点，逐步检查输入、产出和审稿意见。' : 'Check the claim against the baseline. Verify sources, outputs and review decisions.')) +
      ' ' + claim.slice(0, 64),
    nextAction: first?.title ?? (zh ? '审校各工作区的接力草稿' : 'Review the relay drafts in each workspace'),
    refs: group ? [] : inputs.map((i) => ({ kind: 'file' as const, target: i.path, label: i.units })),
  }
}
