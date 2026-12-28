import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Moon, RotateCcw, Sun, X } from 'lucide-react'
import {
  PRESET_BY_ID,
  THEME_PAIRS,
  type ContrastMode,
  type CustomThemeSeeds,
  type ResolvedPaletteSource,
  type ThemePolarity,
  type ThemePreset,
  type ThemeSelection,
} from '../themes.ts'
import type { Locale } from '../i18n.ts'

export interface ThemeStudioPopoverProps {
  open: boolean
  anchorEl: HTMLElement | null
  locale: Locale
  selection: ThemeSelection
  contrast: ContrastMode
  hostPalette: ResolvedPaletteSource
  seedBg: string
  seedFg: string
  seedAccent: string
  customSeeds: Partial<Record<ThemePolarity, CustomThemeSeeds | null>>
  activePolarity: ThemePolarity
  onSelectTheme: (next: ThemeSelection) => void
  onChangeContrast: (next: ContrastMode) => void
  onUpdateCustomSeed: (field: 'bg' | 'fg' | 'accent', hex: string) => void
  onResetCustomSeeds: () => void
  onClose: () => void
}

function normalizeHexDraft(raw: string): string | null {
  const s = raw.trim()
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toUpperCase()
  if (/^[0-9a-f]{6}$/i.test(s)) return `#${s.toUpperCase()}`
  return null
}

export function ThemeStudioPopover({
  open,
  anchorEl,
  locale,
  selection,
  contrast,
  hostPalette,
  seedBg,
  seedFg,
  seedAccent,
  customSeeds,
  activePolarity,
  onSelectTheme,
  onChangeContrast,
  onUpdateCustomSeed,
  onResetCustomSeeds,
  onClose,
}: ThemeStudioPopoverProps) {
  const popRef = useRef<HTMLDivElement>(null)
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 52,
    left: 12,
    width: 462,
  })

  const [bgDraft, setBgDraft] = useState(seedBg)
  const [fgDraft, setFgDraft] = useState(seedFg)
  const [accentDraft, setAccentDraft] = useState(seedAccent)

  useEffect(() => {
    setBgDraft(seedBg)
  }, [seedBg])

  useEffect(() => {
    setFgDraft(seedFg)
  }, [seedFg])

  useEffect(() => {
    setAccentDraft(seedAccent)
  }, [seedAccent])

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return
    const updatePosition = () => {
      const vw = window.innerWidth
      const vh = window.innerHeight
      const desiredWidth = Math.min(462, vw - 24)
      const rect = anchorEl?.getBoundingClientRect()
      const popH = popRef.current?.offsetHeight || 460
      let left = rect ? rect.right - desiredWidth : vw - desiredWidth - 12
      left = Math.max(12, Math.min(left, vw - desiredWidth - 12))
      let top = rect ? rect.bottom + 8 : 52
      if (top + popH > vh - 12 && rect && rect.top - popH - 8 >= 12) {
        top = rect.top - popH - 8
      } else {
        top = Math.max(12, Math.min(top, Math.max(12, vh - Math.min(popH, vh - 24) - 12)))
      }
      setCoords({ top, left, width: desiredWidth })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    return () => window.removeEventListener('resize', updatePosition)
  }, [open, anchorEl])

  useLayoutEffect(() => {
    if (!open) return
    const chosen = popRef.current?.querySelector<HTMLButtonElement>('[data-theme-option][aria-pressed=true]')
    chosen?.focus({ preventScroll: true })
    chosen?.scrollIntoView?.({ block: 'nearest' })
  }, [open, selection])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
        anchorEl?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose, anchorEl])

  if (!open || typeof document === 'undefined') return null

  const activeCustom = customSeeds[activePolarity]
  const hasCustom = Boolean(activeCustom && (activeCustom.bg || activeCustom.fg || activeCustom.accent))
  const isZh = locale === 'zh'

  const navigatePair = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.nativeEvent.isComposing) return
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-theme-option]'))
    const current = buttons.indexOf(e.target as HTMLButtonElement)
    if (current < 0) return
    const column = current % 2
    const targets: Record<string, number> = {
      ArrowUp: current - 2, ArrowDown: current + 2, ArrowLeft: current - column, ArrowRight: current - column + 1,
      Home: column, End: buttons.length - 2 + column,
    }
    if (!(e.key in targets)) return
    e.preventDefault()
    e.stopPropagation()
    buttons[targets[e.key]]?.focus()
  }

  const choose = (id: ThemeSelection) => {
    onSelectTheme(id)
    onClose()
    anchorEl?.focus({ preventScroll: true })
  }

  const renderTone = (preset: ThemePreset, name: string) => {
    const { id, polarity, bg, fg, primary } = preset
    const active = selection === id
    const tone = polarity === 'light' ? (isZh ? '浅色' : 'Light') : (isZh ? '深色' : 'Dark')
    return (
      <button
        key={id}
        type="button"
        data-theme-option={id}
        className="theme-tone"
        aria-label={name + ' · ' + tone}
        aria-pressed={active}
        title={preset.label + ' · ' + [bg, fg, primary].join(' / ')}
        onClick={() => choose(id)}
      >
        <span className="theme-sample" aria-hidden="true" style={{ backgroundColor: bg, color: fg }}>
          <i style={{ backgroundColor: primary }} />
          <span>Aa</span>
          {active && <Check size={14} strokeWidth={2.5} />}
        </span>
      </button>
    )
  }

  const content = (
    <>
      <div className="popover-backdrop" onClick={onClose} />
      <div
        ref={popRef}
        className="theme-studio-popover"
        role="dialog"
        aria-label={isZh ? 'Antigravity 主题配色工作台' : 'Antigravity Theme Studio'}
        data-testid="theme-studio-popover"
        style={{
          top: coords.top,
          left: coords.left,
          width: coords.width,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="theme-studio-head">
          <span className="theme-studio-title">
            {isZh ? '主题配色' : 'Themes'}
          </span>
          <div className="theme-studio-head-actions">
            <div className="seg-track" role="group" aria-label={isZh ? '对比度模式' : 'Contrast mode'}>
              <button
                type="button"
                className={`seg-btn seg-btn-compact${contrast === 'default' ? ' active' : ''}`}
                aria-pressed={contrast === 'default'}
                data-testid="contrast-default-btn"
                onClick={() => onChangeContrast('default')}
              >
                {isZh ? '标准' : 'Default'}
              </button>
              <button
                type="button"
                className={`seg-btn seg-btn-compact${contrast === 'strong' ? ' active' : ''}`}
                aria-pressed={contrast === 'strong'}
                data-testid="contrast-strong-btn"
                onClick={() => onChangeContrast('strong')}
              >
                {isZh ? '高对比' : 'Strong'}
              </button>
            </div>
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              onClick={onClose}
              aria-label={isZh ? '关闭主题面板' : 'Close Theme Studio'}
            >
              <X size={13} />
            </button>
          </div>
        </div>

        <button
          className="theme-follow"
          type="button"
          data-theme-option="agy"
          aria-pressed={selection === 'agy'}
          onClick={() => choose('agy')}
        >
          <span className="swatch-pair" aria-hidden="true">
            <span className="swatch-dot is-spaced" style={{ background: hostPalette.bg }} />
            <span className="swatch-dot is-spaced" style={{ background: hostPalette.fg }} />
            <span className="swatch-dot is-spaced" style={{ background: hostPalette.primary }} />
          </span>
          <span>{isZh ? '跟随 Antigravity' : 'Follow Antigravity'}</span>
          <span className="theme-follow-tone">
            {hostPalette.polarity === 'light' ? (isZh ? '当前浅色' : 'Light') : (isZh ? '当前深色' : 'Dark')}
          </span>
          {selection === 'agy' && <Check size={14} />}
        </button>
        <div className="theme-pair-list" onKeyDown={navigatePair}>
          <div className="theme-pair-row theme-pair-head">
            <span>{isZh ? '主题' : 'Theme'} · {THEME_PAIRS.length}</span>
            <span><Sun size={13} />{isZh ? '浅色' : 'Light'}</span>
            <span><Moon size={13} />{isZh ? '深色' : 'Dark'}</span>
          </div>
          {THEME_PAIRS.map(({ name, light, dark }) => (
            <div key={light.id} className="theme-pair-row" role="group" aria-label={name}>
              <span className="theme-pair-name">{name}</span>
              {renderTone(light, name)}
              {renderTone(dark, name)}
            </div>
          ))}
        </div>

        <div className="theme-studio-seeds">
          <div className="theme-studio-seeds-head">
            <span>
              {isZh
                ? (activePolarity === 'light' ? '微调浅色主题' : '微调深色主题')
                : (activePolarity === 'light' ? 'Customize light themes' : 'Customize dark themes')}
            </span>
            {hasCustom && (
              <button
                type="button"
                className="theme-studio-reset-btn"
                data-testid="theme-reset-seeds-btn"
                onClick={onResetCustomSeeds}
              >
                <RotateCcw size={11} />
                <span>{isZh ? '恢复预设默认' : 'Reset preset'}</span>
              </button>
            )}
          </div>

          <div className="theme-studio-seed-grid" lang={locale}>
            <label className="theme-seed-card">
              <span className="theme-seed-label">{isZh ? '背景' : 'Background'}</span>
              <span className="theme-seed-controls">
                <input
                  type="color"
                  aria-label="Background color"
                  value={seedBg}
                  className="theme-seed-color-input"
                  onChange={(e) => onUpdateCustomSeed('bg', e.target.value)}
                />
                <input
                  type="text"
                  aria-label="Background HEX"
                  value={bgDraft}
                  className="theme-seed-hex-input"
                  onChange={(e) => {
                    setBgDraft(e.target.value)
                    const parsed = normalizeHexDraft(e.target.value)
                    if (parsed) onUpdateCustomSeed('bg', parsed)
                  }}
                  onBlur={() => {
                    const parsed = normalizeHexDraft(bgDraft)
                    if (parsed) onUpdateCustomSeed('bg', parsed)
                    else setBgDraft(seedBg)
                  }}
                />
              </span>
            </label>

            <label className="theme-seed-card">
              <span className="theme-seed-label">{isZh ? '文字' : 'Foreground'}</span>
              <span className="theme-seed-controls">
                <input
                  type="color"
                  aria-label="Foreground color"
                  value={seedFg}
                  className="theme-seed-color-input"
                  onChange={(e) => onUpdateCustomSeed('fg', e.target.value)}
                />
                <input
                  type="text"
                  aria-label="Foreground HEX"
                  value={fgDraft}
                  className="theme-seed-hex-input"
                  onChange={(e) => {
                    setFgDraft(e.target.value)
                    const parsed = normalizeHexDraft(e.target.value)
                    if (parsed) onUpdateCustomSeed('fg', parsed)
                  }}
                  onBlur={() => {
                    const parsed = normalizeHexDraft(fgDraft)
                    if (parsed) onUpdateCustomSeed('fg', parsed)
                    else setFgDraft(seedFg)
                  }}
                />
              </span>
            </label>

            <label className="theme-seed-card">
              <span className="theme-seed-label">{isZh ? '强调色' : 'Accent'}</span>
              <span className="theme-seed-controls">
                <input
                  type="color"
                  aria-label="Accent color"
                  value={seedAccent}
                  className="theme-seed-color-input"
                  onChange={(e) => onUpdateCustomSeed('accent', e.target.value)}
                />
                <input
                  type="text"
                  aria-label="Accent HEX"
                  value={accentDraft}
                  className="theme-seed-hex-input"
                  onChange={(e) => {
                    setAccentDraft(e.target.value)
                    const parsed = normalizeHexDraft(e.target.value)
                    if (parsed) onUpdateCustomSeed('accent', parsed)
                  }}
                  onBlur={() => {
                    const parsed = normalizeHexDraft(accentDraft)
                    if (parsed) onUpdateCustomSeed('accent', parsed)
                    else setAccentDraft(seedAccent)
                  }}
                />
              </span>
            </label>
          </div>
        </div>
      </div>
    </>
  )

  return createPortal(content, document.body)
}

export function getPresetBadgeLabel(selection: ThemeSelection, hostPalette: ResolvedPaletteSource, locale: Locale): string {
  if (selection === 'agy') {
    return locale === 'zh' ? '跟随 AGY' : 'Follow AGY'
  }
  return PRESET_BY_ID.get(selection)?.shortLabel ?? hostPalette.label
}
