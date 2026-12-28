// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DateTimePopover } from '../src/client/components/PopoverMenu.tsx'
import { suggestedPickerTime } from '../src/client/schedule-time.ts'

describe('A new deadline starts on today, in the displayed calendar', () => {
  it.each([
    ['04:00:00', '09:00'], ['08:30:00', '09:00'], ['08:30:01', '09:30'],
    ['14:03:11', '15:00'], ['14:30:00', '15:00'], ['23:00:00', '23:30'],
    ['23:01:00', '23:59'], ['23:29:00', '23:59'], ['23:29:01', ''], ['23:59:00', ''],
  ])('suggests a future slot or asks for a time at %s', (clock, expected) => {
    const now = Date.parse('2032-02-29T' + clock + 'Z')
    expect(suggestedPickerTime('2032-02-29', now, 'UTC')).toBe(expected)
    expect(suggestedPickerTime('2032-03-01', now, 'UTC')).toBe('09:00')
  })

  it('rounds wall time in zones with non-hour offsets', () => {
    expect(suggestedPickerTime('2031-01-01', Date.parse('2031-01-01T07:45:00Z'), 'Asia/Kathmandu')).toBe('14:00')
  })
})

describe('Date and time picker', () => {
  const change = vi.fn()
  function setup(value = '', zone = 'UTC', futureOnly = false) {
    render(<DateTimePopover value={value} onChange={change} timeZone={zone} futureOnly={futureOnly} locale="zh" ariaLabel="截止时间" />)
    return screen.getByRole('button', { name: '截止时间' })
  }
  const panel = () => screen.getByRole('dialog', { name: '截止时间' })
  const btn = (name: string) => within(panel()).getByRole('button', { name })
  const clock = () => within(panel()).getByLabelText('具体时刻')
  const selectDay = (date: string) => fireEvent.click(panel().querySelector('[data-date="' + date + '"]')!)
  const selected = () => panel().querySelector('[aria-pressed=true]')!
  const today = () => panel().querySelector('[aria-current="date"]')!
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2026-12-23T14:07:00Z'))
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    change.mockReset()
  })

  it('shows today and its weekday, and Done can save the proposed value without another click', () => {
    const trigger = setup()
    fireEvent.click(trigger)
    expect(today()).toBe(selected())
    expect(today()).toHaveFocus()
    expect(today()).toHaveAccessibleName('2026年12月23日 周三')
    expect(btn('今天 12月23日 周三')).toBeInTheDocument()
    expect(clock()).toHaveValue('15:00')
    expect(change).not.toHaveBeenCalled()
    fireEvent.click(btn('确定'))
    expect(change).toHaveBeenCalledExactlyOnceWith('2026-12-23T15:00')
    expect(trigger).toHaveFocus()
  })

  it('distinguishes today from the chosen date and only changes suggested times', () => {
    fireEvent.click(setup())
    selectDay('2026-12-24')
    expect(today()).toHaveAttribute('aria-pressed', 'false')
    expect(selected()).toHaveAccessibleName('2026年12月24日 周四')
    expect(clock()).toHaveValue('09:00')
    fireEvent.click(btn('今天 12月23日 周三'))
    expect(clock()).toHaveValue('15:00')
    fireEvent.change(clock(), { target: { value: '17:12' } })
    selectDay('2026-12-25')
    expect(clock()).toHaveValue('17:12')
    expect(change).not.toHaveBeenCalled()
    fireEvent.click(btn('确定'))
    expect(change).toHaveBeenCalledExactlyOnceWith('2026-12-25T17:12')
  })

  it('browses across years without changing a saved date, including a 31st', () => {
    fireEvent.click(setup('2027-01-31T13:25'))
    expect(btn('今天 2026年12月23日 周三')).toBeInTheDocument()
    expect(clock()).toHaveValue('13:25')
    fireEvent.click(btn('下个月'))
    expect(panel()).toHaveTextContent('2027年2月')
    expect(selected()).toBeNull()
    fireEvent.change(clock(), { target: { value: '13:30' } })
    expect(change).not.toHaveBeenCalled()
    fireEvent.click(btn('确定'))
    expect(change).toHaveBeenCalledExactlyOnceWith('2027-01-31T13:30')
  })

  it('retains the saved time on another day and skips an unchanged update', () => {
    const trigger = setup('2026-12-27T10:12')
    fireEvent.click(trigger)
    fireEvent.click(btn('确定'))
    expect(change).not.toHaveBeenCalled()
    fireEvent.click(trigger)
    fireEvent.click(btn('今天 12月23日 周三'))
    expect(clock()).toHaveValue('10:12')
    expect(panel()).toHaveTextContent('这个截止时间已过')
    fireEvent.click(btn('确定'))
    expect(change).toHaveBeenCalledExactlyOnceWith('2026-12-23T10:12')
  })

  it('discards drafts on cancel, outside click or Escape, including a shortcut', () => {
    const trigger = setup()
    for (const action of ['cancel', 'outside', 'escape']) {
      fireEvent.click(trigger)
      expect(selected()).toBe(today())
      expect(clock()).toHaveValue('15:00')
      fireEvent.click(btn('明早 09:00'))
      expect(selected()).toHaveTextContent('24')
      expect(clock()).toHaveValue('09:00')
      if (action === 'cancel') fireEvent.click(btn('取消'))
      if (action === 'outside') fireEvent.click(document.querySelector('.dt-backdrop')!)
      if (action === 'escape') fireEvent.keyDown(clock(), { key: 'Escape' })
      expect(change).not.toHaveBeenCalled()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(trigger).toHaveFocus()
    }
  })

  it('uses the chosen zone and recomputes the date on each opening, including midnight', () => {
    const trigger = setup('', 'Asia/Shanghai')
    vi.setSystemTime(Date.parse('2026-12-31T15:45:00Z'))
    fireEvent.click(trigger)
    expect(selected()).toHaveAttribute('data-date', '2026-12-31')
    expect(clock()).toHaveValue('')
    expect(btn('确定')).toBeDisabled()
    expect(panel()).toHaveTextContent('今天已不足半小时')
    fireEvent.click(btn('明早 09:00'))
    expect(selected()).toHaveAttribute('data-date', '2027-01-01')
    expect(btn('确定')).toBeEnabled()
    fireEvent.click(btn('取消'))
    vi.setSystemTime(Date.parse('2026-12-31T16:05:00Z'))
    fireEvent.click(trigger)
    expect(selected()).toBe(today())
    expect(today()).toHaveAttribute('data-date', '2027-01-01')
    expect(clock()).toHaveValue('09:00')
  })

  it('keeps a late evening shortcut honest across midnight', () => {
    vi.setSystemTime(Date.parse('2026-12-31T22:34:00Z'))
    fireEvent.click(setup())
    fireEvent.click(btn('+2小时'))
    expect(selected()).toHaveAttribute('data-date', '2027-01-01')
    expect(clock()).toHaveValue('00:34')
    fireEvent.click(btn('确定'))
    expect(change).toHaveBeenCalledExactlyOnceWith('2027-01-01T00:34')
  })

  it('navigates by day and week through February with the keyboard', () => {
    fireEvent.click(setup('2032-02-29T12:30'))
    fireEvent.keyDown(selected(), { key: 'ArrowRight' })
    expect(selected()).toHaveAttribute('data-date', '2032-03-01')
    expect(selected()).toHaveFocus()
    fireEvent.keyDown(selected(), { key: 'ArrowUp' })
    expect(selected()).toHaveAttribute('data-date', '2032-02-23')
    expect(selected()).toHaveFocus()
    expect(change).not.toHaveBeenCalled()
  })

  it('rejects stale and empty times for a future trigger, including on Enter', () => {
    fireEvent.click(setup('', 'UTC', true))
    fireEvent.change(clock(), { target: { value: '14:00' } })
    expect(btn('确定')).toBeDisabled()
    expect(panel()).toHaveTextContent('请选择将来的触发时间')
    fireEvent.keyDown(clock(), { key: 'Enter' })
    fireEvent.change(clock(), { target: { value: '' } })
    expect(btn('确定')).toBeDisabled()
    fireEvent.change(clock(), { target: { value: '14:30' } })
    vi.setSystemTime(Date.parse('2026-12-23T14:31:00Z'))
    fireEvent.click(btn('确定'))
    expect(btn('确定')).toBeDisabled()
    expect(change).not.toHaveBeenCalled()
  })

  it('prevents clearing as well as editing a disabled field', () => {
    render(<DateTimePopover locale="en" ariaLabel="Deadline" value="2026-12-24T13:25" onChange={change} disabled />)
    expect(screen.getByRole('button', { name: 'Deadline' })).toBeDisabled()
    const clear = screen.getByRole('button', { name: 'Clear' })
    expect(clear).toBeDisabled()
    fireEvent.click(clear)
    expect(change).not.toHaveBeenCalled()
  })
})
