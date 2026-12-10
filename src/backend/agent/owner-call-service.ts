import type { DatabaseSync } from "node:sqlite";
import { isDynamicRecord, isNumber } from "@openbot/contracts/runtime-values";
import { redactSecrets } from "@openbot/logging";
import { Effect } from "effect";
import {
  insertOwnerCall,
  moveOwnerCall,
  type OwnerCallRow,
  type OwnerCallStatus,
  ownerCallById,
  ownerCallBySource,
  ownerCallsWithStatus,
} from "../database/owner-calls";
import { withTransaction } from "../database/sqlite-transaction";

/** The open chat question that a call is about. The question, not the call, owns the decision. */
export interface OwnerCallSource {
  agentId: string;
  /** The public thread id of the question. */
  threadId: string;
  turnId: string;
  requestId: string | number;
  questionId: string;
  question: string;
}

export interface OwnerCall {
  callId: string;
  ownerMemberId: string;
  agentId: string;
  threadId: string;
  turnId: string;
  requestId: string | number;
  questionId: string;
  question: string;
  status: OwnerCallStatus;
  claimedBy: string | null;
  decisionReceipt: string | null;
  expiresAt: string;
  createdAt: string;
}

/** The chat question side: whether it still waits, and how to answer it through its own handler. */
export interface OwnerCallQuestions {
  isOpen(requestId: string | number): boolean;
  answer(requestId: string | number, answers: Record<string, string[]>): Effect.Effect<void, unknown>;
}

export interface OwnerCallServiceOptions {
  database: () => DatabaseSync;
  /** The current server owner. Read at each use: ownership can change while a call rings. */
  ownerMemberId: () => string | null;
  questions: OwnerCallQuestions;
  now: () => Date;
  newId: () => string;
  /** How long a call rings before it is missed. */
  ringMs?: number;
}

export interface OwnerCallDevice {
  memberId: string;
  sessionId: string;
}

export type OwnerCallRefusal =
  | "unknown"
  | "not-owner"
  | "claimed"
  | "missed"
  | "closed"
  | "question-closed"
  | "delivery-failed";

export type OwnerCallResult = { ok: true; call: OwnerCall } | { ok: false; reason: OwnerCallRefusal };

const DEFAULT_RING_MS = 60_000;
const ACTIVE: readonly OwnerCallStatus[] = ["ringing", "claimed"];

function sourceKey(source: Pick<OwnerCallSource, "agentId" | "requestId">): string {
  return `${source.agentId}:${JSON.stringify(source.requestId)}`;
}

function decodeRequestId(json: string): string | number {
  const value = JSON.parse(json);
  return isNumber(value) ? value : String(value);
}

function decodeQuestion(json: string): { id: string; text: string } {
  const value = JSON.parse(json);
  if (isDynamicRecord(value)) return { id: String(value.id ?? ""), text: String(value.text ?? "") };
  return { id: "", text: "" };
}

function toCall(row: OwnerCallRow): OwnerCall {
  const question = decodeQuestion(row.questionJson);
  return {
    callId: row.callId,
    ownerMemberId: row.ownerMemberId,
    agentId: row.agentId,
    threadId: row.threadId,
    turnId: row.turnId,
    requestId: decodeRequestId(row.requestIdJson),
    questionId: question.id,
    question: question.text,
    status: row.status,
    claimedBy: row.claimedBy,
    decisionReceipt: row.decisionReceipt,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}

/**
 * Calls from an agent to its server owner about one open chat question (plan 014, step 1).
 * A call never answers the question by itself: declining, ending or missing it leaves the question
 * open in chat, and a confirmed decision reaches the question through its own handler exactly once.
 */
export class OwnerCallService {
  readonly #options: OwnerCallServiceOptions;

  constructor(options: OwnerCallServiceOptions) {
    this.#options = options;
  }

  get #db(): DatabaseSync {
    return this.#options.database();
  }

  #now(): string {
    return this.#options.now().toISOString();
  }

  /** Marks each ringing call past its time limit as missed. */
  #expire(): void {
    const now = this.#now();
    for (const row of ownerCallsWithStatus(this.#db, ["ringing"])) {
      if (row.expiresAt <= now) moveOwnerCall(this.#db, row.callId, ["ringing"], { status: "missed", updatedAt: now });
    }
  }

  /**
   * Creates the call for an open question, or returns the one that exists. `ring` is false for a
   * repeated request and while the owner is already on another call.
   */
  invite(source: OwnerCallSource): { call: OwnerCall; ring: boolean } | null {
    const ownerMemberId = this.#options.ownerMemberId();
    if (!ownerMemberId) return null;
    this.#expire();
    return withTransaction(this.#db, () => {
      const existing = ownerCallBySource(this.#db, sourceKey(source));
      if (existing) return { call: toCall(existing), ring: false };
      const now = this.#options.now();
      const ringMs = this.#options.ringMs ?? DEFAULT_RING_MS;
      const row: OwnerCallRow = {
        callId: this.#options.newId(),
        sourceKey: sourceKey(source),
        ownerMemberId,
        agentId: source.agentId,
        threadId: source.threadId,
        turnId: source.turnId,
        requestIdJson: JSON.stringify(source.requestId),
        questionJson: JSON.stringify({ id: source.questionId, text: source.question }),
        status: "ringing",
        claimedBy: null,
        claimedAt: null,
        decisionReceipt: null,
        expiresAt: new Date(now.getTime() + ringMs).toISOString(),
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      insertOwnerCall(this.#db, row);
      const onCall = ownerCallsWithStatus(this.#db, ["claimed"], ownerMemberId).length > 0;
      return { call: toCall(row), ring: !onCall };
    });
  }

  call(callId: string): OwnerCall | null {
    const row = ownerCallById(this.#db, callId);
    return row ? toCall(row) : null;
  }

  /** The calls that ring for this owner now. */
  pending(ownerMemberId: string): OwnerCall[] {
    if (ownerMemberId !== this.#options.ownerMemberId()) return [];
    this.#expire();
    return ownerCallsWithStatus(this.#db, ["ringing"], ownerMemberId).map(toCall);
  }

  /** Checks that the member is the current owner and the call is theirs. */
  #owned(callId: string, memberId: string): OwnerCallRow | OwnerCallRefusal {
    this.#expire();
    const row = ownerCallById(this.#db, callId);
    if (!row) return "unknown";
    const owner = this.#options.ownerMemberId();
    if (!owner || owner !== memberId || row.ownerMemberId !== memberId) return "not-owner";
    return row;
  }

  #refusalFor(row: OwnerCallRow): OwnerCallRefusal {
    if (row.status === "claimed") return "claimed";
    if (row.status === "missed") return "missed";
    return "closed";
  }

  #result(callId: string): OwnerCallResult {
    const call = this.call(callId);
    return call ? { ok: true, call } : { ok: false, reason: "unknown" };
  }

  /** The first valid claim wins; every other device sees `claimed`. */
  claim(callId: string, device: OwnerCallDevice): OwnerCallResult {
    const row = this.#owned(callId, device.memberId);
    if (typeof row === "string") return { ok: false, reason: row };
    const now = this.#now();
    const moved = moveOwnerCall(this.#db, callId, ["ringing"], {
      status: "claimed",
      claimedBy: device.sessionId,
      claimedAt: now,
      updatedAt: now,
    });
    if (!moved) return { ok: false, reason: this.#refusalFor(ownerCallById(this.#db, callId) ?? row) };
    return this.#result(callId);
  }

  decline(callId: string, memberId: string): OwnerCallResult {
    return this.#close(callId, memberId, ["ringing"], "declined");
  }

  end(callId: string, memberId: string): OwnerCallResult {
    return this.#close(callId, memberId, ACTIVE, "ended");
  }

  #close(callId: string, memberId: string, from: readonly OwnerCallStatus[], status: OwnerCallStatus): OwnerCallResult {
    const row = this.#owned(callId, memberId);
    if (typeof row === "string") return { ok: false, reason: row };
    if (!moveOwnerCall(this.#db, callId, from, { status, updatedAt: this.#now() })) {
      return { ok: false, reason: this.#refusalFor(row) };
    }
    return this.#result(callId);
  }

  /**
   * Saves the owner's decision, then answers the original question once. A repeated confirmation
   * returns the delivered call. A decision saved before a failed delivery stays `confirmed` for
   * `recover`.
   */
  confirm(callId: string, input: OwnerCallDevice & { decision: string }): Effect.Effect<OwnerCallResult> {
    return Effect.suspend(() => {
      const row = this.#owned(callId, input.memberId);
      if (typeof row === "string") return Effect.succeed<OwnerCallResult>({ ok: false, reason: row });
      if (row.status === "delivered") return Effect.succeed(this.#result(callId));
      if (row.status !== "claimed" || row.claimedBy !== input.sessionId) {
        return Effect.succeed<OwnerCallResult>({ ok: false, reason: this.#refusalFor(row) });
      }
      const now = this.#now();
      if (!this.#options.questions.isOpen(decodeRequestId(row.requestIdJson))) {
        moveOwnerCall(this.#db, callId, ["claimed"], { status: "ended", updatedAt: now });
        return Effect.succeed<OwnerCallResult>({ ok: false, reason: "question-closed" });
      }
      const saved = moveOwnerCall(this.#db, callId, ["claimed"], {
        status: "confirmed",
        decisionReceipt: redactSecrets(input.decision),
        updatedAt: now,
      });
      if (!saved) return Effect.succeed<OwnerCallResult>({ ok: false, reason: "closed" });
      return this.#deliver(callId, input.decision);
    });
  }

  #deliver(callId: string, decision: string): Effect.Effect<OwnerCallResult> {
    return Effect.suspend(() => {
      const row = ownerCallById(this.#db, callId);
      if (!row) return Effect.succeed<OwnerCallResult>({ ok: false, reason: "unknown" });
      const question = decodeQuestion(row.questionJson);
      return this.#options.questions.answer(decodeRequestId(row.requestIdJson), { [question.id]: [decision] }).pipe(
        Effect.map((): OwnerCallResult => {
          moveOwnerCall(this.#db, callId, ["confirmed"], { status: "delivered", updatedAt: this.#now() });
          return this.#result(callId);
        }),
        Effect.catch(() => Effect.succeed<OwnerCallResult>({ ok: false, reason: "delivery-failed" })),
      );
    });
  }

  /**
   * After a restart: a confirmed decision whose question still waits is delivered once. One whose
   * question is gone stays `unresolved` with its receipt, so its thread can show it and nothing
   * answers twice. A call that rang or was live before the restart has ended.
   */
  recover(): Effect.Effect<void> {
    return Effect.suspend(() => {
      const now = this.#now();
      for (const row of ownerCallsWithStatus(this.#db, ACTIVE)) {
        moveOwnerCall(this.#db, row.callId, ACTIVE, {
          status: row.status === "ringing" ? "missed" : "ended",
          updatedAt: now,
        });
      }
      const confirmed = ownerCallsWithStatus(this.#db, ["confirmed"]);
      return Effect.forEach(
        confirmed,
        (row) => {
          if (!this.#options.questions.isOpen(decodeRequestId(row.requestIdJson)) || row.decisionReceipt === null) {
            moveOwnerCall(this.#db, row.callId, ["confirmed"], { status: "unresolved", updatedAt: now });
            return Effect.void;
          }
          return Effect.asVoid(this.#deliver(row.callId, row.decisionReceipt));
        },
        { discard: true },
      );
    });
  }
}
