import type { OpenBotMigration } from "./migration";

export const OWNER_CALLS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS owner_calls (
    call_id TEXT PRIMARY KEY CHECK(length(call_id) > 0),
    source_key TEXT NOT NULL UNIQUE CHECK(length(source_key) > 0),
    owner_member_id TEXT NOT NULL CHECK(length(owner_member_id) > 0),
    agent_id TEXT NOT NULL CHECK(length(agent_id) > 0),
    thread_id TEXT NOT NULL REFERENCES projection_threads(thread_id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    request_id TEXT NOT NULL CHECK(length(request_id) > 0),
    question TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN
      ('ringing', 'claimed', 'declined', 'missed', 'ended', 'confirmed', 'delivered', 'unresolved')),
    claimed_by TEXT,
    claimed_at TEXT,
    decision_receipt TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS owner_calls_owner_status ON owner_calls(owner_member_id, status);
  CREATE INDEX IF NOT EXISTS owner_calls_thread ON owner_calls(thread_id);
  CREATE TABLE IF NOT EXISTS owner_call_settings (
    owner_member_id TEXT PRIMARY KEY CHECK(length(owner_member_id) > 0),
    enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
    agent_ids TEXT NOT NULL,
    quiet_hours TEXT,
    updated_at TEXT NOT NULL
  );
`;

export const OWNER_CALL_TABLES_AFTER_MIGRATION: Record<string, never[]> = {
  owner_call_settings: [],
  owner_calls: [],
};

export const migration: OpenBotMigration = {
  version: 75,
  name: "owner-calls",
  up: (db) => db.exec(OWNER_CALLS_SCHEMA_SQL),
};
