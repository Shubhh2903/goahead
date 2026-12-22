// @vitest-environment node

import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDatabaseAtVersion,
  healthProblems,
  latestAppliedVersion,
  openHarnessDatabase,
  query,
  readTableRows,
  releasedDatabaseCases,
  seedEveryTable,
} from "./migration-harness";
import { migration } from "./migrations/0093-workflow-regression-cases";
import { LATEST_SCHEMA_VERSION, migrateOpenBotDatabase, NewerDatabaseError } from "./openbot-database-schema";

const VERSION = migration.version;
const COLUMNS = ["workflow_id", "case_id", "revision", "payload_json", "created_at", "updated_at"];
const SOURCES = new Set([VERSION - 1]);
for (const released of releasedDatabaseCases()) {
  const version = released.migrations.at(-1);
  if (version && version >= 8 && version < VERSION) SOURCES.add(version);
}

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function open(version?: number): DatabaseSync {
  const db = openHarnessDatabase();
  databases.push(db);
  if (version !== undefined) {
    buildDatabaseAtVersion(db, version);
    seedEveryTable(db);
    migrateOpenBotDatabase(db, { throughVersion: VERSION - 1 });
  }
  return db;
}

function expectHealthy(db: DatabaseSync): void {
  expect(latestAppliedVersion(db)).toBe(VERSION);
  expect(query(db, "PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
  expect(healthProblems(db)).toEqual([]);
}

describe("workflow regression cases migration", () => {
  it.each([...SOURCES])("keeps all data from schema %i and starts with no case", (version) => {
    const db = open(version);
    const expected = readTableRows(db);
    expected.set("workflow_cases", { columns: COLUMNS, rows: [] });
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expect(readTableRows(db)).toEqual(expected);
    expectHealthy(db);
  });

  it("rolls back the table if the marker fails and permits a retry", () => {
    const db = open(VERSION - 1);
    const before = readTableRows(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version=${VERSION}
      BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;`);
    expect(() => migrateOpenBotDatabase(db)).toThrow(`migration to version ${VERSION} failed`);
    expect(latestAppliedVersion(db)).toBe(VERSION - 1);
    expect(query(db, "SELECT name FROM sqlite_master WHERE tbl_name = 'workflow_cases'")).toEqual([]);
    expect(readTableRows(db)).toEqual(before);
    expect(query(db, "PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
    db.exec("DROP TRIGGER fail_marker");
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expect(query(db, "SELECT * FROM workflow_cases")).toEqual([]);
    expectHealthy(db);
  });

  it("refuses a downgrade and an incomplete history before it changes the database", () => {
    const db = open(VERSION - 1);
    const before = readTableRows(db);
    db.prepare("INSERT INTO schema_migrations VALUES (?, 'now')").run(LATEST_SCHEMA_VERSION + 1);
    expect(() => migrateOpenBotDatabase(db)).toThrow(NewerDatabaseError);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(LATEST_SCHEMA_VERSION + 1);
    db.exec("DELETE FROM schema_migrations WHERE version = 20");
    expect(() => migrateOpenBotDatabase(db)).toThrow("missing version 20");
    expect(readTableRows(db)).toEqual(before);
  });

  it("limits each case, removes only the cases of a deleted workflow and keeps cases when it runs again", () => {
    const db = open();
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    db.exec(`
      INSERT INTO workflows (workflow_id, title, graph_revision, created_at, updated_at)
        VALUES ('workflow-1', 'Triage', 2, '2026-12-01', '2026-12-01'),
               ('workflow-2', 'Digest', 0, '2026-12-01', '2026-12-01');
    `);
    const insert = db.prepare("INSERT INTO workflow_cases VALUES (?, ?, ?, ?, '2026-12-22', '2026-12-22')");
    insert.run("workflow-1", "case-1", 1, '{"name":"緊急"}');
    insert.run("workflow-2", "case-1", 1, "{}");
    expect(() => insert.run("workflow-1", "case-1", 1, "{}")).toThrow("UNIQUE");
    expect(() => insert.run("workflow-1", "case-2", 1, "{")).toThrow("CHECK");
    expect(() => insert.run("workflow-1", "case-2", 0, "{}")).toThrow("CHECK");
    expect(() => insert.run("workflow-1", "case-2", 1, JSON.stringify("界".repeat(11_000)))).toThrow("CHECK");
    expect(() => insert.run("missing", "case-2", 1, "{}")).toThrow("FOREIGN KEY");
    const before = readTableRows(db);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(VERSION);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expect(readTableRows(db)).toEqual(before);
    db.exec("DELETE FROM workflows WHERE workflow_id = 'workflow-1'");
    expect(query(db, "SELECT workflow_id, case_id FROM workflow_cases")).toEqual([
      { workflow_id: "workflow-2", case_id: "case-1" },
    ]);
    expectHealthy(db);
  });
});
