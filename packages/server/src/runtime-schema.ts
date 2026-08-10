import { DatabaseSync } from 'node:sqlite'
import { RuntimeStopReasonSchema } from './runtime-records.js'

const RUNTIME_SCHEMA_VERSION = 8
const RUNTIME_STOP_REASON_SQL_VALUES = RuntimeStopReasonSchema.options
  .map((reason) => `'${reason}'`)
  .join(', ')

export function migrateRuntimeSchema(database: DatabaseSync): void {
  const row = database.prepare('PRAGMA user_version').get() as { user_version: number }
  if (row.user_version === RUNTIME_SCHEMA_VERSION) return
  if (row.user_version !== 0) {
    const relation = row.user_version > RUNTIME_SCHEMA_VERSION
      ? 'newer than supported'
      : 'not supported'
    throw new Error(
      `Runtime database schema ${row.user_version} is ${relation}; expected ${RUNTIME_SCHEMA_VERSION}`,
    )
  }

  database.exec('BEGIN IMMEDIATE')
  try {
    database.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        title_is_auto INTEGER NOT NULL CHECK (title_is_auto IN (0, 1)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        workspace_path TEXT NOT NULL,
        design_library_id TEXT,
        design_skill_id TEXT,
        last_event_seq INTEGER NOT NULL DEFAULT 0,
        next_admission_seq INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        admission_seq INTEGER NOT NULL,
        predecessor_turn_id TEXT REFERENCES turns(id),
        request_id TEXT NOT NULL,
        intent_json TEXT NOT NULL,
        state TEXT NOT NULL,
        stop_reason TEXT CHECK (
          stop_reason IS NULL
          OR stop_reason IN (${RUNTIME_STOP_REASON_SQL_VALUES})
        ),
        user_message_id TEXT,
        assistant_message_id TEXT NOT NULL,
        provider_session_id TEXT,
        trace_id TEXT,
        root_span_id TEXT,
        recovery_mode TEXT NOT NULL,
        failure_json TEXT,
        result_reason TEXT,
        agent_event_bytes INTEGER NOT NULL DEFAULT 0,
        run_status_json TEXT,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        completed_at INTEGER,
        CHECK ((state = 'stopping') = (stop_reason IS NOT NULL)),
        UNIQUE (session_id, request_id),
        UNIQUE (session_id, admission_seq)
      );

      CREATE UNIQUE INDEX turns_one_active_per_session
      ON turns(session_id)
      WHERE state IN ('starting', 'running', 'waiting_for_user', 'stopping');

      CREATE INDEX turns_session_queue
      ON turns(session_id, state, admission_seq);

      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        body_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX messages_session_order
      ON messages(session_id, created_at);

      CREATE TABLE message_part_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        part_id TEXT NOT NULL,
        field TEXT NOT NULL CHECK (field IN ('text', 'reasoning')),
        delta TEXT NOT NULL
      );

      CREATE INDEX message_part_chunks_message_order
      ON message_part_chunks(message_id, id);

      CREATE TABLE tool_errors (
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        tool_use_id TEXT NOT NULL,
        body_json TEXT NOT NULL,
        PRIMARY KEY (turn_id, tool_use_id)
      );

      CREATE TABLE questions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        items_json TEXT NOT NULL,
        status TEXT NOT NULL,
        answers_json TEXT,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        closed_at INTEGER
      );

      CREATE UNIQUE INDEX questions_one_pending_per_turn
      ON questions(turn_id)
      WHERE status = 'pending';

      CREATE TABLE canvas_sections (
        section_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        body_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX canvas_sections_session_order
      ON canvas_sections(session_id, updated_at);

      CREATE TABLE generation_batches (
        generation_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        state TEXT NOT NULL,
        intent_digest TEXT,
        body_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (turn_id)
      );

      CREATE INDEX generation_batches_session_order
      ON generation_batches(session_id, created_at);

      CREATE TABLE canvas_frames (
        frame_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        generation_id TEXT REFERENCES generation_batches(generation_id),
        project_id TEXT NOT NULL,
        path TEXT,
        body_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX canvas_frames_session_order
      ON canvas_frames(session_id, updated_at);

      CREATE INDEX canvas_frames_generation
      ON canvas_frames(generation_id);

      CREATE TABLE canvas_operations (
        operation_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('applied', 'undone', 'discarded')),
        body_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (session_id, sequence)
      );

      CREATE INDEX canvas_operations_session_history
      ON canvas_operations(session_id, state, sequence);

      CREATE TABLE canvas_operation_requests (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        request_id TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, request_id)
      );

      CREATE TABLE events (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        turn_id TEXT REFERENCES turns(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        data_json TEXT NOT NULL,
        occurred_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, seq)
      );

      CREATE INDEX events_session_type_seq
      ON events(session_id, type, seq);

      CREATE TABLE run_diagnostics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        data_json TEXT NOT NULL,
        occurred_at INTEGER NOT NULL,
        trace_id TEXT,
        span_id TEXT
      );

      CREATE INDEX run_diagnostics_turn_order
      ON run_diagnostics(turn_id, id);
    `)
    database.exec(`PRAGMA user_version = ${RUNTIME_SCHEMA_VERSION}`)
    database.exec('COMMIT')
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}
