import {
  DEFAULT_OWNER_CALL_SETTINGS,
  decodeOwnerCallDecisionInput,
  decodeOwnerCallId,
  decodeOwnerCallResult,
  decodeOwnerCallSettings,
  decodeOwnerCallView,
  LOCAL_SERVER_ID,
  type OwnerCallDecisionInput,
  type OwnerCallResult,
  type OwnerCallServerEvent,
  type OwnerCallSettings,
  type OwnerCallView,
} from "@openbot/contracts/ipc";
import {
  decodeOwnerCallStateResponse,
  decodeOwnerCallsPendingResponse,
  OWNER_CALLS_CAPABILITY,
  OWNER_CALLS_ROUTES,
  type OwnerCallEvent,
} from "@openbot/contracts/team-protocol/owner-calls-v1";
import { sourceText } from "@openbot/i18n/source";
import type { Effect } from "effect";
import type { IpcMainInvokeEvent, WebContents } from "electron";
import type { OwnerCall, OwnerCallResult as ServiceResult } from "../../backend/agent/owner-call-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiOwnerCalls } from "../team-api/dependencies";
import { ownerCallWireResult } from "../team-api/route-owner-calls";
import { agentRequest, agentScope } from "./agent-inputs";
import { eventPayloadHandler, type IpcGroupHandlers } from "./define-ipc-group";
import { routeToServer } from "./route-to-server";

/** The device session of one desktop window on the host itself. */
const LOCAL_SESSION_PREFIX = "local:";

/** The body of one owner-call request to a joined server. */
type OwnerCallRemoteBody = Record<string, never> | { callId: string } | OwnerCallDecisionInput | OwnerCallSettings;

/** The part of `RemoteServerManager` that owner calls use. */
export interface OwnerCallRemoteServers {
  supportsCapability(serverId: string, capability: typeof OWNER_CALLS_CAPABILITY): boolean;
  request<T>(
    serverId: string,
    path: string,
    decoder: (value: unknown) => T,
    init: { method: "POST"; body: OwnerCallRemoteBody },
  ): Effect.Effect<T, { readonly cause: unknown }>;
  on(event: "ownerCall", listener: (serverId: string, event: OwnerCallEvent) => void): unknown;
}

export interface OwnerCallIpcDependencies {
  ownerCalls: TeamApiOwnerCalls;
  /** The current server owner of this computer's server; the desktop user here acts as that owner. */
  ownerMemberId: () => string | null;
  remoteServers: OwnerCallRemoteServers;
  forwardChange(event: OwnerCallServerEvent): void;
}

/**
 * Owner calls for the selected server. On this computer, each window is its own device session
 * (bound to its `WebContents`), so a closed or reloaded window ends the call it claimed. A joined
 * server gets the same requests through the Team API (`owner-calls-v1`).
 */
export function ownerCallIpcHandlers({
  ownerCalls,
  ownerMemberId,
  remoteServers,
  forwardChange,
}: OwnerCallIpcDependencies): Pick<IpcGroupHandlers, "ownerCalls"> {
  const watched = new WeakSet<WebContents>();
  const localSession = (sender: WebContents): string => {
    const sessionId = `${LOCAL_SESSION_PREFIX}${sender.id}`;
    if (!watched.has(sender)) {
      watched.add(sender);
      const release = () => ownerCalls.releaseSession(sessionId);
      sender.once("destroyed", release);
      sender.on("render-process-gone", release);
      sender.on("did-start-navigation", (details) => {
        if (details.isMainFrame && !details.isSameDocument) release();
      });
    }
    return sessionId;
  };
  const requireOwner = (): string => {
    const owner = ownerMemberId();
    if (!owner) throw new Error(sourceText("error.team.ownerRequired"));
    return owner;
  };
  const requireRemoteSupport = (serverId: string): void => {
    if (!remoteServers.supportsCapability(serverId, OWNER_CALLS_CAPABILITY))
      throw new Error(sourceText("error.team.ownerCallsUnsupported"));
  };
  const remote = <T>(
    serverId: string,
    path: string,
    decode: (value: unknown) => T,
    body: OwnerCallRemoteBody,
  ): Promise<T> => {
    requireRemoteSupport(serverId);
    return runCauseEffect(remoteServers.request(serverId, path, decode, { method: "POST", body }));
  };
  const localView = (call: OwnerCall): OwnerCallView =>
    ownerCalls.view(call, call.claimedBy?.startsWith(LOCAL_SESSION_PREFIX) ? call.claimedBy : null);

  ownerCalls.subscribe((change) => {
    if (change.kind === "ring" && change.call.ownerMemberId !== ownerMemberId()) return;
    const call = localView(change.call);
    forwardChange({
      serverId: LOCAL_SERVER_ID,
      change: change.kind === "ring" ? { kind: "ring", call, silent: change.silent } : { kind: "state", call },
    });
  });
  remoteServers.on("ownerCall", (serverId, event) => forwardChange({ serverId, change: event.change }));

  const callAction = (
    path: string,
    act: (callId: string, owner: string, sessionId: string) => ServiceResult | Promise<ServiceResult>,
  ) =>
    eventPayloadHandler(
      agentRequest(decodeOwnerCallId),
      (event: IpcMainInvokeEvent, { serverId, payload: callId }): Promise<OwnerCallResult> =>
        routeToServer(serverId, {
          local: async () => {
            const sessionId = localSession(event.sender);
            return ownerCallWireResult(ownerCalls, callId, await act(callId, requireOwner(), sessionId), sessionId);
          },
          remote: (target) => remote(target, path, decodeOwnerCallResult, { callId }),
        }),
    );

  return {
    ownerCalls: {
      pending: eventPayloadHandler(agentScope, (event, { serverId }) =>
        routeToServer(serverId, {
          local: () => {
            const owner = ownerMemberId();
            if (!owner) return [];
            const sessionId = localSession(event.sender);
            return ownerCalls.pending(owner).map((call) => ownerCalls.view(call, sessionId));
          },
          remote: (target) => remote(target, OWNER_CALLS_ROUTES.pending, decodeOwnerCallsPendingResponse, {}),
        }),
      ),
      state: eventPayloadHandler(agentRequest(decodeOwnerCallId), (event, { serverId, payload: callId }) =>
        routeToServer(serverId, {
          local: () => {
            const call = ownerCalls.call(callId);
            if (!call || call.ownerMemberId !== ownerMemberId()) return null;
            return ownerCalls.view(call, localSession(event.sender));
          },
          remote: (target) => remote(target, OWNER_CALLS_ROUTES.state, decodeOwnerCallStateResponse, { callId }),
        }),
      ),
      claim: callAction(OWNER_CALLS_ROUTES.claim, (callId, memberId, sessionId) =>
        ownerCalls.claim(callId, { memberId, sessionId }),
      ),
      decline: callAction(OWNER_CALLS_ROUTES.decline, (callId, memberId) => ownerCalls.decline(callId, memberId)),
      end: callAction(OWNER_CALLS_ROUTES.end, (callId, memberId) => ownerCalls.end(callId, memberId)),
      confirm: eventPayloadHandler(
        agentRequest(decodeOwnerCallDecisionInput),
        (event, { serverId, payload: input }): Promise<OwnerCallResult> =>
          routeToServer(serverId, {
            local: async () => {
              const sessionId = localSession(event.sender);
              const memberId = requireOwner();
              const result = await runCauseEffect(
                ownerCalls.confirm(input.callId, { memberId, sessionId, decision: input.decision }),
              );
              return ownerCallWireResult(ownerCalls, input.callId, result, sessionId);
            },
            remote: (target) => remote(target, OWNER_CALLS_ROUTES.confirm, decodeOwnerCallResult, input),
          }),
      ),
      getSettings: eventPayloadHandler(agentScope, (_event, { serverId }) =>
        routeToServer(serverId, {
          local: (): OwnerCallSettings =>
            ownerMemberId() ? ownerCalls.settings() : { ...DEFAULT_OWNER_CALL_SETTINGS, agentIds: [] },
          remote: (target) => remote(target, OWNER_CALLS_ROUTES.settings, decodeOwnerCallSettings, {}),
        }),
      ),
      setSettings: eventPayloadHandler(agentRequest(decodeOwnerCallSettings), (_event, { serverId, payload }) =>
        routeToServer(serverId, {
          local: () => {
            const saved = ownerCalls.setSettings(requireOwner(), payload);
            if (!saved) throw new Error(sourceText("error.team.ownerRequired"));
            return saved;
          },
          remote: (target) => remote(target, OWNER_CALLS_ROUTES.changeSettings, decodeOwnerCallSettings, payload),
        }),
      ),
      testRing: eventPayloadHandler(agentScope, (_event, { serverId }) =>
        routeToServer(serverId, {
          local: () => {
            const ring = ownerCalls.testRing(requireOwner());
            if (!ring) throw new Error(sourceText("error.team.ownerRequired"));
            return ring;
          },
          remote: (target) => remote(target, OWNER_CALLS_ROUTES.testRing, decodeOwnerCallView, {}),
        }),
      ),
    },
  };
}
