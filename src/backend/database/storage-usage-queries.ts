import type { DatabaseSync } from "node:sqlite";
import { databaseRow, databaseRows, requiredNumberColumn, requiredStringColumn } from "./database-rows";

export interface StorageThread {
  threadId: string;
  agentId: string;
  title: string;
}

export interface StorageThreadSize {
  messageCount: number;
  bytes: number;
}

export interface StoragePlacement {
  attachmentId: string;
  threadId: string;
  messageId: string;
  createdAt: string;
}

const STORAGE_PLACEMENT_PAGE = 500;

/**
 * The thread key of a Slack reply context, `REPLY_CONTEXT_KEY` in `messaging/messaging-store.ts`.
 * Written again here: the database modules do not import the messaging ones.
 */
const REPLY_CONTEXT_THREAD_KEY = "goahead:auto-reply";

/**
 * Agent chats only. A channel context thread and a Slack reply context are internal: the user never
 * sees them as a chat.
 */
export function storageThreads(db: DatabaseSync, agentId?: string, threadId?: string): StorageThread[] {
  const agentFilter = agentId === undefined ? "" : "AND agent_id = ?";
  const threadFilter = threadId === undefined ? "" : "AND thread_id = ?";
  const statement = db.prepare(
    `SELECT thread_id, agent_id, title FROM projection_threads
     WHERE thread_id NOT IN (SELECT thread_id FROM projection_channel_contexts)
       AND thread_id NOT IN (SELECT thread_id FROM projection_messaging_threads WHERE thread_key = ?) ${agentFilter} ${threadFilter}
     ORDER BY thread_id`,
  );
  return databaseRows(
    statement.all(REPLY_CONTEXT_THREAD_KEY, ...[agentId, threadId].filter((value) => value !== undefined)),
  ).map((row) => ({
    threadId: requiredStringColumn(row, "thread_id"),
    agentId: requiredStringColumn(row, "agent_id"),
    title: requiredStringColumn(row, "title"),
  }));
}

export function storageThreadSize(db: DatabaseSync, threadId: string): StorageThreadSize {
  const row = databaseRow(
    db
      .prepare(
        `SELECT COUNT(*) AS message_count, COALESCE(SUM(length(CAST(message_json AS BLOB))), 0) AS bytes
         FROM projection_thread_messages WHERE thread_id = ?`,
      )
      .get(threadId),
  );
  if (!row) return { messageCount: 0, bytes: 0 };
  return { messageCount: requiredNumberColumn(row, "message_count"), bytes: requiredNumberColumn(row, "bytes") };
}

export function storagePlacementPage(
  db: DatabaseSync,
  afterId: string,
  threadId?: string,
  limit = STORAGE_PLACEMENT_PAGE,
): { placements: StoragePlacement[]; nextId: string | null } {
  const upperBound = threadId === undefined ? [] : [`${threadId};`];
  const rows = databaseRows(
    db
      .prepare(
        `SELECT attachment_id, owner_id, created_at FROM projection_attachments
         WHERE owner_kind = 'thread-message' AND attachment_id > ? ${threadId === undefined ? "" : "AND attachment_id < ?"}
         ORDER BY attachment_id LIMIT ?`,
      )
      .all(afterId, ...upperBound, limit),
  );
  const placements: StoragePlacement[] = [];
  for (const row of rows) {
    const rowId = requiredStringColumn(row, "attachment_id");
    const ownerId = requiredStringColumn(row, "owner_id");
    const separator = ownerId.indexOf(":");
    if (separator <= 0 || !rowId.startsWith(`${ownerId}:`)) continue;
    const attachmentId = rowId.slice(ownerId.length + 1);
    const messageId = ownerId.slice(separator + 1);
    if (!attachmentId || !messageId) continue;
    placements.push({
      attachmentId,
      threadId: ownerId.slice(0, separator),
      messageId,
      createdAt: requiredStringColumn(row, "created_at"),
    });
  }
  const last = rows.at(-1);
  return { placements, nextId: rows.length < limit || !last ? null : requiredStringColumn(last, "attachment_id") };
}

export function attachmentThreadAgentIds(db: DatabaseSync, attachmentId: string): string[] {
  const suffix = `:${attachmentId}`;
  return databaseRows(
    db
      .prepare(
        `SELECT DISTINCT thread.agent_id FROM projection_attachments AS placed
         JOIN projection_threads AS thread
           ON thread.thread_id = substr(placed.owner_id, 1, instr(placed.owner_id, ':') - 1)
         WHERE placed.owner_kind = 'thread-message' AND substr(placed.attachment_id, ?) = ?
           AND placed.attachment_id = placed.owner_id || ?
           AND thread.thread_id NOT IN (SELECT thread_id FROM projection_channel_contexts)
           AND thread.thread_id NOT IN (SELECT thread_id FROM projection_messaging_threads WHERE thread_key = ?)`,
      )
      .all(-suffix.length, suffix, suffix, REPLY_CONTEXT_THREAD_KEY),
  ).map((row) => requiredStringColumn(row, "agent_id"));
}
