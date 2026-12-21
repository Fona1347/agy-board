import type { TaskEventRecord } from '../core/types.ts'

/** The newest event describes this attempt. Edits and fresh launches retire the warning. */
export function plannerStopNotice(event: TaskEventRecord | undefined, zh: boolean): string | undefined {
  if (event?.kind !== 'planner_rejected') return
  const { stopReason, code, steps, attempt } = event.payload
  if (stopReason !== 'limit' && stopReason !== 'duplicate') return
  const repeated = stopReason === 'duplicate'
  const numbers = Array.isArray(steps) ? steps.filter(Number.isInteger).join(zh ? '、' : ', ') : ''
  const reason = zh
    ? (repeated ? '重复提交了相同的错误内容' : '已连续退回 ' + attempt + ' 次')
    : (repeated ? 'The planner repeated an invalid submission' : 'All ' + attempt + ' submissions failed')
  let detail = zh ? '请检查需求后重新拆计划。' : 'Check the idea before starting a new planner.'
  if (code === 'plan-steps') detail = zh ? '请补充要做的步骤与交付物后重试。' : 'Specify work steps and deliverables, then try again.'
  if (code === 'plan-proof') detail = zh ? '自动检查步骤需要交付物或验收命令。' : 'Automatic checks need files or a verification command.'
  if (numbers) {
    const title = code === 'step-title'
    detail = zh ? '第 ' + numbers + ' 步' + (title ? '缺少标题。' : '内容不完整。')
      : 'Check steps ' + numbers + (title ? ' for missing titles.' : ' for missing or invalid fields.')
  }
  return zh ? '拆计划已停止，' + reason + '。' + detail : reason + '. Planning stopped. ' + detail
}
