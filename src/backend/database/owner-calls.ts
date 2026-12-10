import type { DatabaseSync } from "node:sqlite";
import {
  checkedColumn,
  databaseRow,
  databaseRows,
  optionalStringColumn,
  requiredNumberColumn,
  requiredStringColumn,
} from "./database-rows";

export const OWNER_CALL_STATUSES = [
  "ringing",
  "claimed",
  "declined",
  "missed",
  "ended",
  "confirmed",
  "delivered",
  "unresolved",
] as const;

export type OwnerCallStatus = (typeof OWNER_CALL_STATUSES)[number];

export interface OwnerCallRow {
  callId: string;
  sourceKey: string;
  ownerMemberId: string;
  agentId: string;
  threadId: string;
  turnId: string;
  /** The JSON of the provider request id, so a numeric id comes back as a number. */
  requestIdJson: string;
  /** JSON `{ "id": <question id>, "text": <question> }` of the source question. */
  questionJson: string;
  status: OwnerCallStatus;
  claimedBy: string | null;
  claimedAt: string | null;
  decisionReceipt: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

const COLUMNS = `call_id, source_key, owner_member_id, agent_id, thread_id, turn_id, request_id, question, status,
  claimed_by, claimed_at, decision_receipt, expires_at, created_at, updated_at`;

function decode(value: unknown): OwnerCallRow | null {
  const row = databaseRow(value);
  if (!row) return null;
  return {
    callId: requiredStringColumn(row, "call_id"),
    sourceKey: requiredStringColumn(row, "source_key"),
    ownerMemberId: requiredStringColumn(row, "owner_member_id"),
    agentId: requiredStringColumn(row, "agent_id"),
    threadId: requiredStringColumn(row, "thread_id"),
    turnId: requiredStringColumn(row, "turn_id"),
    requestIdJson: requiredStringColumn(row, "request_id"),
    questionJson: requiredStringColumn(row, "question"),
    status: checkedColumn(row, "status", OWNER_CALL_STATUSES),
    claimedBy: optionalStringColumn(row, "claimed_by"),
    claimedAt: optionalStringColumn(row, "claimed_at"),
    decisionReceipt: optionalStringColumn(row, "decision_receipt"),
    expiresAt: requiredStringColumn(row, "expires_at"),
    createdAt: requiredStringColumn(row, "created_at"),
    updatedAt: requiredStringColumn(row, "updated_at"),
  };
}

export function insertOwnerCall(db: DatabaseSync, call: OwnerCallRow): void {
  db.prepare(`INSERT INTO owner_calls (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    call.callId,
    call.sourceKey,
    call.ownerMemberId,
    call.agentId,
    call.threadId,
    call.turnId,
    call.requestIdJson,
    call.questionJson,
    call.status,
    call.claimedBy,
    call.claimedAt,
    call.decisionReceipt,
    call.expiresAt,
    call.createdAt,
    call.updatedAt,
  );
}

export function ownerCallById(db: DatabaseSync, callId: string): OwnerCallRow | null {
  return decode(db.prepare(`SELECT ${COLUMNS} FROM owner_calls WHERE call_id = ?`).get(callId));
}

export function ownerCallBySource(db: DatabaseSync, sourceKey: string): OwnerCallRow | null {
  return decode(db.prepare(`SELECT ${COLUMNS} FROM owner_calls WHERE source_key = ?`).get(sourceKey));
}

export function ownerCallsWithStatus(
  db: DatabaseSync,
  statuses: readonly OwnerCallStatus[],
  ownerMemberId?: string,
): OwnerCallRow[] {
  const rows = databaseRows(
    db
      .prepare(
        `SELECT ${COLUMNS} FROM owner_calls
         WHERE status IN (SELECT value FROM json_each(?)) AND (? IS NULL OR owner_member_id = ?)
         ORDER BY created_at, call_id`,
      )
      .all(JSON.stringify(statuses), ownerMemberId ?? null, ownerMemberId ?? null),
  );
  return rows.flatMap((row) => decode(row) ?? []);
}

/**
 * Moves a call from one of `from` to a new state. Returns false when another writer moved it first,
 * which makes a claim atomic: the first device wins and the next one sees `false`.
 */
export function moveOwnerCall(
  db: DatabaseSync,
  callId: string,
  from: readonly OwnerCallStatus[],
  change: Partial<Pick<OwnerCallRow, "status" | "claimedBy" | "claimedAt" | "decisionReceipt">> & { updatedAt: string },
): boolean {
  const result = db
    .prepare(
      `UPDATE owner_calls SET
         status = COALESCE(?, status),
         claimed_by = CASE WHEN ? THEN ? ELSE claimed_by END,
         claimed_at = CASE WHEN ? THEN ? ELSE claimed_at END,
         decision_receipt = CASE WHEN ? THEN ? ELSE decision_receipt END,
         updated_at = ?
       WHERE call_id = ? AND status IN (SELECT value FROM json_each(?))`,
    )
    .run(
      change.status ?? null,
      change.claimedBy !== undefined ? 1 : 0,
      change.claimedBy ?? null,
      change.claimedAt !== undefined ? 1 : 0,
      change.claimedAt ?? null,
      change.decisionReceipt !== undefined ? 1 : 0,
      change.decisionReceipt ?? null,
      change.updatedAt,
      callId,
      JSON.stringify(from),
    );
  return Number(result.changes) === 1;
}

/** The title of the call's thread, or null when it has none. */
export function ownerCallThreadTitle(db: DatabaseSync, threadId: string): string | null {
  const row = databaseRow(db.prepare("SELECT title FROM projection_threads WHERE thread_id = ?").get(threadId));
  const title = row ? optionalStringColumn(row, "title") : null;
  return title?.trim() ? title : null;
}

export interface OwnerCallSettingsRow {
  enabled: boolean;
  /** JSON array of agent ids. */
  agentIdsJson: string;
  /** JSON `{ start, end, timeZone }`, or null for no quiet hours. */
  quietHoursJson: string | null;
}

export function ownerCallSettingsRow(db: DatabaseSync, ownerMemberId: string): OwnerCallSettingsRow | null {
  const row = databaseRow(
    db
      .prepare("SELECT enabled, agent_ids, quiet_hours FROM owner_call_settings WHERE owner_member_id = ?")
      .get(ownerMemberId),
  );
  if (!row) return null;
  return {
    enabled: requiredNumberColumn(row, "enabled") === 1,
    agentIdsJson: requiredStringColumn(row, "agent_ids"),
    quietHoursJson: optionalStringColumn(row, "quiet_hours"),
  };
}

export function saveOwnerCallSettingsRow(
  db: DatabaseSync,
  ownerMemberId: string,
  settings: OwnerCallSettingsRow,
  updatedAt: string,
): void {
  db.prepare(
    `INSERT INTO owner_call_settings (owner_member_id, enabled, agent_ids, quiet_hours, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(owner_member_id) DO UPDATE SET
       enabled = excluded.enabled, agent_ids = excluded.agent_ids, quiet_hours = excluded.quiet_hours,
       updated_at = excluded.updated_at`,
  ).run(ownerMemberId, settings.enabled ? 1 : 0, settings.agentIdsJson, settings.quietHoursJson, updatedAt);
}
