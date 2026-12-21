import {
  appointmentStart, availableSteps, BEFORE_SLOT, isRecurringSchedule, isStepComplete, nextAfterCompletionAtMs, nextRuleAtMs, partsInZone, resolveHostTimeZone, SLOT_LEAD_MINUTES,
  type ScheduleRule, type SubgoalRecord, type TaskRecord,
} from '../core/index.ts'
import { DomainError } from './domain-error.ts'

type Appointment = Pick<SubgoalRecord, 'id' | 'reminderTime' | 'timeSlot' | 'remindCycle'>

export function checkStepReminder(time?: string, slot?: string): void {
  if (!time) return
  if (time === BEFORE_SLOT) {
    if (appointmentStart(slot) === undefined) {
      throw new DomainError('invalid-reminder', 'Set an appointment start time before choosing a relative reminder.')
    }
  } else if (!/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new DomainError('invalid-reminder', 'Enter a reminder time in HH:MM format.')
  }
}

function weeklyDay(id: string, current: ScheduleRule | undefined, zone: string, now: number): number {
  const last = current?.reminderStepId === id ? (current.appointmentCron ?? current.cron)?.trim().split(/\s+/)[4] : undefined
  if (last && /^[0-7]$/.test(last)) return Number(last) % 7
  const date = partsInZone(zone, now)
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay()
}

/** A human appointment can temporarily own the timer for a recurring relay.
 * No queue is created for a held series, even after a restart or missed slot. */
export function deferredDispatch(rule?: ScheduleRule): ScheduleRule['deferredDispatch'] {
  if (rule?.deferredDispatch) return rule.deferredDispatch
  if (!rule || rule.action === 'remind' || !isRecurringSchedule(rule) || rule.endedReason === 'closed') return
  return rule
}

/** A checklist has one recurring start. Later alarms can temporarily replace it
 * during a round without changing its weekday, time zone, run count or limit. */
export function keepPersonalSeries(
  task: TaskRecord, before: TaskRecord | undefined, step: SubgoalRecord | undefined,
  replacement: ScheduleRule | undefined, now: number,
): ScheduleRule | undefined {
  const current = task.schedule
  if (!current) return replacement
  const held = current.deferredReminder
  const series = held ?? current
  if (!series.reminderStepId || !isRecurringSchedule(series) || series.action !== 'remind') return replacement
  const owner = task.subgoals.find(s => s.id === series.reminderStepId)
  if (task.taskKind !== 'human' || owner?.assignee !== 'human' || !owner.reminderTime || !validStepReminder(owner)) {
    return held ? { ...(replacement ?? current), deferredReminder: undefined } : replacement
  }
  if (!held) {
    if (!isStepComplete(owner) || !replacement?.reminderStepId || replacement.reminderStepId === owner.id ||
        series.endedReason === 'closed') return replacement
    return { ...replacement, deferredReminder: { ...series, snoozedReminderAt: undefined } }
  }
  const previous = before?.subgoals.find(s => s.id === owner.id)
  let retained = held
  if (previous && appointmentChanged(owner, previous)) {
    const edited = stepReminderRule(owner, now, held)
    if (!isRecurringSchedule(edited)) return { ...(replacement ?? current), deferredReminder: undefined }
    if (held.mode === 'after_completion' && previous.remindCycle === owner.remindCycle) {
      // The step editor only projects the clock. Preserve the parent's completion interval.
      retained = { ...held, atHour: edited.atHour, atMinute: edited.atMinute }
      if (held.enabled && held.nextRunAt !== undefined) {
        retained.nextRunAt = nextAfterCompletionAtMs(now, held.intervalDays ?? 1, held.timeZone, edited.atHour, edited.atMinute)
      }
    } else {
      retained = { ...edited, maxRuns: held.maxRuns, enabled: held.enabled,
        ...(!held.enabled ? { nextRunAt: undefined, endedAt: held.endedAt, endedReason: held.endedReason } : {}) }
    }
  }
  if (step?.id === owner.id || !step?.reminderTime) return retained
  if (!replacement && retained === held) return
  return { ...(replacement ?? current), deferredReminder: retained }
}

export function stepReminderRule(step: Appointment, now: number, current?: ScheduleRule, scheduledFor?: number): ScheduleRule {
  const { id, timeSlot, reminderTime, remindCycle: cycle = 'once' } = step
  if (!reminderTime) throw new DomainError('invalid-reminder', 'Set a step reminder time first.')
  checkStepReminder(reminderTime, timeSlot)
  const zone = current?.timeZone || resolveHostTimeZone()
  const start = reminderTime === BEFORE_SLOT ? appointmentStart(timeSlot) : undefined
  const before = start !== undefined && start < SLOT_LEAD_MINUTES
  const minutes = start !== undefined ? (start - SLOT_LEAD_MINUTES + 1440) % 1440 : undefined
  const [hour, minute] = minutes !== undefined
    ? [Math.floor(minutes / 60), minutes % 60] : reminderTime.split(':').map(Number)
  const weekday = cycle === 'weekly' ? weeklyDay(id, current, zone, scheduledFor ?? now) : 0
  const days = (previous: boolean) => cycle === 'weekdays' ? (previous ? '0-4' : '1-5')
    : cycle === 'weekly' ? String((weekday + (previous ? 6 : 0)) % 7) : '*'
  const cron = minute + ' ' + hour + ' * * ' + days(before)
  const appointmentCron = start !== undefined
    ? (start % 60) + ' ' + Math.floor(start / 60) + ' * * ' + days(false) : undefined
  // Compute appointments from the intended start, even when polling or catching up late.
  const after = scheduledFor === undefined ? now : scheduledFor - (scheduledFor % 60_000) - 1
  const at = nextRuleAtMs({ cron, appointmentCron, timeZone: zone }, after)
  if (at === undefined) throw new DomainError('invalid-reminder', 'No upcoming appointment in the selected time zone.')
  return {
    reminderStepId: id, enabled: true, action: 'remind',
    ...(cycle === 'once' ? { mode: 'once', at } as const : { mode: 'cron', cron, appointmentCron } as const),
    nextRunAt: at, atHour: hour, atMinute: minute, timeZone: zone,
    runCount: current?.reminderStepId === id ? current.runCount : 0,
    sessionMode: 'auto', misfirePolicy: current?.misfirePolicy ?? 'prompt',
    overlapPolicy: current?.overlapPolicy ?? 'wait_review',
  }
}

// A relay reaches a human only when the matching portion of the graph is ready.
// A personal list uses its first available reminder, falling back to its first
// open item for the reverse direction (editing the parent schedule).
export function appointmentOwner(task: TaskRecord): SubgoalRecord | undefined {
  if (task.archivedAt !== undefined || task.approvedAt === undefined || task.phase === 'closed' || task.research?.group) return
  if (task.taskKind === 'human') {
    const human = availableSteps(task).filter(step => step.assignee === 'human')
    const paused = task.schedule?.enabled === false && !task.schedule.endedAt
      ? human.find(step => step.id === task.schedule?.reminderStepId) : undefined
    return paused ?? human.find(step => step.reminderTime) ?? human[0]
  }
  if (task.subPhase !== 'ready' && task.subPhase !== 'human_turn') return
  const next = nextHumanTurn(task)
  return next?.assignee === 'human' ? next : undefined
}

/** A manual gate also waits for a person, but only an actual human step owns an alarm. */
export function nextHumanTurn(task: TaskRecord): SubgoalRecord | undefined {
  const available = availableSteps(task)
  if (task.runnerMode === 'parallel' && available.some(step => step.assignee !== 'human' && step.gateMode !== 'manual')) return
  const next = available.find(step => step.status === 'in_progress') ?? available[0]
  return next?.assignee === 'human' || next?.gateMode === 'manual' ? next : undefined
}

export function appointmentChanged(step: SubgoalRecord, previous?: SubgoalRecord): boolean {
  return previous?.reminderTime !== step.reminderTime || previous?.remindCycle !== step.remindCycle ||
    (step.reminderTime === BEFORE_SLOT && step.timeSlot !== previous?.timeSlot)
}

/** An old free-form reminder must not prevent completing the previous baton. */
export function validStepReminder(step: SubgoalRecord): boolean {
  try {
    checkStepReminder(step.reminderTime, step.timeSlot)
    return true
  } catch (error) {
    if (error instanceof DomainError) return false
    throw error
  }
}
