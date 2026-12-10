import {
  type CodexLiveVoice,
  DEFAULT_OWNER_CALL_SETTINGS,
  decodeOwnerCallDecisionInput,
  decodeOwnerCallId,
  decodeOwnerCallResult,
  decodeOwnerCallSettings,
  decodeOwnerCallView,
  decodeOwnerCallVoiceReply,
  decodeOwnerCallVoiceSession,
  decodeOwnerCallVoiceStart,
  decodeOwnerCallVoiceStop,
  decodeOwnerCallVoiceTurn,
  LOCAL_SERVER_ID,
  type OwnerCallDecisionInput,
  type OwnerCallResult,
  type OwnerCallServerEvent,
  type OwnerCallSettings,
  type OwnerCallView,
  type OwnerCallVoiceReply,
  type OwnerCallVoiceServerEvent,
  type OwnerCallVoiceSession,
  type OwnerCallVoiceStop,
} from "@openbot/contracts/ipc";
import { isLiveVoiceName } from "@openbot/contracts/team-protocol/live-voice-v1";
import {
  decodeOwnerCallStateResponse,
  decodeOwnerCallsPendingResponse,
  OWNER_CALLS_CAPABILITY,
  OWNER_CALLS_ROUTES,
  type OwnerCallEvent,
  type OwnerCallVoiceStartRequest,
  type OwnerCallVoiceWireEvent,
} from "@openbot/contracts/team-protocol/owner-calls-v1";
import { sourceText } from "@openbot/i18n/source";
import type { Effect } from "effect";
import type { IpcMainInvokeEvent, WebContents } from "electron";
import type { OwnerCall, OwnerCallResult as ServiceResult } from "../../backend/agent/owner-call-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import { acceptEmpty } from "../remote-host-decoding";
import type { TeamApiOwnerCalls, TeamApiOwnerCallVoice } from "../team-api/dependencies";
import { ownerCallWireResult } from "../team-api/route-owner-calls";
import { agentRequest, agentScope } from "./agent-inputs";
import { eventPayloadHandler, type IpcGroupHandlers } from "./define-ipc-group";
import { routeToServer } from "./route-to-server";

const LOCAL_SESSION_PREFIX = "local:";

type OwnerCallRemoteBody =
  | Record<string, never>
  | { callId: string }
  | OwnerCallDecisionInput
  | OwnerCallSettings
  | OwnerCallVoiceStartRequest
  | OwnerCallVoiceStop;

export interface OwnerCallLiveVoiceChoice {
  enabled: boolean;
  voice: CodexLiveVoice | null;
}

export interface OwnerCallRemoteServers {
  supportsCapability(serverId: string, capability: typeof OWNER_CALLS_CAPABILITY): boolean;
  request<T>(
    serverId: string,
    path: string,
    decoder: (value: unknown) => T,
    init: { method: "POST"; body: OwnerCallRemoteBody; timeoutMs?: number },
  ): Effect.Effect<T, { readonly cause: unknown }>;
  on(event: "ownerCall", listener: (serverId: string, event: OwnerCallEvent) => void): unknown;
  on(event: "ownerCallVoice", listener: (serverId: string, event: OwnerCallVoiceWireEvent) => void): unknown;
  on(event: "changed", listener: (servers: readonly { id: string; state: string }[]) => void): unknown;
}

export interface OwnerCallIpcDependencies {
  ownerCalls: TeamApiOwnerCalls;
  ownerMemberId: () => string | null;
  remoteServers: OwnerCallRemoteServers;
  forwardChange(eventForWindow: (windowContentsId: number) => OwnerCallServerEvent): void;
  voice: TeamApiOwnerCallVoice;
  liveVoice(): OwnerCallLiveVoiceChoice;
  forwardVoice(event: OwnerCallVoiceServerEvent): void;
}

const REMOTE_VOICE_START_TIMEOUT_MS = 60_000;

export function ownerCallIpcHandlers({
  ownerCalls,
  ownerMemberId,
  remoteServers,
  forwardChange,
  voice,
  liveVoice,
  forwardVoice,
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
  const windowView = (call: OwnerCall, windowContentsId: number): OwnerCallView =>
    ownerCalls.view(call, `${LOCAL_SESSION_PREFIX}${windowContentsId}`);

  ownerCalls.subscribe((change) => {
    if (change.kind === "ring" && change.call.ownerMemberId !== ownerMemberId()) return;
    forwardChange((windowContentsId) => {
      const call = windowView(change.call, windowContentsId);
      return {
        serverId: LOCAL_SERVER_ID,
        change: change.kind === "ring" ? { kind: "ring", call, silent: change.silent } : { kind: "state", call },
      };
    });
  });
  remoteServers.on("ownerCall", (serverId, event) => forwardChange(() => ({ serverId, change: event.change })));
  voice.subscribe((event) => forwardVoice({ serverId: LOCAL_SERVER_ID, voice: event }));
  const remoteVoices = new Map<string, { serverId: string; stop: OwnerCallVoiceStop }>();
  const stopRemoteVoice = (voiceId: string): Promise<void> => {
    const held = remoteVoices.get(voiceId);
    if (!held) return Promise.resolve();
    remoteVoices.delete(voiceId);
    return remote(held.serverId, OWNER_CALLS_ROUTES.voiceStop, acceptEmpty, held.stop);
  };
  const watchedVoices = new WeakMap<WebContents, Set<string>>();
  const watchRemoteVoice = (sender: WebContents, voiceId: string): void => {
    const held = watchedVoices.get(sender);
    if (held) {
      held.add(voiceId);
      return;
    }
    const voices = new Set([voiceId]);
    watchedVoices.set(sender, voices);
    const stopAll = () => {
      for (const id of voices) void stopRemoteVoice(id).catch(() => undefined);
      voices.clear();
    };
    sender.once("destroyed", stopAll);
    sender.on("render-process-gone", stopAll);
    sender.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) stopAll();
    });
  };
  remoteServers.on("changed", (servers) => {
    const online = new Set(servers.filter((summary) => summary.state === "online").map(({ id }) => id));
    for (const [voiceId, held] of remoteVoices)
      if (!online.has(held.serverId)) {
        remoteVoices.delete(voiceId);
        forwardVoice({
          serverId: held.serverId,
          voice: { kind: "ended", callId: held.stop.callId, voiceId, error: null },
        });
      }
  });
  remoteServers.on("ownerCallVoice", (serverId, event) => {
    if (event.voice.kind === "ended") remoteVoices.delete(event.voice.voiceId);
    forwardVoice({ serverId, voice: event.voice });
  });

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
      startVoice: eventPayloadHandler(
        agentRequest(decodeOwnerCallVoiceStart),
        (event, { serverId, payload: input }): Promise<OwnerCallVoiceSession> => {
          const choice = liveVoice();
          if (!choice.enabled) throw new Error(sourceText("error.voice.live.off"));
          return routeToServer(serverId, {
            local: () => {
              const sessionId = localSession(event.sender);
              return runCauseEffect(voice.start(input, choice.voice, { memberId: requireOwner(), sessionId }));
            },
            remote: async (target) => {
              requireRemoteSupport(target);
              const session = await runCauseEffect(
                remoteServers.request(target, OWNER_CALLS_ROUTES.voiceStart, decodeOwnerCallVoiceSession, {
                  method: "POST",
                  body: { ...input, ...(isLiveVoiceName(choice.voice) ? { voice: choice.voice } : {}) },
                  timeoutMs: REMOTE_VOICE_START_TIMEOUT_MS,
                }),
              );
              remoteVoices.set(session.voiceId, {
                serverId: target,
                stop: { callId: input.callId, voiceId: session.voiceId },
              });
              if (event.sender.isDestroyed()) {
                await stopRemoteVoice(session.voiceId);
                throw new Error(sourceText("error.voice.live.disconnected"));
              }
              watchRemoteVoice(event.sender, session.voiceId);
              return session;
            },
          });
        },
      ),
      voiceTurn: eventPayloadHandler(
        agentRequest(decodeOwnerCallVoiceTurn),
        (event, { serverId, payload: turn }): Promise<OwnerCallVoiceReply> =>
          routeToServer(serverId, {
            local: () =>
              runCauseEffect(voice.turn(turn, { memberId: requireOwner(), sessionId: localSession(event.sender) })),
            remote: (target) => {
              requireRemoteSupport(target);
              return runCauseEffect(
                remoteServers.request(target, OWNER_CALLS_ROUTES.voiceTurn, decodeOwnerCallVoiceReply, {
                  method: "POST",
                  body: turn,
                  timeoutMs: REMOTE_VOICE_START_TIMEOUT_MS,
                }),
              );
            },
          }),
      ),
      stopVoice: eventPayloadHandler(agentRequest(decodeOwnerCallVoiceStop), (event, { serverId, payload: stop }) =>
        routeToServer(serverId, {
          local: () =>
            runCauseEffect(
              voice.stop(stop, { memberId: ownerMemberId() ?? "", sessionId: localSession(event.sender) }),
            ),
          remote: () => {
            watchedVoices.get(event.sender)?.delete(stop.voiceId);
            return stopRemoteVoice(stop.voiceId);
          },
        }),
      ),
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
