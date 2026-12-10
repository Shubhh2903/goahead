import {
  decodeOwnerCallVoiceStop,
  isCodexLiveVoice,
  OWNER_CALL_VOICE_LIMITS,
  type OwnerCallVoiceEvent,
  type OwnerCallVoiceSession,
} from "@openbot/contracts/ipc";
import {
  decodeOwnerCallVoiceStartRequest,
  OWNER_CALL_VOICE_EVENT,
  OWNER_CALLS_CAPABILITY,
  OWNER_CALLS_ROUTES,
  type OwnerCallVoiceWireEvent,
} from "@openbot/contracts/team-protocol/owner-calls-v1";
import { isFixedSourceText, sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiOwnerCalls, TeamApiOwnerCallVoice } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAgentLevel } from "./request-helpers";

export interface OwnerCallVoiceRouteOptions {
  voice: TeamApiOwnerCallVoice | undefined;
  ownerCalls: Pick<TeamApiOwnerCalls, "call"> | undefined;
  ownerMemberId(): string | null;
  hiddenAgentIds: ReadonlySet<string>;
  hasEventConnection(teamSessionId: string, memberId: string): boolean;
}

export function ownerCallVoiceWireEvent(event: OwnerCallVoiceEvent): OwnerCallVoiceWireEvent {
  if (event.kind === "transcript")
    return {
      type: OWNER_CALL_VOICE_EVENT,
      voice: { ...event, text: event.text.slice(0, OWNER_CALL_VOICE_LIMITS.caption) },
    };
  if (event.kind === "ended")
    return {
      type: OWNER_CALL_VOICE_EVENT,
      voice: { ...event, error: event.error === null ? null : event.error.slice(0, OWNER_CALL_VOICE_LIMITS.reason) },
    };
  return { type: OWNER_CALL_VOICE_EVENT, voice: event };
}

function badRequest(): never {
  throw new HttpError(400, sourceText("error.team.requestFailed"));
}

export async function routeOwnerCallVoice(
  context: TeamApiRequestContext,
  options: OwnerCallVoiceRouteOptions,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, sessionId, request, json } = context;
  if (
    method !== "POST" ||
    (url.pathname !== OWNER_CALLS_ROUTES.voiceStart && url.pathname !== OWNER_CALLS_ROUTES.voiceStop)
  )
    return "unmatched";
  const voice = options.voice;
  if (!voice || !options.ownerCalls || !capabilities.has(OWNER_CALLS_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.ownerCallsUnsupported"));
  if (member.id !== options.ownerMemberId()) throw new HttpError(403, sourceText("error.team.ownerRequired"));
  const body = await readJson(request);
  const device = { memberId: member.id, sessionId };
  if (url.pathname === OWNER_CALLS_ROUTES.voiceStop) {
    let stop: ReturnType<typeof decodeOwnerCallVoiceStop>;
    try {
      stop = decodeOwnerCallVoiceStop(body);
    } catch {
      return badRequest();
    }
    await runCauseEffect(voice.stop(stop, device));
    return json(200, {});
  }
  let start: ReturnType<typeof decodeOwnerCallVoiceStartRequest>;
  try {
    start = decodeOwnerCallVoiceStartRequest(body);
  } catch {
    return badRequest();
  }
  const call = options.ownerCalls.call(start.callId);
  if (!call || call.ownerMemberId !== member.id) throw new HttpError(409, sourceText("error.voice.ownerCall.notLive"));
  if (options.hiddenAgentIds.has(call.agentId)) throw new HttpError(404, sourceText("error.team.agentNotFound"));
  requireAgentLevel(context, call.agentId, "chat");
  if (!options.hasEventConnection(sessionId, member.id))
    throw new HttpError(409, sourceText("error.team.ownerCallDeviceOffline"));
  let session: OwnerCallVoiceSession;
  try {
    session = await runCauseEffect(
      voice.start({ callId: start.callId, sdp: start.sdp }, isCodexLiveVoice(start.voice) ? start.voice : null, device),
    );
  } catch (error) {
    if (error instanceof Error && isFixedSourceText(error.message)) throw new HttpError(409, error.message);
    throw error;
  }
  if (!options.hasEventConnection(sessionId, member.id)) {
    await runCauseEffect(voice.stop({ callId: start.callId, voiceId: session.voiceId }, device));
    throw new HttpError(409, sourceText("error.team.ownerCallDeviceOffline"));
  }
  return json(200, session);
}
