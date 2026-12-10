import { isBoolean, isDynamicRecord, isOneOf, isString } from "./runtime-values";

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

export interface OwnerCallQuietHours {
  start: string;
  end: string;
  timeZone: string;
}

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

export type OwnerCallChange =
  | { kind: "ring"; call: OwnerCallView; silent: boolean }
  | { kind: "state"; call: OwnerCallView };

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

export const OWNER_CALL_VOICE_LIMITS = {
  sdp: 65_536,
  caption: 100_000,
  reason: 4_000,
  turn: 4_000,
  reply: 8_000,
} as const;

export interface OwnerCallVoiceStart {
  callId: string;
  sdp: string;
}

export interface OwnerCallVoiceStop {
  callId: string;
  voiceId: string;
}

export interface OwnerCallVoiceSession {
  voiceId: string;
  sdp: string;
}

export interface OwnerCallVoiceTurn {
  callId: string;
  text: string;
}

export interface OwnerCallVoiceReply {
  say: string;
  proposal: string | null;
  sent: boolean;
  notice: string | null;
}

export type OwnerCallVoiceEvent =
  | {
      kind: "transcript";
      callId: string;
      voiceId: string;
      role: "user" | "assistant";
      text: string;
      final: boolean;
    }
  | { kind: "proposal"; callId: string; voiceId: string; decision: string }
  | { kind: "ended"; callId: string; voiceId: string; error: string | null };

export interface OwnerCallVoiceServerEvent {
  serverId: string;
  voice: OwnerCallVoiceEvent;
}

export function decodeOwnerCallVoiceStart(value: unknown): OwnerCallVoiceStart {
  if (!isDynamicRecord(value)) return invalid();
  const sdp = text(value.sdp, OWNER_CALL_VOICE_LIMITS.sdp);
  if (!sdp) return invalid();
  return { callId: identifier(value.callId), sdp };
}

export function decodeOwnerCallVoiceStop(value: unknown): OwnerCallVoiceStop {
  if (!isDynamicRecord(value)) return invalid();
  return { callId: identifier(value.callId), voiceId: identifier(value.voiceId) };
}

export function decodeOwnerCallVoiceSession(value: unknown): OwnerCallVoiceSession {
  if (!isDynamicRecord(value)) return invalid();
  const sdp = text(value.sdp, OWNER_CALL_VOICE_LIMITS.sdp);
  if (!sdp) return invalid();
  return { voiceId: identifier(value.voiceId), sdp };
}

export function decodeOwnerCallVoiceTurn(value: unknown): OwnerCallVoiceTurn {
  if (!isDynamicRecord(value)) return invalid();
  const said = text(value.text, OWNER_CALL_VOICE_LIMITS.turn);
  if (!said.trim()) return invalid();
  return { callId: identifier(value.callId), text: said };
}

export function decodeOwnerCallVoiceReply(value: unknown): OwnerCallVoiceReply {
  if (!isDynamicRecord(value) || !isBoolean(value.sent)) return invalid();
  return {
    say: text(value.say, OWNER_CALL_VOICE_LIMITS.reply),
    proposal: value.proposal === null ? null : text(value.proposal, OWNER_CALL_LIMITS.decision),
    sent: value.sent,
    notice: value.notice === null ? null : text(value.notice, OWNER_CALL_VOICE_LIMITS.reason),
  };
}

export function decodeOwnerCallVoiceEvent(value: unknown): OwnerCallVoiceEvent {
  if (!isDynamicRecord(value)) return invalid();
  const callId = identifier(value.callId);
  const voiceId = identifier(value.voiceId);
  if (value.kind === "transcript") {
    if ((value.role !== "user" && value.role !== "assistant") || !isBoolean(value.final)) return invalid();
    const caption = text(value.text, OWNER_CALL_VOICE_LIMITS.caption);
    return { kind: "transcript", callId, voiceId, role: value.role, text: caption, final: value.final };
  }
  if (value.kind === "proposal") {
    const decision = text(value.decision, OWNER_CALL_LIMITS.decision);
    if (!decision.trim()) return invalid();
    return { kind: "proposal", callId, voiceId, decision };
  }
  if (value.kind === "ended") {
    const error = value.error === null ? null : text(value.error, OWNER_CALL_VOICE_LIMITS.reason);
    return { kind: "ended", callId, voiceId, error };
  }
  return invalid();
}

export function decodeOwnerCallVoiceServerEvent(value: unknown): OwnerCallVoiceServerEvent {
  if (!isDynamicRecord(value) || !isString(value.serverId) || !value.serverId) return invalid();
  return { serverId: value.serverId, voice: decodeOwnerCallVoiceEvent(value.voice) };
}
