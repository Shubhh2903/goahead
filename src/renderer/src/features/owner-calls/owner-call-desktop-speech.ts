import type { OwnerCallVoiceReply, OwnerCallVoiceTurn } from "@openbot/contracts/ipc";
import { createVoiceConversation, type VoiceConversationDeps } from "../conversation/stores/voice-conversation-store";
import { dropDictatedReply, speakVoiceReply } from "../speech/speech-replies";
import type { OwnerCallTranscribedPort } from "./owner-call-transcribed-voice";

export function desktopOwnerCallSpeech(
  { voice, agent }: Pick<VoiceConversationDeps, "voice" | "agent">,
  turn: (serverId: string, input: OwnerCallVoiceTurn) => Promise<OwnerCallVoiceReply>,
): OwnerCallTranscribedPort {
  return {
    turn,
    speak: speakVoiceReply,
    silence: dropDictatedReply,
    listen: (input) => {
      const conversation = createVoiceConversation({
        agentId: input.agentId,
        serverId: input.serverId,
        voice,
        agent,
        hearsAudio: () => false,
        submit: (draft) => input.submit(draft.text),
        serverOnline: () => true,
        progressUpdate: () => false,
        keepsRecording: false,
        inChannel: false,
      });
      return {
        phase: conversation.phase,
        muted: conversation.muted,
        error: conversation.error,
        toggleMute: conversation.toggleMute,
      };
    },
  };
}
