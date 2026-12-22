import { useEffect, useRef, useState } from 'react'
import { Archive, Check, RefreshCw } from 'lucide-react'
import type { ConversationCleanupError, ConversationCleanupResult } from '../../core/conversation-cleanup.ts'
import { redactSensitive } from '../../core/freeze.ts'
import type { TaskRecord } from '../../core/types.ts'
import { boardApi } from '../api.ts'
import type { Locale } from '../i18n.ts'

interface Report {
  pending: string[]
  archived: number
  missing: number
  protected: number
  errors: ConversationCleanupError[]
}

function reportFor(result: ConversationCleanupResult, previous?: Report): Report {
  // A write only gets the IDs verified by the preview. Keep its other findings visible.
  const archived = new Set(result.archivedIds)
  return {
    pending: result.candidateIds.filter(id => !archived.has(id)),
    archived: (previous?.archived ?? 0) + result.alreadyArchivedIds.length + archived.size,
    missing: (previous?.missing ?? 0) + result.missingIds.length,
    protected: (previous?.protected ?? 0) + result.skippedIds.length,
    errors: [...(previous?.errors.filter(e => e.stage === 'check') ?? []), ...result.errors],
  }
}

function explanation(issue: ConversationCleanupError, zh: boolean) {
  const reasons = {
    permission: zh ? '没有权限，请检查登录账号' : 'Permission denied. Check your account.',
    timeout: zh ? '请求超时，请稍后重试' : 'Request timed out. Try again later.',
    unavailable: zh ? '无法连接 Antigravity' : 'Cannot reach Antigravity.',
    unsupported: zh ? '当前服务不支持此操作' : 'Operation unavailable on this host.',
    invalid: zh ? '会话状态返回异常，请重新检查' : 'Unexpected conversation state. Check again.',
    unconfirmed: zh ? 'Antigravity 未确认归档，请重新检查' : 'Archive not confirmed. Check again.',
    other: issue.error || (zh ? '服务未返回原因' : 'No details returned.'),
  }
  return reasons[issue.reason] + (issue.status ? ` (HTTP ${issue.status})` : '')
}

export function ConversationCleanup({ tasks, locale, demo, workspace }: {
  tasks: TaskRecord[]
  locale: Locale
  demo: boolean
  workspace: string
}) {
  const zh = locale === 'zh'
  const [report, setReport] = useState<Report>()
  const [busy, setBusy] = useState<'check' | 'archive' | null>(tasks.length ? 'check' : null)
  const [error, setError] = useState('')
  const [justArchived, setJustArchived] = useState(0)
  const request = useRef(0)
  // The parent remounts for a different workspace / set of finished tasks, not on every board poll.
  const [taskIds] = useState(() => tasks.map(t => t.id))
  async function run(previous?: Report) {
    const token = ++request.current
    setBusy(previous ? 'archive' : 'check')
    setError('')
    setJustArchived(0)
    try {
      const res = await boardApi.cleanupFinishedConversations({
        taskIds, dryRun: !previous, conversationIds: previous?.pending,
      })
      if (token !== request.current) return
      if (!res.available || !Array.isArray(res.candidateIds)) {
        setReport(undefined)
        setError(zh ? '当前版本不支持核对会话，请检查插件或重启 Antigravity。' : 'Cannot check chats. Check the plugin or restart Antigravity.')
        return
      }
      setReport(reportFor(res, previous))
      setJustArchived(res.archivedIds.length)
    } catch (err) {
      if (token !== request.current) return
      setReport(undefined)
      setError(redactSensitive(err instanceof Error ? err.message : String(err)).text.slice(0, 220))
    } finally {
      if (token === request.current) setBusy(null)
    }
  }
  useEffect(() => {
    if (taskIds.length) void run()
    return () => { request.current++ }
  }, [])

  const count = report?.pending.length ?? 0
  const retry = zh ? '重新检查会话' : 'Check chats again'
  const details = report && [
    report.archived && (zh ? `已归档 ${report.archived}` : `${report.archived} archived`),
    report.missing && (zh ? `已失效 ${report.missing}` : `${report.missing} missing`),
    report.protected && (zh ? `已保护 ${report.protected}` : `${report.protected} protected`),
  ].filter(Boolean).join(' · ')
  const label = busy === 'check' ? (zh ? '正在核对会话…' : 'Checking chats…')
    : busy === 'archive' ? (zh ? '正在归档…' : 'Archiving…')
    : count && report?.errors.some(issue => issue.stage === 'archive')
      ? (zh ? `重试归档 (${count})` : `Retry archive (${count})`)
    : count ? (zh ? `一键清理已完结会话 (${count})` : `Archive Finished Chats (${count})`)
    : error || report?.errors.length ? (zh ? '未能核实全部会话' : 'Some chats could not be checked')
    : justArchived ? (zh ? `${demo ? '模拟' : '本次'}归档 ${justArchived} 个会话` : `${demo ? 'Simulated archive of' : 'Archived'} ${justArchived} chats`)
    : (zh ? '暂无待清理会话' : 'No chats to archive')

  return (
    <div className="chat-cleanup">
      <div className="chat-cleanup-actions">
        <button type="button" className="btn btn-xs" disabled={!!busy || !count}
          data-testid="gov-cleanup-finished" onClick={() => void run(report)}
          title={zh ? `${workspace} · 仅归档会话，保留任务和历史关联` : `${workspace} · Archive only. Task history and links are kept.`}>
          {count || busy ? <Archive size={12} /> : !error && !report?.errors.length && <Check size={12} />}
          <span>{label}</span>
        </button>
        <button type="button" className="btn btn-xs btn-ghost" aria-label={retry} title={retry}
          disabled={!!busy || !taskIds.length} onClick={() => void run()}>
          <RefreshCw size={12} />
        </button>
      </div>
      {!busy && details && <div role="status">{details}</div>}
      {error && <div className="chat-cleanup-errors" role="alert">{error}</div>}
      {!busy && !!report?.errors.length && (
        <div className="chat-cleanup-errors" role="alert">
          <strong>{zh ? `${report.errors.length} 个会话需要处理` : `${report.errors.length} chats need attention`}</strong>
          <ul>
            {report.errors.map(issue => {
              const id = issue.conversationId
              const task = tasks.find(t => t.conversations.some(c => c.conversationId === id) ||
                t.executions.some(e => e.conversationId === id))
              const stage = issue.stage === 'check' ? (zh ? '核对失败' : 'Check failed') : (zh ? '归档失败' : 'Archive failed')
              return (
                <li key={id}>
                  <span title={id}>{task?.title && task.title + ' · '}{id.slice(0, 8)}</span>
                  {stage} · {explanation(issue, zh)}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
