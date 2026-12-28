// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { computeQuickOnceTimestamp, ScheduleComposer } from '../src/client/components/ScheduleComposer.tsx'
import { resolveHostTimeZone, ruleToVisualSchedule, zonedEpoch } from '../src/core/schedule.ts'
import type { ScheduleRule } from '../src/core/types.ts'

describe('Schedule editing keeps the selected calendar and appointment clock', () => {
  const now = Date.parse('2031-01-01T04:30:00Z')
  const zone = resolveHostTimeZone() === 'America/New_York' ? 'Asia/Tokyo' : 'America/New_York'
  const once: ScheduleRule = { mode: 'once', enabled: true, action: 'remind', timeZone: zone, runCount: 0,
    at: zonedEpoch(zone, 2031, 1, 3, 9, 0) }
  const save = vi.fn()
  const open = (rule = once) => render(<ScheduleComposer locale="en" initialRule={rule} onSave={save} />)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    save.mockReset()
  })

  it('shows the selected zone in the summary, preview and appointment input', () => {
    const { container } = open()
    expect(container.querySelector('.sched-summary-text')).toHaveTextContent(zone)
    expect(screen.getByTestId('schedule-previews')).toHaveTextContent('09:00')
    click('One-shot datetime')
    expect(screen.getByLabelText('Time')).toHaveValue('09:00')
  })

  it('interprets the typed wall clock in the selected zone', () => {
    open()
    click('One-shot datetime')
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '11:45' } })
    click('Done')
    click('Save')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ at: zonedEpoch(zone, 2031, 1, 3, 11, 45), timeZone: zone }))
  })

  it.each(['Tmrw 09:00', 'Next Mon 09:00'])('agrees with the nested date picker for %s', name => {
    open()
    click(name)
    click('Save')
    const expected = save.mock.calls[0][0]
    click('One-shot datetime')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: name.startsWith('Next') ? 'Next Mon' : name }))
    click('Done')
    click('Save')
    expect(save.mock.calls[1][0].at).toBe(expected.at)
  })

  it('does not normalize a nonexistent local time to a different hour and accepts a correction', () => {
    open({ ...once, at: Date.parse('2031-03-09T06:30:00Z'), timeZone: 'America/New_York' })
    click('One-shot datetime')
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '02:30' } })
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByText(/does not exist/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '03:15' } })
    click('Done')
    click('Save')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ at: Date.parse('2031-03-09T07:15:00Z') }))
  })

  it('can return to the system zone and still use calendar presets', () => {
    const host = resolveHostTimeZone()
    const spec = { ...ruleToVisualSchedule(once), timeZone: '' }
    render(<ScheduleComposer locale="en" initialSpec={spec} onSave={save} />)
    expect(computeQuickOnceTimestamp('tomorrow9', now, '')).toBe(computeQuickOnceTimestamp('tomorrow9', now, host))
    click('Tmrw 09:00')
    click('Save')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ timeZone: null, at: computeQuickOnceTimestamp('tomorrow9', now, host) }))
  })

  it('previews the actual elapsed half-hour through a clock change', () => {
    vi.setSystemTime(Date.parse('2031-03-09T05:30:00Z'))
    open({ mode: 'cron', enabled: true, action: 'remind', cron: '45 2 * * *', appointmentCron: '15 3 * * *',
      timeZone: 'America/New_York', reminderStepId: 'a', runCount: 0 })
    expect(screen.getByTestId('schedule-previews').querySelector('.sched-preview-chip')).toHaveTextContent('Today 01:45')
  })

  it('converts the displayed calendar without moving an existing one-time event', () => {
    open()
    click('More options')
    fireEvent.click(screen.getByLabelText('Time zone'))
    fireEvent.click(screen.getByRole('option', { name: 'UTC' }))
    click('One-shot datetime')
    expect(screen.getByLabelText('Time')).toHaveValue(new Date(once.at!).toISOString().slice(11, 16))
    click('Done')
    click('Save')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ at: once.at, timeZone: 'UTC' }))
  })

  it('keeps the saved instant if the repeated hour was originally the later one', () => {
    const repeated = Date.parse('2031-11-02T06:30:00Z')
    open({ ...once, timeZone: 'America/New_York', at: repeated })
    click('One-shot datetime')
    expect(screen.getByLabelText('Time')).toHaveValue('01:30')
    click('Done')
    click('Save')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ at: repeated }))
  })

  it('applies the schedule evening cutoff inside the calendar', () => {
    vi.setSystemTime(Date.parse('2031-01-01T19:31:00Z'))
    open({ ...once, timeZone: 'UTC' })
    click('One-shot datetime')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '+2h' }))
    click('Done')
    click('Save')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ at: Date.parse('2031-01-01T21:31:00Z') }))
  })

  it('previews only the remaining runs and releases the appointment clock after a change', () => {
    vi.setSystemTime(Date.parse('2031-03-09T05:30:00Z'))
    open({ mode: 'cron', enabled: true, action: 'remind', cron: '45 2 * * *', appointmentCron: '15 3 * * *',
      timeZone: 'America/New_York', reminderStepId: 'a', runCount: 3, maxRuns: 4 })
    const previews = screen.getByTestId('schedule-previews')
    expect(previews.querySelectorAll('.sched-preview-chip')).toHaveLength(1)
    fireEvent.change(screen.getByLabelText('Trigger time'), { target: { value: '04:10' } })
    expect(previews).toHaveTextContent('Today 04:10')
    click('Save')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ cron: '10 4 * * *' }))
  })

  it('keeps an edited appointment when an unrelated live snapshot refreshes identical data', () => {
    const current = { ...once, timeZone: 'America/New_York' }
    const view = () => <ScheduleComposer locale="en" initialRule={{ ...current }} onSave={save} />
    const { rerender } = render(view())
    click('More options')
    fireEvent.click(screen.getByLabelText('Time zone'))
    fireEvent.click(screen.getByRole('option', { name: 'UTC' }))
    rerender(view())
    click('Save')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ timeZone: 'UTC', at: once.at }))
  })

  it('does not clear a clock error when an identical live snapshot arrives', () => {
    const current = { ...once, at: Date.parse('2031-03-09T06:30:00Z'), timeZone: 'America/New_York' }
    const view = () => <ScheduleComposer locale="en" initialRule={{ ...current }} onSave={save} />
    const { rerender } = render(view())
    click('One-shot datetime')
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '02:30' } })
    rerender(view())
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByLabelText('Time')).toHaveValue('02:30')
  })

  it.each(['0-4', '0'])('preserves the relative cron for %s on an unchanged save', days => {
    const cron = '40 23 * * ' + days
    open({ mode: 'cron', enabled: true, action: 'remind', cron, appointmentCron: '10 0 * * ' + (days === '0' ? '1' : '1-5'),
      timeZone: 'UTC', reminderStepId: 'a', runCount: 0 })
    click('Save')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ cron }))
  })
})
