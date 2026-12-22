import { partsInZone, resolveHostTimeZone, zonedEpoch } from '../core/schedule.ts'
import type { ScheduleRule } from '../core/types.ts'
import type { Locale } from './i18n.ts'

export function acceptedRoundMessage(locale: Locale, schedule?: ScheduleRule): string {
  const accepted = locale === 'zh' ? '已验收本轮' : 'Accepted round'
  if (schedule?.nextRunAt === undefined) return accepted
  const zone = schedule.timeZone || resolveHostTimeZone()
  const clock = zonedDateInput(zone, schedule.nextRunAt).replace('T', ' ')
  const label = zone === resolveHostTimeZone() ? clock : clock + ' · ' + zone
  return accepted + (locale === 'zh' ? ' · 下次 ' : ' · Next ') + label
}

function beforeEveningCutoff(hour: number, minute: number): boolean {
  return hour < 19 || (hour === 19 && minute < 30)
}

export function quickEveningLabel(locale: Locale, now = Date.now(), timeZone = resolveHostTimeZone()): string {
  const { hour, minute } = partsInZone(timeZone || resolveHostTimeZone(), now)
  if (beforeEveningCutoff(hour, minute)) return locale === 'zh' ? '今晚 20:00' : 'Tonight 20:00'
  return locale === 'zh' ? '+2小时' : '+2h'
}

export function computeQuickOnceTimestamp(
  kind: '30m' | '1h' | 'tonight' | 'tomorrow9' | 'nextMon9',
  now = Date.now(),
  timeZone = resolveHostTimeZone(),
): number {
  if (kind === '30m') return now + 30 * 60_000
  if (kind === '1h') return now + 60 * 60_000
  // The visual editor uses an empty string for “follow system”.
  const zone = timeZone || resolveHostTimeZone()
  const p = partsInZone(zone, now)
  if (kind === 'tonight') {
    if (beforeEveningCutoff(p.hour, p.minute)) {
      const tonight = zonedEpoch(zone, p.year, p.month, p.day, 20, 0)
      if (tonight !== undefined && tonight > now) return tonight
    }
    return now + 2 * 60 * 60_000
  }
  if (kind === 'tomorrow9') {
    const tmrw = new Date(Date.UTC(p.year, p.month - 1, p.day + 1))
    return (
      zonedEpoch(zone, tmrw.getUTCFullYear(), tmrw.getUTCMonth() + 1, tmrw.getUTCDate(), 9, 0) ??
      now + 24 * 60 * 60_000
    )
  }
  // nextMon9
  const dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() // 0=Sun, 1=Mon
  const daysToMon = dow === 0 ? 1 : 8 - dow
  const mon = new Date(Date.UTC(p.year, p.month - 1, p.day + daysToMon))
  return (
    zonedEpoch(zone, mon.getUTCFullYear(), mon.getUTCMonth() + 1, mon.getUTCDate(), 9, 0) ??
    now + daysToMon * 24 * 60 * 60_000
  )
}

/**
 * Suggest a wall clock only for a new date. Leave at least half an hour today,
 * round up to a half-hour slot, and never silently roll into tomorrow.
 */
export function suggestedPickerTime(day: string, now: number, zone: string): string {
  if (day !== zonedDateInput(zone, now).slice(0, 10)) return '09:00'
  const earliest = now + 30 * 60_000
  if (day !== zonedDateInput(zone, earliest).slice(0, 10)) return ''
  const { hour, minute } = partsInZone(zone, earliest)
  const minutes = hour * 60 + minute + (earliest % 60_000 ? 1 : 0)
  const slot = Math.max(9 * 60, Math.ceil(minutes / 30) * 30)
  const time = slot < 1440 ? String(Math.floor(slot / 60)).padStart(2, '0') + (slot % 60 ? ':30' : ':00') : '23:59'
  const at = parseZonedDateInput(zone, day + 'T' + time)
  return at !== undefined && at >= earliest ? time : ''
}

/** Keep a picker value in its chosen calendar until the user commits an instant. */
export function zonedDateInput(timeZone: string, at?: number): string {
  if (at === undefined || !Number.isFinite(at)) return ''
  const p = partsInZone(timeZone, at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return p.year + '-' + pad(p.month) + '-' + pad(p.day) + 'T' + pad(p.hour) + ':' + pad(p.minute)
}

export function parseZonedDateInput(timeZone: string, input: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(input)
  if (!m) return
  return zonedEpoch(timeZone, Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]))
}
