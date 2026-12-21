import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Calendar, Check, ChevronDown, Clock, X } from 'lucide-react'
import { resolveHostTimeZone, zonedEpoch, partsInZone } from '../../core/schedule.ts'
import { dateTimeLocalToEpoch, epochToDateTimeLocal } from '../utils.ts'
import { computeQuickOnceTimestamp, parseZonedDateInput, quickEveningLabel, zonedDateInput } from '../schedule-time.ts'
import type { Locale } from '../i18n.ts'

export interface PopoverMenuOption<T extends string = string> {
  value: T
  label: string
  hint?: string
  disabled?: boolean
}

export interface PopoverMenuProps<T extends string = string> {
  value: T
  options: readonly PopoverMenuOption<T>[]
  onChange: (value: T) => void
  ariaLabel?: string
  placeholder?: string
  disabled?: boolean
  className?: string
  triggerClassName?: string
  menuWidth?: number
  testId?: string
  dataRole?: string
  compact?: boolean
}

export function PopoverMenu<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder,
  disabled = false,
  className,
  triggerClassName,
  menuWidth,
  testId,
  dataRole,
  compact = false,
}: PopoverMenuProps<T>) {
  const [open, setOpen] = useState(false)
  const [highlightIdx, setHighlightIdx] = useState(0)
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 220,
  })
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const listboxId = useId()

  const selectedOption = options.find((o) => o.value === value)
  const displayLabel = selectedOption?.label ?? placeholder ?? String(value || '')

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const vw = window.innerWidth
      const vh = window.innerHeight
      const desiredW = Math.min(Math.max(menuWidth ?? Math.max(rect.width, 190), 170), vw - 24)
      const menuH = Math.min(menuRef.current?.offsetHeight || Math.min(options.length * 34 + 16, 300), vh - 24)
      let left = rect.left
      left = Math.max(12, Math.min(left, vw - desiredW - 12))
      let top = rect.bottom + 6
      if (top + menuH > vh - 12 && rect.top - menuH - 6 >= 12) {
        top = rect.top - menuH - 6
      } else {
        top = Math.max(12, Math.min(top, Math.max(12, vh - menuH - 12)))
      }
      setCoords({ top, left, width: desiredW })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open, options.length, menuWidth])

  useEffect(() => {
    if (!open) return
    const idx = options.findIndex((o) => o.value === value && !o.disabled)
    setHighlightIdx(idx >= 0 ? idx : Math.max(0, options.findIndex((o) => !o.disabled)))
  }, [open, options, value])

  useEffect(() => {
    if (!open) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
        return
      }
      const trigger = triggerRef.current
      if (!trigger || !trigger.ownerDocument.hasFocus() || trigger.ownerDocument.activeElement !== e.target ||
          (e.target !== trigger && !menuRef.current?.contains(e.target as Node))) return
      if (e.key === 'Tab') {
        setOpen(false)
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setHighlightIdx((cur) => {
          for (let i = 1; i <= options.length; i += 1) {
            const next = (cur + i) % options.length
            if (!options[next]?.disabled) return next
          }
          return cur
        })
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setHighlightIdx((cur) => {
          for (let i = 1; i <= options.length; i += 1) {
            const next = (cur - i + options.length) % options.length
            if (!options[next]?.disabled) return next
          }
          return cur
        })
        return
      }
      if (e.key === 'Home') {
        e.preventDefault()
        const first = options.findIndex((o) => !o.disabled)
        if (first >= 0) setHighlightIdx(first)
        return
      }
      if (e.key === 'End') {
        e.preventDefault()
        for (let i = options.length - 1; i >= 0; i -= 1) {
          if (!options[i]?.disabled) {
            setHighlightIdx(i)
            break
          }
        }
        return
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        if (e.repeat) return
        const opt = options[highlightIdx]
        if (opt && !opt.disabled) {
          onChange(opt.value)
          setOpen(false)
          triggerRef.current?.focus()
        }
      }
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [open, highlightIdx, options, onChange])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        className={`popover-menu-trigger${compact ? ' is-compact' : ''}${open ? ' is-open' : ''}${triggerClassName ? ` ${triggerClassName}` : ''}${className ? ` ${className}` : ''}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        data-testid={testId}
        data-role={dataRole}
        data-value={value}
        onClick={(e) => {
          e.stopPropagation()
          if (!disabled) setOpen((v) => !v)
        }}
      >
        <span className="popover-menu-value">{displayLabel}</span>
        <ChevronDown size={12} className="popover-menu-chevron" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <>
            <div
              className="popover-backdrop"
              style={{ zIndex: 130 }}
              onClick={(e) => {
                e.stopPropagation()
                setOpen(false)
              }}
            />
            <div
              ref={menuRef}
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel}
              className="popover-menu-list"
              style={{
                top: coords.top,
                left: coords.left,
                minWidth: coords.width,
                maxWidth: `calc(100vw - ${coords.left + 12}px)`,
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {options.map((opt, idx) => {
                const isSelected = opt.value === value
                const isHighlighted = idx === highlightIdx
                return (
                  <button
                    key={opt.value || '__empty__'}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    data-value={opt.value}
                    className={`popover-menu-option${isSelected ? ' is-selected' : ''}${isHighlighted ? ' is-highlighted' : ''}`}
                    onMouseEnter={() => setHighlightIdx(idx)}
                    onClick={() => {
                      if (opt.disabled) return
                      onChange(opt.value)
                      setOpen(false)
                    }}
                  >
                    <span className="popover-menu-option-main">
                      <span className="popover-menu-option-label">{opt.label}</span>
                      {opt.hint && <span className="popover-menu-option-hint">{opt.hint}</span>}
                    </span>
                    {isSelected && <Check size={12} className="popover-menu-check" />}
                  </button>
                )
              })}
            </div>
          </>,
          document.body,
        )}
    </>
  )
}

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
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate()
}

export function DateTimePopover({
  value,
  onChange,
  locale,
  ariaLabel,
  placeholder,
  disabled = false,
  testId,
  allowClear = true,
  timeZone,
}: DateTimePopoverProps) {
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 278,
  })
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const parsedInitial = useMemo(() => {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value.trim())
    if (m) {
      return {
        year: Number(m[1]),
        month: Number(m[2]),
        day: Number(m[3]),
        time: `${m[4]}:${m[5]}`,
      }
    }
    const p = partsInZone(timeZone || resolveHostTimeZone(), Date.now())
    return { year: p.year, month: p.month, day: p.day, time: '09:00' }
  }, [value, timeZone])

  const [viewYear, setViewYear] = useState(parsedInitial.year)
  const [viewMonth, setViewMonth] = useState(parsedInitial.month)
  const [timeDraft, setTimeDraft] = useState(parsedInitial.time)

  useEffect(() => {
    if (open) {
      setViewYear(parsedInitial.year)
      setViewMonth(parsedInitial.month)
      setTimeDraft(parsedInitial.time)
    }
  }, [open, parsedInitial])

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const vw = window.innerWidth
      const vh = window.innerHeight
      const desiredW = Math.min(284, vw - 24)
      const panelH = panelRef.current?.offsetHeight || 320
      let left = rect.left
      left = Math.max(12, Math.min(left, vw - desiredW - 12))
      let top = rect.bottom + 6
      if (top + panelH > vh - 12 && rect.top - panelH - 6 >= 12) {
        top = rect.top - panelH - 6
      } else {
        top = Math.max(12, Math.min(top, Math.max(12, vh - panelH - 12)))
      }
      setCoords({ top, left, width: desiredW })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    return () => window.removeEventListener('resize', updatePosition)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  const displayValue = useMemo(() => {
    if (!value.trim()) return placeholder ?? (locale === 'zh' ? '选择日期时间…' : 'Pick date & time…')
    const ep = timeZone ? parseZonedDateInput(timeZone, value) : dateTimeLocalToEpoch(value)
    if (!ep) return value
    return new Date(ep).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone,
    })
  }, [value, placeholder, locale, timeZone])

  const commitYmdTime = (y: number, m: number, d: number, hhmm: string) => {
    const cleanTime = /^\d{2}:\d{2}$/.test(hhmm) ? hhmm : '09:00'
    onChange(`${y}-${pad2(m)}-${pad2(d)}T${cleanTime}`)
  }

  const applyQuickPreset = (kind: 'tonight' | 'tomorrow9' | 'nextMon9') => {
    if (timeZone) {
      onChange(zonedDateInput(timeZone, computeQuickOnceTimestamp(kind, Date.now(), timeZone)))
      setOpen(false)
      return
    }
    const tz = resolveHostTimeZone()
    const now = Date.now()
    const p = partsInZone(tz, now)
    let ts: number | undefined
    if (kind === 'tonight') {
      ts = zonedEpoch(tz, p.year, p.month, p.day, 20, 0)
      if (!ts || ts <= now) ts = now + 2 * 60 * 60_000
    } else if (kind === 'tomorrow9') {
      const d = new Date(Date.UTC(p.year, p.month - 1, p.day + 1))
      ts = zonedEpoch(tz, d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 9, 0)
    } else {
      const wd = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()
      const delta = (8 - wd) % 7 || 7
      const d = new Date(Date.UTC(p.year, p.month - 1, p.day + delta))
      ts = zonedEpoch(tz, d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 9, 0)
    }
    if (ts) {
      onChange(epochToDateTimeLocal(ts))
      setOpen(false)
    }
  }

  const firstWeekday = (new Date(Date.UTC(viewYear, viewMonth - 1, 1)).getUTCDay() + 6) % 7 // Mon=0..Sun=6
  const totalDays = daysInMonth(viewYear, viewMonth)
  const cells: Array<number | null> = []
  for (let i = 0; i < firstWeekday; i += 1) cells.push(null)
  for (let d = 1; d <= totalDays; d += 1) cells.push(d)

  const selectedYmd = value.slice(0, 10)
  const weekdays = locale === 'zh' ? ['一', '二', '三', '四', '五', '六', '日'] : ['M', 'T', 'W', 'T', 'F', 'S', 'S']

  return (
    <div className="dt-popover-wrap">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        className={`popover-menu-trigger is-compact${open ? ' is-open' : ''}`}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid={testId}
        onClick={(e) => {
          e.stopPropagation()
          if (!disabled) setOpen((v) => !v)
        }}
      >
        <Calendar size={11} style={{ flexShrink: 0, color: 'var(--fg-muted, var(--agy-muted-fg))' }} />
        <span className="popover-menu-value">{displayValue}</span>
      </button>

      {allowClear && value && (
        <button
          type="button"
          className="dt-clear-inline-btn"
          onClick={() => onChange('')}
          title={locale === 'zh' ? '清除' : 'Clear'}
          aria-label={locale === 'zh' ? '清除' : 'Clear'}
        >
          <X size={11} />
        </button>
      )}

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <>
            <div
              className="popover-backdrop"
              style={{ zIndex: 130 }}
              onClick={(e) => {
                e.stopPropagation()
                setOpen(false)
              }}
            />
            <div
              ref={panelRef}
              role="dialog"
              aria-label={ariaLabel}
              className="popover-menu-list dt-popover-panel"
              style={{
                top: coords.top,
                left: coords.left,
                width: coords.width,
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="dt-quick-row">
                <button type="button" className="choice-chip" onClick={() => applyQuickPreset('tonight')}>
                  {timeZone ? quickEveningLabel(locale, Date.now(), timeZone) : locale === 'zh' ? '今晚 20:00' : 'Tonight 20:00'}
                </button>
                <button type="button" className="choice-chip" onClick={() => applyQuickPreset('tomorrow9')}>
                  {locale === 'zh' ? '明早 09:00' : 'Tmrw 09:00'}
                </button>
                <button type="button" className="choice-chip" onClick={() => applyQuickPreset('nextMon9')}>
                  {locale === 'zh' ? '下周一 09:00' : 'Next Mon'}
                </button>
              </div>

              <div className="dt-month-nav">
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={() => {
                    if (viewMonth === 1) {
                      setViewYear((y) => y - 1)
                      setViewMonth(12)
                    } else {
                      setViewMonth((m) => m - 1)
                    }
                  }}
                >
                  ‹
                </button>
                <span className="dt-month-label tabular-nums">
                  {viewYear}-{pad2(viewMonth)}
                </span>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={() => {
                    if (viewMonth === 12) {
                      setViewYear((y) => y + 1)
                      setViewMonth(1)
                    } else {
                      setViewMonth((m) => m + 1)
                    }
                  }}
                >
                  ›
                </button>
              </div>

              <div className="dt-cal-grid">
                {weekdays.map((wd, i) => (
                  <span key={i} className="dt-cal-wd">
                    {wd}
                  </span>
                ))}
                {cells.map((day, idx) =>
                  day === null ? (
                    <span key={`empty-${idx}`} />
                  ) : (
                    <button
                      key={day}
                      type="button"
                      className={`dt-cal-day${selectedYmd === `${viewYear}-${pad2(viewMonth)}-${pad2(day)}` ? ' is-selected' : ''}`}
                      onClick={() => commitYmdTime(viewYear, viewMonth, day, timeDraft)}
                    >
                      {day}
                    </button>
                  ),
                )}
              </div>

              <div className="dt-time-row">
                <span className="dt-time-label">
                  <Clock size={11} />
                  <span>{locale === 'zh' ? '时刻' : 'Time'}</span>
                </span>
                <input
                  type="time"
                  className="dt-time-input"
                  aria-label={locale === 'zh' ? '具体时刻' : 'Time'}
                  value={timeDraft}
                  onChange={(e) => {
                    const nextT = e.target.value
                    setTimeDraft(nextT)
                    if (value.trim()) {
                      commitYmdTime(viewYear, viewMonth, parsedInitial.day, nextT)
                    }
                  }}
                />
                {allowClear && value && (
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={() => {
                      onChange('')
                      setOpen(false)
                    }}
                  >
                    {locale === 'zh' ? '清空' : 'Clear'}
                  </button>
                )}
                <button type="button" className="btn btn-xs btn-primary" onClick={() => setOpen(false)}>
                  {locale === 'zh' ? '确定' : 'Done'}
                </button>
              </div>
            </div>
          </>,
          document.body,
        )}
    </div>
  )
}
