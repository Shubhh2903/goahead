import {
  agentAccessRank,
  decodeOwnerCallDecisionInput,
  decodeOwnerCallId,
  decodeOwnerCallSettings,
  type OwnerCallSettings,
  type OwnerCallResult as OwnerCallWireResult,
} from "@openbot/contracts/ipc";
import {
  OWNER_CALL_EVENT,
  OWNER_CALLS_CAPABILITY,
  OWNER_CALLS_ROUTES,
  type OwnerCallEvent,
} from "@openbot/contracts/team-protocol/owner-calls-v1";
import { sourceText } from "@openbot/i18n/source";
import type { OwnerCall, OwnerCallResult, OwnerCallServiceChange } from "../../backend/agent/owner-call-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiOwnerCalls } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAgentLevel } from "./request-helpers";

const PATHS: ReadonlySet<string> = new Set(Object.values(OWNER_CALLS_ROUTES));

export interface OwnerCallsRouteOptions {
  ownerCalls: TeamApiOwnerCalls | undefined;
  /** The actual server owner, read at each request: ownership can change during a call. */
  ownerMemberId(): string | null;
  hiddenAgentIds: ReadonlySet<string>;
  /** True while this device session has a live event connection, so it can hear the call state. */
  hasEventConnection(teamSessionId: string, memberId: string): boolean;
}

/** The wire result for one device: its own claim shows as `claimedHere`. */
export function ownerCallWireResult(
  ownerCalls: Pick<TeamApiOwnerCalls, "call" | "view">,
  callId: string,
  result: OwnerCallResult,
  sessionId: string | null,
): OwnerCallWireResult {
  if (result.ok) return { ok: true, call: ownerCalls.view(result.call, sessionId) };
  const current = result.reason === "unknown" || result.reason === "not-owner" ? null : ownerCalls.call(callId);
  return { ok: false, reason: result.reason, call: current ? ownerCalls.view(current, sessionId) : null };
}

/**
 * The event that one device session receives for a change, or null when the session may not see it.
 * Only the call's owner hears its state; a new ring goes only to the current owner.
 */
export function ownerCallEventFor(
  ownerCalls: Pick<TeamApiOwnerCalls, "view">,
  change: OwnerCallServiceChange,
  recipient: { memberId: string; sessionId: string | null; seesAgent: (agentId: string) => boolean },
  currentOwner: string | null,
): OwnerCallEvent | null {
  const { call } = change;
  if (recipient.memberId !== call.ownerMemberId || !recipient.seesAgent(call.agentId)) return null;
  if (change.kind === "ring" && recipient.memberId !== currentOwner) return null;
  const view = ownerCalls.view(call, recipient.sessionId);
  return {
    type: OWNER_CALL_EVENT,
    change:
      change.kind === "ring" ? { kind: "ring", call: view, silent: change.silent } : { kind: "state", call: view },
  };
}

function badRequest(): never {
  throw new HttpError(400, sourceText("error.team.requestFailed"));
}

export async function routeOwnerCalls(
  context: TeamApiRequestContext,
  options: OwnerCallsRouteOptions,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, sessionId, request, json } = context;
  if (method !== "POST" || !PATHS.has(url.pathname)) return "unmatched";
  const ownerCalls = options.ownerCalls;
  if (!ownerCalls || !capabilities.has(OWNER_CALLS_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.ownerCallsUnsupported"));
  if (member.id !== options.ownerMemberId()) throw new HttpError(403, sourceText("error.team.ownerRequired"));
  const body = await readJson(request);
  const sees = (agentId: string) =>
    !options.hiddenAgentIds.has(agentId) && agentAccessRank(context.agentLevel(agentId)) >= agentAccessRank("chat");
  const requireLiveSession = () => {
    if (!options.hasEventConnection(sessionId, member.id))
      throw new HttpError(409, sourceText("error.team.ownerCallDeviceOffline"));
  };

  if (url.pathname === OWNER_CALLS_ROUTES.settings) return json(200, ownerCalls.settings());
  if (url.pathname === OWNER_CALLS_ROUTES.changeSettings) {
    let settings: OwnerCallSettings;
    try {
      settings = decodeOwnerCallSettings(body);
    } catch {
      return badRequest();
    }
    const saved = ownerCalls.setSettings(member.id, settings);
    if (!saved) throw new HttpError(403, sourceText("error.team.ownerRequired"));
    return json(200, saved);
  }
  if (url.pathname === OWNER_CALLS_ROUTES.testRing) {
    requireLiveSession();
    const ring = ownerCalls.testRing(member.id);
    if (!ring) throw new HttpError(403, sourceText("error.team.ownerRequired"));
    return json(200, ring);
  }
  if (url.pathname === OWNER_CALLS_ROUTES.pending) {
    const calls = ownerCalls.pending(member.id).filter((call) => sees(call.agentId));
    return json(200, { calls: calls.map((call) => ownerCalls.view(call, sessionId)) });
  }

  const input =
    url.pathname === OWNER_CALLS_ROUTES.confirm
      ? (() => {
          try {
            return decodeOwnerCallDecisionInput(body);
          } catch {
            return badRequest();
          }
        })()
      : (() => {
          try {
            return { callId: decodeOwnerCallId(body.callId), decision: "" };
          } catch {
            return badRequest();
          }
        })();
  const call: OwnerCall | null = ownerCalls.call(input.callId);
  const mine = call !== null && call.ownerMemberId === member.id;
  if (url.pathname === OWNER_CALLS_ROUTES.state) {
    return json(200, { call: mine && sees(call.agentId) ? ownerCalls.view(call, sessionId) : null });
  }
  if (mine) {
    if (options.hiddenAgentIds.has(call.agentId)) throw new HttpError(404, sourceText("error.team.agentNotFound"));
    requireAgentLevel(context, call.agentId, "chat");
  }
  const device = { memberId: member.id, sessionId };
  let result: OwnerCallResult;
  if (url.pathname === OWNER_CALLS_ROUTES.claim) {
    requireLiveSession();
    result = ownerCalls.claim(input.callId, device);
  } else if (url.pathname === OWNER_CALLS_ROUTES.decline) {
    result = ownerCalls.decline(input.callId, member.id);
  } else if (url.pathname === OWNER_CALLS_ROUTES.end) {
    result = ownerCalls.end(input.callId, member.id);
  } else if (url.pathname === OWNER_CALLS_ROUTES.confirm) {
    requireLiveSession();
    result = await runCauseEffect(ownerCalls.confirm(input.callId, { ...device, decision: input.decision }));
  } else return "unmatched";
  return json(200, ownerCallWireResult(ownerCalls, input.callId, result, sessionId));
}
