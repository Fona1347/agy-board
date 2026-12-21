/** Shared by the settings drawer, the demo sandbox and the single scheduler owner. */
export const NOTIFICATION_KINDS = ['reminder', 'handoff', 'deadline', 'review', 'attention', 'upstream'] as const
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

export type NotificationPreferences = Record<NotificationKind, boolean> & {
  enabled: boolean
  showTitle: boolean
  leadHours: number
  quietEnabled: boolean
  quietStart: string
  quietEnd: string
  locale: 'zh' | 'en'
}

export interface NotificationEntry {
  taskId: string
  kind: NotificationKind
  at: number
}

export interface NotificationState {
  preferences: NotificationPreferences
  recent: NotificationEntry[]
  unavailable?: boolean
}

export const DEFAULT_NOTIFICATIONS: Readonly<NotificationPreferences> = Object.freeze({
  enabled: false, reminder: true, handoff: true, deadline: true, review: true, attention: true,
  upstream: false, showTitle: false, leadHours: 24,
  quietEnabled: false, quietStart: '22:00', quietEnd: '08:00', locale: 'zh',
})

export const NOTIFICATION_LABELS: Record<NotificationKind, [string, string]> = {
  reminder: ['日程与到点提醒', 'Scheduled reminders'],
  handoff: ['轮到我接棒', 'My turn'],
  deadline: ['即将到期，尚未开始', 'Due soon and unstarted'],
  review: ['等待验收', 'Ready for review'],
  attention: ['受阻或需要输入', 'Blocked or needs input'],
  upstream: ['上游数据有变化', 'Input data changed'],
}

const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/

/** Reject invalid partial writes, including truthy strings from a malformed client. */
export function patchNotifications(
  preferences: NotificationPreferences, patch: unknown,
): NotificationPreferences | undefined {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return
  const next = { ...preferences }
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'leadHours') {
      if (!Number.isInteger(value) || value < 1 || value > 720) return
      next.leadHours = value
    } else if (key === 'quietStart' || key === 'quietEnd') {
      if (typeof value !== 'string' || !clockTime.test(value)) return
      next[key] = value
    } else if (key === 'locale') {
      if (value !== 'zh' && value !== 'en') return
      next.locale = value
    } else if (key === 'enabled' || key === 'showTitle' || key === 'quietEnabled' ||
      (NOTIFICATION_KINDS as readonly string[]).includes(key)) {
      if (typeof value !== 'boolean') return
      next[key as NotificationKind | 'enabled' | 'showTitle' | 'quietEnabled'] = value
    } else return
  }
  return next
}

/** Local wall time, inclusive start and exclusive end. Matching times mute the whole day. */
export function inQuietHours(preferences: NotificationPreferences, now: number): boolean {
  const { quietEnabled, quietStart, quietEnd } = preferences
  if (!quietEnabled) return false
  const date = new Date(now)
  const hm = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
  return quietStart < quietEnd
    ? hm >= quietStart && hm < quietEnd
    : hm >= quietStart || hm < quietEnd
}
