import {
  decodeNullableOwnerCallView,
  decodeOwnerCallChange,
  decodeOwnerCallDecisionInput,
  decodeOwnerCallId,
  decodeOwnerCallResult,
  decodeOwnerCallSettings,
  decodeOwnerCallView,
  decodeOwnerCallViews,
  type OwnerCallChange,
  type OwnerCallView,
} from "../ipc-owner-calls";
import { isDynamicRecord } from "../runtime-values";
import { type AdminDecoder, adminRoute, empty, type OptionalRouteCodec } from "./admin-wire";
import { decodeTeamProtocolV2Json } from "./webrtc-framing";

/** Agents ring the server owner about one open chat question (plan 014). */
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
} as const;

export const OWNER_CALL_EVENT = "owner-call";

export interface OwnerCallEvent {
  type: typeof OWNER_CALL_EVENT;
  change: OwnerCallChange;
}

/** Checks a payload with its owner decoder and keeps only the decoded fields on the wire. */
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
]);

export function decodeOwnerCallsPendingResponse(value: unknown): OwnerCallView[] {
  if (!isDynamicRecord(value)) throw new Error("Invalid owner call.");
  return decodeOwnerCallViews(value.calls);
}

export function decodeOwnerCallStateResponse(value: unknown): OwnerCallView | null {
  if (!isDynamicRecord(value)) throw new Error("Invalid owner call.");
  return decodeNullableOwnerCallView(value.call);
}

/** Null for another event type. A malformed owner-call event throws, so the stream fails closed. */
export function ownerCallEvent(value: unknown): OwnerCallEvent | null {
  if (!isDynamicRecord(value) || value.type !== OWNER_CALL_EVENT) return null;
  return { type: OWNER_CALL_EVENT, change: decodeOwnerCallChange(value.change) };
}
