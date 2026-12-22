import type { OpenBotMigration } from "./migration";

export const migration: OpenBotMigration = {
  version: 93,
  name: "workflow-regression-cases",
  up: (db) =>
    db.exec(`
      CREATE TABLE IF NOT EXISTS workflow_cases (
        workflow_id TEXT NOT NULL REFERENCES workflows(workflow_id) ON DELETE CASCADE,
        case_id TEXT NOT NULL CHECK(length(case_id) BETWEEN 1 AND 128),
        revision INTEGER NOT NULL CHECK(revision >= 1),
        payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(CAST(payload_json AS BLOB)) <= 32768),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (workflow_id, case_id)
      );
    `),
};
