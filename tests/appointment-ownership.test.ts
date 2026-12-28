import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

describe('Appointment owners in personal plans and relays', () => {
  const day = (hour: number, minute = 0) => new Date(2031, 0, 3, hour, minute).getTime()
  const h = { id: 'h', title: 'Check totals', assignee: 'human', reminderTime: '09:00', timeSlot: '09:15-10:00' } as const
  const h2 = { ...h, id: 'h2', title: 'Sign the report', reminderTime: '14:00', timeSlot: '14:30-15:00' }
  const w = { id: 'w', title: 'Collect numbers', assignee: 'agent' } as const
  const w2 = { ...w, id: 'w2', title: 'Check formulas' }
  const relay = { title: 'Monthly report', taskKind: 'relay', workspaceId: 'fixture' } as const
  const personal = { ...relay, taskKind: 'human' } as const
  let fx: ReturnType<typeof createRunnerFixture>
  let board: BoardService
  let now: number
  const tick = (at: number) => board.runSchedulerTick(now = at)
  const get = (id: string) => board.getTask(id)!
  const expectAppointment = (id: string, step: { id: string; timeSlot: string }, at: number) => {
    expect(get(id)).toMatchObject({ timeSlot: step.timeSlot, schedule: {
      reminderStepId: step.id, action: 'remind', mode: 'once', enabled: true, nextRunAt: at,
    } })
  }
  beforeEach(() => {
    fx = createRunnerFixture()
    now = day(7)
    board = new BoardService(fx.db, fx.paths, { now: () => now, agentBridge: fx.bridge })
  })
  afterEach(async () => fx.cleanup())

  it.each(['create', 'approve', 'bulk'] as const)('parks the first human baton on %s and only arms it once', async (action) => {
    const draft = action !== 'create'
    const { id } = board.createTask({ ...relay, subgoals: [h, w] }, draft ? 'mcp' : 'ui')
    if (draft) {
      const edited = board.updateSubgoal(id, h.id, { reminderTime: '09:15' })
      expect(edited.subPhase).toBe('draft')
      expect(edited.schedule).toBeUndefined()
      if (action === 'bulk') board.batchTasks({
        taskIds: [id], action: 'set_sub_phase', subPhase: 'ready', planReceipts: { [id]: edited.planReceipt },
      })
      else board.transitionPhase(id, 'todo', { subPhase: 'ready' })
    }
    const at = draft ? day(9, 15) : day(9)
    expect(get(id).subPhase).toBe('human_turn')
    expectAppointment(id, h, at)
    expect((await tick(at)).firedSchedules).toEqual([id])
    board.updateSubgoal(id, w.id, { detail: 'Include first quarter' })
    expect((await tick(at + 1)).firedSchedules).toEqual([])
    expect(get(id).schedule?.enabled).toBe(false)
    expect(fx.launches).toHaveLength(0)
  })

  it('never replaces a scheduled worker or a card-level slot while editing a future appointment', () => {
    const task = board.createTask({ ...relay, timeSlot: 'Morning', subgoals: [w, h, w2],
      schedule: { enabled: true, mode: 'once', action: 'dispatch', at: day(8) } })
    const after = board.updateSubgoal(task.id, h.id, { reminderTime: '10:00', timeSlot: '10:30-11:30' })
    expect(after.schedule).toEqual(task.schedule)
    expect(after.timeSlot).toBe('Morning')
    expect(after.subPhase).toBe('ready')
    const next = board.updateSubgoal(task.id, w.id, { status: 'done' })
    expect(next.subPhase).toBe('human_turn')
    expectAppointment(task.id, { ...h2, id: h.id, timeSlot: '10:30-11:30' }, day(10))
  })

  it('waits for every parallel input before arming the appointment once', async () => {
    const { id } = board.createTask({ ...relay, runnerMode: 'parallel',
      subgoals: [{ ...h, dependencies: [w.id, w2.id] }, w, w2] })
    expect(get(id).schedule).toBeUndefined()
    board.updateSubgoal(id, w.id, { status: 'done' })
    expect(get(id).schedule).toBeUndefined()
    board.updateSubgoal(id, w2.id, { status: 'done' })
    expect(get(id).subPhase).toBe('human_turn')
    expectAppointment(id, h, day(9))
    expect((await tick(day(9))).firedSchedules).toEqual([id])
    expect(get(id).subPhase).toBe('human_turn')
    expect(fx.launches).toHaveLength(0)
  })

  it('retires a withdrawn step reminder and restores the current time on approval', async () => {
    const { id } = board.createTask({ ...relay, subgoals: [h, w] })
    board.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
    expect(get(id).schedule?.enabled).not.toBe(true)
    expect((await tick(day(9))).firedSchedules).toEqual([])
    board.updateSubgoal(id, h.id, { reminderTime: '10:00' })
    board.transitionPhase(id, 'todo', { subPhase: 'ready' })
    expectAppointment(id, h, day(10))
    expect((await tick(day(10))).firedSchedules).toEqual([id])
  })

  it('retains the first alarm when editing a later step and switches after completion', async () => {
    const { id } = board.createTask({ ...personal, subgoals: [h, h2] })
    board.updateSubgoal(id, h2.id, { reminderTime: '15:00', timeSlot: '15:30-16:00' })
    expectAppointment(id, h, day(9))
    expect((await tick(day(9))).firedSchedules).toEqual([id])
    board.updateSubgoal(id, h.id, { status: 'done' })
    expect(get(id).subPhase).toBe('ready')
    expectAppointment(id, { ...h2, timeSlot: '15:30-16:00' }, day(15))
    expect((await tick(day(14))).firedSchedules).toEqual([])
    expect((await tick(day(15))).firedSchedules).toEqual([id])
  })

  it.each(['complete', 'skip', 'delete', 'reorder', 'clear', 'replace', 'dependency'])(
    'moves ownership to the next available personal step on %s', async (action) => {
      const { id } = board.createTask({ ...personal, subgoals: [{ ...h, required: false }, h2] })
      expectAppointment(id, h, day(9))
      if (action === 'complete') board.updateSubgoal(id, h.id, { status: 'done' })
      if (action === 'skip') board.updateSubgoal(id, h.id, { status: 'skipped' })
      if (action === 'delete') board.deleteSubgoal(id, h.id)
      if (action === 'reorder') board.reorderSubgoals(id, [h2.id, h.id])
      if (action === 'clear') board.updateSubgoal(id, h.id, { reminderTime: null })
      if (action === 'replace') board.planBreakdown({ taskId: id, replace: true, subgoals: [h2] }, 'ui')
      if (action === 'dependency') board.updateSubgoal(id, h.id, { dependencies: [h2.id] })
      expectAppointment(id, h2, day(14))
      expect((await tick(day(9))).firedSchedules).toEqual([])
      expect((await tick(day(14))).firedSchedules).toEqual([id])
      expect(fx.launches).toHaveLength(0)
    })

  it.each(['add', 'plan', 'create'])('selects an actionable appointment on %s', (action) => {
    const steps = [{ ...h, dependencies: [h2.id] }, h2]
    const { id } = board.createTask({ ...personal, subgoals: action === 'create' ? steps : [] })
    if (action === 'add') board.addSubgoal(id, h2)
    if (action === 'plan') board.planBreakdown({ taskId: id, subgoals: steps }, 'ui')
    const target = get(id).subgoals.find(s => s.title === h2.title)!
    expectAppointment(id, { ...h2, id: target.id }, day(14))
  })

  it('keeps paused schedules paused after edits to unrelated steps', async () => {
    const { id } = board.createTask({ ...personal, subgoals: [h, h2] })
    board.setTaskSchedule(id, { enabled: false })
    const after = board.updateSubgoal(id, h2.id, { reminderTime: '15:15' })
    expect(after.schedule).toMatchObject({ enabled: false, reminderStepId: h.id })
    expect(after.subgoals[0].reminderTime).toBeUndefined()
    expect((await tick(day(8))).firedSchedules).toEqual([])
    const resumed = board.setTaskSchedule(id, { enabled: true })
    expect(resumed.subgoals[0].reminderTime).toBe(h.reminderTime)
    expect(resumed.subgoals[1].reminderTime).toBe('15:15')
    expectAppointment(id, h, day(9))
    expect((await tick(day(9))).firedSchedules).toEqual([id])
  })

  it.each(['create', 'edit'])('shows the explicit card schedule on its current personal step on %s', (action) => {
    const schedule = { enabled: true, mode: 'once', action: 'remind', at: day(8) } as const
    const { id } = board.createTask({ ...personal, subgoals: [{ ...h, reminderTime: undefined }],
      schedule: action === 'create' ? schedule : undefined })
    if (action === 'edit') board.setTaskSchedule(id, schedule)
    expectAppointment(id, h, day(8))
    expect(get(id).subgoals[0]).toMatchObject({ reminderTime: '08:00', remindCycle: 'once' })
  })

  it('retains a paused offset when an appointment moves and resumes at its new time', () => {
    const { id } = board.createTask({ ...personal, subgoals: [{ ...h, reminderTime: 'offset:-30m' }, h2] })
    board.setTaskSchedule(id, { enabled: false })
    board.updateSubgoal(id, h.id, { timeSlot: '10:30-11:30' })
    expect(get(id).schedule?.enabled).toBe(false)
    board.setTaskSchedule(id, { enabled: true })
    expectAppointment(id, { ...h, timeSlot: '10:30-11:30' }, day(10))
  })

  it('retains a future date and zone when the same plan is approved again', async () => {
    const at = day(8) + 6 * 24 * 3600_000
    const { id } = board.createTask({ ...relay, subgoals: [h, w], schedule: {
      action: 'remind', mode: 'once', timeZone: 'UTC', enabled: true, at,
    } })
    const initial = get(id).schedule
    board.transitionPhase(id, 'todo', { subPhase: 'draft', force: true })
    board.updateSubgoal(id, w.id, { detail: 'Report by month' })
    expect(get(id).schedule?.enabled).toBe(false)
    board.transitionPhase(id, 'todo', { subPhase: 'ready' })
    expect(get(id).schedule).toEqual(initial)
    expect((await tick(day(8))).firedSchedules).toEqual([])
    expect((await tick(at)).firedSchedules).toEqual([id])
  })

  it('does not arm an old malformed appointment or lose the completed baton', () => {
    const { id } = board.createTask({ ...relay, subgoals: [w, h] })
    fx.db.db.prepare("UPDATE task_subgoals SET reminder_time='offset:-30m', time_slot=NULL WHERE task_id=? AND id=?").run(id, h.id)
    const next = board.updateSubgoal(id, w.id, { status: 'done' })
    expect(next.subgoals[0].status).toBe('done')
    expect(next.subPhase).toBe('human_turn')
    expect(next.schedule?.enabled).not.toBe(true)
    board.updateSubgoal(id, h.id, { timeSlot: h.timeSlot })
    expectAppointment(id, h, day(8, 45))
  })

  it('does not copy card alarms into the next human baton', async () => {
    const { id } = board.createTask({ ...relay, subgoals: [w, h] })
    board.setTaskReminder(id, day(8))
    expect(get(id).subgoals[1].reminderTime).toBe(h.reminderTime)
    board.setTaskReminder(id, null)
    expect(get(id).subgoals[1].reminderTime).toBe(h.reminderTime)
    board.setTaskSchedule(id, { enabled: true, mode: 'once', action: 'remind', at: day(8) })
    expect(get(id).schedule?.reminderStepId).toBeUndefined()
    expect(get(id).subgoals[1].reminderTime).toBe(h.reminderTime)
    expect((await tick(day(8))).firedSchedules).toEqual([id])
    board.updateSubgoal(id, w.id, { status: 'done' })
    expectAppointment(id, h, day(9))
  })
})
