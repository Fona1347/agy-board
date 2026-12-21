import { createHash } from 'node:crypto'
import {
  DEFAULT_NOTIFICATIONS, inQuietHours, NOTIFICATION_KINDS, NOTIFICATION_LABELS, patchNotifications,
  type NotificationEntry, type NotificationKind, type NotificationPreferences, type NotificationState,
} from '../core/notifications.ts'
import type { BoardDatabase } from './db.ts'
import type { DesktopMessage } from './desktop-notifier.ts'
import { DomainError } from './domain-error.ts'
import { REMINDER_JOINS } from './reminder-state.ts'

const SETTINGS = 'desktop_notifications_v1'
const HISTORY = 'desktop_notifications_seen_v1'

interface Preferences {
  preferences: NotificationPreferences
  since: number
}

interface Ledger {
  seen: Record<string, string>
  recent: NotificationEntry[]
  unavailable?: boolean
  batch?: string
}

interface Row {
  id: string
  title: string
  phase: string
  sub_phase: string
  due_at: number | null
  ignored_at: number | null
  snoozed_until: number | null
  alarm_id: string | null
  alarm_time: number | null
  slot_id: string | null
  slot_time: number | null
  manual_reminder: string | null
  episode: string | null
  run_id: string | null
  handoff: string | null
  upstream?: string | null
}

function read(db: BoardDatabase, key: string): Record<string, unknown> {
  const row = db.db.prepare('SELECT value FROM board_meta WHERE key=?').get(key)
  try {
    const parsed = row && JSON.parse(String(row.value))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch { /* corrupt preferences must not turn notifications on */ }
  return {}
}

function write(db: BoardDatabase, key: string, value: unknown): void {
  db.db.prepare('INSERT INTO board_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, JSON.stringify(value))
}

function preferencesFromDb(db: BoardDatabase): Preferences {
  const raw = read(db, SETTINGS)
  return {
    preferences: patchNotifications(DEFAULT_NOTIFICATIONS, raw.preferences) ?? { ...DEFAULT_NOTIFICATIONS },
    since: typeof raw.since === 'number' ? raw.since : 0,
  }
}

function readLedger(db: BoardDatabase): Ledger {
  const raw = read(db, HISTORY)
  return {
    seen: raw.seen && typeof raw.seen === 'object' && !Array.isArray(raw.seen) ? raw.seen as Ledger['seen'] : {},
    recent: Array.isArray(raw.recent) ? raw.recent.filter((entry) =>
      entry && typeof entry.taskId === 'string' && NOTIFICATION_KINDS.includes(entry.kind) && Number.isFinite(entry.at),
    ).slice(0, 12) : [],
    unavailable: raw.unavailable === true,
    batch: typeof raw.batch === 'string' ? raw.batch : undefined,
  }
}

export function notificationState(db: BoardDatabase): NotificationState {
  const { preferences } = preferencesFromDb(db)
  const { recent, unavailable } = readLedger(db)
  return { preferences, recent, unavailable }
}

/** Called inside the same write transaction that bumps the board revision. */
export function saveNotifications(db: BoardDatabase, patch: unknown, now: number): NotificationState {
  const old = preferencesFromDb(db)
  const preferences = patchNotifications(old.preferences, patch)
  if (!preferences) throw new DomainError('invalid-notifications', 'Check notification options, lead hours and local times.')
  const since = !old.preferences.enabled && preferences.enabled ? now : old.since
  write(db, SETTINGS, { preferences, since })
  return notificationState(db)
}

// Only read state needed for notification identity. Editing a title, a note or a tag cannot create a new alert.
function candidates(db: BoardDatabase): Row[] {
  return db.db.prepare(`SELECT t.id, t.title, t.phase, t.sub_phase, t.due_at, m.ignored_at, m.snoozed_until,
    alarm.id AS alarm_id, alarm.created_at AS alarm_time, slot.id AS slot_id, slot.created_at AS slot_time,
    CASE WHEN t.sub_phase='reminder_due' THEN
      (SELECT CASE WHEN kind IN ('task_created','phase_changed') THEN id END FROM task_events WHERE task_id=t.id
        AND kind IN ('reminder_due','schedule_reminder_due','task_created','phase_changed','reminder_acknowledged')
        ORDER BY rowid DESC LIMIT 1) END AS manual_reminder,
    (SELECT id FROM task_events WHERE task_id=t.id AND kind IN ('phase_changed','hook_ask_question_answered','review_verdict')
      AND (kind!='phase_changed' OR NOT json_valid(payload_json) OR json_extract(payload_json,'$.subPhase') IS NOT t.sub_phase)
      ORDER BY created_at DESC, rowid DESC LIMIT 1) AS episode,
    (SELECT id FROM task_executions WHERE task_id=t.id ORDER BY started_at DESC, rowid DESC LIMIT 1) AS run_id,
    (SELECT id FROM task_subgoals WHERE task_id=t.id AND status IN ('open','in_progress') AND
      (assignee='human' OR gate_mode='manual') ORDER BY sort_order, rowid LIMIT 1) AS handoff,
    CASE WHEN t.research_brief_json IS NOT NULL AND EXISTS (SELECT 1 FROM task_subgoals s
      WHERE s.task_id=t.id AND s.status='done' AND s.stale_inputs_json IS NOT NULL)
      THEN (SELECT id FROM task_events WHERE task_id=t.id AND kind='research_inputs_changed'
        ORDER BY created_at DESC, rowid DESC LIMIT 1) END AS upstream
    FROM tasks t LEFT JOIN task_user_marks m ON m.task_id=t.id
    ${REMINDER_JOINS}
    WHERE t.archived_at IS NULL AND (t.phase!='closed' OR (t.sub_phase='done' AND upstream IS NOT NULL)) ORDER BY t.updated_at DESC, t.id`).all() as unknown as Row[]
}

type Occurrence = [kind: NotificationKind, token: unknown, source?: 'scheduled']

function occurrences(row: Row, config: Preferences, now: number): Occurrence[] {
  const events: Occurrence[] = []
  const { preferences, since } = config
  const status = row.phase === 'needs_you' ? row.sub_phase : undefined
  const episode = [status, row.run_id, row.episode]
  if (row.upstream) events.push(['upstream', row.upstream])
  if (row.phase === 'closed') return events
  if (status === 'blocked' || status === 'needs_input') events.push(['attention', episode])
  if (status === 'human_turn') events.push(['handoff', [...episode, row.handoff]])
  if (status === 'review') events.push(['review', episode])
  // Reserve both occurrences, even if the task needs just one native notification.
  const deliver = (at: number | null) => at !== null && at <= now &&
    (status === 'reminder_due' || at >= Math.max(since, now - 86_400_000))
  if (row.phase !== 'on_hold') {
    if (deliver(row.alarm_time)) events.push(['reminder', row.alarm_id])
    if (deliver(row.slot_time)) events.push(['reminder', row.slot_id, 'scheduled'])
    if (status === 'reminder_due' && row.manual_reminder) events.push(['reminder', row.manual_reminder])
  }
  if (row.phase === 'todo' && ['backlog', 'draft', 'ready'].includes(row.sub_phase) && row.due_at !== null &&
      row.due_at > now && row.due_at - now <= preferences.leadHours * 3_600_000) {
    events.push(['deadline', row.due_at])
  }
  return events
}

function fingerprint(identity: unknown): string {
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex')
}

export interface NotificationBatch {
  id: string
  messages: DesktopMessage[]
}

/** Reserve once before native delivery. A new owner cannot replay a toast after a crash or timeout. */
export function claimNotifications(db: BoardDatabase, now: number, port?: number): NotificationBatch | undefined {
  if (!preferencesFromDb(db).preferences.enabled) return
  return db.inTransaction(() => {
    const config = preferencesFromDb(db)
    const { preferences } = config
    if (!preferences.enabled || inQuietHours(preferences, now)) return
    const ledger = readLedger(db)
    const rows = candidates(db)
    const current = new Set(rows.map((row) => row.id))
    const fresh: NotificationEntry[] = []
    const messages: DesktopMessage[] = []
    const zh = preferences.locale === 'zh'
    let migrated = false
    for (const row of rows) {
      // Older versions reserved only the newest of two simultaneous events.
      const legacy = ledger.seen['reminder:' + row.id]
      if (legacy && row.slot_id && !ledger.seen['scheduled:' + row.id] && legacy === fingerprint(row.slot_id)) {
        ledger.seen['scheduled:' + row.id] = legacy
        if (row.alarm_id && row.alarm_time === row.slot_time) ledger.seen['reminder:' + row.id] = fingerprint(row.alarm_id)
        migrated = true
      }
      if (row.ignored_at !== null || (row.snoozed_until ?? 0) > now) continue
      let first: NotificationKind | undefined
      for (const [kind, token, source] of occurrences(row, config, now)) {
        if (!preferences[kind]) continue
        const key = (source ?? kind) + ':' + row.id
        const signature = fingerprint(token)
        if (ledger.seen[key] === signature) continue
        ledger.seen[key] = signature
        first ??= kind
      }
      if (!first) continue
      fresh.push({ taskId: row.id, at: now, kind: first })
      messages.push({
        title: 'Agy Board · ' + NOTIFICATION_LABELS[first][zh ? 0 : 1],
        body: preferences.showTitle ? row.title : (zh ? '打开看板查看任务详情' : 'Open your board to view the task'),
        taskId: row.id, port,
      })
    }
    const obsolete = Object.keys(ledger.seen).filter((key) => !current.has(key.slice(key.indexOf(':') + 1)))
    for (const key of obsolete) delete ledger.seen[key]
    if (!fresh.length && !obsolete.length && !migrated) return
    const updated = new Set(fresh.map((entry) => entry.taskId))
    ledger.recent = [...fresh, ...ledger.recent.filter((entry) => current.has(entry.taskId) && !updated.has(entry.taskId))].slice(0, 12)
    if (fresh.length) ledger.batch = fingerprint([now, fresh])
    write(db, HISTORY, ledger)
    db.bumpRevision()
    if (!fresh.length) return
    // On wake or first opt-in, group a backlog into one notification instead of flooding the desktop.
    if (messages.length > 3) {
      messages[0].title = 'Agy Board · ' + (zh ? messages.length + ' 条任务提醒' : messages.length + ' task alerts')
      messages[0].body = zh ? '打开看板，在通知中查看最近任务' : 'See recent tasks in board notifications'
      messages.length = 1
    }
    return { id: ledger.batch!, messages }
  })
}

export function recordDelivery(db: BoardDatabase, batch: NotificationBatch, unavailable: boolean): void {
  db.inTransaction(() => {
    const ledger = readLedger(db)
    if (ledger.batch !== batch.id || ledger.unavailable === unavailable) return
    ledger.unavailable = unavailable
    write(db, HISTORY, ledger)
    db.bumpRevision()
  })
}
