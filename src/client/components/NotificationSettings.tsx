import { Bell, ChevronRight } from 'lucide-react'
import { useState } from 'react'
import {
  DEFAULT_NOTIFICATIONS, NOTIFICATION_KINDS, NOTIFICATION_LABELS,
  type NotificationPreferences, type NotificationState,
} from '../../core/notifications.ts'
import type { TaskRecord } from '../../core/types.ts'

interface Props {
  state?: NotificationState
  tasks: TaskRecord[]
  locale: 'en' | 'zh'
  demo: boolean
  detailDirty: boolean
  onFocus: (taskId: string) => void
  onSave: (patch: Partial<NotificationPreferences>) => Promise<void>
}

export function NotificationSettings({ state, tasks, locale, demo, detailDirty, onFocus, onSave }: Props) {
  const zh = locale === 'zh'
  const stored = state?.preferences ?? DEFAULT_NOTIFICATIONS
  const [patch, setPatch] = useState<Partial<NotificationPreferences>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const values = { ...stored, ...patch }
  const changed = (Object.keys(patch) as (keyof NotificationPreferences)[]).some((key) => patch[key] !== stored[key])
  const recent = (state?.recent ?? []).flatMap((entry) => {
    const task = tasks.find((t) => t.id === entry.taskId && !t.archivedAt && t.phase !== 'closed')
    return task ? [{ ...entry, title: task.title }] : []
  })
  const save = async () => {
    if (!changed || saving) return
    setSaving(true)
    setError(false)
    try {
      const update = { ...patch, locale }
      if (!values.enabled || !values.deadline) delete update.leadHours
      if (!values.enabled || !values.quietEnabled) {
        delete update.quietStart
        delete update.quietEnd
      }
      await onSave(update)
      setPatch({})
    } catch { setError(true) }
    finally { setSaving(false) }
  }
  return (
    <details className="notice-settings" data-testid="notice-settings">
      <summary>
        <Bell size={13} />
        <span>{zh ? '桌面通知' : 'Desktop notifications'}</span>
        <small>{changed ? (zh ? '待保存' : 'Unsaved') : stored.enabled ? (zh ? '已开启' : 'On') : (zh ? '已关闭' : 'Off')}</small>
        <ChevronRight size={13} />
      </summary>
      {recent.length > 0 && <div className="notice-recent">
        <span className="popover-label">{zh ? '最近提醒' : 'Recent alerts'}</span>
        {recent.map((entry) => (
          <button type="button" key={entry.taskId} className="btn btn-xs" disabled={detailDirty}
            onClick={() => onFocus(entry.taskId)} title={entry.title}>
            <small>{NOTIFICATION_LABELS[entry.kind][zh ? 0 : 1]}</small>
            <span>{entry.title}</span>
          </button>
        ))}
        {detailDirty && <small>{zh ? '请先保存当前任务的修改' : 'Save the open task before switching'}</small>}
      </div>}
      <form onSubmit={(e) => { e.preventDefault(); void save() }}>
        <fieldset disabled={saving}>
          <label>
            <input type="checkbox" checked={values.enabled} data-testid="notice-enabled"
              onChange={(e) => setPatch({ ...patch, enabled: e.currentTarget.checked })} />
            {zh ? '允许系统桌面通知' : 'Allow desktop notifications'}
          </label>
          <small>{demo
            ? (zh ? '演示仅预览设置，不会发送通知。' : 'Demo settings never send notifications.')
            : (zh ? '看板运行时生效。默认隐藏任务标题。' : 'Active while the board runs. Task titles are hidden by default.')}</small>
          {values.enabled && <>
            <div className="notice-events">
              {NOTIFICATION_KINDS.map((kind) => (
                <label key={kind}>
                  <input type="checkbox" checked={values[kind]} data-testid={'notice-' + kind}
                    onChange={(e) => setPatch({ ...patch, [kind]: e.currentTarget.checked })} />
                  <span>{NOTIFICATION_LABELS[kind][zh ? 0 : 1]}</span>
                </label>
              ))}
            </div>
            {values.deadline && <label className="notice-input">
              <span>{zh ? '提前多少小时提醒' : 'Hours before due date'}</span>
              <input type="number" min={1} max={720} step={1} required data-testid="notice-hours"
                value={Number.isFinite(values.leadHours) ? values.leadHours : ''}
                onChange={(e) => setPatch({ ...patch, leadHours: e.currentTarget.valueAsNumber })} />
            </label>}
            <label>
              <input type="checkbox" checked={values.showTitle} data-testid="notice-title"
                onChange={(e) => setPatch({ ...patch, showTitle: e.currentTarget.checked })} />
              {zh ? '在系统通知中显示任务标题' : 'Show task titles in notifications'}
            </label>
            <label>
              <input type="checkbox" checked={values.quietEnabled} data-testid="notice-quiet"
                onChange={(e) => setPatch({ ...patch, quietEnabled: e.currentTarget.checked })} />
              {zh ? '免打扰（本地时间）' : 'Quiet hours (local time)'}
            </label>
            {values.quietEnabled && <>
              <div className="notice-times">
                <label>{zh ? '开始' : 'From'}
                  <input type="time" required value={values.quietStart} data-testid="notice-from"
                    onChange={(e) => setPatch({ ...patch, quietStart: e.currentTarget.value })} />
                </label>
                <label>{zh ? '结束' : 'To'}
                  <input type="time" required value={values.quietEnd} data-testid="notice-to"
                    onChange={(e) => setPatch({ ...patch, quietEnd: e.currentTarget.value })} />
                </label>
              </div>
              <small>{values.quietStart === values.quietEnd
                ? (zh ? '起止时间相同，全天静音。' : 'Matching times mute all day.')
                : (zh ? '静音结束后只提示仍需处理的事项。' : 'After quiet hours, only pending alerts appear.')}</small>
            </>}
          </>}
          {stored.enabled && state?.unavailable && <small role="status">
            {zh ? '系统通知不可用，可从最近提醒打开任务。' : 'Desktop delivery unavailable. Open tasks from recent alerts.'}
          </small>}
          {error && <small role="alert">{zh ? '设置未保存，请检查输入后重试。' : 'Settings were not saved. Check the fields and retry.'}</small>}
          <button type="submit" className="btn btn-xs" disabled={!changed} data-testid="notice-save">
            {saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存通知设置' : 'Save notification settings')}
          </button>
        </fieldset>
      </form>
    </details>
  )
}
