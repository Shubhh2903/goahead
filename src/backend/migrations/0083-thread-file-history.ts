import type { OpenBotMigration } from "./migration";

export const V83_THREAD_FILE_HISTORY_SQL = `
  CREATE TABLE IF NOT EXISTS thread_file_history (
    thread_id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    paths_json TEXT NOT NULL,
    folders_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS thread_file_history_agent ON thread_file_history(agent_id);
`;

export const migration: OpenBotMigration = {
  version: 83,
  name: "thread-file-history",
  up: (db) => db.exec(V83_THREAD_FILE_HISTORY_SQL),
};
