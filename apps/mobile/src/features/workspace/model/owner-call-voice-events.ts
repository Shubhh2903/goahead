import type { OwnerCallVoiceEvent } from "@openbot/contracts/ipc";
import { LIVE_VOICE_EVENT } from "@openbot/contracts/team-protocol/live-voice-v1";
import { publishLiveVoiceEvent } from "./live-voice-events";

type OwnerCallVoiceListener = (serverId: string, event: OwnerCallVoiceEvent) => void;

const listeners = new Set<OwnerCallVoiceListener>();

export function publishOwnerCallVoiceEvent(serverId: string, event: OwnerCallVoiceEvent): void {
  if (event.kind === "transcript")
    publishLiveVoiceEvent(serverId, {
      type: LIVE_VOICE_EVENT,
      kind: "transcript",
      sessionId: event.voiceId,
      role: event.role,
      text: event.text,
      final: event.final,
    });
  else if (event.kind === "ended")
    publishLiveVoiceEvent(serverId, {
      type: LIVE_VOICE_EVENT,
      kind: "ended",
      sessionId: event.voiceId,
      error: event.error,
    });
  for (const listener of listeners) listener(serverId, event);
}

export function subscribeOwnerCallVoiceEvents(listener: OwnerCallVoiceListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
