import type {
  OwnerCallDecisionInput,
  OwnerCallResult,
  OwnerCallServerEvent,
  OwnerCallSettings,
  OwnerCallView,
  OwnerCallVoiceTurn,
} from "@openbot/contracts/ipc";
import { desktopOwnerCallSpeech } from "./owner-call-desktop-speech";
import type { OwnerCallVoicePort } from "./owner-call-voice";

export interface OwnerCallsPort {
  pending(serverId: string): Promise<OwnerCallView[]>;
  state(serverId: string, callId: string): Promise<OwnerCallView | null>;
  claim(serverId: string, callId: string): Promise<OwnerCallResult>;
  decline(serverId: string, callId: string): Promise<OwnerCallResult>;
  end(serverId: string, callId: string): Promise<OwnerCallResult>;
  confirm(serverId: string, input: OwnerCallDecisionInput): Promise<OwnerCallResult>;
  onChanged(listener: (event: OwnerCallServerEvent) => void): () => void;
  voice?: OwnerCallVoicePort;
}

export interface OwnerCallSettingsCalls {
  get(serverId: string): Promise<OwnerCallSettings>;
  set(serverId: string, settings: OwnerCallSettings): Promise<OwnerCallSettings>;
  testRing(serverId: string): Promise<OwnerCallView>;
}

export function desktopOwnerCallsPort(): (OwnerCallsPort & OwnerCallSettingsCalls) | null {
  const calls = window.openbot?.ownerCalls;
  if (!calls) return null;
  return {
    pending: (serverId) => calls.pending(serverId),
    state: (serverId, callId) => calls.state(callId, serverId),
    claim: (serverId, callId) => calls.claim(callId, serverId),
    decline: (serverId, callId) => calls.decline(callId, serverId),
    end: (serverId, callId) => calls.end(callId, serverId),
    confirm: (serverId, input) => calls.confirm(input, serverId),
    onChanged: (listener) => calls.onChanged(listener),
    get: (serverId) => calls.getSettings(serverId),
    set: (serverId, settings) => calls.setSettings(settings, serverId),
    testRing: (serverId) => calls.testRing(serverId),
    voice: {
      available: () => true,
      mode: async () => {
        const voice = window.openbot?.voice;
        if (!voice) return "realtime";
        return (await voice.getSpeechSettings()).codexLive ? "realtime" : "transcribed";
      },
      ...(window.openbot?.voice
        ? {
            transcribed: desktopOwnerCallSpeech(window.openbot.voice, (serverId: string, input: OwnerCallVoiceTurn) =>
              calls.voiceTurn(input, serverId),
            ),
          }
        : {}),
      start: (serverId, input) => calls.startVoice(input, serverId),
      stop: (serverId, input) => calls.stopVoice(input, serverId),
      onVoice: (listener) => calls.onVoice(listener),
    },
  };
}
