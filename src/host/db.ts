/**
 * SQLite persistence layer built on Node 22+ native `node:sqlite`.
 * Implements idempotent migrations, WAL concurrency, monotonic revision tracking,
 * and normalized domain hydration.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseRunScope } from '../core/subgoals.ts'
import { scheduleReceipt } from './schedule-claim.ts'
import { approvalDigest, planReceipt, textReceipts } from './displayed-plan.ts'
import { reviewDigest } from './review-launch.ts'
import { isIdea, plannerDigest } from './planner-assignment.ts'
import {
  computeSubgoalRollup,
  isValidTimeZone,
  partsInZone,
  normalizeTags,
  reconcilePhaseStatus,
  type CanonicalStatus,
  type ConversationLink,
  type ConversationRole,
  type ExecutionContractSnapshot,
  type ExecutionOutcome,
  type ExecutionRecord,
  type GateMode,
  type GateReceipt,
  type RunnerMode,
  type HandoffTrigger,
  type HumanSubKind,
  type RemindCycle,
  type ScheduleRule,
  type StepAssignee,
  type SubgoalKind,
  type SubgoalRecord,
  type SubgoalStatus,
  type TaskCommentRecord,
  type TaskEventRecord,
  type TaskFreeze,
  type TaskHandover,
  type TaskKind,
  type TaskPermission,
  type TaskPhase,
  type TaskPriority,
  type TaskRecord,
  type TaskRefKind,
  type TaskRefRecord,
  type TaskSubPhase,
  type TaskTag,
  type TaskUserMarks,
  type WorkspaceRecord,
  type WriteGateMode,
} from '../core/index.ts'

export interface Migration {
  version: number
  name: string
  sql: string
}

export const BOARD_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: '0001_init_board',
    sql: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS board_meta (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        folder_paths_json TEXT NOT NULL DEFAULT '[]',
        antigravity_project_id TEXT,
        source TEXT NOT NULL DEFAULT 'custom',
        pinned INTEGER NOT NULL DEFAULT 0,
        last_used_at INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS workspaces_root_idx ON workspaces(root_path);

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        prompt TEXT NOT NULL DEFAULT '',
        phase TEXT NOT NULL DEFAULT 'todo',
        sub_phase TEXT NOT NULL DEFAULT 'ready',
        status TEXT NOT NULL DEFAULT 'pending',
        priority TEXT NOT NULL DEFAULT 'normal',
        workspace_id TEXT,
        workspace_path TEXT,
        workspace_label TEXT,
        blocked_reason TEXT,
        next_action TEXT,
        due_at INTEGER,
        reminder_at INTEGER,
        reminded_at INTEGER,
        sort_order INTEGER NOT NULL DEFAULT 0,
        write_gate TEXT NOT NULL DEFAULT 'unlocked',
        mode TEXT,
        model TEXT,
        reasoning_effort TEXT,
        permission TEXT,
        permission_confirmed_at INTEGER,
        reuse_session INTEGER NOT NULL DEFAULT 1,
        freeze_json TEXT,
        handover_json TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        schedule_json TEXT,
        plan_revision INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER,
        archived_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS tasks_phase_idx ON tasks(phase, sort_order, updated_at);
      CREATE INDEX IF NOT EXISTS tasks_workspace_idx ON tasks(workspace_id, workspace_path);
      CREATE INDEX IF NOT EXISTS tasks_reminder_idx ON tasks(reminder_at);
      CREATE INDEX IF NOT EXISTS tasks_archived_idx ON tasks(archived_at);

      CREATE TABLE IF NOT EXISTS task_subgoals (
        id TEXT PRIMARY KEY NOT NULL,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'custom',
        required INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'open',
        sort_order INTEGER NOT NULL DEFAULT 0,
        dependencies_json TEXT NOT NULL DEFAULT '[]',
        added_by TEXT NOT NULL DEFAULT 'user',
        created_at INTEGER NOT NULL,
        closed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS task_subgoals_task_idx ON task_subgoals(task_id, sort_order);

      CREATE TABLE IF NOT EXISTS task_refs (
        id TEXT PRIMARY KEY NOT NULL,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        subgoal_id TEXT,
        kind TEXT NOT NULL,
        target TEXT NOT NULL,
        label TEXT,
        round INTEGER,
        added_by TEXT NOT NULL DEFAULT 'user',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS task_refs_task_idx ON task_refs(task_id, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS task_refs_dedup_uidx ON task_refs(task_id, kind, target);

      CREATE TABLE IF NOT EXISTS task_conversations (
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        subgoal_id TEXT NOT NULL DEFAULT '',
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'primary',
        workspace_id TEXT,
        linked_at INTEGER NOT NULL,
        PRIMARY KEY (task_id, subgoal_id, conversation_id)
      );
      CREATE INDEX IF NOT EXISTS task_conversations_conv_idx ON task_conversations(conversation_id);
      CREATE INDEX IF NOT EXISTS task_conversations_subgoal_idx ON task_conversations(subgoal_id);

      CREATE TABLE IF NOT EXISTS task_executions (
        id TEXT PRIMARY KEY NOT NULL,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        subgoal_id TEXT,
        conversation_id TEXT,
        workspace_id TEXT,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        result TEXT,
        error TEXT,
        summary TEXT,
        initiated_by TEXT,
        rework_instructions TEXT,
        frozen_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS task_executions_task_idx ON task_executions(task_id, started_at);
      CREATE INDEX IF NOT EXISTS task_executions_open_idx ON task_executions(ended_at);

      CREATE TABLE IF NOT EXISTS task_events (
        id TEXT PRIMARY KEY NOT NULL,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        subgoal_id TEXT,
        conversation_id TEXT,
        kind TEXT NOT NULL,
        source TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS task_events_task_idx ON task_events(task_id, created_at);

      CREATE TABLE IF NOT EXISTS task_user_marks (
        task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        ignored_at INTEGER,
        acked_at INTEGER,
        updated_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: '0002_comments_worktree_subgoal_pk',
    sql: `
      CREATE TABLE IF NOT EXISTS task_comments (
        id TEXT PRIMARY KEY NOT NULL,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        author TEXT NOT NULL DEFAULT 'user',
        body_md TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS task_comments_task_idx ON task_comments(task_id, created_at);

      CREATE TABLE IF NOT EXISTS task_subgoals_v2 (
        id TEXT NOT NULL,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'custom',
        required INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'open',
        sort_order INTEGER NOT NULL DEFAULT 0,
        dependencies_json TEXT NOT NULL DEFAULT '[]',
        added_by TEXT NOT NULL DEFAULT 'user',
        created_at INTEGER NOT NULL,
        closed_at INTEGER,
        PRIMARY KEY (task_id, id)
      );
      INSERT OR IGNORE INTO task_subgoals_v2 (
        id, task_id, title, detail, kind, required, status, sort_order, dependencies_json, added_by, created_at, closed_at
      )
      SELECT id, task_id, title, detail, kind, required, status, sort_order, dependencies_json, added_by, created_at, closed_at
      FROM task_subgoals;
      DROP TABLE task_subgoals;
      ALTER TABLE task_subgoals_v2 RENAME TO task_subgoals;
      CREATE INDEX IF NOT EXISTS task_subgoals_task_idx ON task_subgoals(task_id, sort_order);
    `,
  },
  {
    version: 3,
    name: '0003_user_marks_focus_snooze',
    sql: `
      ALTER TABLE task_user_marks ADD COLUMN pinned_at INTEGER;
      ALTER TABLE task_user_marks ADD COLUMN snoozed_until INTEGER;
    `,
  },
  {
    // P0-1 draft/origin provenance + P0-2 handoff capsule columns.
    version: 4,
    name: '0004_draft_origin_handoff_capsule',
    sql: `
      ALTER TABLE tasks ADD COLUMN created_by TEXT NOT NULL DEFAULT 'user';
      ALTER TABLE tasks ADD COLUMN origin_conversation_id TEXT;
      ALTER TABLE tasks ADD COLUMN origin_summary TEXT;
      ALTER TABLE tasks ADD COLUMN discovered_from_task_id TEXT;
      ALTER TABLE task_conversations ADD COLUMN summary TEXT;
      ALTER TABLE task_conversations ADD COLUMN include_in_handoff INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS tasks_discovered_from_idx ON tasks(discovered_from_task_id);
      CREATE INDEX IF NOT EXISTS task_conversations_handoff_idx ON task_conversations(task_id, include_in_handoff);
    `,
  },
  {
    // Human-exclusive never-locked notes + per-execution dispatch contract snapshot.
    version: 5,
    name: '0005_human_notes_contract_snapshot',
    sql: `
      ALTER TABLE tasks ADD COLUMN user_notes TEXT NOT NULL DEFAULT '';
      ALTER TABLE task_executions ADD COLUMN plan_revision INTEGER;
      ALTER TABLE task_executions ADD COLUMN contract_snapshot_json TEXT;
    `,
  },
  {
    // v0.1.1 three-kind tasks (agent/human/relay) + Step Inspector metadata.
    version: 6,
    name: '0006_task_kind_and_step_inspector',
    sql: `
      ALTER TABLE tasks ADD COLUMN task_kind TEXT NOT NULL DEFAULT 'agent';
      ALTER TABLE tasks ADD COLUMN human_sub_kind TEXT;
      ALTER TABLE tasks ADD COLUMN time_slot TEXT;
      ALTER TABLE tasks ADD COLUMN track_name TEXT;
      ALTER TABLE task_subgoals ADD COLUMN assignee TEXT NOT NULL DEFAULT 'agent';
      ALTER TABLE task_subgoals ADD COLUMN reminder_time TEXT;
      ALTER TABLE task_subgoals ADD COLUMN remind_cycle TEXT;
      ALTER TABLE task_subgoals ADD COLUMN time_slot TEXT;
      ALTER TABLE task_subgoals ADD COLUMN step_note TEXT;
      ALTER TABLE task_subgoals ADD COLUMN step_prompt TEXT;
      ALTER TABLE task_subgoals ADD COLUMN handoff_trigger TEXT;
      ALTER TABLE task_subgoals ADD COLUMN sandbox_dir TEXT;
    `,
  },
  {
    version: 7,
    name: '0007_subgoal_goal_runner_and_gates',
    sql: `
      ALTER TABLE tasks ADD COLUMN runner_mode TEXT NOT NULL DEFAULT 'goal_continuous';
      ALTER TABLE tasks ADD COLUMN default_gate_mode TEXT NOT NULL DEFAULT 'auto';
      ALTER TABLE tasks ADD COLUMN max_subgoal_attempts INTEGER NOT NULL DEFAULT 3;
      ALTER TABLE tasks ADD COLUMN parent_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL;
      ALTER TABLE tasks ADD COLUMN approved_at INTEGER;
      CREATE INDEX IF NOT EXISTS tasks_parent_idx ON tasks(parent_task_id);
      -- Do not silently opt an already running conversation into automatic continuation.
      UPDATE tasks SET runner_mode = 'manual' WHERE phase = 'active';
      UPDATE tasks SET approved_at = created_at WHERE created_by = 'user' AND sub_phase NOT IN ('draft', 'backlog');
      UPDATE tasks SET approved_at = (
        -- Only the last move within the planning queue can grant consent. A previous
        -- approval cannot outlive a withdrawal or a subsequent AI move back to Ready.
        SELECT CASE WHEN e.source IN ('ui','cli') AND json_extract(e.payload_json, '$.subPhase') = 'ready'
          THEN e.created_at END
        FROM task_events e WHERE e.task_id = tasks.id AND e.kind = 'phase_changed'
          AND CASE WHEN json_valid(e.payload_json) THEN json_extract(e.payload_json, '$.subPhase') END
            IN ('idea','draft','backlog','ready')
        ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1
      ) WHERE created_by = 'ai' AND sub_phase NOT IN ('draft','backlog');
      UPDATE tasks SET sub_phase = 'draft' WHERE created_by = 'ai' AND phase = 'todo'
        AND sub_phase = 'ready' AND approved_at IS NULL;
      ALTER TABLE task_subgoals ADD COLUMN gate_mode TEXT NOT NULL DEFAULT 'auto';
      -- Apply the new review default only to unstarted work. In-flight and
      -- historical runs must keep the contract they were dispatched with.
      UPDATE task_subgoals AS s SET gate_mode = 'review'
        WHERE s.status = 'open' AND s.assignee = 'agent'
          AND (s.kind = 'review' OR (s.kind = 'acceptance' AND s.id = (
            SELECT tail.id FROM task_subgoals tail WHERE tail.task_id = s.task_id
            ORDER BY tail.sort_order DESC, tail.created_at DESC, tail.rowid DESC LIMIT 1
          )))
          AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = s.task_id AND t.phase = 'todo'
            AND t.archived_at IS NULL AND t.task_kind <> 'human')
          AND NOT EXISTS (SELECT 1 FROM task_executions e WHERE e.task_id = s.task_id);
      ALTER TABLE task_subgoals ADD COLUMN verify_cmd TEXT;
      ALTER TABLE task_subgoals ADD COLUMN expected_refs_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE task_subgoals ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE task_subgoals ADD COLUMN last_gate_receipt_json TEXT;
      ALTER TABLE task_subgoals ADD COLUMN approved_command_hash TEXT;
      ALTER TABLE task_subgoals ADD COLUMN gate_lease TEXT;
      ALTER TABLE task_subgoals ADD COLUMN gate_started_at INTEGER;
      ALTER TABLE task_executions ADD COLUMN requested_model TEXT;
      ALTER TABLE task_executions ADD COLUMN actual_model TEXT;
      ALTER TABLE task_executions ADD COLUMN model_downgraded INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE task_executions ADD COLUMN continuation_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE task_executions ADD COLUMN stalled_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE task_executions ADD COLUMN last_progress_fingerprint TEXT;
      CREATE INDEX IF NOT EXISTS exec_conv_open_idx ON task_executions(conversation_id, ended_at);
      CREATE TABLE IF NOT EXISTS task_baton_queue (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        subgoal_id TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending',
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        claimed_at INTEGER,
        claim_token TEXT,
        finished_at INTEGER,
        execution_id TEXT,
        error TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS baton_pending_idx ON task_baton_queue(task_id, subgoal_id, kind)
        WHERE state IN ('pending', 'claimed');
      CREATE INDEX IF NOT EXISTS baton_ready_idx ON task_baton_queue(state, created_at);
    `,
  },
  {
    version: 8,
    name: '0008_scoped_runs_and_research_evidence',
    sql: `
      ALTER TABLE tasks ADD COLUMN run_scope TEXT;
      ALTER TABLE task_executions ADD COLUMN run_scope TEXT;
      ALTER TABLE tasks ADD COLUMN research_brief_json TEXT;
      ALTER TABLE task_subgoals ADD COLUMN research_json TEXT;
      ALTER TABLE task_subgoals ADD COLUMN review_ledger_json TEXT;
      ALTER TABLE task_subgoals ADD COLUMN input_fingerprints_json TEXT;
      ALTER TABLE task_subgoals ADD COLUMN stale_inputs_json TEXT;
    `,
  },
  {
    version: 9,
    name: '0009_execution_questions',
    sql: `
      ALTER TABLE task_executions ADD COLUMN pending_questions_json TEXT;
      -- Restore only direct questions on a matching live turn. An origin link or
      -- an older question from a reused conversation cannot claim the execution.
      UPDATE task_executions AS e SET pending_questions_json = json_array(e.conversation_id)
      WHERE e.ended_at IS NULL AND e.conversation_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM tasks t WHERE t.id=e.task_id AND t.archived_at IS NULL
          AND t.phase='needs_you' AND t.sub_phase='needs_input')
        AND (SELECT kind FROM task_events q WHERE q.task_id=e.task_id AND q.conversation_id=e.conversation_id
          AND q.created_at>=e.started_at AND q.kind IN ('hook_ask_question','hook_ask_question_answered')
          ORDER BY q.created_at DESC, q.rowid DESC LIMIT 1)='hook_ask_question';
    `,
  },
  {
    version: 10,
    name: '0010_withdrawn_turns',
    sql: `
      CREATE TABLE task_withdrawn_turns (
        execution_id TEXT PRIMARY KEY NOT NULL REFERENCES task_executions(id) ON DELETE CASCADE,
        conversation_id TEXT UNIQUE
      );
    `,
  },
  {
    version: 11,
    name: '0011_planner_assignments',
    sql: `
      CREATE TABLE task_planner_assignments (
        task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        token TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        input_digest TEXT NOT NULL,
        initial_priority TEXT NOT NULL,
        conversation_id TEXT UNIQUE
      );
      DELETE FROM board_meta WHERE key LIKE 'planner-launch:%';
    `,
  },
  {
    version: 12,
    name: '0012_inspection_turns',
    sql: `
      ALTER TABLE task_conversations ADD COLUMN inspection_state TEXT;
      UPDATE task_conversations SET inspection_state='open' WHERE role='planner' AND EXISTS (
        SELECT 1 FROM task_planner_assignments p WHERE p.task_id=task_conversations.task_id
          AND p.conversation_id=task_conversations.conversation_id);
      UPDATE task_conversations SET inspection_state=CASE WHEN json_extract(review_json,'$.exit') IS NULL
        THEN 'open' ELSE 'ended' END WHERE role='reviewer' AND json_valid(review_json);
    `,
  },
  {
    version: 13,
    name: '0013_reminder_ownership',
    sql: `
      CREATE INDEX IF NOT EXISTS task_events_task_kind_idx ON task_events(task_id, kind, created_at);
    `,
  },
  {
    version: 14,
    name: '0014_explicit_later',
    sql: 'ALTER TABLE task_user_marks ADD COLUMN later_at INTEGER;',
  },
]

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

/** v6–12 copied the first scheduled slot into reminder_at. Preserve genuine one-offs and ambiguous history. */
function migrateScheduledCopies(db: DatabaseSync): void {
  const history = db.prepare(`SELECT kind, payload_json FROM task_events WHERE task_id=?
    AND kind IN ('reminder_updated','schedule_updated','task_updated') ORDER BY rowid DESC`)
  const appointments = db.prepare(`SELECT id, reminder_time FROM task_subgoals WHERE task_id=? AND assignee='human'
    AND status IN ('open','in_progress') AND reminder_time IS NOT NULL`)
  const bind = db.prepare('UPDATE tasks SET schedule_json=? WHERE id=?')
  const unmirror = db.prepare('UPDATE tasks SET reminder_at=NULL, reminded_at=NULL WHERE id=?')
  for (const row of db.prepare(`SELECT id, schedule_json, reminder_at FROM tasks
      WHERE schedule_json IS NOT NULL OR reminder_at IS NOT NULL`).all()) {
    const id = String(row.id)
    const rule = parseJsonSafe<ScheduleRule | undefined>(row.schedule_json as string | null, undefined)
    if (row.schedule_json !== null && (!rule || typeof rule !== 'object' || Array.isArray(rule) || rule.reminderStepId)) continue
    // Respect later manual edits, and an earlier explicit alarm at the exact same time.
    let copiedAt: number | undefined
    let manual = false
    for (const event of history.iterate(id)) {
      const payload = parseJsonSafe<{ fields?: unknown; schedule?: ScheduleRule; reminderAt?: number } | undefined>(String(event.payload_json), undefined)
      if (event.kind === 'reminder_updated') {
        manual = copiedAt === undefined || payload?.reminderAt === row.reminder_at
        break
      }
      if (!payload || (event.kind === 'task_updated' &&
          (!Array.isArray(payload.fields) || payload.fields.includes('reminderAt')))) {
        manual = true
        break
      }
      if (event.kind === 'schedule_updated' && payload.schedule?.action === 'remind' &&
          payload.schedule.enabled && typeof payload.schedule.nextRunAt === 'number') {
        copiedAt ??= payload.schedule.nextRunAt
      }
    }
    if (manual) continue
    if (rule?.enabled && rule.action === 'remind' && rule.nextRunAt !== undefined && rule.mode !== 'after_completion') {
      // A step-authored rule stores both clock fields. A board-authored rule has a schedule_updated event.
      const fromStep = Number.isInteger(rule.atHour) && Number.isInteger(rule.atMinute)
      const slot = fromStep ? { hour: rule.atHour, minute: rule.atMinute }
        : copiedAt !== undefined && typeof rule.timeZone === 'string' && isValidTimeZone(rule.timeZone) &&
            Number.isFinite(new Date(copiedAt).getTime())
          ? partsInZone(rule.timeZone, copiedAt) : undefined
      if (slot) {
        const clock = String(slot.hour).padStart(2, '0') + ':' + String(slot.minute).padStart(2, '0')
        const owners = appointments.all(id).filter((s) => String(s.reminder_time).padStart(5, '0') === clock)
        if (owners.length === 1) {
          bind.run(JSON.stringify({ ...rule, reminderStepId: owners[0].id }), id)
          if (fromStep) copiedAt = rule.nextRunAt
        }
      }
    }
    if (copiedAt !== undefined && copiedAt === row.reminder_at) unmirror.run(id)
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== 'ESRCH'
  }
}

export class BoardDatabase {
  readonly db: DatabaseSync
  readonly dbPath: string

  /** Stop must never create a board, migrate an old installation or wait on a writer. */
  static readForStop<T>(dbPath: string, inspect: (db: Pick<BoardDatabase, 'db'>) => T): T | undefined {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      db.exec('BEGIN') // Hold a single read snapshot across execution, steps and progress.
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get() ||
          db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()?.v !== BOARD_MIGRATIONS.at(-1)!.version) return
      return inspect({ db })
    } finally { db.close() }
  }

  constructor(dbPath: string, options: { recoverOrphans?: boolean; hookOnly?: boolean } = {}) {
    this.dbPath = dbPath
    if (dbPath !== ':memory:' && !options.hookOnly) mkdirSync(dirname(dbPath), { recursive: true })
    this.db = new DatabaseSync(dbPath)
    try {
      this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;')
      // The read-only Stop decision already checked the schema. Never migrate on that path.
      if (options.hookOnly) return
      this.enableWal()
      // Keep schema versions and compatibility columns in one atomic upgrade.
      this.inTransaction(() => this.migrate())
      if (options.recoverOrphans !== false) this.recoverOrphanedExecutions()
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private enableWal(): void {
    // Two fresh connections may both hold a read lock while switching journal mode.
    // SQLite can return BUSY immediately to avoid a lock upgrade deadlock.
    const deadline = performance.now() + 5_000
    for (let delay = 4; ; delay = Math.min(delay * 2, 64)) {
      try {
        this.db.exec('PRAGMA journal_mode = WAL;')
        return
      } catch (error) {
        if ((error as { errcode?: number }).errcode !== 5 || performance.now() >= deadline) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay)
      }
    }
  }

  private isDispatchInFlight(executionId: string): boolean {
    if (!this.dbPath || this.dbPath === ':memory:') return false
    const lockFile = join(dirname(this.dbPath), `dispatch.lock.${executionId}`)
    if (!existsSync(lockFile)) return false
    try {
      const pid = Number(readFileSync(lockFile, 'utf8').trim())
      if (isPidAlive(pid)) return true
      unlinkSync(lockFile)
    } catch {
      // ignore unreadable or concurrently removed lock
    }
    return false
  }

  private ensureTaskColumns(): void {
    const cols = new Set(
      (this.db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>).map((c) => c.name),
    )
    if (!cols.has('use_worktree')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN use_worktree INTEGER NOT NULL DEFAULT 0;')
    }
    if (!cols.has('worktree_path')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN worktree_path TEXT;')
    }
    if (!cols.has('worktree_branch')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN worktree_branch TEXT;')
    }
    if (!cols.has('created_by')) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN created_by TEXT NOT NULL DEFAULT 'user';")
    }
    if (!cols.has('origin_conversation_id')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN origin_conversation_id TEXT;')
    }
    if (!cols.has('origin_summary')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN origin_summary TEXT;')
    }
    if (!cols.has('discovered_from_task_id')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN discovered_from_task_id TEXT;')
    }
    if (!cols.has('user_notes')) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN user_notes TEXT NOT NULL DEFAULT '';")
    }
    if (!cols.has('task_kind')) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN task_kind TEXT NOT NULL DEFAULT 'agent';")
    }
    if (!cols.has('human_sub_kind')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN human_sub_kind TEXT;')
    }
    if (!cols.has('time_slot')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN time_slot TEXT;')
    }
    if (!cols.has('track_name')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN track_name TEXT;')
    }
  }

  private ensureSubgoalColumns(): void {
    const cols = new Set(
      (this.db.prepare('PRAGMA table_info(task_subgoals)').all() as Array<{ name: string }>).map((c) => c.name),
    )
    if (!cols.has('assignee')) {
      this.db.exec("ALTER TABLE task_subgoals ADD COLUMN assignee TEXT NOT NULL DEFAULT 'agent';")
    }
    if (!cols.has('reminder_time')) {
      this.db.exec('ALTER TABLE task_subgoals ADD COLUMN reminder_time TEXT;')
    }
    if (!cols.has('remind_cycle')) {
      this.db.exec('ALTER TABLE task_subgoals ADD COLUMN remind_cycle TEXT;')
    }
    if (!cols.has('time_slot')) {
      this.db.exec('ALTER TABLE task_subgoals ADD COLUMN time_slot TEXT;')
    }
    if (!cols.has('step_note')) {
      this.db.exec('ALTER TABLE task_subgoals ADD COLUMN step_note TEXT;')
    }
    if (!cols.has('step_prompt')) {
      this.db.exec('ALTER TABLE task_subgoals ADD COLUMN step_prompt TEXT;')
    }
    if (!cols.has('handoff_trigger')) {
      this.db.exec('ALTER TABLE task_subgoals ADD COLUMN handoff_trigger TEXT;')
    }
    if (!cols.has('sandbox_dir')) {
      this.db.exec('ALTER TABLE task_subgoals ADD COLUMN sandbox_dir TEXT;')
    }
  }

  private ensureExecutionColumns(): void {
    const cols = new Set(
      (this.db.prepare('PRAGMA table_info(task_executions)').all() as Array<{ name: string }>).map((c) => c.name),
    )
    if (!cols.has('plan_revision')) {
      this.db.exec('ALTER TABLE task_executions ADD COLUMN plan_revision INTEGER;')
    }
    if (!cols.has('isolation_json')) {
      this.db.exec('ALTER TABLE task_executions ADD COLUMN isolation_json TEXT;')
    }
    if (!cols.has('contract_snapshot_json')) {
      this.db.exec('ALTER TABLE task_executions ADD COLUMN contract_snapshot_json TEXT;')
    }
  }

  private ensureConversationColumns(): void {
    const cols = new Set(
      (this.db.prepare('PRAGMA table_info(task_conversations)').all() as Array<{ name: string }>).map((c) => c.name),
    )
    if (!cols.has('summary')) {
      this.db.exec('ALTER TABLE task_conversations ADD COLUMN summary TEXT;')
    }
    if (!cols.has('review_json')) {
      this.db.exec('ALTER TABLE task_conversations ADD COLUMN review_json TEXT;')
    }
    if (!cols.has('include_in_handoff')) {
      this.db.exec('ALTER TABLE task_conversations ADD COLUMN include_in_handoff INTEGER NOT NULL DEFAULT 0;')
    }
  }

  private ensureUserMarksColumns(): void {
    const cols = new Set(
      (this.db.prepare('PRAGMA table_info(task_user_marks)').all() as Array<{ name: string }>).map((c) => c.name),
    )
    if (!cols.has('pinned_at')) {
      this.db.exec('ALTER TABLE task_user_marks ADD COLUMN pinned_at INTEGER;')
    }
    if (!cols.has('snoozed_until')) {
      this.db.exec('ALTER TABLE task_user_marks ADD COLUMN snoozed_until INTEGER;')
    }
  }

  private recoverOrphanedExecutions(): void {
    const rawOrphans = this.db
      .prepare('SELECT id, task_id FROM task_executions WHERE conversation_id IS NULL AND ended_at IS NULL')
      .all() as Array<{ id: string; task_id: string }>
    const orphans = rawOrphans.filter((row) => !this.isDispatchInFlight(row.id))
    if (orphans.length === 0) return
    const now = Date.now()
    const rec = reconcilePhaseStatus('needs_you', 'blocked')
    this.inTransaction(() => {
      const updateExecStmt = this.db.prepare(
        `UPDATE task_executions
         SET ended_at = ?, result = 'failed', error = COALESCE(error, 'Recovered orphaned pre-launch execution after unexpected shutdown')
         WHERE id = ? AND conversation_id IS NULL AND ended_at IS NULL`,
      )
      const affectedTaskIds = new Set<string>()
      for (const row of orphans) {
        const res = updateExecStmt.run(now, row.id)
        if (res.changes > 0) affectedTaskIds.add(row.task_id)
      }
      if (affectedTaskIds.size > 0) {
        const updateTaskStmt = this.db.prepare(
          `UPDATE tasks
           SET phase = ?, sub_phase = ?, status = ?, blocked_reason = ?, updated_at = ?
           WHERE id = ? AND phase = 'active'
             AND NOT EXISTS (SELECT 1 FROM task_executions te WHERE te.task_id = tasks.id AND te.ended_at IS NULL)`,
        )
        for (const taskId of affectedTaskIds) {
          updateTaskStmt.run(
            rec.phase,
            rec.subPhase,
            rec.status,
            'Execution interrupted before conversation started',
            now,
            taskId,
          )
          this.db
            .prepare('UPDATE task_user_marks SET snoozed_until = NULL, updated_at = ? WHERE task_id = ? AND snoozed_until IS NOT NULL')
            .run(now, taskId)
        }
        this.bumpRevision()
      }
    })
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
    `)
    const applied = new Set<number>(
      (this.db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map((r) => r.version),
    )
    const now = Date.now()
    for (const m of BOARD_MIGRATIONS) {
      if (applied.has(m.version)) continue
      if (m.version === 3) {
        this.ensureUserMarksColumns()
      } else if (m.version === 4) {
        this.ensureTaskColumns()
        this.ensureConversationColumns()
      } else if (m.version === 5) {
        this.ensureTaskColumns()
        this.ensureExecutionColumns()
      } else if (m.version === 6) {
        this.ensureTaskColumns()
        this.ensureSubgoalColumns()
      } else {
        if (m.version === 12) this.ensureConversationColumns()
        this.db.exec(m.sql)
        if (m.version === 13) migrateScheduledCopies(this.db)
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        m.version,
        m.name,
        now,
      )
    }
    this.ensureTaskColumns()
    this.ensureSubgoalColumns()
    this.ensureUserMarksColumns()
    this.ensureConversationColumns()
    this.ensureExecutionColumns()
    this.db.prepare("INSERT OR IGNORE INTO board_meta (key, value) VALUES ('revision', '1')").run()
  }

  close(): void {
    this.db.close()
  }

  inTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;')
    try {
      const result = fn()
      this.db.exec('COMMIT;')
      return result
    } catch (error) {
      try {
        this.db.exec('ROLLBACK;')
      } catch {
        // ignore rollback failure if connection closed
      }
      throw error
    }
  }

  /** Pin a single WAL snapshot while reading the parent rows, their children and
   * receipts. A caller already writing must keep the same view of its own changes.
   * SAVEPOINT also nests on older hosts without DatabaseSync.isTransaction. */
  readSnapshot<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn()
    this.db.exec('SAVEPOINT board_read')
    try {
      return fn()
    } catch (error) {
      this.db.exec('ROLLBACK TO board_read')
      throw error
    } finally {
      this.db.exec('RELEASE board_read')
    }
  }

  getRevision(): number {
    const row = this.db.prepare("SELECT value FROM board_meta WHERE key = 'revision'").get() as
      | { value: string }
      | undefined
    const num = row ? Number(row.value) : 1
    return Number.isFinite(num) ? num : 1
  }

  bumpRevision(): number {
    this.db
      .prepare(
        "INSERT INTO board_meta (key, value) VALUES ('revision', '2') ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)",
      )
      .run()
    return this.getRevision()
  }

  // --- Workspaces ---
  listCustomWorkspaces(): WorkspaceRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM workspaces ORDER BY pinned DESC, COALESCE(last_used_at, created_at) DESC')
      .all() as Array<Record<string, unknown>>
    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      rootPath: String(row.root_path),
      folderPaths: parseJsonSafe<string[]>(row.folder_paths_json as string, []),
      antigravityProjectId: row.antigravity_project_id ? String(row.antigravity_project_id) : undefined,
      source: (row.source === 'antigravity' ? 'antigravity' : 'custom') as 'antigravity' | 'custom',
      pinned: Boolean(row.pinned),
      lastUsedAt: typeof row.last_used_at === 'number' ? row.last_used_at : undefined,
      createdAt: Number(row.created_at),
    }))
  }

  getWorkspace(id: string): WorkspaceRecord | undefined {
    const row = this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!row) return undefined
    return {
      id: String(row.id),
      name: String(row.name),
      rootPath: String(row.root_path),
      folderPaths: parseJsonSafe<string[]>(row.folder_paths_json as string, []),
      antigravityProjectId: row.antigravity_project_id ? String(row.antigravity_project_id) : undefined,
      source: (row.source === 'antigravity' ? 'antigravity' : 'custom') as 'antigravity' | 'custom',
      pinned: Boolean(row.pinned),
      lastUsedAt: typeof row.last_used_at === 'number' ? row.last_used_at : undefined,
      createdAt: Number(row.created_at),
    }
  }

  deleteWorkspace(id: string): boolean {
    const res = this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id)
    return res.changes > 0
  }

  upsertWorkspace(ws: WorkspaceRecord): void {
    this.db
      .prepare(
        `INSERT INTO workspaces (id, name, root_path, folder_paths_json, antigravity_project_id, source, pinned, last_used_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           root_path = excluded.root_path,
           folder_paths_json = excluded.folder_paths_json,
           antigravity_project_id = excluded.antigravity_project_id,
           pinned = excluded.pinned,
           last_used_at = COALESCE(excluded.last_used_at, workspaces.last_used_at)`,
      )
      .run(
        ws.id,
        ws.name,
        ws.rootPath,
        JSON.stringify(ws.folderPaths),
        ws.antigravityProjectId ?? null,
        ws.source,
        ws.pinned ? 1 : 0,
        ws.lastUsedAt ?? null,
        ws.createdAt,
      )
  }

  // --- Tasks hydration ---
  /** Keep references useful across workspaces without exposing the child's local
   * path or commands. Re-linking the same target or accepting a new round of
   * the same branch must invalidate an older opinion on the parent. */
  private researchBranches(id: string): NonNullable<TaskRecord['researchBranches']> {
    type Branch = NonNullable<TaskRecord['researchBranches']>[number]
    const branches = new Map<string, { branch: Branch; evidence: ReturnType<typeof createHash> }>()
    for (const row of this.db.prepare(`SELECT t.id, t.title, t.phase, t.sub_phase, t.workspace_label,
        t.workspace_id, t.workspace_path, t.plan_revision, r.id AS ref_id, r.kind, r.subgoal_id, r.round, r.target, r.label,
        EXISTS(SELECT 1 FROM task_subgoals s WHERE s.task_id=t.id AND s.status='done' AND s.stale_inputs_json IS NOT NULL) AS stale
        FROM tasks t LEFT JOIN task_refs r ON r.task_id=t.id AND r.kind<>'command'
        WHERE t.parent_task_id=? AND t.research_brief_json IS NOT NULL ORDER BY t.rowid, r.created_at, r.rowid`).all(id)) {
      const key = String(row.id)
      let member = branches.get(key)
      if (!member) {
        member = {
          branch: {
            id: key, title: String(row.title), phase: String(row.phase) as TaskPhase, subPhase: String(row.sub_phase) as TaskSubPhase,
            workspace: String(row.workspace_label || row.workspace_id || ''), refs: [], ...(row.stale ? { stale: true } : {}),
          },
          evidence: createHash('sha256').update(JSON.stringify([row.workspace_id, row.workspace_path, row.plan_revision])),
        }
        branches.set(key, member)
      }
      if (row.target) {
        member.branch.refs.push({ target: String(row.target), label: row.label ? String(row.label) : undefined })
        member.evidence.update(JSON.stringify([row.ref_id, row.kind, row.subgoal_id, row.round]))
      }
    }
    const cycles = this.latestEventIds([...branches.keys()], true)
    return [...branches.values()].map(({ branch, evidence }) => ({
      ...branch, evidenceKey: evidence.update(cycles.get(branch.id) ?? '').digest('hex'),
    }))
  }

  listTasks(options: { includeArchived?: boolean } = {}): TaskRecord[] {
    return this.readSnapshot(() => {
      const whereClause = options.includeArchived === true ? '' : 'WHERE archived_at IS NULL'
      const taskRows = this.db
        .prepare(`SELECT * FROM tasks ${whereClause} ORDER BY sort_order ASC, updated_at DESC`)
        .all() as Array<Record<string, unknown>>
      return this.hydrateTasks(taskRows)
    })
  }

  getTask(taskId: string): TaskRecord | undefined {
    return this.readSnapshot(() => {
      const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as Record<string, unknown> | undefined
      if (!row) return undefined
      return this.hydrateTasks([row])[0]
    })
  }

  findTasksByConversationId(conversationId: string): TaskRecord[] {
    return this.readSnapshot(() => {
      const taskRows = this.db
        .prepare(
          `SELECT DISTINCT t.* FROM tasks t
           INNER JOIN task_conversations tc ON tc.task_id = t.id
           WHERE tc.conversation_id = ?
           ORDER BY t.updated_at DESC`,
        )
        .all(conversationId) as Array<Record<string, unknown>>
      return this.hydrateTasks(taskRows)
    })
  }

  updateConversationLinkMeta(
    taskId: string,
    conversationId: string,
    subgoalId: string,
    patch: { summary?: string | null; includeInHandoff?: boolean; role?: ConversationRole },
  ): void {
    const row = this.db
      .prepare(
        'SELECT summary, include_in_handoff, role FROM task_conversations WHERE task_id = ? AND subgoal_id = ? AND conversation_id = ?',
      )
      .get(taskId, subgoalId, conversationId) as
      | { summary?: string | null; include_in_handoff?: number; role?: string }
      | undefined
    if (!row) return
    const summary = patch.summary === undefined ? (row.summary ?? null) : patch.summary
    const include = patch.includeInHandoff === undefined ? Number(row.include_in_handoff ?? 0) : patch.includeInHandoff ? 1 : 0
    const role = patch.role ?? String(row.role ?? 'primary')
    this.db
      .prepare(
        'UPDATE task_conversations SET summary = ?, include_in_handoff = ?, role = ? WHERE task_id = ? AND subgoal_id = ? AND conversation_id = ?',
      )
      .run(summary, include, role, taskId, subgoalId, conversationId)
  }

  listTaskEvents(taskId: string, limit = 100): TaskEventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM task_events WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(taskId, limit) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      id: String(row.id),
      taskId: String(row.task_id),
      subgoalId: row.subgoal_id ? String(row.subgoal_id) : undefined,
      conversationId: row.conversation_id ? String(row.conversation_id) : undefined,
      kind: String(row.kind),
      source: String(row.source) as TaskEventRecord['source'],
      payload: parseJsonSafe<Record<string, unknown>>(row.payload_json as string, {}),
      createdAt: Number(row.created_at),
    }))
  }

  /** Event insertion order distinguishes same-millisecond actions. Select the last
   * event for each card in one pass without sorting every task's full history. */
  private latestEventIds(ids: string[], approvalsOnly = false): Map<string, string> {
    if (!ids.length) return new Map()
    const filter = approvalsOnly ? "AND kind IN ('phase_changed','task_archived','task_restored')" : ''
    const rows = this.db.prepare(`SELECT task_id, id FROM task_events WHERE rowid IN (
      SELECT MAX(rowid) FROM task_events WHERE task_id IN (${ids.map(() => '?').join(',')}) ${filter}
      GROUP BY task_id
    )`).all(...ids)
    return new Map(rows.map(row => [String(row.task_id), String(row.id)]))
  }

  private hydrateTasks(taskRows: Array<Record<string, unknown>>): TaskRecord[] {
    if (taskRows.length === 0) return []
    const ids = taskRows.map((r) => String(r.id))
    const placeholders = ids.map(() => '?').join(',')

    const subgoalRows = this.db
      .prepare(`SELECT * FROM task_subgoals WHERE task_id IN (${placeholders}) ORDER BY sort_order ASC, created_at ASC`)
      .all(...ids) as Array<Record<string, unknown>>
    const refRows = this.db
      .prepare(`SELECT * FROM task_refs WHERE task_id IN (${placeholders}) ORDER BY created_at ASC`)
      .all(...ids) as Array<Record<string, unknown>>
    const convRows = this.db
      .prepare(`SELECT c.*, p.input_digest AS planner_digest FROM task_conversations c
        LEFT JOIN task_planner_assignments p ON c.role='planner' AND c.task_id=p.task_id AND c.conversation_id=p.conversation_id
        WHERE c.task_id IN (${placeholders}) ORDER BY c.linked_at ASC, c.rowid ASC`)
      .all(...ids) as Array<Record<string, unknown>>
    const execRows = this.db
      .prepare(`SELECT * FROM task_executions WHERE task_id IN (${placeholders}) ORDER BY started_at ASC`)
      .all(...ids) as Array<Record<string, unknown>>
    const commentRows = this.db
      .prepare(`SELECT * FROM task_comments WHERE task_id IN (${placeholders}) ORDER BY created_at ASC`)
      .all(...ids) as Array<Record<string, unknown>>
    const markRows = this.db
      .prepare(`SELECT * FROM task_user_marks WHERE task_id IN (${placeholders})`)
      .all(...ids) as Array<Record<string, unknown>>

    const planners = new Map<string, { conversationId: string; digest: string }>()
    const convsByTask = new Map<string, ConversationLink[]>()
    const convsBySubgoal = new Map<string, ConversationLink[]>()
    for (const r of convRows) {
      const subId = r.subgoal_id ? String(r.subgoal_id) : ''
      const link: ConversationLink = {
        taskId: String(r.task_id),
        ...(subId ? { subgoalId: subId } : {}),
        conversationId: String(r.conversation_id),
        role: (String(r.role) || 'primary') as ConversationRole,
        ...(r.inspection_state ? { inspectionState: r.inspection_state as ConversationLink['inspectionState'] } : {}),
        review: parseJsonSafe<ConversationLink['review']>(r.review_json as string, undefined),
        workspaceId: r.workspace_id ? String(r.workspace_id) : undefined,
        linkedAt: Number(r.linked_at),
        ...(r.summary ? { summary: String(r.summary) } : {}),
        ...(Number(r.include_in_handoff) ? { includeInHandoff: true } : {}),
      }
      if (r.planner_digest) planners.set(link.taskId, { conversationId: link.conversationId, digest: String(r.planner_digest) })
      const list = convsByTask.get(link.taskId) ?? []
      list.push(link)
      convsByTask.set(link.taskId, list)
      if (subId) {
        const key = `${link.taskId}\0${subId}`
        const sList = convsBySubgoal.get(key) ?? []
        sList.push(link)
        convsBySubgoal.set(key, sList)
      }
    }

    const subgoalsByTask = new Map<string, SubgoalRecord[]>()
    for (const r of subgoalRows) {
      const id = String(r.id)
      const taskId = String(r.task_id)
      const sg: SubgoalRecord = {
        research: parseJsonSafe<SubgoalRecord['research']>(r.research_json as string, undefined),
        inputFingerprints: parseJsonSafe<SubgoalRecord['inputFingerprints']>(r.input_fingerprints_json as string, undefined),
        staleInputs: parseJsonSafe<SubgoalRecord['staleInputs']>(r.stale_inputs_json as string, undefined),
        reviewLedger: parseJsonSafe<SubgoalRecord['reviewLedger']>(r.review_ledger_json as string, undefined),
        id,
        taskId,
        title: String(r.title),
        detail: String(r.detail ?? ''),
        kind: (String(r.kind) || 'custom') as SubgoalKind,
        required: Boolean(r.required),
        status: (String(r.status) || 'open') as SubgoalStatus,
        sortOrder: Number(r.sort_order ?? 0),
        dependencies: parseJsonSafe<string[]>(r.dependencies_json as string, []),
        addedBy: String(r.added_by ?? 'user'),
        createdAt: Number(r.created_at),
        closedAt: typeof r.closed_at === 'number' ? r.closed_at : undefined,
        assignee: (r.assignee === 'human' ? 'human' : 'agent') as StepAssignee,
        ...(r.reminder_time ? { reminderTime: String(r.reminder_time) } : {}),
        ...(r.remind_cycle ? { remindCycle: String(r.remind_cycle) as RemindCycle } : {}),
        ...(r.time_slot ? { timeSlot: String(r.time_slot) } : {}),
        ...(r.step_note ? { stepNote: String(r.step_note) } : {}),
        gateMode: String(r.gate_mode ?? 'auto') as GateMode,
        verifyCmd: r.verify_cmd ? String(r.verify_cmd) : undefined,
        expectedRefs: parseJsonSafe<string[]>(r.expected_refs_json as string, []),
        attemptCount: Number(r.attempt_count ?? 0),
        lastGateReceipt: parseJsonSafe<GateReceipt | undefined>(r.last_gate_receipt_json as string, undefined),
        commandApproved: Boolean(r.approved_command_hash),
        ...(r.step_prompt ? { stepPrompt: String(r.step_prompt) } : {}),
        ...(r.handoff_trigger ? { handoffTrigger: String(r.handoff_trigger) as HandoffTrigger } : {}),
        ...(r.sandbox_dir ? { sandboxDir: String(r.sandbox_dir) } : {}),
        conversations: convsBySubgoal.get(`${taskId}\0${id}`) ?? [],
      }
      const list = subgoalsByTask.get(taskId) ?? []
      list.push(sg)
      subgoalsByTask.set(taskId, list)
    }

    const refsByTask = new Map<string, TaskRefRecord[]>()
    for (const r of refRows) {
      const taskId = String(r.task_id)
      const ref: TaskRefRecord = {
        id: String(r.id),
        taskId,
        subgoalId: r.subgoal_id ? String(r.subgoal_id) : undefined,
        kind: String(r.kind) as TaskRefKind,
        target: String(r.target),
        label: r.label ? String(r.label) : undefined,
        round: typeof r.round === 'number' ? r.round : undefined,
        addedBy: String(r.added_by ?? 'user'),
        createdAt: Number(r.created_at),
      }
      const list = refsByTask.get(taskId) ?? []
      list.push(ref)
      refsByTask.set(taskId, list)
    }

    const execsByTask = new Map<string, ExecutionRecord[]>()
    for (const r of execRows) {
      const taskId = String(r.task_id)
      const ex: ExecutionRecord = {
        id: String(r.id),
        taskId,
        subgoalId: r.subgoal_id ? String(r.subgoal_id) : undefined,
        conversationId: r.conversation_id ? String(r.conversation_id) : undefined,
        workspaceId: r.workspace_id ? String(r.workspace_id) : undefined,
        startedAt: Number(r.started_at),
        pendingQuestions: r.ended_at === null && r.pending_questions_json
          ? parseJsonSafe<string[]>(String(r.pending_questions_json), []) : undefined,
        endedAt: typeof r.ended_at === 'number' ? r.ended_at : undefined,
        result: r.result ? (String(r.result) as ExecutionOutcome) : undefined,
        error: r.error ? String(r.error) : undefined,
        summary: r.summary ? String(r.summary) : undefined,
        initiatedBy: r.initiated_by ? String(r.initiated_by) : undefined,
        reworkInstructions: r.rework_instructions ? String(r.rework_instructions) : undefined,
        frozenAt: typeof r.frozen_at === 'number' ? r.frozen_at : undefined,
        planRevision: typeof r.plan_revision === 'number' ? r.plan_revision : undefined,
        runScope: parseRunScope(r.run_scope),
        isolation: parseJsonSafe<ExecutionRecord['isolation']>(r.isolation_json as string, undefined),
        requestedModel: r.requested_model ? String(r.requested_model) : undefined,
        actualModel: r.actual_model ? String(r.actual_model) : undefined,
        modelDowngraded: Boolean(r.model_downgraded),
        continuationCount: Number(r.continuation_count ?? 0),
        stalledCount: Number(r.stalled_count ?? 0),
        lastProgressFingerprint: r.last_progress_fingerprint ? String(r.last_progress_fingerprint) : undefined,
        contractSnapshot: parseJsonSafe<ExecutionContractSnapshot | undefined>(
          r.contract_snapshot_json as string | null,
          undefined,
        ),
      }
      const list = execsByTask.get(taskId) ?? []
      list.push(ex)
      execsByTask.set(taskId, list)
    }

    const commentsByTask = new Map<string, TaskCommentRecord[]>()
    for (const r of commentRows) {
      const taskId = String(r.task_id)
      const comment: TaskCommentRecord = {
        id: String(r.id),
        taskId,
        author: String(r.author ?? 'user'),
        bodyMd: String(r.body_md ?? ''),
        createdAt: Number(r.created_at),
      }
      const list = commentsByTask.get(taskId) ?? []
      list.push(comment)
      commentsByTask.set(taskId, list)
    }

    const marksByTask = new Map<string, TaskUserMarks>()
    for (const r of markRows) {
      const taskId = String(r.task_id)
      marksByTask.set(taskId, {
        taskId,
        ignoredAt: typeof r.ignored_at === 'number' ? r.ignored_at : undefined,
        ackedAt: typeof r.acked_at === 'number' ? r.acked_at : undefined,
        pinnedAt: typeof r.pinned_at === 'number' ? r.pinned_at : undefined,
        snoozedUntil: typeof r.snoozed_until === 'number' ? r.snoozed_until : undefined,
        laterAt: typeof r.later_at === 'number' ? r.later_at : undefined,
        updatedAt: Number(r.updated_at),
      })
    }

    const approvalCycles = this.latestEventIds(ids, true)
    const reminderEvents = this.latestEventIds(taskRows.filter(row =>
      row.schedule_json != null || row.reminder_at != null || row.sub_phase === 'reminder_due',
    ).map(row => String(row.id)))
    return taskRows.map((row) => {
      const id = String(row.id)
      const subgoals = subgoalsByTask.get(id) ?? []
      const phase = String(row.phase) as TaskPhase
      const subPhase = String(row.sub_phase) as TaskSubPhase
      const reconciled = reconcilePhaseStatus(phase, subPhase)
      const research = parseJsonSafe<TaskRecord['research']>(row.research_brief_json as string, undefined)
      const task: TaskRecord = {
        research,
        ...(research?.group ? { researchBranches: this.researchBranches(id) } : {}),
        id,
        title: String(row.title),
        description: String(row.description ?? ''),
        userNotes: String(row.user_notes ?? ''),
        prompt: String(row.prompt ?? ''),
        phase: reconciled.phase,
        subPhase: reconciled.subPhase,
        status: (row.status ? String(row.status) : reconciled.status) as CanonicalStatus,
        priority: (String(row.priority) || 'normal') as TaskPriority,
        workspaceId: row.workspace_id ? String(row.workspace_id) : undefined,
        workspacePath: row.workspace_path ? String(row.workspace_path) : undefined,
        workspaceLabel: row.workspace_label ? String(row.workspace_label) : undefined,
        blockedReason: row.blocked_reason ? String(row.blocked_reason) : undefined,
        nextAction: row.next_action ? String(row.next_action) : undefined,
        dueAt: typeof row.due_at === 'number' ? row.due_at : undefined,
        reminderAt: typeof row.reminder_at === 'number' ? row.reminder_at : undefined,
        remindedAt: typeof row.reminded_at === 'number' ? row.reminded_at : undefined,
        sortOrder: Number(row.sort_order ?? 0),
        writeGate: (row.write_gate === 'locked' ? 'locked' : 'unlocked') as WriteGateMode,
        mode: row.mode ? String(row.mode) : undefined,
        model: row.model ? String(row.model) : undefined,
        reasoningEffort: row.reasoning_effort ? String(row.reasoning_effort) : undefined,
        permission: row.permission ? (String(row.permission) as TaskPermission) : undefined,
        permissionConfirmedAt:
          typeof row.permission_confirmed_at === 'number' ? row.permission_confirmed_at : undefined,
        reuseSession: Boolean(row.reuse_session),
        runnerMode: String(row.runner_mode) as RunnerMode,
        defaultGateMode: String(row.default_gate_mode) as GateMode,
        maxSubgoalAttempts: Number(row.max_subgoal_attempts ?? 3),
        runScope: parseRunScope(row.run_scope),
        parentTaskId: row.parent_task_id ? String(row.parent_task_id) : undefined,
        approvedAt: typeof row.approved_at === 'number' ? row.approved_at : undefined,
        createdBy: row.created_by === 'ai' ? 'ai' : 'user',
        originConversationId: row.origin_conversation_id ? String(row.origin_conversation_id) : undefined,
        originSummary: row.origin_summary ? String(row.origin_summary) : undefined,
        discoveredFromTaskId: row.discovered_from_task_id ? String(row.discovered_from_task_id) : undefined,
        freeze: parseJsonSafe<TaskFreeze | undefined>(row.freeze_json as string | null, undefined),
        handover: parseJsonSafe<TaskHandover | undefined>(row.handover_json as string | null, undefined),
        tags: normalizeTags(parseJsonSafe<TaskTag[]>(row.tags_json as string, [])),
        schedule: parseJsonSafe<ScheduleRule | undefined>(row.schedule_json as string | null, undefined),
        planRevision: Number(row.plan_revision ?? 0),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
        completedAt: typeof row.completed_at === 'number' ? row.completed_at : undefined,
        archivedAt: typeof row.archived_at === 'number' ? row.archived_at : undefined,
        subgoals,
        subgoalRollup: computeSubgoalRollup(subgoals),
        refs: refsByTask.get(id) ?? [],
        conversations: convsByTask.get(id) ?? [],
        executions: execsByTask.get(id) ?? [],
        comments: commentsByTask.get(id) ?? [],
        userMarks: marksByTask.get(id),
        useWorktree: Boolean(row.use_worktree),
        worktreePath: row.worktree_path ? String(row.worktree_path) : undefined,
        worktreeBranch: row.worktree_branch ? String(row.worktree_branch) : undefined,
        taskKind: (row.task_kind === 'human' || row.task_kind === 'relay' ? row.task_kind : 'agent') as TaskKind,
        ...(row.human_sub_kind === 'schedule' || row.human_sub_kind === 'reminder'
          ? { humanSubKind: row.human_sub_kind as HumanSubKind }
          : {}),
        ...(row.time_slot ? { timeSlot: String(row.time_slot) } : {}),
        ...(row.track_name ? { trackName: String(row.track_name) } : {}),
      }
      if (task.reminderAt === undefined && task.schedule?.enabled && task.schedule.reminderStepId &&
          task.schedule.action === 'remind' && task.schedule.nextRunAt !== undefined) {
        task.reminderAt = task.schedule.nextRunAt
        task.reminderFromSchedule = true
      }
      const responding = task.subPhase === 'reminder_due' || task.schedule?.snoozedReminderAt !== undefined ||
          (!task.reminderFromSchedule && task.reminderAt !== undefined &&
            (task.remindedAt === undefined || task.remindedAt < task.reminderAt))
      if (responding || task.schedule) {
        const latest = reminderEvents.get(id) ?? String(task.updatedAt)
        if (responding) task.reminderReceipt = latest
        if (task.schedule) task.scheduleReceipt = scheduleReceipt(task, latest)
      }
      task.approvalDigest = approvalDigest(task)
      const planner = planners.get(id)
      if (planner && isIdea(task) && planner.digest === plannerDigest(task)) task.plannerConversationId = planner.conversationId
      let digest: string | undefined
      for (const link of task.conversations) {
        if (link.role !== 'reviewer' || link.subgoalId || !link.review?.inputDigest ||
            link.review.stale || link.review.planRevision !== task.planRevision) continue
        digest ??= reviewDigest(task)
        if (link.review.inputDigest !== digest) link.review.stale = true
      }
      task.textReceipts = textReceipts(task)
      task.planReceipt = planReceipt(task, approvalCycles.get(id) ?? String(task.createdAt))
      return task
    })
  }
}
