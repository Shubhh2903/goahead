import type { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_OWNER_CALL_SETTINGS,
  decodeOwnerCallSettings,
  isOwnerCallQuietTime,
  type OwnerCallSettings,
  type OwnerCallView,
} from "@openbot/contracts/ipc";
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
  ownerCallSettingsRow,
  ownerCallsWithStatus,
  ownerCallThreadTitle,
  saveOwnerCallSettingsRow,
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
  /** The shown name of an agent, or null when the agent is gone. */
  agentName?: (agentId: string) => string | null;
}

/** A new ring (silent while the owner is on another call), or a changed call that clears or updates rings. */
export type OwnerCallServiceChange =
  | { kind: "ring"; call: OwnerCall; silent: boolean }
  | { kind: "state"; call: OwnerCall };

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
const TEST_AGENT_ID = "owner-call-test";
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
  readonly #listeners = new Set<(change: OwnerCallServiceChange) => void>();

  constructor(options: OwnerCallServiceOptions) {
    this.#options = options;
  }

  get #db(): DatabaseSync {
    return this.#options.database();
  }

  #now(): string {
    return this.#options.now().toISOString();
  }

  /** Listens for new rings and for changed calls. Returns the function that stops it. */
  subscribe(listener: (change: OwnerCallServiceChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(change: OwnerCallServiceChange): void {
    for (const listener of this.#listeners) listener(change);
  }

  /** Moves a call like `moveOwnerCall`, and tells the listeners when it moved. */
  #move(callId: string, from: readonly OwnerCallStatus[], change: Parameters<typeof moveOwnerCall>[3]): boolean {
    if (!moveOwnerCall(this.#db, callId, from, change)) return false;
    const call = this.call(callId);
    if (call) this.#emit({ kind: "state", call });
    return true;
  }

  /** Marks each ringing call past its time limit as missed. */
  #expire(): void {
    const now = this.#now();
    for (const row of ownerCallsWithStatus(this.#db, ["ringing"])) {
      if (row.expiresAt <= now) this.#move(row.callId, ["ringing"], { status: "missed", updatedAt: now });
    }
  }

  /** The current owner's settings. Calls are off until that owner turns them on. */
  settings(): OwnerCallSettings {
    const owner = this.#options.ownerMemberId();
    const row = owner ? ownerCallSettingsRow(this.#db, owner) : null;
    if (!row) return { ...DEFAULT_OWNER_CALL_SETTINGS, agentIds: [] };
    try {
      return decodeOwnerCallSettings({
        enabled: row.enabled,
        agentIds: JSON.parse(row.agentIdsJson),
        quietHours: row.quietHoursJson === null ? null : JSON.parse(row.quietHoursJson),
      });
    } catch {
      return { ...DEFAULT_OWNER_CALL_SETTINGS, agentIds: [] };
    }
  }

  /** Saves the settings of the current owner. Null when the member is not the current owner. */
  setSettings(memberId: string, settings: OwnerCallSettings): OwnerCallSettings | null {
    if (memberId !== this.#options.ownerMemberId()) return null;
    saveOwnerCallSettingsRow(
      this.#db,
      memberId,
      {
        enabled: settings.enabled,
        agentIdsJson: JSON.stringify(settings.agentIds),
        quietHoursJson: settings.quietHours === null ? null : JSON.stringify(settings.quietHours),
      },
      this.#now(),
    );
    return this.settings();
  }

  /** True when the owner lets this agent ring now. */
  #mayRing(agentId: string): boolean {
    const settings = this.settings();
    return (
      settings.enabled &&
      settings.agentIds.includes(agentId) &&
      !isOwnerCallQuietTime(settings.quietHours, this.#options.now())
    );
  }

  /** A call as the device with this session sees it. */
  view(call: OwnerCall, sessionId: string | null): OwnerCallView {
    return {
      callId: call.callId,
      agentId: call.agentId,
      agentName: this.#options.agentName?.(call.agentId) ?? call.agentId,
      threadId: call.threadId,
      taskTitle: ownerCallThreadTitle(this.#db, call.threadId),
      question: call.question,
      state: call.status,
      expiresAt: call.expiresAt,
      claimedHere: sessionId !== null && call.claimedBy === sessionId,
      decision: call.decisionReceipt,
      test: false,
    };
  }

  /**
   * A test ring for the device that asks: it is not saved, reaches no other device and has no task.
   * Null when the member is not the current owner.
   */
  testRing(memberId: string): OwnerCallView | null {
    if (memberId !== this.#options.ownerMemberId()) return null;
    const now = this.#options.now();
    return {
      callId: `test-${this.#options.newId()}`,
      agentId: TEST_AGENT_ID,
      agentName: "",
      threadId: "",
      taskTitle: null,
      question: "",
      state: "ringing",
      expiresAt: new Date(now.getTime() + (this.#options.ringMs ?? DEFAULT_RING_MS)).toISOString(),
      claimedHere: false,
      decision: null,
      test: true,
    };
  }

  /**
   * Creates the call for an open question, or returns the one that exists. `ring` is false for a
   * repeated request and while the owner is already on another call.
   */
  invite(source: OwnerCallSource): { call: OwnerCall; ring: boolean } | null {
    const ownerMemberId = this.#options.ownerMemberId();
    if (!ownerMemberId || !this.#mayRing(source.agentId)) return null;
    this.#expire();
    const invited = withTransaction(this.#db, () => {
      const existing = ownerCallBySource(this.#db, sourceKey(source));
      if (existing) return { call: toCall(existing), ring: false, created: false };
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
      return { call: toCall(row), ring: !onCall, created: true };
    });
    if (invited.created) this.#emit({ kind: "ring", call: invited.call, silent: !invited.ring });
    return { call: invited.call, ring: invited.ring };
  }

  call(callId: string): OwnerCall | null {
    const row = ownerCallById(this.#db, callId);
    return row ? toCall(row) : null;
  }

  /** The calls that ring for this owner now. */
  pending(ownerMemberId: string): OwnerCall[] {
    if (ownerMemberId !== this.#options.ownerMemberId()) return [];
    this.#expire();
    return ownerCallsWithStatus(this.#db, ["ringing"], ownerMemberId)
      .filter((row) => this.#questionOpen(row))
      .map(toCall);
  }

  /** False, after it ends the call, when the call's question no longer waits (chat answered it). */
  #questionOpen(row: OwnerCallRow): boolean {
    if (this.#options.questions.isOpen(decodeRequestId(row.requestIdJson))) return true;
    this.#move(row.callId, ACTIVE, { status: "ended", updatedAt: this.#now() });
    return false;
  }

  /** The question was answered or went away: its ring or live call ends; nothing else changes. */
  questionClosed(requestId: string | number): void {
    const json = JSON.stringify(requestId);
    const now = this.#now();
    for (const row of ownerCallsWithStatus(this.#db, ACTIVE)) {
      if (row.requestIdJson === json) this.#move(row.callId, ACTIVE, { status: "ended", updatedAt: now });
    }
  }

  /** A device session ended (sign-out, closed window, lost connection): its live call ends. */
  releaseSession(sessionId: string): void {
    const now = this.#now();
    for (const row of ownerCallsWithStatus(this.#db, ["claimed"])) {
      if (row.claimedBy === sessionId) this.#move(row.callId, ["claimed"], { status: "ended", updatedAt: now });
    }
  }

  /**
   * After an owner change or the end of the owner's access: every ring and call of a member who is
   * not the current owner stops. The question stays open in chat.
   */
  enforceOwner(): void {
    const owner = this.#options.ownerMemberId();
    const now = this.#now();
    for (const row of ownerCallsWithStatus(this.#db, ACTIVE)) {
      if (row.ownerMemberId === owner) continue;
      this.#move(row.callId, [row.status], {
        status: row.status === "ringing" ? "missed" : "ended",
        updatedAt: now,
      });
    }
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
    if (row.status === "ringing" && !this.#questionOpen(row)) return { ok: false, reason: "question-closed" };
    const now = this.#now();
    const moved = this.#move(callId, ["ringing"], {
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
    if (!this.#move(callId, from, { status, updatedAt: this.#now() })) {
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
        this.#move(callId, ["claimed"], { status: "ended", updatedAt: now });
        return Effect.succeed<OwnerCallResult>({ ok: false, reason: "question-closed" });
      }
      const saved = this.#move(callId, ["claimed"], {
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
          this.#move(callId, ["confirmed"], { status: "delivered", updatedAt: this.#now() });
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
        this.#move(row.callId, ACTIVE, {
          status: row.status === "ringing" ? "missed" : "ended",
          updatedAt: now,
        });
      }
      const confirmed = ownerCallsWithStatus(this.#db, ["confirmed"]);
      return Effect.forEach(
        confirmed,
        (row) => {
          if (!this.#options.questions.isOpen(decodeRequestId(row.requestIdJson)) || row.decisionReceipt === null) {
            this.#move(row.callId, ["confirmed"], { status: "unresolved", updatedAt: now });
            return Effect.void;
          }
          return Effect.asVoid(this.#deliver(row.callId, row.decisionReceipt));
        },
        { discard: true },
      );
    });
  }
}
