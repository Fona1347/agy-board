// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ThemeStudioPopover } from '../src/client/components/ThemeStudioPopover.tsx'
import { resolveHostPalette, THEME_PAIRS } from '../src/client/themes.ts'

afterEach(cleanup)

it('keeps each family together and navigates without changing the selected theme', () => {
  const select = vi.fn()
  const close = vi.fn()
  const seed = vi.fn()
  const reset = vi.fn()
  const anchor = document.createElement('button')
  document.body.appendChild(anchor)
  try {
    render(<ThemeStudioPopover open locale="zh" anchorEl={anchor} selection="tokyo-night" contrast="default"
      hostPalette={resolveHostPalette({ explicitHostPolarity: 'light' })} activePolarity="dark"
      seedBg="#1A1B26" seedFg="#C0CAF5" seedAccent="#7AA2F7" customSeeds={{ dark: { accent: '#7AA2F7' } }}
      onSelectTheme={select} onClose={close} onChangeContrast={vi.fn()} onUpdateCustomSeed={seed}
      onResetCustomSeeds={reset} />)
    for (const { name, light, dark } of THEME_PAIRS) {
      const row = screen.getByRole('group', { name })
      const options = within(row).getAllByRole('button')
      expect(options.map(b => b.dataset.themeOption)).toEqual([light.id, dark.id])
    }
    const night = screen.getByRole('button', { name: 'Tokyo Night · 深色' })
    const day = screen.getByRole('button', { name: 'Tokyo Night · 浅色' })
    expect(night).toHaveFocus()
    expect(night).toHaveAttribute('aria-pressed', 'true')
    fireEvent.keyDown(night, { key: 'ArrowLeft' })
    expect(day).toHaveFocus()
    fireEvent.keyDown(day, { key: 'End' })
    expect(document.activeElement).toHaveAttribute('data-theme-option', THEME_PAIRS.at(-1)!.light.id)
    expect(select).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Accent HEX'), { target: { value: 'c5b4ab' } })
    expect(seed).toHaveBeenCalledWith('accent', '#C5B4AB')
    fireEvent.click(screen.getByTestId('theme-reset-seeds-btn'))
    expect(reset).toHaveBeenCalledTimes(1)
    fireEvent.click(day)
    expect(select).toHaveBeenCalledWith('tokyo-day')
    expect(close).toHaveBeenCalledTimes(1)
    expect(anchor).toHaveFocus()
  } finally {
    anchor.remove()
  }
})
