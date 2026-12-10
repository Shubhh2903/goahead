import { describe, expect, it } from "vitest";
import {
  decodeOwnerCallDecisionInput,
  decodeOwnerCallResult,
  decodeOwnerCallSettings,
  isOwnerCallQuietTime,
  OWNER_CALL_LIMITS,
  type OwnerCallView,
} from "../ipc-owner-calls";
import { teamCapabilitiesForProtocol } from "./current";
import { optionalTeamEvent } from "./optional-events";
import { optionalRouteCodec } from "./optional-routes";
import {
  OWNER_CALL_EVENT,
  OWNER_CALL_VOICE_EVENT,
  OWNER_CALLS_CAPABILITY,
  OWNER_CALLS_ROUTES,
  ownerCallEvent,
} from "./owner-calls-v1";

const call: OwnerCallView = {
  callId: "call-1",
  agentId: "mira",
  agentName: "Mira",
  threadId: "thread-mira",
  taskTitle: "Weekly sales report",
  question: "Which total should I use in the weekly report?",
  state: "ringing",
  expiresAt: "2026-12-10T10:01:00.000Z",
  claimedHere: false,
  decision: null,
  test: false,
};

describe("owner-calls-v1", () => {
  it("is a protocol 10 capability and stays out of the frozen protocol 9 list", () => {
    expect(teamCapabilitiesForProtocol(10)).toContain(OWNER_CALLS_CAPABILITY);
    expect(teamCapabilitiesForProtocol(9)).not.toContain(OWNER_CALLS_CAPABILITY);
    expect(teamCapabilitiesForProtocol(9)).toContain("live-voice-v1");
  });

  it("registers a bounded codec for every route", () => {
    for (const path of Object.values(OWNER_CALLS_ROUTES)) expect(optionalRouteCodec(path)).toBeDefined();
    const claim = optionalRouteCodec(OWNER_CALLS_ROUTES.claim);
    expect(claim?.request({ callId: "call-1" })).toEqual({ callId: "call-1" });
    expect(() => claim?.request({ callId: "x".repeat(OWNER_CALL_LIMITS.id + 1) })).toThrow();
    expect(claim?.response(200, { ok: true, call })).toEqual({ ok: true, call });
    expect(claim?.response(409, { error: "Taken" })).toEqual({ error: "Taken" });
    expect(() => claim?.response(200, { ok: true, call: { ...call, state: "answered" } })).toThrow();
    const confirm = optionalRouteCodec(OWNER_CALLS_ROUTES.confirm);
    expect(() =>
      confirm?.request({ callId: "call-1", decision: "x".repeat(OWNER_CALL_LIMITS.decision + 1) }),
    ).toThrow();
    const state = optionalRouteCodec(OWNER_CALLS_ROUTES.state);
    expect(state?.response(200, { call: null })).toEqual({ call: null });
  });

  it("decodes a refusal with the current call state, so a stale ring can show it", () => {
    const stale = { ok: false, reason: "claimed", call: { ...call, state: "claimed" } };
    expect(decodeOwnerCallResult(stale)).toEqual(stale);
    expect(() => decodeOwnerCallResult({ ok: false, reason: "busy", call: null })).toThrow();
  });

  it("refuses an empty decision and keeps a bounded decision", () => {
    expect(() => decodeOwnerCallDecisionInput({ callId: "call-1", decision: "  " })).toThrow();
    expect(decodeOwnerCallDecisionInput({ callId: "call-1", decision: "Use net sales" })).toEqual({
      callId: "call-1",
      decision: "Use net sales",
    });
  });

  it("decodes the ring and state events and fails closed on a malformed one", () => {
    expect(ownerCallEvent({ type: "live-voice" })).toBeNull();
    const ring = { type: OWNER_CALL_EVENT, change: { kind: "ring", call, silent: false } };
    expect(ownerCallEvent(ring)).toEqual(ring);
    const cleared = { type: OWNER_CALL_EVENT, change: { kind: "state", call: { ...call, state: "claimed" } } };
    expect(ownerCallEvent(cleared)).toEqual(cleared);
    expect(() => ownerCallEvent({ type: OWNER_CALL_EVENT, change: { kind: "ring", call } })).toThrow();
    expect(() =>
      ownerCallEvent({
        type: OWNER_CALL_EVENT,
        change: { kind: "state", call: { ...call, question: "x".repeat(OWNER_CALL_LIMITS.question + 1) } },
      }),
    ).toThrow();
  });

  it("keeps the owner's time zone with the quiet hours and refuses an unknown zone or clock", () => {
    const settings = {
      enabled: true,
      agentIds: ["mira", "mira", "ada"],
      quietHours: { start: "22:00", end: "07:00", timeZone: "Asia/Kolkata" },
    };
    expect(decodeOwnerCallSettings(settings)).toEqual({ ...settings, agentIds: ["mira", "ada"] });
    expect(() =>
      decodeOwnerCallSettings({ ...settings, quietHours: { ...settings.quietHours, timeZone: "Mars/Base" } }),
    ).toThrow();
    expect(() =>
      decodeOwnerCallSettings({ ...settings, quietHours: { ...settings.quietHours, start: "24:00" } }),
    ).toThrow();
  });

  it("reads quiet hours on the owner's clock, also across midnight", () => {
    const overnight = { start: "22:00", end: "07:00", timeZone: "Asia/Kolkata" };
    expect(isOwnerCallQuietTime(overnight, new Date("2026-12-10T17:00:00Z"))).toBe(true);
    expect(isOwnerCallQuietTime(overnight, new Date("2026-12-10T02:00:00Z"))).toBe(false);
    const day = { start: "09:00", end: "17:00", timeZone: "UTC" };
    expect(isOwnerCallQuietTime(day, new Date("2026-12-10T09:00:00Z"))).toBe(true);
    expect(isOwnerCallQuietTime(day, new Date("2026-12-10T17:00:00Z"))).toBe(false);
    expect(isOwnerCallQuietTime({ ...day, end: "09:00" }, new Date("2026-12-10T09:00:00Z"))).toBe(false);
    expect(isOwnerCallQuietTime(null, new Date())).toBe(false);
  });

  it("bounds call voice starts and voice events, and fails closed on a malformed voice event", () => {
    const start = optionalRouteCodec(OWNER_CALLS_ROUTES.voiceStart);
    expect(start?.request({ callId: "call-1", sdp: "offer", voice: "juniper" })).toEqual({
      callId: "call-1",
      sdp: "offer",
      voice: "juniper",
    });
    expect(() => start?.request({ callId: "call-1", sdp: "offer", voice: "nobody" })).toThrow();
    expect(() => start?.request({ callId: "call-1", sdp: "" })).toThrow();
    expect(start?.response(200, { voiceId: "voice-1", sdp: "answer" })).toEqual({ voiceId: "voice-1", sdp: "answer" });
    const proposal = { kind: "proposal", callId: "call-1", voiceId: "voice-1", decision: "Use net sales" };
    expect(optionalTeamEvent({ type: OWNER_CALL_VOICE_EVENT, voice: proposal })).toEqual({
      type: OWNER_CALL_VOICE_EVENT,
      voice: proposal,
    });
    expect(() => optionalTeamEvent({ type: OWNER_CALL_VOICE_EVENT, voice: { ...proposal, decision: "  " } })).toThrow();
    expect(() =>
      optionalTeamEvent({
        type: OWNER_CALL_VOICE_EVENT,
        voice: { kind: "transcript", callId: "call-1", voiceId: "voice-1", role: "system", text: "", final: true },
      }),
    ).toThrow();
  });

  it("bounds spoken call turns and their replies", () => {
    const turn = optionalRouteCodec(OWNER_CALLS_ROUTES.voiceTurn);
    expect(turn?.request({ callId: "call-1", text: "Use net sales." })).toEqual({
      callId: "call-1",
      text: "Use net sales.",
    });
    expect(() => turn?.request({ callId: "call-1", text: "  " })).toThrow();
    expect(() => turn?.request({ callId: "call-1", text: "x".repeat(4_001) })).toThrow();
    const reply = { say: "Use net sales?", proposal: "Use net sales", sent: false, notice: null };
    expect(turn?.response(200, reply)).toEqual(reply);
    expect(() => turn?.response(200, { ...reply, sent: "no" })).toThrow();
  });
});
