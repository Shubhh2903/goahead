import { isLiveVoiceName } from "@openbot/contracts/team-protocol/live-voice-v1";
import { router, usePathname } from "expo-router";
import { Button } from "heroui-native";
import { useEffect, useRef } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { liveVoiceWebRtc } from "@/features/voice/model/live-voice-webrtc";
import { markGptLiveMissing, useVoiceCall } from "@/features/voice/model/voice-call";
import { useVoiceSettings } from "@/features/voice/model/voice-settings";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { subscribeOwnerCallChanges } from "@/features/workspace/model/owner-call-events";
import { subscribeOwnerCallVoiceEvents } from "@/features/workspace/model/owner-call-voice-events";
import { showsOnline } from "@/features/workspace/model/server-status";
import { useText } from "@/shared/lib/text";
import { useAppForeground } from "@/shared/lib/use-app-foreground";
import { ownerCallKey, shownOwnerCall } from "../model/owner-call-navigation";
import {
  beginOwnerCallVoice,
  forgetOwnerCallVoice,
  isOwnerCallVoiceOf,
  proposeOwnerCallDecision,
  setOwnerCallVoiceControls,
  showOwnerCallVoice,
  useOwnerCallVoice,
} from "../model/owner-call-voice-session";
import { useGptLiveConversation } from "./use-gpt-live-conversation";
import { ownerCallTranscribedAvailable, useOwnerCallTranscribedVoice } from "./use-owner-call-transcribed-voice";

const CALL_PATH = "/owner-call";

export function OwnerCallVoiceHost() {
  const { t } = useText();
  const voice = useOwnerCallVoice();
  const call = voice.call;
  const actions = useMobileWorkspaceActions();
  const online = useMobileWorkspaceSelector((workspace) =>
    showsOnline(workspace.servers.find((server) => server.id === call?.serverId)),
  );
  const foreground = useAppForeground();
  const chosenVoice = useVoiceSettings((state) => state.gptLiveVoice);
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const realtime = call?.mode === "realtime";
  const lastCall = useRef(call);
  if (call) lastCall.current = call;
  const otherVoiceCall = useVoiceCall((state) => state.request?.id ?? null);
  const voiceCallAtStart = useRef<string | null>(null);
  const gpt = useGptLiveConversation({
    active: realtime && liveVoiceWebRtc !== null,
    enabled: realtime,
    online,
    focused: true,
    foreground,
    endsOnBack: false,
    agentId: call?.agentId ?? "",
    voice: chosenVoice,
    serverId: call?.serverId ?? "",
    startSession: async (input) => {
      if (!call) throw new Error(t("mobile.chat.ownerCall.actionFailed"));
      const session = await actions.startOwnerCallVoice(
        { callId: call.callId, sdp: input.sdp, ...(isLiveVoiceName(input.voice) ? { voice: input.voice } : {}) },
        call.serverId,
      );
      return { sessionId: session.voiceId, sdp: session.sdp };
    },
    stopSession: async (sessionId) => {
      if (call) await actions.stopOwnerCallVoice({ callId: call.callId, voiceId: sessionId }, call.serverId);
    },
    onPhoneVoice: () => {
      const last = lastCall.current;
      if (!last) return;
      markGptLiveMissing(last.serverId);
      if (!ownerCallTranscribedAvailable) return;
      void actions.loadOwnerCall(last.callId, last.serverId).then(
        (view) => {
          if (view?.state === "claimed" && view.claimedHere) beginOwnerCallVoice({ ...last, mode: "transcribed" });
        },
        () => undefined,
      );
    },
  });
  const transcribed = useOwnerCallTranscribedVoice({
    active: call?.mode === "transcribed",
    foreground,
    question: call?.question ?? "",
    turn: async (text) => {
      if (!call) throw new Error(t("mobile.chat.ownerCall.actionFailed"));
      return actions.ownerCallVoiceTurn({ callId: call.callId, text }, call.serverId);
    },
    onProposal: (decision) => {
      if (call) proposeOwnerCallDecision(call.serverId, call.callId, decision);
    },
  });
  const live = realtime ? gpt : transcribed;

  const callKey = call ? `${call.serverId}\n${call.callId}` : null;
  const started = useRef<string | null>(null);
  const wasOpen = useRef(false);
  const { open, start, end, toggleMute } = live;

  useEffect(() => {
    if (!callKey || started.current === callKey) return;
    started.current = callKey;
    voiceCallAtStart.current = useVoiceCall.getState().request?.id ?? null;
    start();
  }, [callKey, start]);

  useEffect(() => {
    if (open && otherVoiceCall && otherVoiceCall !== voiceCallAtStart.current) end();
  }, [open, otherVoiceCall, end]);

  useEffect(() => {
    if (open) wasOpen.current = true;
    else if (wasOpen.current) {
      wasOpen.current = false;
      started.current = null;
      const closed = lastCall.current;
      forgetOwnerCallVoice();
      if (closed && shownOwnerCall() !== ownerCallKey(closed.serverId, closed.callId))
        void actions.endOwnerCall(closed.callId, closed.serverId).catch(() => undefined);
    }
  }, [open, actions]);

  useEffect(() => {
    setOwnerCallVoiceControls({ toggleMute, end });
    return () => setOwnerCallVoiceControls(null);
  }, [toggleMute, end]);

  useEffect(() => {
    showOwnerCallVoice({
      open: live.open,
      phase: live.phase,
      muted: live.muted,
      caption: live.caption,
      error: live.error,
    });
  }, [live.open, live.phase, live.muted, live.caption, live.error]);

  useEffect(() => {
    if (!call) return;
    const stopChanges = subscribeOwnerCallChanges((serverId, change) => {
      if (!isOwnerCallVoiceOf(call, serverId, change.call.callId)) return;
      if (change.call.state === "claimed" && change.call.claimedHere) return;
      end();
      forgetOwnerCallVoice();
    });
    const stopProposals = subscribeOwnerCallVoiceEvents((serverId, event) => {
      if (event.kind === "proposal") proposeOwnerCallDecision(serverId, event.callId, event.decision);
    });
    return () => {
      stopChanges();
      stopProposals();
    };
  }, [call, end]);

  if (!call || !open || pathname === CALL_PATH) return null;
  return (
    <View pointerEvents="box-none" className="absolute inset-x-0 items-center" style={{ bottom: insets.bottom + 16 }}>
      <Button
        className="bg-action"
        onPress={() => router.push({ pathname: CALL_PATH, params: { serverId: call.serverId, callId: call.callId } })}
      >
        <Button.Label className="text-action-foreground">
          {t("mobile.chat.ownerCall.returnToCall", { agent: call.agentName })}
        </Button.Label>
      </Button>
    </View>
  );
}
