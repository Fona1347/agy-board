import type { TaskRecord } from '../core/types.ts'
import { readInitialLocale } from './i18n.ts'
import { accessDetails, commandDetails } from './runner-display.ts'

/** A native modal keeps board shortcuts out and lets long commands wrap without truncation. */
export async function reviewCommands(task: TaskRecord): Promise<string | undefined> {
  const zh = readInitialLocale() === 'zh'
  const commands = commandDetails(task, zh)
  const details = commands || accessDetails(task, zh)
  if (!details) return
  return reviewSettings(task, details, commands ? 'commands' : 'settings', zh)
}

export async function reviewPermission(task: TaskRecord): Promise<string> {
  const zh = readInitialLocale() === 'zh'
  const details = accessDetails(task, zh)
  if (!details) throw new Error(zh ? '请刷新后核对当前权限' : 'Refresh the task to check its permissions.')
  return reviewSettings(task, details, 'permission', zh)
}

async function reviewSettings(
  task: TaskRecord, details: string, action: 'commands' | 'settings' | 'permission', zh: boolean,
): Promise<string> {
  const digest = task.approvalDigest
  const cancelled = action === 'commands'
    ? (zh ? '未批准验证命令' : 'Verification commands were not approved.')
    : (zh ? '未确认任务设置' : 'Task settings were not confirmed.')
  if (!digest || document.querySelector('dialog.command-review[open]')) throw new Error(cancelled)
  const [heading, label] = action === 'commands'
    ? (zh ? ['允许执行这些本地命令？', '批准这些命令'] : ['Allow these local commands?', 'Approve commands'])
    : action === 'permission'
      ? (zh ? ['授予以下会话权限？', '确认授权'] : ['Grant this session access?', 'Grant permission'])
      : (zh ? ['核对任务设置', '确认设置'] : ['Check task settings', 'Confirm settings'])
  const dialog = document.createElement('dialog')
  dialog.className = 'command-review'
  const title = document.createElement('h3')
  title.textContent = heading
  dialog.setAttribute('aria-label', title.textContent)
  const text = document.createElement('pre')
  text.textContent = action === 'commands' ? details : task.title + '\n\n' + details
  const row = document.createElement('div')
  row.className = 'row-wrap'
  const cancel = document.createElement('button')
  cancel.className = 'btn'
  cancel.textContent = zh ? '取消' : 'Cancel'
  cancel.autofocus = true
  const approve = document.createElement('button')
  approve.className = 'btn btn-primary'
  approve.textContent = label
  row.append(cancel, approve)
  dialog.append(title, text, row)
  document.body.append(dialog)
  try {
    const decision = new Promise<string>((resolve) => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true })
      dialog.addEventListener('keydown', (event) => event.stopPropagation())
      cancel.onclick = () => dialog.close('cancel')
      approve.onclick = () => dialog.close('approve')
    })
    dialog.showModal()
    if (await decision !== 'approve') throw new Error(cancelled)
    return digest
  } finally {
    dialog.remove()
  }
}
