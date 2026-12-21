import type { TaskRecord } from '../core/types.ts'
import { readInitialLocale } from './i18n.ts'
import { commandDetails } from './runner-display.ts'

/** A native modal keeps board shortcuts out and lets long commands wrap without truncation. */
export async function reviewCommands(task: TaskRecord): Promise<string | undefined> {
  const zh = readInitialLocale() === 'zh'
  const commands = commandDetails(task, zh)
  if (!commands) return
  const cancelled = zh ? '未批准验证命令' : 'Verification commands were not approved.'
  if (!task.approvalDigest || document.querySelector('dialog.command-review[open]')) throw new Error(cancelled)
  const dialog = document.createElement('dialog')
  dialog.className = 'command-review'
  const title = document.createElement('h3')
  title.textContent = zh ? '允许执行这些本地命令？' : 'Allow these local commands?'
  dialog.setAttribute('aria-label', title.textContent)
  const text = document.createElement('pre')
  text.textContent = commands
  const row = document.createElement('div')
  row.className = 'row-wrap'
  const cancel = document.createElement('button')
  cancel.className = 'btn'
  cancel.textContent = zh ? '取消' : 'Cancel'
  cancel.autofocus = true
  const approve = document.createElement('button')
  approve.className = 'btn btn-primary'
  approve.textContent = zh ? '批准这些命令' : 'Approve commands'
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
    return task.approvalDigest
  } finally {
    dialog.remove()
  }
}
