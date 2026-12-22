import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Calendar, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { resolveHostTimeZone } from '../../core/schedule.ts'
import { computeQuickOnceTimestamp, parseZonedDateInput, quickEveningLabel, suggestedPickerTime, zonedDateInput } from '../schedule-time.ts'
import type { Locale } from '../i18n.ts'

export interface DateTimePopoverProps {
  value: string // YYYY-MM-DDTHH:mm or ''
  onChange: (next: string) => void
  locale: Locale
  ariaLabel?: string
  placeholder?: string
  disabled?: boolean
  testId?: string
  allowClear?: boolean
  timeZone?: string
  futureOnly?: boolean
  onOpenChange?: (open: boolean) => void
}

const weekdaysZh = ['一', '二', '三', '四', '五', '六', '日']
const weekdaysEn = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

function formatDay(day: string, locale: Locale, withYear = false): string {
  const date = new Date(day + 'T00:00Z')
  if (locale === 'zh') {
    const year = withYear ? date.getUTCFullYear() + '年' : ''
    const weekday = weekdaysZh[(date.getUTCDay() + 6) % 7]
    return year + (date.getUTCMonth() + 1) + '月' + date.getUTCDate() + '日 周' + weekday
  }
  return date.toLocaleDateString('en-US', {
    timeZone: 'UTC', month: 'short', day: 'numeric', weekday: 'short',
    ...(withYear ? { year: 'numeric' } : {}),
  })
}

export function DateTimePopover({
  value, onChange, locale, ariaLabel, placeholder, disabled = false, testId, allowClear = true,
  timeZone, futureOnly = false, onOpenChange,
}: DateTimePopoverProps) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogId = useId()
  const zone = timeZone || resolveHostTimeZone()
  const zh = locale === 'zh'
  const at = parseZonedDateInput(zone, value)
  const displayValue = at === undefined
    ? value || placeholder || (zh ? '选择日期时间…' : 'Pick date & time…')
    : new Date(at).toLocaleString(zh ? 'zh-CN' : 'en-US', {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone,
        ...(value.slice(0, 4) !== zonedDateInput(zone, Date.now()).slice(0, 4) ? { year: 'numeric' } : {}),
      })
  const close = useCallback(() => {
    setOpen(false)
    onOpenChange?.(false)
    triggerRef.current?.focus({ preventScroll: true })
  }, [onOpenChange])
  useEffect(() => { if (open && disabled) close() }, [open, disabled, close])

  return (
    <div className="dt-popover-wrap">
      <button
        ref={triggerRef} type="button" disabled={disabled}
        className={'popover-menu-trigger is-compact' + (open ? ' is-open' : '')}
        aria-label={ariaLabel} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? dialogId : undefined}
        data-testid={testId}
        onClick={e => {
          e.stopPropagation()
          if (open) close()
          else { setOpen(true); onOpenChange?.(true) }
        }}
      >
        <Calendar size={12} aria-hidden="true" />
        <span className="popover-menu-value">{displayValue}</span>
      </button>
      {allowClear && value && (
        <button type="button" className="dt-clear-inline-btn" disabled={disabled}
          onClick={() => onChange('')} title={zh ? '清除' : 'Clear'} aria-label={zh ? '清除' : 'Clear'}>
          <X size={11} />
        </button>
      )}
      {open && !disabled && createPortal(
        <DatePanel key={zone + value} id={dialogId} triggerRef={triggerRef} locale={locale}
          ariaLabel={ariaLabel} zone={zone} value={value} futureOnly={futureOnly} onChange={onChange} close={close} />,
        document.body,
      )}
    </div>
  )
}

interface PanelProps extends Pick<DateTimePopoverProps, 'locale' | 'ariaLabel' | 'value' | 'futureOnly' | 'onChange'> {
  triggerRef: RefObject<HTMLButtonElement | null>
  id: string
  zone: string
  close: () => void
}

// Local draft only. Browsing months, editing the clock and using shortcuts never write through.
function DatePanel({ id, triggerRef, locale, ariaLabel, zone, value, futureOnly, onChange, close }: PanelProps) {
  const zh = locale === 'zh'
  const [now, setNow] = useState(Date.now)
  const today = zonedDateInput(zone, now).slice(0, 10)
  const [day, setDay] = useState(value.slice(0, 10) || today)
  const [month, setMonth] = useState(day.slice(0, 7))
  const [clock, setClock] = useState(() => value.slice(11, 16) || suggestedPickerTime(day, now, zone))
  const [autoTime, setAutoTime] = useState(!value)
  const panelRef = useRef<HTMLDivElement>(null)
  const focusDay = useRef(true)

  useLayoutEffect(() => {
    const panel = panelRef.current!
    const position = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const right = window.innerWidth - 12
      const bottom = window.innerHeight - 12
      const height = panel.offsetHeight
      const above = rect.top - height - 6
      const below = rect.bottom + 6
      const top = below + height > bottom && above >= 12 ? above : Math.min(below, bottom - height)
      panel.style.top = Math.max(12, top) + 'px'
      panel.style.left = Math.max(12, Math.min(rect.left, right - panel.offsetWidth)) + 'px'
    }
    position()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position)
    observer?.observe(panel)
    window.addEventListener('resize', position)
    return () => { observer?.disconnect(); window.removeEventListener('resize', position) }
  }, [triggerRef])

  useLayoutEffect(() => {
    if (!focusDay.current) return
    focusDay.current = false
    panelRef.current?.querySelector<HTMLButtonElement>('.dt-cal-day[aria-pressed="true"]')?.focus({ preventScroll: true })
  }, [day, month])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    window.addEventListener('keydown', onKey, true)
    return () => { window.clearInterval(timer); window.removeEventListener('keydown', onKey, true) }
  }, [close])

  function chooseDay(next: string) {
    setDay(next)
    setMonth(next.slice(0, 7))
    if (autoTime) setClock(suggestedPickerTime(next, Date.now(), zone))
  }

  function choosePreset(kind: 'tonight' | 'tomorrow9' | 'nextMon9') {
    const raw = zonedDateInput(zone, computeQuickOnceTimestamp(kind, now, zone))
    setDay(raw.slice(0, 10))
    setMonth(raw.slice(0, 7))
    setClock(raw.slice(11))
    setAutoTime(false)
  }

  const [year, monthNo] = month.split('-').map(Number)
  const first = new Date(Date.UTC(year, monthNo - 1, 1))
  const firstWeekday = (first.getUTCDay() + 6) % 7
  const days = new Date(Date.UTC(year, monthNo, 0)).getUTCDate()
  const monthLabel = first.toLocaleDateString(zh ? 'zh-CN' : 'en-US', { timeZone: 'UTC', year: 'numeric', month: 'long' })
  const browse = (by: number) => setMonth(new Date(Date.UTC(year, monthNo - 1 + by, 1)).toISOString().slice(0, 7))
  const weekdays = zh ? weekdaysZh : weekdaysEn
  const tabDay = day.startsWith(month) ? day : today.startsWith(month) ? today : month + '-01'
  const raw = day + 'T' + clock
  const at = parseZonedDateInput(zone, raw)
  const past = at !== undefined && at <= now
  const invalid = at === undefined || (futureOnly && past)
  const hint = !clock
    ? autoTime && day === today
      ? (zh ? '今天已不足半小时，请选时间或改为明早。' : 'Less than 30 minutes left today. Pick a time or tomorrow.')
      : (zh ? '请选择具体时间。' : 'Choose a time.')
    : at === undefined
      ? (zh ? '所选时间在 ' + zone + ' 不存在，请换个时间。' : 'This time does not exist in ' + zone + '. Pick another time.')
      : past
        ? futureOnly ? (zh ? '请选择将来的触发时间。' : 'Pick a future date & time.')
          : (zh ? '这个截止时间已过。' : 'This deadline has passed.')
        : ''

  function confirm() {
    if (at === undefined) return
    // A panel may have stayed open across a minute boundary.
    if (futureOnly && at <= Date.now()) { setNow(Date.now()); return }
    if (raw !== value) onChange(raw)
    close()
  }

  return (
    <>
      <div className="popover-backdrop dt-backdrop" onClick={e => { e.stopPropagation(); close() }} />
      <div ref={panelRef} id={id} className="popover-menu-list dt-popover-panel" role="dialog" aria-modal="true"
        aria-label={ariaLabel || (zh ? '日期和时间' : 'Date and time')}
        onClick={e => e.stopPropagation()}
        onKeyDown={e => {
          if (e.key !== 'Tab') return
          const buttons = e.currentTarget.querySelectorAll<HTMLElement>('button:enabled:not([tabindex="-1"]), input:enabled')
          const first = buttons[0], last = buttons[buttons.length - 1]
          if (e.shiftKey && e.target === first) { e.preventDefault(); last.focus() }
          if (!e.shiftKey && e.target === last) { e.preventDefault(); first.focus() }
        }}>
        <div className="dt-month-nav">
          <button type="button" className="btn btn-xs btn-ghost" aria-label={zh ? '上个月' : 'Previous month'} onClick={() => browse(-1)}>
            <ChevronLeft size={14} />
          </button>
          <strong className="dt-month-label" aria-live="polite">{monthLabel}</strong>
          <button type="button" className="btn btn-xs btn-ghost" aria-label={zh ? '下个月' : 'Next month'} onClick={() => browse(1)}>
            <ChevronRight size={14} />
          </button>
          <button type="button" className="dt-today" title={zh ? '选中今天' : 'Select today'} onClick={() => chooseDay(today)}>
            {zh ? '今天 ' : 'Today · '}{formatDay(today, locale, month.slice(0, 4) !== today.slice(0, 4))}
          </button>
        </div>

        <div className="dt-cal-grid" onKeyDown={e => {
          const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key]
          const date = (e.target as HTMLElement).dataset.date
          if (!step || !date || e.altKey || e.ctrlKey || e.metaKey) return
          e.preventDefault()
          focusDay.current = true
          chooseDay(new Date(Date.parse(date + 'T00:00Z') + step * 86_400_000).toISOString().slice(0, 10))
        }}>
          {weekdays.map(wd => <span key={wd} className="dt-cal-wd" aria-hidden="true">{wd}</span>)}
          {Array.from({ length: days }, (_, i) => {
            const date = month + '-' + String(i + 1).padStart(2, '0')
            return <button key={date} type="button" className="dt-cal-day" data-date={date}
              style={i === 0 ? { gridColumnStart: firstWeekday + 1 } : undefined}
              aria-label={formatDay(date, locale, true)} aria-pressed={date === day}
              aria-current={date === today ? 'date' : undefined} tabIndex={date === tabDay ? 0 : -1}
              onClick={() => chooseDay(date)}>{i + 1}</button>
          })}
        </div>

        <div className="dt-quick-row">
          <button type="button" onClick={() => choosePreset('tonight')}>{quickEveningLabel(locale, now, zone)}</button>
          <button type="button" onClick={() => choosePreset('tomorrow9')}>{zh ? '明早 09:00' : 'Tmrw 09:00'}</button>
          <button type="button" onClick={() => choosePreset('nextMon9')}>{zh ? '下周一 09:00' : 'Next Mon'}</button>
        </div>

        <div className="dt-time-row">
          <span className="dt-chosen" aria-live="polite">
            <span>{zh ? '已选' : 'Selected'}</span>
            <strong>{formatDay(day, locale, day.slice(0, 4) !== today.slice(0, 4))}</strong>
          </span>
          <label className="dt-time-label">
            <span>{zh ? '时间' : 'Time'}</span>
            <input type="time" className="dt-time-input" aria-label={zh ? '具体时刻' : 'Time'}
              aria-invalid={invalid} aria-describedby={hint ? id + '-hint' : undefined} value={clock}
              onChange={e => { setClock(e.target.value); setAutoTime(false) }}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); confirm() } }} />
          </label>
        </div>
        {hint && <div id={id + '-hint'} className="dt-hint" role="status">{hint}</div>}
        <div className="dt-actions">
          <span>{zone !== resolveHostTimeZone() ? zone : ''}</span>
          <button type="button" className="btn btn-ghost" onClick={close}>{zh ? '取消' : 'Cancel'}</button>
          <button type="button" className="btn btn-primary" disabled={invalid} onClick={confirm}>{zh ? '确定' : 'Done'}</button>
        </div>
      </div>
    </>
  )
}
