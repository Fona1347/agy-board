import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

export { DateTimePopover, type DateTimePopoverProps } from './DateTimePopover.tsx'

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
