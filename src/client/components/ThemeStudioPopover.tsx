import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, RotateCcw, X } from 'lucide-react'
import {
  DARK_PRESETS,
  LIGHT_PRESETS,
  type ContrastMode,
  type CustomThemeSeeds,
  type ResolvedPaletteSource,
  type ThemePolarity,
  type ThemePresetId,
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
    width: 520,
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
      const desiredWidth = Math.min(540, Math.max(280, vw - 24))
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

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open || typeof document === 'undefined') return null

  const activeCustom = customSeeds[activePolarity]
  const hasCustom = Boolean(activeCustom && (activeCustom.bg || activeCustom.fg || activeCustom.accent))
  const isZh = locale === 'zh'

  const renderPresetButton = (
    id: ThemeSelection,
    label: string,
    title: string,
    dots: [string, string, string],
    badge?: string,
  ) => {
    const isSelected = selection === id
    return (
      <button
        key={id}
        type="button"
        data-theme-option={id}
        className={`theme-studio-item${isSelected ? ' is-selected' : ''}`}
        title={`${title} (${dots[0]} / ${dots[1]} / ${dots[2]})`}
        onClick={() => {
          onSelectTheme(id)
          onClose()
        }}
      >
        <span className="theme-studio-item-left">
          <span className="swatch-pair" aria-hidden="true">
            <span className="swatch-dot is-spaced" style={{ background: dots[0] }} />
            <span className="swatch-dot is-spaced" style={{ background: dots[1] }} />
            <span className="swatch-dot is-spaced" style={{ background: dots[2] }} />
          </span>
          <span className="theme-studio-item-name">{label}</span>
        </span>
        <span className="theme-studio-item-right">
          {badge && <span className="pill">{badge}</span>}
          {isSelected && <Check size={13} style={{ color: 'var(--primary-ink, var(--agy-primary))' }} />}
        </span>
      </button>
    )
  }

  const hostBadge =
    hostPalette.polarity === 'light'
      ? isZh
        ? '实时 Light'
        : 'Live Light'
      : isZh
        ? '实时 Dark'
        : 'Live Dark'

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
            {isZh ? 'Antigravity 主题配色工作台' : 'Antigravity Theme Studio'}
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
                Default
              </button>
              <button
                type="button"
                className={`seg-btn seg-btn-compact${contrast === 'strong' ? ' active' : ''}`}
                aria-pressed={contrast === 'strong'}
                data-testid="contrast-strong-btn"
                onClick={() => onChangeContrast('strong')}
              >
                {isZh ? 'Strong 对比' : 'Strong'}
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

        <div className="theme-studio-host-row">
          {renderPresetButton(
            'agy',
            isZh ? '跟随 Antigravity 宿主' : 'Follow Antigravity Host',
            isZh ? '跟随宿主实时配色' : 'Follow host live palette',
            [hostPalette.bg, hostPalette.fg, hostPalette.primary],
            hostBadge,
          )}
        </div>

        <div className="theme-studio-columns">
          <div className="theme-studio-col">
            <div className="theme-studio-col-label">
              {isZh ? `Light Theme · 内置浅色 (${LIGHT_PRESETS.length})` : `Light Theme (${LIGHT_PRESETS.length})`}
            </div>
            {LIGHT_PRESETS.map((p) =>
              renderPresetButton(p.id, p.shortLabel, p.label, [p.bg, p.fg, p.primary]),
            )}
          </div>
          <div className="theme-studio-col">
            <div className="theme-studio-col-label">
              {isZh ? `Dark Theme · 内置深色 (${DARK_PRESETS.length})` : `Dark Theme (${DARK_PRESETS.length})`}
            </div>
            {DARK_PRESETS.map((p) =>
              renderPresetButton(p.id, p.shortLabel, p.label, [p.bg, p.fg, p.primary]),
            )}
          </div>
        </div>

        <div className="theme-studio-seeds">
          <div className="theme-studio-seeds-head">
            <span>
              {isZh
                ? '当前生效三色种子（可点选或输入 HEX 微调 Background / Foreground / Accent）'
                : 'Active 3-Seed Palette (Background / Foreground / Accent)'}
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

          <div className="theme-studio-seed-grid">
            <label className="theme-seed-card">
              <span className="theme-seed-label">Background</span>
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
              <span className="theme-seed-label">Foreground</span>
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
              <span className="theme-seed-label">Accent</span>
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
  const all = [...LIGHT_PRESETS, ...DARK_PRESETS]
  const found = all.find((p) => p.id === (selection as ThemePresetId))
  return found?.shortLabel ?? hostPalette.label
}
