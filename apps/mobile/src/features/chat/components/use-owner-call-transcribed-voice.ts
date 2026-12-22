import type { OwnerCallVoiceReply } from "@openbot/contracts/ipc";
import { useCallback, useEffect, useRef, useState } from "react";
import { type ReplyReading, readReply, replyVoiceFailureText } from "@/features/voice/model/reply-voice";
import { speechNative } from "@/features/voice/model/speech-native";
import { currentText } from "@/shared/lib/text";
import type { LiveConversationPhase } from "../model/live-conversation";
import { useVoiceDictation } from "./use-voice-dictation";

interface OwnerCallTranscribedInput {
  active: boolean;
  foreground: boolean;
  question: string;
  turn: (text: string) => Promise<OwnerCallVoiceReply>;
  onProposal: (decision: string) => void;
}

interface OwnerCallTranscribedState {
  open: boolean;
  phase: LiveConversationPhase;
  muted: boolean;
  caption: string;
  error: string | null;
}

const CLOSED: OwnerCallTranscribedState = {
  open: false,
  phase: "starting",
  muted: false,
  caption: "",
  error: null,
};

export const ownerCallTranscribedAvailable = speechNative !== null;

function replyText(reply: OwnerCallVoiceReply): string {
  if (!reply.notice) return reply.say;
  const { errorMessage, t } = currentText();
  return `${errorMessage(new Error(reply.notice), t("mobile.chat.ownerCall.actionFailed"))}\n${reply.say}`.trim();
}

export function useOwnerCallTranscribedVoice(input: OwnerCallTranscribedInput) {
  const [state, setState] = useState<OwnerCallTranscribedState>(CLOSED);
  const stateRef = useRef(state);
  stateRef.current = state;
  const inputRef = useRef(input);
  inputRef.current = input;
  const heard = useRef("");
  const reading = useRef<ReplyReading | null>(null);
  const listening = useRef(false);
  const generation = useRef(0);
  const dictation = useVoiceDictation({
    enabled: state.open && !state.muted && input.foreground,
    onDraft: (text) => {
      if (!listening.current) return;
      heard.current = text;
      setState((current) => ({ ...current, caption: text }));
    },
    endsOnPause: true,
  });
  const dictationRef = useRef(dictation);
  dictationRef.current = dictation;

  const update = useCallback((change: Partial<OwnerCallTranscribedState>) => {
    setState((current) => (current.open ? { ...current, ...change } : current));
  }, []);

  const listen = useCallback(() => {
    if (!stateRef.current.open || stateRef.current.muted) return;
    heard.current = "";
    listening.current = true;
    update({ phase: "listening" });
    if (!dictationRef.current.start("")) {
      listening.current = false;
      update({ muted: true, error: currentText().t("mobile.chat.ownerCall.voiceUnavailable") });
    }
  }, [update]);

  const speak = useCallback(
    (text: string, own: number) => {
      reading.current?.stop();
      update({ phase: "speaking", caption: text });
      reading.current = readReply(text, {
        onPart: () => undefined,
        onDone: () => {
          if (own === generation.current) listen();
        },
        onError: (failure, reason) => {
          if (own !== generation.current) return;
          update({ error: replyVoiceFailureText(failure, reason) });
          listen();
        },
      });
    },
    [listen, update],
  );

  const send = useCallback(
    async (text: string) => {
      const own = generation.current;
      listening.current = false;
      update({ phase: "thinking", caption: text });
      try {
        const reply = await inputRef.current.turn(text);
        if (own !== generation.current) return;
        if (reply.proposal) inputRef.current.onProposal(reply.proposal);
        speak(replyText(reply), own);
      } catch (error) {
        if (own !== generation.current) return;
        update({ error: currentText().errorMessage(error, currentText().t("mobile.chat.ownerCall.actionFailed")) });
        listen();
      }
    },
    [listen, speak, update],
  );

  const previousPhase = useRef(dictation.phase);
  useEffect(() => {
    const before = previousPhase.current;
    previousPhase.current = dictation.phase;
    if (dictation.phase !== "idle" || before === "idle" || !listening.current) return;
    const text = heard.current.trim();
    if (text) void send(text);
    else listen();
  }, [dictation.phase, listen, send]);

  const end = useCallback(() => {
    generation.current += 1;
    listening.current = false;
    reading.current?.stop();
    reading.current = null;
    dictationRef.current.cancel();
    setState(CLOSED);
  }, []);

  const start = useCallback(() => {
    if (stateRef.current.open || !inputRef.current.active || !speechNative) return;
    generation.current += 1;
    const own = generation.current;
    const opened = { ...CLOSED, open: true };
    stateRef.current = opened;
    setState(opened);
    speak(inputRef.current.question, own);
  }, [speak]);

  const toggleMute = useCallback(() => {
    if (!stateRef.current.open) return;
    if (stateRef.current.muted) {
      const next = { ...stateRef.current, muted: false, error: null };
      stateRef.current = next;
      setState(next);
      if (stateRef.current.phase === "listening") listen();
      return;
    }
    listening.current = false;
    dictationRef.current.cancel();
    update({ muted: true });
  }, [listen, update]);

  useEffect(() => {
    if (state.open && !input.foreground) end();
  }, [state.open, input.foreground, end]);

  useEffect(() => end, [end]);

  return { ...state, start, end, toggleMute };
}
