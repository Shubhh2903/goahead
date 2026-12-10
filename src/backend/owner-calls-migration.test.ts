// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { OWNER_CALL_TABLES_AFTER_MIGRATION } from "./migrations/0075-owner-calls";
import { migrateOpenBotDatabase } from "./openbot-database-schema";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function databaseAt(version: number): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  migrateUpTo(db, version);
  return db;
}

function migrateUpTo(db: DatabaseSync, version: number): void {
  db.exec(`CREATE TEMP TRIGGER stop_at_version BEFORE INSERT ON schema_migrations WHEN new.version > ${version}
    BEGIN SELECT RAISE(ABORT, 'fixture stop'); END;`);
  expect(() => migrateOpenBotDatabase(db)).toThrow(`migration to version ${version + 1} failed`);
  db.exec("DROP TRIGGER stop_at_version");
}

function seed(db: DatabaseSync): void {
  db.prepare(`INSERT INTO projection_threads
    (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence)
    VALUES ('thread-mira', 'mira', 'Weekly sales 界"\\', NULL, '2026-12-01', '2026-12-01', 1)`).run();
}

function contents(db: DatabaseSync): Record<string, unknown[]> {
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'
       AND name <> 'schema_migrations' AND name NOT LIKE 'agent_memory_search%' ORDER BY name`,
    )
    .all()
    .map((row) => String(row.name));
  return Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM "${table}"`).all()]));
}

function ownerCallTables(db: DatabaseSync) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE name LIKE 'owner_call%' AND type='table' ORDER BY name")
    .all();
}

function expectHealthy(db: DatabaseSync): void {
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({ version: 75 });
  expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
}

const insertCall = `INSERT INTO owner_calls
  (call_id, source_key, owner_member_id, agent_id, thread_id, turn_id, request_id, question,
   status, expires_at, created_at, updated_at)
  VALUES (?, ?, 'member-owner', 'mira', ?, 'turn-1', 'request-1', 'Which total?', ?, '2026-12-10T10:05:00.000Z',
   '2026-12-10T10:00:00.000Z', '2026-12-10T10:00:00.000Z')`;

describe("owner calls migration", () => {
  it("adds an empty owner_calls table and keeps every row of version 74", () => {
    const db = databaseAt(74);
    seed(db);
    const before = contents(db);
    migrateOpenBotDatabase(db);
    expect(contents(db)).toEqual({ ...before, ...OWNER_CALL_TABLES_AFTER_MIGRATION });
    expectHealthy(db);
  });

  it("builds the same table on a new database", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    migrateOpenBotDatabase(db);
    expect(ownerCallTables(db)).toEqual([{ name: "owner_call_settings" }, { name: "owner_calls" }]);
    expectHealthy(db);
  });

  it("rolls back the table and the marker after a late failure, then retries", () => {
    const db = databaseAt(74);
    seed(db);
    const before = contents(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version=75
      BEGIN SELECT RAISE(ABORT, 'late failure'); END;`);
    expect(() => migrateOpenBotDatabase(db)).toThrow("migration to version 75 failed");
    expect(contents(db)).toEqual(before);
    expect(ownerCallTables(db)).toEqual([]);
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.exec("DROP TRIGGER fail_marker");
    migrateOpenBotDatabase(db);
    expect(contents(db)).toEqual({ ...before, ...OWNER_CALL_TABLES_AFTER_MIGRATION });
    expectHealthy(db);
  });

  it("rejects newer and incomplete migration histories before it creates the table", () => {
    const db = databaseAt(74);
    seed(db);
    const before = contents(db);
    db.exec("INSERT INTO schema_migrations VALUES(76,'now')");
    expect(() => migrateOpenBotDatabase(db)).toThrow("newer than this application supports");
    db.exec("DELETE FROM schema_migrations WHERE version=76; DELETE FROM schema_migrations WHERE version=20");
    expect(() => migrateOpenBotDatabase(db)).toThrow("missing version 20");
    expect(contents(db)).toEqual(before);
    expect(ownerCallTables(db)).toEqual([]);
  });

  it("refuses an unknown thread, an empty id, an unknown status or a second call for one request", () => {
    const db = databaseAt(74);
    seed(db);
    migrateOpenBotDatabase(db);
    const insert = db.prepare(insertCall);
    expect(() => insert.run("call-1", "mira:request-1", "thread-unknown", "ringing")).toThrow(
      "FOREIGN KEY constraint failed",
    );
    expect(() => insert.run("", "mira:request-1", "thread-mira", "ringing")).toThrow("CHECK constraint failed");
    expect(() => insert.run("call-1", "mira:request-1", "thread-mira", "answered")).toThrow("CHECK constraint failed");
    insert.run("call-1", "mira:request-1", "thread-mira", "ringing");
    expect(() => insert.run("call-2", "mira:request-1", "thread-mira", "ringing")).toThrow("UNIQUE constraint failed");
    expectHealthy(db);
  });

  it("keeps one settings row per owner and refuses an empty owner or an unknown switch value", () => {
    const db = databaseAt(74);
    migrateOpenBotDatabase(db);
    const insert = db.prepare(
      "INSERT INTO owner_call_settings (owner_member_id, enabled, agent_ids, quiet_hours, updated_at) VALUES (?, ?, '[]', NULL, 'now')",
    );
    expect(() => insert.run("", 0)).toThrow("CHECK constraint failed");
    expect(() => insert.run("member-owner", 2)).toThrow("CHECK constraint failed");
    insert.run("member-owner", 1);
    expect(() => insert.run("member-owner", 0)).toThrow("UNIQUE constraint failed");
    expectHealthy(db);
  });

  it("goes with its thread", () => {
    const db = databaseAt(74);
    seed(db);
    migrateOpenBotDatabase(db);
    db.prepare(insertCall).run("call-1", "mira:request-1", "thread-mira", "ringing");
    db.prepare("DELETE FROM projection_threads WHERE thread_id='thread-mira'").run();
    expect(db.prepare("SELECT * FROM owner_calls").all()).toEqual([]);
    expectHealthy(db);
  });
});
