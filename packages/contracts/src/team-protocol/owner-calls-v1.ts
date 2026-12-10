import {
  decodeNullableOwnerCallView,
  decodeOwnerCallChange,
  decodeOwnerCallDecisionInput,
  decodeOwnerCallId,
  decodeOwnerCallResult,
  decodeOwnerCallSettings,
  decodeOwnerCallView,
  decodeOwnerCallViews,
  decodeOwnerCallVoiceEvent,
  decodeOwnerCallVoiceReply,
  decodeOwnerCallVoiceSession,
  decodeOwnerCallVoiceStart,
  decodeOwnerCallVoiceStop,
  decodeOwnerCallVoiceTurn,
  type OwnerCallChange,
  type OwnerCallView,
  type OwnerCallVoiceEvent,
  type OwnerCallVoiceStart,
} from "../ipc-owner-calls";
import { isDynamicRecord } from "../runtime-values";
import { type AdminDecoder, adminRoute, empty, type OptionalRouteCodec } from "./admin-wire";
import { isLiveVoiceName, type LiveVoiceName } from "./live-voice-v1";
import { decodeTeamProtocolV2Json } from "./webrtc-framing";

export const OWNER_CALLS_CAPABILITY = "owner-calls-v1";

export const OWNER_CALLS_ROUTES = {
  pending: "/v1/owner-calls/pending",
  state: "/v1/owner-calls/state",
  claim: "/v1/owner-calls/claim",
  decline: "/v1/owner-calls/decline",
  end: "/v1/owner-calls/end",
  confirm: "/v1/owner-calls/confirm",
  settings: "/v1/owner-calls/settings",
  changeSettings: "/v1/owner-calls/settings/change",
  testRing: "/v1/owner-calls/test-ring",
  voiceStart: "/v1/owner-calls/voice/start",
  voiceStop: "/v1/owner-calls/voice/stop",
  voiceTurn: "/v1/owner-calls/voice/turn",
} as const;

export const OWNER_CALL_EVENT = "owner-call";
export const OWNER_CALL_VOICE_EVENT = "owner-call-voice";

export interface OwnerCallEvent {
  type: typeof OWNER_CALL_EVENT;
  change: OwnerCallChange;
}

export interface OwnerCallVoiceWireEvent {
  type: typeof OWNER_CALL_VOICE_EVENT;
  voice: OwnerCallVoiceEvent;
}

export interface OwnerCallVoiceStartRequest extends OwnerCallVoiceStart {
  voice?: LiveVoiceName;
}

const json =
  (decode: (value: unknown) => unknown): AdminDecoder =>
  (value) =>
    decodeTeamProtocolV2Json(decode(value));

const callId = json((value) => {
  if (!isDynamicRecord(value)) throw new Error("Invalid owner call.");
  return { callId: decodeOwnerCallId(value.callId) };
});
const pending = json((value) => ({ calls: decodeOwnerCallsPendingResponse(value) }));
const state = json((value) => ({ call: decodeOwnerCallStateResponse(value) }));
const result = json(decodeOwnerCallResult);
const settings = json(decodeOwnerCallSettings);
const voiceStart = json(decodeOwnerCallVoiceStartRequest);
const voiceStop = json(decodeOwnerCallVoiceStop);
const voiceSession = json(decodeOwnerCallVoiceSession);
const voiceTurn = json(decodeOwnerCallVoiceTurn);
const voiceReply = json(decodeOwnerCallVoiceReply);

export const OWNER_CALLS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [OWNER_CALLS_ROUTES.pending, adminRoute(empty, pending)],
  [OWNER_CALLS_ROUTES.state, adminRoute(callId, state)],
  [OWNER_CALLS_ROUTES.claim, adminRoute(callId, result)],
  [OWNER_CALLS_ROUTES.decline, adminRoute(callId, result)],
  [OWNER_CALLS_ROUTES.end, adminRoute(callId, result)],
  [OWNER_CALLS_ROUTES.confirm, adminRoute(json(decodeOwnerCallDecisionInput), result)],
  [OWNER_CALLS_ROUTES.settings, adminRoute(empty, settings)],
  [OWNER_CALLS_ROUTES.changeSettings, adminRoute(settings, settings)],
  [OWNER_CALLS_ROUTES.testRing, adminRoute(empty, json(decodeOwnerCallView))],
  [OWNER_CALLS_ROUTES.voiceStart, adminRoute(voiceStart, voiceSession)],
  [OWNER_CALLS_ROUTES.voiceStop, adminRoute(voiceStop, empty)],
  [OWNER_CALLS_ROUTES.voiceTurn, adminRoute(voiceTurn, voiceReply)],
]);

export function decodeOwnerCallVoiceStartRequest(value: unknown): OwnerCallVoiceStartRequest {
  const start = decodeOwnerCallVoiceStart(value);
  if (!isDynamicRecord(value) || value.voice === undefined) return start;
  if (!isLiveVoiceName(value.voice)) throw new Error("Invalid owner call.");
  return { ...start, voice: value.voice };
}

export function decodeOwnerCallsPendingResponse(value: unknown): OwnerCallView[] {
  if (!isDynamicRecord(value)) throw new Error("Invalid owner call.");
  return decodeOwnerCallViews(value.calls);
}

export function decodeOwnerCallStateResponse(value: unknown): OwnerCallView | null {
  if (!isDynamicRecord(value)) throw new Error("Invalid owner call.");
  return decodeNullableOwnerCallView(value.call);
}

export function ownerCallEvent(value: unknown): OwnerCallEvent | null {
  if (!isDynamicRecord(value) || value.type !== OWNER_CALL_EVENT) return null;
  return { type: OWNER_CALL_EVENT, change: decodeOwnerCallChange(value.change) };
}

export function ownerCallVoiceWireEvent(value: unknown): OwnerCallVoiceWireEvent | null {
  if (!isDynamicRecord(value) || value.type !== OWNER_CALL_VOICE_EVENT) return null;
  return { type: OWNER_CALL_VOICE_EVENT, voice: decodeOwnerCallVoiceEvent(value.voice) };
}
