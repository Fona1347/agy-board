import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BOARD_MIGRATIONS, BoardDatabase } from '../src/host/db.ts'

/** A populated board at the v6 handoff, without later compatibility columns. */
function legacyBoard(path: string) {
  const db = new DatabaseSync(path)
  try {
    for (const migration of BOARD_MIGRATIONS.filter((m) => m.version <= 6)) {
      db.exec(migration.sql)
      db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(migration.version, migration.name, migration.version)
    }
    db.exec(`INSERT INTO tasks(id,title,phase,sub_phase,created_by,created_at,updated_at) VALUES
      ('active','In progress','active','running','user',1,10),
      ('approved','Reviewed','todo','ready','ai',2,10),
      ('skipped','Skipped approval','todo','ready','ai',3,10),
      ('revoked','Backlog restored by AI','todo','ready','ai',4,10),
      ('tie','Withdrawn at same timestamp','todo','ready','ai',4,10),
      ('draft','Unreviewed','todo','draft','ai',5,10),
      ('later','Backlog','todo','backlog','user',6,10),
      ('user','Normal task','todo','ready','user',7,10);
      UPDATE tasks SET user_notes='Retain my notes.' WHERE id='approved';
      INSERT INTO task_events (id,task_id,kind,source,payload_json,created_at) VALUES
      ('approved','approved','phase_changed','ui','{"subPhase":"ready"}',7),
      ('skip','skipped','phase_changed','mcp','{"subPhase":"ready"}',8),
      ('prior','revoked','phase_changed','cli','{"subPhase":"ready"}',8),
      ('withdraw','revoked','phase_changed','ui','{"subPhase":"backlog"}',8),
      ('first','tie','phase_changed','ui','{"subPhase":"ready"}',9),
      ('second','tie','phase_changed','ui','{"subPhase":"backlog"}',9),
      ('bad','skipped','phase_changed','ui','invalid',10),
      ('return','revoked','phase_changed','mcp','{"subPhase":"ready"}',9);
      INSERT INTO task_subgoals (id,task_id,title,kind,sort_order,created_at) VALUES
      ('first','approved','Early check','acceptance',0,5),
      ('last','approved','Final check','acceptance',1,5),
      ('last','active','Already running','acceptance',1,5);`)
  } finally { db.close() }
}

describe('Migration of populated boards', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'board-upgrade-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true, maxRetries: 3 }) })

  it('preserves human approval, notes and active sessions but never restores revoked consent', () => {
    const path = join(root, 'old.db')
    legacyBoard(path)
    expect(BoardDatabase.readForStop(path, () => true)).toBeUndefined()
    const board = new BoardDatabase(path)
    try {
      expect(board.getTask('active')).toMatchObject({ runnerMode: 'manual', subgoals: [{ gateMode: 'auto' }] })
      expect(board.getTask('approved')).toMatchObject({
        approvedAt: 7, userNotes: 'Retain my notes.', subgoals: [{ gateMode: 'auto' }, { gateMode: 'review' }],
      })
      for (const id of ['skipped', 'revoked', 'tie', 'draft']) {
        expect(board.getTask(id)?.subPhase).toBe('draft')
        expect(board.getTask(id)?.approvedAt).toBeUndefined()
      }
      expect(board.getTask('later')?.approvedAt).toBeUndefined()
      expect(board.getTask('user')?.approvedAt).toBe(7)
      expect(board.db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally { board.close() }
  })

  it('separates legacy scheduled copies from intentional alarms on upgrade, including same-clock edits', () => {
    const path = join(root, 'reminders.db')
    legacyBoard(path)
    const old = new DatabaseSync(path)
    const at = Date.UTC(2032, 11, 16, 9, 0)
    const schedule = { mode: 'once', at, action: 'remind', enabled: true, nextRunAt: at, timeZone: 'UTC', runCount: 0 }
    try {
      old.exec('ALTER TABLE task_conversations ADD COLUMN review_json TEXT')
      for (const migration of BOARD_MIGRATIONS.filter((m) => m.version > 6 && m.version <= 12)) {
        old.exec(migration.sql)
        old.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(migration.version, migration.name, migration.version)
      }
      const event = old.prepare('INSERT INTO task_events(id,task_id,kind,source,payload_json,created_at) VALUES(?,?,?,\'ui\',?,11)')
      const add = old.prepare(`INSERT INTO tasks(id,title,phase,sub_phase,created_by,created_at,updated_at,reminder_at,schedule_json)
        VALUES (?,?,'todo','ready','user',10,11,?,?)`)
      for (const id of ['derived', 'cleared', 'direct', 'before', 'same', 'different', 'patched', 'invalid', 'mixed', 'step', 'bound', 'manual-step', 'ambiguous']) {
        const native = ['step', 'manual-step', 'ambiguous'].includes(id)
        const rule = native ? { ...schedule, atHour: 9, atMinute: 0 } : schedule
        add.run(id, id, id === 'different' ? at + 1 : at, id === 'cleared' ? null : id === 'invalid' ? '{' : JSON.stringify(rule))
        if (id === 'before') event.run(id + '-alarm', id, 'reminder_updated', JSON.stringify({ reminderAt: at }))
        if (id !== 'direct' && id !== 'invalid' && !native) {
          event.run(id + '-schedule', id, 'schedule_updated', JSON.stringify({ schedule }))
        }
        if (id === 'cleared') event.run(id + '-clear', id, 'schedule_cleared', '{}')
        if (id === 'same' || id === 'manual-step') event.run(id + '-alarm', id, 'reminder_updated', JSON.stringify({ reminderAt: at }))
        if (id === 'patched') event.run(id + '-edit', id, 'task_updated', JSON.stringify({ fields: ['reminderAt'] }))
        if (id === 'derived') event.run(id + '-edit', id, 'task_updated', JSON.stringify({ fields: ['title'] }))
        if (id === 'mixed') event.run(id + '-edit', id, 'task_updated', '{')
        if (native || id === 'bound') {
          for (const name of id === 'ambiguous' ? ['first', 'second'] : ['first']) {
            old.prepare(`INSERT INTO task_subgoals(id,task_id,title,kind,assignee,sort_order,created_at,reminder_time,remind_cycle)
              VALUES (?,?,'Appointment','custom','human',0,10,'09:00','once')`).run(name, id)
          }
        }
      }
    } finally { old.close() }
    for (let i = 0; i < 2; i++) {
      const board = new BoardDatabase(path)
      try {
        const stored = (id: string) => board.db.prepare('SELECT reminder_at FROM tasks WHERE id=?').get(id)?.reminder_at
        for (const id of ['derived', 'cleared', 'step', 'bound']) expect(stored(id), id).toBeNull()
        for (const id of ['direct', 'before', 'same', 'patched', 'invalid', 'mixed', 'manual-step', 'ambiguous']) expect(stored(id), id).toBe(at)
        expect(stored('different')).toBe(at + 1)
        for (const id of ['step', 'bound']) expect(board.getTask(id)).toMatchObject({
          schedule: { ...schedule, reminderStepId: 'first' }, reminderAt: at, reminderFromSchedule: true,
        })
        expect(board.getTask('manual-step')?.reminderFromSchedule).toBeUndefined()
        expect(board.getTask('ambiguous')?.schedule?.reminderStepId).toBeUndefined()
        expect(board.getTask('cleared')?.reminderAt).toBeUndefined()
        expect(board.db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
      } finally { board.close() }
    }
  })

  it('distinguishes unfinished inspectors from completed reviews and manual links during v11 upgrade', () => {
    const path = join(root, 'inspections.db')
    legacyBoard(path)
    const old = new DatabaseSync(path)
    try {
      for (const migration of BOARD_MIGRATIONS.filter((m) => m.version > 6 && m.version <= 11)) {
        old.exec(migration.sql)
        old.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(migration.version, migration.name, migration.version)
      }
      old.exec(`ALTER TABLE task_conversations ADD COLUMN review_json TEXT;
        UPDATE tasks SET sub_phase='idea' WHERE id='draft';
        INSERT INTO task_conversations(task_id,conversation_id,role,linked_at,review_json) VALUES
          ('draft','planning','planner',1,NULL), ('draft','linked','planner',2,NULL),
          ('draft','checking','reviewer',3,'{"planRevision":1}'),
          ('draft','settled','reviewer',4,'{"planRevision":1,"exit":"completed"}');
        INSERT INTO task_planner_assignments(task_id,token,started_at,input_digest,initial_priority,conversation_id)
          VALUES ('draft','attempt',1,'old','normal','planning');`)
    } finally { old.close() }
    const board = new BoardDatabase(path)
    try {
      const task = board.getTask('draft')!
      expect(task.conversations.map((c) => c.inspectionState)).toEqual(['open', undefined, 'open', 'ended'])
      expect(task.plannerConversationId).toBeUndefined()
      expect(board.db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
    } finally { board.close() }
  })

  it('restores a pending v8 question only for the matching live worker', () => {
    const path = join(root, 'questions.db')
    legacyBoard(path)
    const old = new DatabaseSync(path)
    try {
      for (const migration of BOARD_MIGRATIONS.filter((m) => m.version > 6 && m.version <= 8)) {
        old.exec(migration.sql)
        old.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(migration.version, migration.name, migration.version)
      }
      old.exec(`UPDATE tasks SET phase='needs_you', sub_phase='needs_input', blocked_reason='Waiting for user answer (ask_question)'
          WHERE id='active';
        INSERT INTO task_executions(id,task_id,conversation_id,started_at,ended_at) VALUES
          ('old','active','asked',1,2), ('live','active','asked',5,NULL), ('sibling','active','other',5,NULL);
        INSERT INTO task_events(id,task_id,conversation_id,kind,source,created_at) VALUES
          ('q1','active','other','hook_ask_question','hook',6), ('a1','active','other','hook_ask_question_answered','hook',6),
          ('q2','active','asked','hook_ask_question','hook',7);`)
    } finally { old.close() }
    expect(BoardDatabase.readForStop(path, () => true)).toBeUndefined()
    const board = new BoardDatabase(path)
    try {
      expect(board.db.prepare('SELECT name FROM schema_migrations WHERE version=9').get()?.name).toBe('0009_execution_questions')
      expect(board.db.prepare('SELECT name FROM schema_migrations WHERE version=10').get()?.name).toBe('0010_withdrawn_turns')
      expect(board.db.prepare('SELECT name FROM schema_migrations WHERE version=11').get()?.name).toBe('0011_planner_assignments')
      expect(board.db.prepare('SELECT name FROM schema_migrations WHERE version=12').get()?.name).toBe('0012_inspection_turns')
      expect(board.db.prepare('SELECT name FROM schema_migrations WHERE version=13').get()?.name).toBe('0013_reminder_ownership')
      expect(board.db.prepare('SELECT * FROM task_planner_assignments').all()).toEqual([])
      expect(board.db.prepare('SELECT * FROM task_withdrawn_turns').all()).toEqual([])
      const pending = board.getTask('active')!.executions.filter((e) => e.pendingQuestions?.length)
      expect(pending).toHaveLength(1)
      expect(pending[0]).toMatchObject({ id: 'live', pendingQuestions: ['asked'] })
      expect(board.db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
    } finally { board.close() }
  })

  it('opens an empty board or upgrades v6 from two independent entrypoints without racing schema changes', async () => {
    const files = Array.from({ length: 8 }, (_, i) => join(root, 'pair-' + i + '.db'))
    files.filter((_, i) => i % 2).forEach(legacyBoard)
    const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * files.length)
    const workers = [0, 1].map(() => new Worker(new URL('./database-open-worker.mjs', import.meta.url), {
      workerData: { barrier, files }, execArgv: ['--experimental-transform-types'],
    }))
    try {
      await Promise.all(workers.map((worker) => new Promise<void>((ok, fail) => {
        worker.once('error', fail)
        worker.once('exit', (code) => code ? fail(new Error('Open failed: ' + code)) : ok())
      })))
    } finally { await Promise.all(workers.map((worker) => worker.terminate())) }
    for (const [i, file] of files.entries()) {
      const db = new DatabaseSync(file, { readOnly: true })
      try {
        expect(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get()?.n).toBe(BOARD_MIGRATIONS.length)
        expect(db.prepare('SELECT COUNT(*) AS n FROM tasks').get()?.n).toBe(i % 2 ? 8 : 0)
        expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
      } finally { db.close() }
    }
  })

  it('rolls back the entire upgrade when a later migration encounters incompatible data', () => {
    const path = join(root, 'partial.db')
    legacyBoard(path)
    const old = new DatabaseSync(path)
    old.exec('ALTER TABLE tasks ADD COLUMN run_scope TEXT')
    old.close()
    expect(() => new BoardDatabase(path)).toThrow(/duplicate column/)
    const failed = new DatabaseSync(path, { readOnly: true })
    try {
      expect(failed.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()?.v).toBe(6)
      expect(failed.prepare("SELECT sub_phase FROM tasks WHERE id='skipped'").get()?.sub_phase).toBe('ready')
      expect(failed.prepare('PRAGMA table_info(tasks)').all().some((c) => c.name === 'approved_at')).toBe(false)
    } finally { failed.close() }
  })
})
