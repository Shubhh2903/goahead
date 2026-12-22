import type { OwnerCallResult, OwnerCallView } from "@openbot/contracts/ipc";
import {
  type OwnerCallNotice,
  type OwnerCallPhase,
  ownerCallPhase,
  ownerCallRefusalNotice,
} from "@openbot/contracts/owner-call-phase";
import { router, useLocalSearchParams } from "expo-router";
import { Button, Spinner, Typography } from "heroui-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useChannels } from "@/features/channels/components/use-channels";
import { ownerCallTranscribedAvailable } from "@/features/chat/components/use-owner-call-transcribed-voice";
import {
  forgetOwnerCallTest,
  openOwnerCallThread,
  ownerCallKey,
  ownerCallTest,
  setShownOwnerCall,
  shownOwnerCall,
} from "@/features/chat/model/owner-call-navigation";
import {
  beginOwnerCallVoice,
  endOwnerCallVoice,
  isOwnerCallVoiceOf,
  type OwnerCallVoiceMode,
  type OwnerCallVoiceSnapshot,
  toggleOwnerCallVoiceMute,
  useOwnerCallVoice,
} from "@/features/chat/model/owner-call-voice-session";
import { SettingsContent, SettingsNote } from "@/features/settings/components/settings-content";
import { liveVoiceWebRtc } from "@/features/voice/model/live-voice-webrtc";
import { useGptLiveMissing } from "@/features/voice/model/voice-call";
import { useVoiceSettings } from "@/features/voice/model/voice-settings";
import { useApprovalRequests } from "@/features/workspace/components/use-live-workspace";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { subscribeOwnerCallChanges } from "@/features/workspace/model/owner-call-events";
import { SheetCloseAction } from "@/shared/components/sheet-close-action";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { haptics } from "@/shared/lib/haptics";
import { type MobileText, useText } from "@/shared/lib/text";

interface CallState {
  call: OwnerCallView | null;
  notice: OwnerCallNotice | null;
  loaded: boolean;
}

function headingFor(t: MobileText["t"], call: OwnerCallView, phase: OwnerCallPhase): string {
  if (call.test) return t("mobile.chat.ownerCall.testTitle");
  switch (phase) {
    case "ringing":
      return t("mobile.chat.ownerCall.calling", { agent: call.agentName });
    case "live":
      return t("mobile.chat.ownerCall.onCall", { agent: call.agentName });
    case "missed":
      return t("mobile.chat.ownerCall.missedTitle");
    case "sending":
      return t("mobile.chat.ownerCall.sendingTitle");
    case "delivered":
      return t("mobile.chat.ownerCall.deliveredTitle");
    case "unresolved":
      return t("mobile.chat.ownerCall.unresolvedTitle");
    default:
      return t("mobile.chat.ownerCall.endedTitle");
  }
}

function voiceStepFor(t: MobileText["t"], call: OwnerCallView, voice: OwnerCallVoiceSnapshot): string | null {
  if (!voice.open || voice.error) return null;
  switch (voice.phase) {
    case "starting":
      return t("mobile.chat.ownerCall.voiceStarting");
    case "speaking":
      return t("mobile.chat.ownerCall.voiceSpeaking", { agent: call.agentName });
    case "thinking":
    case "sending":
      return t("mobile.chat.ownerCall.voiceThinking");
    case "offline":
      return null;
    default:
      return voice.muted ? t("mobile.chat.ownerCall.voiceMuted") : t("mobile.chat.ownerCall.voiceListening");
  }
}

function statusFor(t: MobileText["t"], call: OwnerCallView, phase: OwnerCallPhase): string | null {
  const decision = call.decision ?? "";
  switch (phase) {
    case "elsewhere":
      return t("mobile.chat.ownerCall.elsewhere");
    case "declined":
      return t("mobile.chat.ownerCall.declined");
    case "missed":
      return t("mobile.chat.ownerCall.missed", { agent: call.agentName });
    case "ended":
    case "cleared":
      return t("mobile.chat.ownerCall.ended");
    case "answered-in-chat":
      return t("mobile.chat.ownerCall.answeredInChat");
    case "access-ended":
      return t("mobile.chat.ownerCall.accessEnded");
    case "sending":
      return t("mobile.chat.ownerCall.sending");
    case "delivered":
      return t("mobile.chat.ownerCall.receipt", { decision });
    case "unresolved":
      return t("mobile.chat.ownerCall.unresolved", { decision });
    case "test-answered":
      return t("mobile.chat.ownerCall.testAnswered");
    default:
      return call.test ? t("mobile.chat.ownerCall.testBody") : null;
  }
}

export function OwnerCallScreen() {
  const text = useText();
  const { t, errorMessage } = text;
  const { serverId, callId } = useLocalSearchParams<{ serverId: string; callId: string }>();
  const actions = useMobileWorkspaceActions();
  const allowed = useMobileWorkspaceSelector(
    (workspace) => workspace.servers.find((server) => server.id === serverId)?.role === "owner",
  );
  const serverName = useMobileWorkspaceSelector(
    (workspace) => workspace.servers.find((server) => server.id === serverId)?.name ?? "",
  );
  const { channels, listed: channelsListed } = useChannels(serverId);
  const approvals = useApprovalRequests(serverId);
  const [state, setState] = useState<CallState>(() => {
    const test = ownerCallTest(serverId, callId);
    return { call: test, notice: null, loaded: test !== null };
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const gptLiveMissing = useGptLiveMissing(serverId);
  const gptLive = useVoiceSettings((settings) => settings.gptLive) && liveVoiceWebRtc !== null && !gptLiveMissing;
  const voiceMode: OwnerCallVoiceMode | null = gptLive
    ? "realtime"
    : ownerCallTranscribedAvailable
      ? "transcribed"
      : null;
  const voiceChosen = voiceMode !== null;
  const ownerVoice = useOwnerCallVoice();
  const voice = isOwnerCallVoiceOf(ownerVoice.call, serverId, callId) ? ownerVoice : null;
  const proposal = voice?.proposal ?? null;

  useEffect(() => {
    if (proposal === null) return;
    setDraft(proposal);
    setReviewing(false);
  }, [proposal]);

  useEffect(() => {
    setShownOwnerCall(ownerCallKey(serverId, callId));
    return () => {
      setShownOwnerCall(null);
      forgetOwnerCallTest(serverId, callId);
    };
  }, [serverId, callId]);

  useEffect(() => {
    if (ownerCallTest(serverId, callId)) return;
    let active = true;
    actions
      .loadOwnerCall(callId, serverId)
      .then((call) => {
        if (active) setState((current) => ({ ...current, call: call ?? current.call, loaded: true }));
      })
      .catch(() => {
        if (active) setState((current) => ({ ...current, loaded: true }));
      });
    const stop = subscribeOwnerCallChanges((changedServer, change) => {
      if (changedServer !== serverId || change.call.callId !== callId) return;
      setState((current) => {
        const wasRinging = current.call?.state === "ringing";
        const cleared = change.call.state === "ended" && wasRinging && !change.call.claimedHere;
        return { call: change.call, notice: cleared ? "cleared" : current.notice, loaded: true };
      });
    });
    return () => {
      active = false;
      stop();
    };
  }, [actions, callId, serverId]);

  const { call } = state;
  const ringEndsAt = call?.state === "ringing" ? Date.parse(call.expiresAt) : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (ringEndsAt === null) return;
    const wait = ringEndsAt - Date.now();
    if (wait <= 0) {
      setNow(Date.now());
      return;
    }
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [ringEndsAt]);
  const live = call?.state === "claimed" && call.claimedHere;
  const heldWithoutVoice = useRef(false);
  heldWithoutVoice.current = live && voice === null;
  useEffect(
    () => () => {
      if (heldWithoutVoice.current) void actions.endOwnerCall(callId, serverId).catch(() => undefined);
    },
    [actions, callId, serverId],
  );
  const notice: OwnerCallNotice | null = !allowed && live ? "access-ended" : state.notice;

  if (!call)
    return (
      <>
        <SheetCloseAction onPress={() => router.back()} />
        <SettingsContent>
          <SettingsNote>{state.loaded ? t("mobile.chat.ownerCall.gone") : <Spinner size="sm" />}</SettingsNote>
        </SettingsContent>
      </>
    );

  const phase = ownerCallPhase(call, notice, now);
  const target = { serverId, agentId: call.agentId, threadId: call.threadId };
  const channel = channels.find((candidate) =>
    candidate.threads?.some((thread) => thread.agentId === call.agentId && thread.threadId === call.threadId),
  );
  const approval = approvals.some((request) => request.agentId === call.agentId && request.threadId === call.threadId);

  async function act(action: () => Promise<OwnerCallResult>): Promise<OwnerCallResult | null> {
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if (result.ok) {
        setState((current) => ({ ...current, call: result.call }));
      } else {
        const refused = ownerCallRefusalNotice(result.reason);
        setState((current) => ({ ...current, call: result.call ?? current.call, notice: refused ?? current.notice }));
        if (result.reason === "delivery-failed") {
          const latest = await actions.loadOwnerCall(callId, serverId).catch(() => null);
          if (latest) setState((current) => ({ ...current, call: latest }));
        }
      }
      return result;
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("mobile.chat.ownerCall.actionFailed")));
      return null;
    } finally {
      setBusy(false);
    }
  }

  function close() {
    void haptics.impact("soft");
    router.back();
  }

  function openThread() {
    router.back();
    openOwnerCallThread(target);
  }

  function talk(view: OwnerCallView) {
    if (!voiceMode) return;
    beginOwnerCallVoice({
      serverId,
      callId,
      agentId: view.agentId,
      agentName: view.agentName,
      question: view.question,
      mode: voiceMode,
    });
  }

  function answer() {
    void haptics.impact("medium");
    if (call?.test) {
      setState((current) => ({ ...current, notice: "test-answered" }));
      return;
    }
    void act(() => actions.claimOwnerCall(callId, serverId)).then((result) => {
      if (result?.ok && result.call.state === "claimed" && result.call.claimedHere) {
        if (voiceMode) talk(result.call);
        else if (shownOwnerCall() !== ownerCallKey(serverId, callId))
          void actions.endOwnerCall(callId, serverId).catch(() => undefined);
      }
    });
  }

  function end() {
    endOwnerCallVoice(serverId, callId);
    void act(() => actions.endOwnerCall(callId, serverId));
  }

  function decline() {
    if (call?.test) {
      close();
      return;
    }
    void act(() => actions.declineOwnerCall(callId, serverId)).then(() => router.back());
  }

  function replyInChat() {
    if (call?.state === "ringing") void actions.declineOwnerCall(callId, serverId).catch(() => undefined);
    if (live) {
      endOwnerCallVoice(serverId, callId);
      void actions.endOwnerCall(callId, serverId).catch(() => undefined);
    }
    openThread();
  }

  function confirm() {
    const decision = draft.trim();
    if (!decision || !channelsListed) return;
    if (channel && !reviewing) {
      setReviewing(true);
      return;
    }
    void act(() => actions.confirmOwnerCall({ callId, decision }, serverId)).then((result) => {
      if (result?.ok) void haptics.notification("success");
    });
  }

  const status = statusFor(t, call, phase);
  const voiceOpen = live && voice?.open === true;
  const voiceStep = live && voice ? voiceStepFor(t, call, voice) : null;
  const voiceFailed = voiceOpen && voice?.error ? voice.error : null;
  const chatFallback = live && (!voiceOpen || voiceFailed !== null);
  const ringingNow = phase === "ringing";
  const question = (ringingNow || live) && !call.test ? call.question : "";

  return (
    <>
      <SheetCloseAction onPress={close} />
      <SettingsContent>
        <View className="gap-2 px-4">
          <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
            {serverName}
          </Typography.Paragraph>
          <Typography.Heading type="h3" accessibilityRole="header">
            {headingFor(t, call, phase)}
          </Typography.Heading>
          {call.taskTitle ? (
            <Typography.Paragraph className="text-grouped-secondary">{call.taskTitle}</Typography.Paragraph>
          ) : null}
          {question ? <Typography.Paragraph>{question}</Typography.Paragraph> : null}
          {status ? <Typography.Paragraph accessibilityLiveRegion="polite">{status}</Typography.Paragraph> : null}
          {voiceStep ? (
            <Typography.Paragraph accessibilityLiveRegion="polite" className="text-grouped-secondary">
              {voiceStep}
            </Typography.Paragraph>
          ) : null}
          {voiceOpen && voice?.caption ? (
            <Typography.Paragraph accessibilityLabel={t("mobile.chat.ownerCall.captions")}>
              {voice.caption}
            </Typography.Paragraph>
          ) : null}
          {voiceFailed ? (
            <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="text-danger-text">
              {t("mobile.chat.ownerCall.voiceFailed", { reason: voiceFailed })}
            </Typography.Paragraph>
          ) : null}
          {live && approval ? (
            <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
              {t("mobile.chat.ownerCall.approvalNote")}
            </Typography.Paragraph>
          ) : null}
        </View>
        {live && !reviewing ? (
          <SheetFormField
            label={t("mobile.chat.ownerCall.answerLabel")}
            multiline
            value={draft}
            onChangeText={setDraft}
          />
        ) : null}
        {live && reviewing && channel ? (
          <View className="gap-2 px-4">
            <Typography.Paragraph>
              {t("mobile.chat.ownerCall.channelPreview", { channel: channel.name })}
            </Typography.Paragraph>
            <Typography.Paragraph className="text-grouped-secondary">{draft.trim()}</Typography.Paragraph>
          </View>
        ) : null}
        {error ? (
          <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="px-4 text-danger-text">
            {error}
          </Typography.Paragraph>
        ) : null}
        <View className="gap-3 px-4">
          {ringingNow ? (
            <Button className="bg-action" isDisabled={busy} onPress={answer}>
              <Button.Label className="text-action-foreground">{t("mobile.chat.ownerCall.answer")}</Button.Label>
            </Button>
          ) : null}
          {live ? (
            <Button className="bg-action" isDisabled={busy || !draft.trim() || !channelsListed} onPress={confirm}>
              <Button.Label className="text-action-foreground">
                {reviewing && channel
                  ? t("mobile.chat.ownerCall.channelConfirm", { channel: channel.name })
                  : t("mobile.chat.ownerCall.confirm")}
              </Button.Label>
            </Button>
          ) : null}
          {live && reviewing ? (
            <Button variant="ghost" isDisabled={busy} onPress={() => setReviewing(false)}>
              <Button.Label>{t("mobile.chat.ownerCall.edit")}</Button.Label>
            </Button>
          ) : null}
          {live && approval ? (
            <Button variant="ghost" onPress={openThread}>
              <Button.Label>{t("mobile.chat.ownerCall.openApproval")}</Button.Label>
            </Button>
          ) : null}
          {voiceOpen ? (
            <Button variant="secondary" onPress={toggleOwnerCallVoiceMute}>
              <Button.Label>
                {voice?.muted ? t("mobile.chat.ownerCall.unmute") : t("mobile.chat.ownerCall.mute")}
              </Button.Label>
            </Button>
          ) : null}
          {live && !voiceOpen && voiceChosen ? (
            <Button variant="secondary" isDisabled={busy} onPress={() => talk(call)}>
              <Button.Label>{t("mobile.chat.ownerCall.talk")}</Button.Label>
            </Button>
          ) : null}
          {!call.test && (ringingNow || phase === "missed" || phase === "ended" || chatFallback) ? (
            <Button variant="ghost" isDisabled={busy} onPress={replyInChat}>
              <Button.Label>{t("mobile.chat.ownerCall.replyInChat")}</Button.Label>
            </Button>
          ) : null}
          {!call.test && (live || phase === "sending" || phase === "delivered" || phase === "unresolved") ? (
            <Button variant="ghost" onPress={openThread}>
              <Button.Label>{t("mobile.chat.ownerCall.openTask")}</Button.Label>
            </Button>
          ) : null}
          {ringingNow ? (
            <Button variant="danger-soft" isDisabled={busy} onPress={decline}>
              <Button.Label>{t("mobile.chat.ownerCall.decline")}</Button.Label>
            </Button>
          ) : null}
          {live ? (
            <Button variant="danger" isDisabled={busy} onPress={end}>
              <Button.Label>{t("mobile.chat.ownerCall.end")}</Button.Label>
            </Button>
          ) : null}
        </View>
      </SettingsContent>
    </>
  );
}
