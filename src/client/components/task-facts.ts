import { AlertCircle, Bell, BellRing, CalendarDays, Clock, Inbox, MoonStar, Target } from 'lucide-react'
import type { TaskRecord } from '../../core/types.ts'
import { formatPhaseSubPhaseLabel, tr, type Locale } from '../i18n.ts'
import { formatTimelineTick } from '../utils.ts'
import { focusTodoSection, isTaskSnoozed, nextAttentionAt, pendingReminder } from '../viewFilters.ts'

export type TaskSurface = 'focus' | 'lane' | 'list'
export type TaskSection = 'today' | 'attention' | 'waiting' | 'progress' | 'closed' | 'queue' | 'dated' | 'later' | 'ignored'

/** The rail and the narrow inline facts describe the same event. In particular
 * a due reminder isn't an overdue deadline, and a high priority isn't Today. */
export function taskFacts(task: TaskRecord, surface: TaskSurface, section: TaskSection | undefined,
  now: number, locale: Locale, needsPerm: boolean) {
  const zh = locale === 'zh'
  const finished = task.archivedAt !== undefined || task.phase === 'closed'
  const snoozed = isTaskSnoozed(task, now)
  const instant = finished ? undefined : nextAttentionAt(task, now)
  const reminder = pendingReminder(task)
  const overdue = !finished && !snoozed && task.dueAt !== undefined && task.dueAt < now
  const tick = formatTimelineTick(overdue ? task.dueAt : undefined, now, locale, { nextRunAt: instant })
  const day = tick.primary === (zh ? '今天' : 'Today') ? '' : tick.primary
  const time = instant === undefined ? (finished ? '' : task.timeSlot ?? '')
    : [overdue ? '' : day, tick.secondary].filter(Boolean).join(' ')
  const due = !snoozed && task.dueAt !== undefined && instant !== undefined && task.dueAt > instant
    ? formatTimelineTick(task.dueAt, now, locale) : undefined
  const deadline = due ? [zh ? '截止' : 'Due', due.primary === tick.primary ? '' : due.primary, due.secondary].filter(Boolean).join(' ') : undefined
  const phase = formatPhaseSubPhaseLabel(task.phase, task.subPhase, locale)
  const status = () => {
    if (task.archivedAt !== undefined) return { tone: 'closed', label: zh ? '已归档' : 'Archived' }
    if (task.phase === 'closed') return { tone: 'closed', label: section === 'closed' ? '' : phase }
    if (task.phase === 'active') return { tone: 'active', label: task.subPhase === 'verifying' ? phase : zh ? '运行中' : 'Running' }
    if (task.phase === 'on_hold') return { tone: 'danger', label: phase }
    if (task.phase === 'needs_you') {
      if (snoozed) return { tone: 'muted', label: tr(locale, 'snooze') }
      const tone = needsPerm ? 'warn' : task.subPhase === 'review' ? 'ok'
        : task.subPhase === 'human_turn' ? 'human' : task.subPhase === 'blocked' ? 'danger' : 'warn'
      return { tone, label: needsPerm ? formatPhaseSubPhaseLabel('needs_you', 'permission_pending', locale) : phase }
    }
    if (overdue) return { tone: 'danger', label: tick.primary, icon: AlertCircle }
    if (snoozed) return { tone: 'muted', label: tr(locale, 'snooze'), icon: Clock }
    if (reminder !== undefined && reminder <= now) {
      return { tone: 'warn', label: tr(locale, 'reminderDueNow'), icon: BellRing }
    }
    if (task.subPhase === 'draft' && !task.userMarks?.laterAt) return { tone: 'warn', label: tr(locale, 'draftBadge') }
    if (task.subPhase === 'idea') return { tone: 'muted', label: zh ? '想法' : 'Idea' }
    if (instant !== undefined && instant === reminder && instant !== task.dueAt) {
      return { tone: 'muted', label: zh ? '提醒' : 'Reminder', icon: Bell }
    }
    if (surface === 'list') {
      if (task.userMarks?.laterAt !== undefined) return { tone: 'muted', label: tr(locale, 'laterPool'), icon: MoonStar }
      if (focusTodoSection(task, now) === 'today') return { tone: 'today', label: tr(locale, 'todayFocus'), icon: Target }
      if (time) return { tone: 'muted', label: zh ? '已安排' : 'Scheduled', icon: CalendarDays }
      return { tone: 'muted', label: tr(locale, 'quietPoolTitle'), icon: Inbox }
    }
    return { tone: 'plain', label: '' }
  }
  return { ...status(), time, instant, overdue, deadline }
}
