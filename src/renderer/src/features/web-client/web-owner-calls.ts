import type { AgentEvent, TeamRealtimeEvent } from "@openbot/contracts/ipc";
import { OWNER_CALL_EVENT, OWNER_CALL_VOICE_EVENT } from "@openbot/contracts/team-protocol/owner-calls-v1";
import { runTeamEffect } from "@openbot/team-client";
import {
  changeOwnerCallSettings,
  claimOwnerCall,
  confirmOwnerCall,
  declineOwnerCall,
  endOwnerCall,
  ownerCallSettings,
  ownerCallState,
  pendingOwnerCalls,
  startOwnerCallVoice,
  stopOwnerCallVoice,
  type TeamApiRequest,
  testOwnerCallRing,
} from "@openbot/team-client/team-api-requests";
import { Effect } from "effect";
import type { OwnerCallSettingsCalls, OwnerCallsPort } from "../owner-calls/owner-calls-port";
import { useWebLiveVoice } from "./web-live-voice";

type HostEvents = (listener: (event: AgentEvent | TeamRealtimeEvent) => void) => () => void;

function run<T, E extends { cause: unknown }>(effect: Effect.Effect<T, E>): Promise<T> {
  return runTeamEffect(effect.pipe(Effect.mapError((error) => error.cause)));
}

export function webOwnerCalls(
  request: (serverId: string) => TeamApiRequest,
  hostId: () => string | undefined,
  onHostEvent: HostEvents,
): OwnerCallsPort & OwnerCallSettingsCalls {
  const liveVoiceChosen = useWebLiveVoice();
  return {
    pending: (serverId) => run(pendingOwnerCalls(request(serverId))),
    state: (serverId, callId) => run(ownerCallState(request(serverId), callId)),
    claim: (serverId, callId) => run(claimOwnerCall(request(serverId), callId)),
    decline: (serverId, callId) => run(declineOwnerCall(request(serverId), callId)),
    end: (serverId, callId) => run(endOwnerCall(request(serverId), callId)),
    confirm: (serverId, input) => run(confirmOwnerCall(request(serverId), input)),
    onChanged: (listener) =>
      onHostEvent((event) => {
        const serverId = hostId();
        if (event.type === OWNER_CALL_EVENT && serverId) listener({ serverId, change: event.change });
      }),
    get: (serverId) => run(ownerCallSettings(request(serverId))),
    set: (serverId, settings) => run(changeOwnerCallSettings(request(serverId), settings)),
    testRing: (serverId) => run(testOwnerCallRing(request(serverId))),
    voice: {
      available: () => liveVoiceChosen(),
      mode: async () => (liveVoiceChosen() ? "realtime" : null),
      start: (serverId, input) => run(startOwnerCallVoice(request(serverId), input)),
      stop: (serverId, input) => run(stopOwnerCallVoice(request(serverId), input)),
      onVoice: (listener) =>
        onHostEvent((event) => {
          const serverId = hostId();
          if (event.type === OWNER_CALL_VOICE_EVENT && serverId) listener({ serverId, voice: event.voice });
        }),
    },
  };
}
