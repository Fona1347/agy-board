import type { TaskRecord } from './types.ts'

// Only a stated planning scope can expire a general prohibition. A standalone
// "do not edit files", a named file, an owner note or a step constraint stays binding.
const planningOnly = [
  /^(?:请|本次|这次|先|暂时|帮我)*(?:仅|只)(?:需|需要)?(?:在[原本]卡|帮我)?(?:拆解?计划|做?规划|做计划|制定计划|生成计划|留(?:下)?草稿|生成草稿|提交草稿)$/u,
  /^(?:please )?(?:(?:plan|planning|draft|read-only planning) only|only (?:plan|draft|create a draft|submit a draft))$/iu,
]
const planningPhase = /^(?:在?(?:规划|拆计划)(?:阶段|期间|时|会话)(?:内)?|(?:during|while|for) planning(?: only)?|planning phase)\s*[:：]?\s*/iu
const temporaryLimit = [
  /^(?:只读|请?(?:暂时|先)?(?:不(?:要|得|能)?|禁止|勿|别)(?:执行(?:任务|命令)?|派发(?:任务)?|运行(?:任何)?命令|(?:修改|改动?|编辑|写入|创建)(?:任何)?文件))$/u,
  /^(?:read[- ]only|(?:do not|don't) (?:execute|dispatch|run(?: any)? commands|(?:edit|change|modify|write|create)(?: any)? files))$/iu,
]

// In "do not run commands, edit files, or upload data" the wording after the
// comma still depends on "do not". Never leave those verbs as positive orders.
const independentClause = /^(?:请?(?:暂时|先)?(?:不|禁止|勿|别|只读)|(?:审批|审校|批准)后|执行(?:阶段|时)|(?:do not|don't|read[- ]only|after approval|once approved)\b)/iu

/** Recognize complete clauses, never remove keywords from inside a requirement.
 * A named restriction inside the same list stays in the execution brief. */
export function afterPlanning(text: string): string {
  if (!/计划|规划|草稿|plan|draft/iu.test(text)) return text
  const parts = text.split(/([，,、；;。！？!?] *|\.(?=\s|$) *|\r?\n)/u)
  const kept: { text: string; separator: string }[] = []
  let planning = false
  let changed = false
  for (let i = 0; i < parts.length; i += 2) {
    const clause = parts[i].trim()
    const separator = parts[i + 1] ?? ''
    if (!clause && !separator) break
    const body = clause.replace(planningPhase, '')
    const scoped = body !== clause
    const marker = (scoped && !body) || planningOnly.some(pattern => pattern.test(body))
    const next = parts[i + 2]?.trim()
    const sharedNegative = /^[，,、]/u.test(separator) && next && !independentClause.test(next)
    if (marker || ((scoped || planning) && !sharedNegative && temporaryLimit.some(pattern => pattern.test(body)))) {
      planning = true
      changed = true
      const last = kept.at(-1)
      if (last && /^[，,、]/.test(last.separator) && !/^[，,、]/.test(separator)) last.separator = separator
      continue
    }
    planning = planning && separator.startsWith('、') && /^(?:不|禁止|勿)/u.test(clause)
    kept.push({ text: parts[i], separator })
  }
  if (!changed) return text
  return kept.map(p => p.text + p.separator).join('').trim()
    .replace(/(^|[，,。；;\n])(?:请)?帮我规划(?:如何|怎么)(?=\S)/gu, '$1')
}

/** Older compiled cards predate the split. Project their brief for the worker
 * without updating the saved card, its approval receipt or the planner history. */
export function executionBrief(task: TaskRecord) {
  const planned = task.subPhase !== 'idea' && task.subgoals.length > 0 && task.conversations.some(link => link.role === 'planner')
  return {
    planned,
    description: planned ? afterPlanning(task.description) : task.description,
    prompt: planned ? afterPlanning(task.prompt) : task.prompt,
    nextAction: planned && task.nextAction ? afterPlanning(task.nextAction) : task.nextAction,
  }
}
