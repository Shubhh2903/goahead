import type { OwnerCallVoiceReply, OwnerCallVoiceTurn } from "@openbot/contracts/ipc";
import type { OwnerCallCaption, OwnerCallVoiceView } from "@openbot/ui/features/conversation/OwnerCallCard";
import { currentText } from "@openbot/ui/text";
import { createSignal, flush, getOwner, onCleanup, runWithOwner } from "solid-js";

export interface OwnerCallSpeaker {
  serverId: string;
  agentId: string;
}

export interface OwnerCallListenInput extends OwnerCallSpeaker {
  submit(text: string): Promise<boolean>;
}

export interface OwnerCallListener {
  phase(): OwnerCallVoiceView["step"];
  muted(): boolean;
  error(): string | null;
  toggleMute(): void;
}

export interface OwnerCallTranscribedPort {
  turn(serverId: string, input: OwnerCallVoiceTurn): Promise<OwnerCallVoiceReply>;
  speak(speaker: OwnerCallSpeaker, text: string): Promise<void>;
  silence(speaker: OwnerCallSpeaker): void;
  listen(input: OwnerCallListenInput): OwnerCallListener;
}

export interface OwnerCallTranscribedTarget {
  serverId: string;
  callId: string;
  question: string;
}

export interface OwnerCallTranscribedHooks {
  caption(line: OwnerCallCaption): void;
  proposal(decision: string): void;
}

function replyText(reply: OwnerCallVoiceReply): string {
  if (!reply.notice) return reply.say;
  const { errorMessage, t } = currentText();
  return `${errorMessage(new Error(reply.notice), t("conversation.voice.error"))}\n${reply.say}`.trim();
}

export function createOwnerCallTranscribedVoice(
  port: OwnerCallTranscribedPort,
  target: OwnerCallTranscribedTarget,
  hooks: OwnerCallTranscribedHooks,
) {
  const owner = getOwner();
  const speaker = { serverId: target.serverId, agentId: `owner-call:${target.callId}` };
  const [listener, setListener] = createSignal<OwnerCallListener | null>(null);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    port.silence(speaker);
  });

  function speak(text: string): Promise<void> {
    hooks.caption({ role: "assistant", text, final: true });
    return port.speak(speaker, text);
  }

  async function submit(text: string): Promise<boolean> {
    const said = text.trim();
    hooks.caption({ role: "user", text: said, final: true });
    try {
      const reply = await port.turn(target.serverId, { callId: target.callId, text: said });
      if (disposed) return true;
      if (reply.proposal) hooks.proposal(reply.proposal);
      void speak(replyText(reply));
      return true;
    } catch {
      return false;
    }
  }

  function listen(): void {
    if (disposed) return;
    const next = runWithOwner(owner, () => port.listen({ ...speaker, submit }));
    setListener(() => next);
    flush();
  }

  queueMicrotask(() => {
    if (!disposed) void speak(target.question).finally(listen);
  });

  return {
    step: (): OwnerCallVoiceView["step"] => listener()?.phase() ?? "speaking",
    muted: () => listener()?.muted() ?? false,
    error: () => listener()?.error() ?? null,
    toggleMute: () => listener()?.toggleMute(),
  };
}
