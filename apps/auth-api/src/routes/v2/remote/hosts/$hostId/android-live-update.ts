import { type DynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { createFileRoute } from "@tanstack/solid-router";
import { Effect } from "effect";
import { readAndroidLiveUpdateRelayPush as readPriorityLiveUpdatePush } from "../../../../../server/android-live-update-relay";
import { readAndroidLiveUpdateRelayPush } from "../../../../../server/android-notification-relay";
import { runApiResponse } from "../../../../../server/effect-runtime";
import { readJsonObject } from "../../../../../server/json-body";
import {
  apiError,
  remoteControlPlaneErrorResponse,
  requestAndroidLiveUpdateRelay,
  requestFcmRelay,
  requestRemoteControlPlane,
} from "../../../../../server/request-auth";

const relayPriorityLiveUpdate = Effect.fn("AndroidLiveUpdate.relayPriority")(function* (
  hostId: string,
  machineToken: string,
  body: DynamicRecord,
) {
  const push = readPriorityLiveUpdatePush(body);
  if (!push) return apiError(400, "invalid_live_update", "The Android live update is invalid.");
  yield* requestRemoteControlPlane().authenticateHost(hostId, machineToken);
  const relay = requestAndroidLiveUpdateRelay();
  if (!relay) return apiError(503, "live_update_unavailable", "Android live updates are not available.");
  if (!(yield* Effect.tryPromise(() => relay.allow(hostId)))) {
    return apiError(429, "rate_limited", "Too many Android live updates.");
  }
  switch (yield* Effect.tryPromise(() => relay.sender.send(push))) {
    case "sent":
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    case "gone":
      return apiError(410, "live_update_gone", "The phone no longer receives live updates.");
    case "rejected":
      return apiError(400, "live_update_rejected", "Firebase refused the live update.");
    case "unavailable":
      return apiError(503, "live_update_unavailable", "Firebase did not accept the update now.");
  }
});

const relaySessionLiveUpdate = Effect.fn("AndroidLiveUpdate.relaySession")(function* (
  hostId: string,
  machineToken: string,
  body: DynamicRecord,
) {
  const push = readAndroidLiveUpdateRelayPush(body);
  if (!push) return apiError(400, "invalid_live_activity", "The Live Update is invalid.");
  const sessionOpen = yield* requestRemoteControlPlane().checkHostSession(hostId, machineToken, push.sessionId);
  const relay = requestFcmRelay();
  if (!relay) return apiError(503, "live_activity_unavailable", "Live Updates are not available.");
  if (!(yield* relay.allowLiveUpdate(hostId))) {
    return apiError(429, "rate_limited", "Too many Live Updates.");
  }
  if (!(yield* sessionOpen)) {
    return apiError(410, "live_activity_gone", "The phone no longer receives Live Updates.");
  }
  switch (yield* relay.sender.sendLiveUpdate(push)) {
    case "sent":
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    case "gone":
      return apiError(410, "live_activity_gone", "The phone no longer receives Live Updates.");
    case "rejected":
      return apiError(400, "live_activity_rejected", "Firebase refused the Live Update.");
    case "unavailable":
      return apiError(503, "live_activity_unavailable", "Firebase did not accept the Live Update now.");
  }
});

export const Route = createFileRoute("/v2/remote/hosts/$hostId/android-live-update")({
  server: {
    handlers: {
      POST: ({ request, params }) =>
        runApiResponse(
          Effect.gen(function* () {
            const body = yield* readJsonObject(request);
            const { machineToken } = body;
            if (!isString(machineToken))
              return apiError(400, "invalid_remote_request", "The host credential is invalid.");
            return yield* body.sessionId === undefined
              ? relayPriorityLiveUpdate(params.hostId, machineToken, body)
              : relaySessionLiveUpdate(params.hostId, machineToken, body);
          }),
          remoteControlPlaneErrorResponse,
        ),
    },
  },
});
