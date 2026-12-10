import type { OwnerCallView } from "@openbot/contracts/ipc";
import type { OwnerCallPhase } from "@openbot/contracts/owner-call-phase";
import type { JSX } from "@solidjs/web";
import { createEffect, createStore, For, Match, Show, Switch } from "solid-js";
import { Button } from "../../button";
import { Textarea } from "../../form";
import { Mic, MicOff, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOff, ShieldCheck } from "../../icons";
import { useText } from "../../text";

export interface OwnerCallContext {
  channelName: string | null;
  approval: boolean;
}

export interface OwnerCallCaption {
  role: "user" | "assistant";
  text: string;
  final: boolean;
}

export interface OwnerCallVoiceView {
  step: "starting" | "listening" | "thinking" | "speaking" | "offline";
  muted: boolean;
  error: string | null;
  captions: readonly OwnerCallCaption[];
  proposal: string | null;
  onToggleMute: () => void;
}

export interface OwnerCallCardProps {
  call: OwnerCallView;
  phase: OwnerCallPhase;
  serverName: string;
  context: OwnerCallContext | null;
  busy: boolean;
  error: string | null;
  voice: OwnerCallVoiceView | null;
  onAnswer: () => void;
  onReplyInChat: () => void;
  onDecline: () => void;
  onEnd: () => void;
  onConfirm: (decision: string) => void;
  onOpenTask: () => void;
  onOpenApproval: () => void;
  onDismiss: () => void;
}

export function OwnerCallCard(props: OwnerCallCardProps) {
  const { t } = useText();
  const [answer, setAnswer] = createStore({ draft: "", reviewing: false });
  const decision = () => answer.draft.trim();
  const live = () => props.phase === "live";
  const ringing = () => props.phase === "ringing";
  const test = () => props.call.test;

  const heading = (): string => {
    if (test()) return t("chat.ownerCall.testTitle");
    switch (props.phase) {
      case "ringing":
        return t("chat.ownerCall.calling", { agent: props.call.agentName });
      case "live":
        return t("chat.ownerCall.onCall", { agent: props.call.agentName });
      case "missed":
        return t("chat.ownerCall.missedTitle");
      case "sending":
        return t("chat.ownerCall.sendingTitle");
      case "delivered":
        return t("chat.ownerCall.deliveredTitle");
      case "unresolved":
        return t("chat.ownerCall.unresolvedTitle");
      default:
        return t("chat.ownerCall.endedTitle");
    }
  };

  const status = (): string | null => {
    switch (props.phase) {
      case "elsewhere":
        return t("chat.ownerCall.elsewhere");
      case "declined":
        return t("chat.ownerCall.declined");
      case "missed":
        return t("chat.ownerCall.missed", { agent: props.call.agentName });
      case "ended":
      case "cleared":
        return t("chat.ownerCall.ended");
      case "answered-in-chat":
        return t("chat.ownerCall.answeredInChat");
      case "access-ended":
        return t("chat.ownerCall.accessEnded");
      case "sending":
        return t("chat.ownerCall.sending");
      case "delivered":
        return t("chat.ownerCall.receipt", { decision: props.call.decision ?? "" });
      case "unresolved":
        return t("chat.ownerCall.unresolved", { decision: props.call.decision ?? "" });
      case "test-answered":
        return t("chat.ownerCall.testAnswered");
      default:
        return null;
    }
  };

  const icon = (): JSX.Element => {
    if (props.phase === "ringing") return <PhoneIncoming aria-hidden="true" />;
    if (props.phase === "live") return <PhoneCall aria-hidden="true" />;
    if (props.phase === "missed") return <PhoneMissed aria-hidden="true" />;
    return <PhoneOff aria-hidden="true" />;
  };

  createEffect(
    () => props.voice?.proposal ?? null,
    (proposal) => {
      if (proposal === null) return;
      setAnswer((state) => {
        state.draft = proposal;
        state.reviewing = false;
      });
    },
  );

  const voiceStep = (): string | null => {
    const voice = props.voice;
    if (!live() || !voice || voice.error) return null;
    if (voice.step === "starting") return t("chat.ownerCall.voiceStarting");
    if (voice.step === "speaking") return t("chat.ownerCall.voiceSpeaking", { agent: props.call.agentName });
    if (voice.step === "thinking") return t("chat.ownerCall.voiceThinking");
    if (voice.muted) return t("chat.ownerCall.voiceMuted");
    return t("chat.ownerCall.voiceListening");
  };
  const voiceFailed = () => (live() && props.voice?.error) || null;

  const channelName = () => props.context?.channelName ?? null;
  const answerable = () => live() && props.context !== null;

  function confirm(): void {
    const text = decision();
    if (!text || props.busy || !props.context) return;
    if (props.context.channelName !== null && !answer.reviewing) {
      setAnswer((state) => {
        state.reviewing = true;
      });
      return;
    }
    props.onConfirm(text);
  }

  const canOpenTask = () =>
    !test() && (live() || props.phase === "delivered" || props.phase === "unresolved" || props.phase === "sending");
  const canReplyInChat = () =>
    !test() &&
    (ringing() ||
      props.phase === "missed" ||
      props.phase === "ended" ||
      (live() && (props.voice === null || props.voice.error !== null)));
  const dismissable = () => !ringing() && !live();

  return (
    <article class="owner-call-card" data-phase={props.phase} aria-label={heading()}>
      <header class="owner-call-card-header">
        <span class="owner-call-card-icon">{icon()}</span>
        <div class="owner-call-card-who">
          <p class="owner-call-card-kicker">{props.serverName}</p>
          <h2 class="owner-call-card-title">{heading()}</h2>
          <Show when={!test() && props.call.taskTitle}>{(title) => <p class="owner-call-card-task">{title()}</p>}</Show>
        </div>
      </header>
      <Show
        when={!test()}
        fallback={
          <Show when={ringing()}>
            <p class="owner-call-card-question">{t("chat.ownerCall.testBody")}</p>
          </Show>
        }
      >
        <Show when={ringing() || live()}>
          <blockquote class="owner-call-card-question">{props.call.question}</blockquote>
        </Show>
      </Show>
      <Show when={status()}>
        {(text) => (
          <p class="owner-call-card-status" role="status">
            {text()}
          </p>
        )}
      </Show>
      <Show when={voiceStep()}>
        {(step) => (
          <p class="owner-call-card-voice" role="status" data-step={props.voice?.step}>
            {step()}
          </p>
        )}
      </Show>
      <Show when={voiceFailed()}>
        {(reason) => (
          <p class="owner-call-card-error" role="alert">
            {t("chat.ownerCall.voiceFailed", { reason: reason() })}
          </p>
        )}
      </Show>
      <Show when={live() && props.voice && props.voice.captions.length > 0}>
        <ol class="owner-call-card-captions" aria-label={t("chat.ownerCall.captions")} aria-live="polite">
          <For each={props.voice?.captions ?? []}>
            {(line) => (
              <li data-role={line.role}>
                <span class="owner-call-card-caption-who">
                  {line.role === "user" ? t("chat.ownerCall.captionYou") : props.call.agentName}
                </span>
                {line.text}
              </li>
            )}
          </For>
        </ol>
      </Show>
      <Show when={live() && props.context === null}>
        <p class="owner-call-card-status" role="note">
          {t("chat.ownerCall.contextUnknown", { server: props.serverName })}
        </p>
      </Show>
      <Show when={live() && props.context?.approval}>
        <div class="owner-call-card-approval">
          <ShieldCheck aria-hidden="true" />
          <p>{t("chat.ownerCall.approvalNote")}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => props.onOpenApproval()}>
            {t("chat.ownerCall.openApproval")}
          </Button>
        </div>
      </Show>
      <Show when={answerable()}>
        <Switch>
          <Match when={answer.reviewing && channelName()}>
            {(channel) => (
              <div class="owner-call-card-share">
                <p>{t("chat.ownerCall.channelPreview", { channel: channel() })}</p>
                <blockquote class="owner-call-card-share-text">{decision()}</blockquote>
              </div>
            )}
          </Match>
          <Match when={!answer.reviewing}>
            <Textarea
              class="owner-call-card-answer"
              aria-label={t("chat.ownerCall.answerLabel")}
              placeholder={t("chat.ownerCall.answerLabel")}
              rows={2}
              value={answer.draft}
              disabled={props.busy}
              onValueChange={(value) =>
                setAnswer((state) => {
                  state.draft = value;
                })
              }
            />
          </Match>
        </Switch>
      </Show>
      <Show when={props.error}>
        {(text) => (
          <p class="owner-call-card-error" role="alert">
            {text()}
          </p>
        )}
      </Show>
      <div class="owner-call-card-actions">
        <Show when={ringing()}>
          <Button type="button" size="sm" disabled={props.busy} onClick={() => props.onAnswer()}>
            {t("chat.ownerCall.answer")}
          </Button>
        </Show>
        <Show when={answerable()}>
          <Show
            when={answer.reviewing && channelName()}
            fallback={
              <Button type="button" size="sm" disabled={props.busy || !decision()} onClick={confirm}>
                {t("chat.ownerCall.confirm")}
              </Button>
            }
          >
            {(channel) => (
              <>
                <Button type="button" size="sm" disabled={props.busy} onClick={confirm}>
                  {t("chat.ownerCall.channelConfirm", { channel: channel() })}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={props.busy}
                  onClick={() =>
                    setAnswer((state) => {
                      state.reviewing = false;
                    })
                  }
                >
                  {t("chat.ownerCall.edit")}
                </Button>
              </>
            )}
          </Show>
        </Show>
        <Show when={canReplyInChat()}>
          <Button
            type="button"
            size="sm"
            variant={ringing() ? "outline" : "default"}
            disabled={props.busy}
            onClick={() => props.onReplyInChat()}
          >
            {t("chat.ownerCall.replyInChat")}
          </Button>
        </Show>
        <Show when={canOpenTask()}>
          <Button type="button" size="sm" variant="outline" onClick={() => props.onOpenTask()}>
            {t("chat.ownerCall.openTask")}
          </Button>
        </Show>
        <Show when={ringing()}>
          <Button
            type="button"
            size="sm"
            variant="destructive-ghost"
            disabled={props.busy}
            onClick={() => props.onDecline()}
          >
            {t("chat.ownerCall.decline")}
          </Button>
        </Show>
        <Show when={live() ? props.voice : null}>
          {(voice) => (
            <Button type="button" size="sm" variant="outline" onClick={() => voice().onToggleMute()}>
              {voice().muted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
              {voice().muted ? t("chat.ownerCall.unmute") : t("chat.ownerCall.mute")}
            </Button>
          )}
        </Show>
        <Show when={live()}>
          <Button type="button" size="sm" variant="destructive" disabled={props.busy} onClick={() => props.onEnd()}>
            {t("chat.ownerCall.end")}
          </Button>
        </Show>
        <Show when={dismissable()}>
          <Button type="button" size="sm" variant="ghost" onClick={() => props.onDismiss()}>
            {t("chat.ownerCall.dismiss")}
          </Button>
        </Show>
      </div>
    </article>
  );
}

export function OwnerCallStack(props: { children: JSX.Element }) {
  const { t } = useText();
  return (
    <section class="owner-call-stack" aria-label={t("chat.ownerCall.region")}>
      {props.children}
    </section>
  );
}
