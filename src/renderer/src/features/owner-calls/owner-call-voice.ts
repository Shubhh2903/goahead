import type {
  OwnerCallVoiceEvent,
  OwnerCallVoiceServerEvent,
  OwnerCallVoiceSession,
  OwnerCallVoiceStart,
  OwnerCallVoiceStop,
  VoiceLiveEvent,
} from "@openbot/contracts/ipc";
import type { OwnerCallCaption, OwnerCallVoiceView } from "@openbot/ui/features/conversation/OwnerCallCard";
import { currentText } from "@openbot/ui/text";
import { createRoot, createSignal, createStore, flush, getOwner, onCleanup, runWithOwner } from "solid-js";
import { type CodexLivePort, createCodexLiveConversation } from "../conversation/stores/codex-live-conversation-store";
import { createOwnerCallTranscribedVoice, type OwnerCallTranscribedPort } from "./owner-call-transcribed-voice";

const CAPTION_LINES = 4;

export type OwnerCallVoiceMode = "realtime" | "transcribed";

export interface OwnerCallVoicePort {
  available(serverId: string): boolean;
  mode(serverId: string): Promise<OwnerCallVoiceMode | null>;
  transcribed?: OwnerCallTranscribedPort;
  start(serverId: string, input: OwnerCallVoiceStart): Promise<OwnerCallVoiceSession>;
  stop(serverId: string, input: OwnerCallVoiceStop): Promise<void>;
  onVoice(listener: (event: OwnerCallVoiceServerEvent) => void): () => void;
}

export interface OwnerCallVoiceTarget {
  serverId: string;
  callId: string;
  agentId: string;
  question: string;
}

interface OwnerCallVoiceEngine {
  step(): OwnerCallVoiceView["step"];
  muted(): boolean;
  error(): string | null;
  toggleMute(): void;
}

function liveEvent(event: OwnerCallVoiceEvent): VoiceLiveEvent | null {
  if (event.kind === "transcript")
    return { type: "transcript", sessionId: event.voiceId, role: event.role, text: event.text, final: event.final };
  if (event.kind === "ended") return { type: "ended", sessionId: event.voiceId, error: event.error };
  return null;
}

export function createOwnerCallVoice(
  port: OwnerCallVoicePort,
  target: OwnerCallVoiceTarget,
  onProposal: (decision: string) => void,
) {
  return createRoot((dispose) => {
    const [captions, setCaptions] = createStore<{ lines: OwnerCallCaption[] }>({ lines: [] });
    const ours = (event: OwnerCallVoiceServerEvent) =>
      event.serverId === target.serverId && event.voice.callId === target.callId;

    function caption(event: OwnerCallCaption): void {
      setCaptions((draft) => {
        const last = draft.lines.at(-1);
        if (last && last.role === event.role && !last.final) {
          last.text = event.final ? event.text : last.text + event.text;
          last.final = event.final;
        } else draft.lines.push({ role: event.role, text: event.text, final: event.final });
        if (draft.lines.length > CAPTION_LINES) draft.lines.splice(0, draft.lines.length - CAPTION_LINES);
      });
      flush();
    }

    onCleanup(
      port.onVoice((event) => {
        if (!ours(event)) return;
        if (event.voice.kind === "proposal") onProposal(event.voice.decision);
        else if (event.voice.kind === "transcript") caption(event.voice);
      }),
    );

    function realtime(): OwnerCallVoiceEngine {
      const livePort: CodexLivePort = {
        startLive: (input) =>
          port
            .start(target.serverId, { callId: target.callId, sdp: input.sdp })
            .then((session) => ({ sessionId: session.voiceId, sdp: session.sdp })),
        stopLive: ({ sessionId }) => port.stop(target.serverId, { callId: target.callId, voiceId: sessionId }),
        onLiveEvent: (listener) =>
          port.onVoice((event) => {
            if (!ours(event)) return;
            const live = liveEvent(event.voice);
            if (live) listener(live);
          }),
      };
      const live = createCodexLiveConversation({ agentId: target.agentId, serverId: target.serverId, port: livePort });
      return { step: live.phase, muted: live.muted, error: live.error, toggleMute: live.toggleMute };
    }

    function unavailable(): OwnerCallVoiceEngine {
      const reason = currentText().t("error.voice.live.off");
      return { step: () => "listening", muted: () => true, error: () => reason, toggleMute: () => {} };
    }

    const owner = getOwner();
    let disposed = false;
    onCleanup(() => {
      disposed = true;
    });
    const [engine, setEngine] = createSignal<OwnerCallVoiceEngine | null>(null);
    function open(mode: OwnerCallVoiceMode | null): void {
      if (disposed) return;
      const transcribed = port.transcribed;
      const next = runWithOwner(owner, () =>
        mode === "realtime"
          ? realtime()
          : mode === "transcribed" && transcribed
            ? createOwnerCallTranscribedVoice(transcribed, target, { caption, proposal: onProposal })
            : unavailable(),
      );
      setEngine(() => next);
      flush();
    }
    port.mode(target.serverId).then(open, () => open(null));

    return {
      step: (): OwnerCallVoiceView["step"] => engine()?.step() ?? "starting",
      muted: () => engine()?.muted() ?? false,
      error: () => engine()?.error() ?? null,
      captions: () => captions.lines,
      toggleMute: () => engine()?.toggleMute(),
      dispose,
    };
  });
}

export type OwnerCallVoiceController = ReturnType<typeof createOwnerCallVoice>;
