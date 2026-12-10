import { isBoolean, isDynamicRecord, isOneOf, isString } from "./runtime-values";

/** The public states of a call from an agent to its server owner. */
export const OWNER_CALL_STATES = [
  "ringing",
  "claimed",
  "declined",
  "missed",
  "ended",
  "confirmed",
  "delivered",
  "unresolved",
] as const;

export type OwnerCallState = (typeof OWNER_CALL_STATES)[number];

export const OWNER_CALL_REFUSALS = [
  "unknown",
  "not-owner",
  "claimed",
  "missed",
  "closed",
  "question-closed",
  "delivery-failed",
] as const;

export type OwnerCallRefusal = (typeof OWNER_CALL_REFUSALS)[number];

export const OWNER_CALL_LIMITS = {
  id: 128,
  agentName: 256,
  taskTitle: 512,
  question: 4_000,
  decision: 4_000,
  agents: 256,
  pending: 64,
  timeZone: 128,
} as const;

/**
 * One call as an authorized device sees it. `callId` is opaque; a device reads the current state
 * with it after a reconnect. `claimedHere` is true only on the device session that claimed it.
 * `test` marks a test ring: it stays on the device that asked for it and has no task.
 */
export interface OwnerCallView {
  callId: string;
  agentId: string;
  agentName: string;
  threadId: string;
  taskTitle: string | null;
  question: string;
  state: OwnerCallState;
  expiresAt: string;
  claimedHere: boolean;
  decision: string | null;
  test: boolean;
}

export type OwnerCallResult =
  | { ok: true; call: OwnerCallView }
  | { ok: false; reason: OwnerCallRefusal; call: OwnerCallView | null };

/** Local wall-clock times `HH:MM` in the owner's time zone. An overnight range wraps past midnight. */
export interface OwnerCallQuietHours {
  start: string;
  end: string;
  timeZone: string;
}

/** Off by default. Only the named agents can ring, and none during quiet hours. */
export interface OwnerCallSettings {
  enabled: boolean;
  agentIds: string[];
  quietHours: OwnerCallQuietHours | null;
}

export const DEFAULT_OWNER_CALL_SETTINGS: OwnerCallSettings = { enabled: false, agentIds: [], quietHours: null };

export interface OwnerCallDecisionInput {
  callId: string;
  decision: string;
}

/** `ring` starts a ring (silently while the owner is on another call); `state` changes or clears it. */
export type OwnerCallChange =
  | { kind: "ring"; call: OwnerCallView; silent: boolean }
  | { kind: "state"; call: OwnerCallView };

/** An owner-call change from one server, as the main process sends it to the renderer. */
export interface OwnerCallServerEvent {
  serverId: string;
  change: OwnerCallChange;
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

function invalid(): never {
  throw new Error("Invalid owner call.");
}

function text(value: unknown, maximum: number): string {
  return isString(value) && value.length <= maximum ? value : invalid();
}

function identifier(value: unknown): string {
  return isString(value) && value.length > 0 && value.length <= OWNER_CALL_LIMITS.id ? value : invalid();
}

export function isOwnerCallClock(value: unknown): value is string {
  return isString(value) && CLOCK.test(value);
}

export function isOwnerCallTimeZone(value: unknown): value is string {
  if (!isString(value) || !value.length || value.length > OWNER_CALL_LIMITS.timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function decodeOwnerCallView(value: unknown): OwnerCallView {
  if (!isDynamicRecord(value)) return invalid();
  if (!isOneOf(OWNER_CALL_STATES, value.state)) return invalid();
  if (!isBoolean(value.claimedHere) || !isBoolean(value.test)) return invalid();
  const expiresAt = text(value.expiresAt, 64);
  if (Number.isNaN(Date.parse(expiresAt))) return invalid();
  return {
    callId: identifier(value.callId),
    agentId: identifier(value.agentId),
    agentName: text(value.agentName, OWNER_CALL_LIMITS.agentName),
    threadId: text(value.threadId, OWNER_CALL_LIMITS.id),
    taskTitle: value.taskTitle === null ? null : text(value.taskTitle, OWNER_CALL_LIMITS.taskTitle),
    question: text(value.question, OWNER_CALL_LIMITS.question),
    state: value.state,
    expiresAt,
    claimedHere: value.claimedHere,
    decision: value.decision === null ? null : text(value.decision, OWNER_CALL_LIMITS.decision),
    test: value.test,
  };
}

export function decodeOwnerCallViews(value: unknown): OwnerCallView[] {
  if (!Array.isArray(value) || value.length > OWNER_CALL_LIMITS.pending) return invalid();
  return value.map(decodeOwnerCallView);
}

export function decodeNullableOwnerCallView(value: unknown): OwnerCallView | null {
  return value === null ? null : decodeOwnerCallView(value);
}

export function decodeOwnerCallResult(value: unknown): OwnerCallResult {
  if (!isDynamicRecord(value)) return invalid();
  if (value.ok === true) return { ok: true, call: decodeOwnerCallView(value.call) };
  if (value.ok !== false || !isOneOf(OWNER_CALL_REFUSALS, value.reason)) return invalid();
  return { ok: false, reason: value.reason, call: decodeNullableOwnerCallView(value.call) };
}

export function decodeOwnerCallSettings(value: unknown): OwnerCallSettings {
  if (!isDynamicRecord(value) || !isBoolean(value.enabled)) return invalid();
  const { agentIds, quietHours } = value;
  if (!Array.isArray(agentIds) || agentIds.length > OWNER_CALL_LIMITS.agents) return invalid();
  const agents = [...new Set(agentIds.map(identifier))];
  if (quietHours === null) return { enabled: value.enabled, agentIds: agents, quietHours: null };
  if (
    !isDynamicRecord(quietHours) ||
    !isOwnerCallClock(quietHours.start) ||
    !isOwnerCallClock(quietHours.end) ||
    !isOwnerCallTimeZone(quietHours.timeZone)
  )
    return invalid();
  return {
    enabled: value.enabled,
    agentIds: agents,
    quietHours: { start: quietHours.start, end: quietHours.end, timeZone: quietHours.timeZone },
  };
}

export function decodeOwnerCallId(value: unknown): string {
  return identifier(value);
}

export function decodeOwnerCallDecisionInput(value: unknown): OwnerCallDecisionInput {
  if (!isDynamicRecord(value)) return invalid();
  const decision = text(value.decision, OWNER_CALL_LIMITS.decision);
  if (!decision.trim()) return invalid();
  return { callId: identifier(value.callId), decision };
}

export function decodeOwnerCallChange(value: unknown): OwnerCallChange {
  if (!isDynamicRecord(value)) return invalid();
  if (value.kind === "ring") {
    if (!isBoolean(value.silent)) return invalid();
    return { kind: "ring", call: decodeOwnerCallView(value.call), silent: value.silent };
  }
  if (value.kind === "state") return { kind: "state", call: decodeOwnerCallView(value.call) };
  return invalid();
}

export function decodeOwnerCallServerEvent(value: unknown): OwnerCallServerEvent {
  if (!isDynamicRecord(value) || !isString(value.serverId) || !value.serverId) return invalid();
  return { serverId: value.serverId, change: decodeOwnerCallChange(value.change) };
}

/** True when `at` falls in the quiet hours, read on the owner's clock. Equal start and end mean no quiet hours. */
export function isOwnerCallQuietTime(quietHours: OwnerCallQuietHours | null, at: Date): boolean {
  if (!quietHours || quietHours.start === quietHours.end) return false;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: quietHours.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const hour = parts.find((part) => part.type === "hour")?.value ?? "00";
  const minute = parts.find((part) => part.type === "minute")?.value ?? "00";
  const now = `${hour}:${minute}`;
  return quietHours.start < quietHours.end
    ? now >= quietHours.start && now < quietHours.end
    : now >= quietHours.start || now < quietHours.end;
}
