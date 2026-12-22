import { useSyncExternalStore } from "react";
import { useVoiceCall } from "@/features/voice/model/voice-call";
import type { LiveConversationPhase } from "./live-conversation";

export type OwnerCallVoiceMode = "realtime" | "transcribed";

export interface OwnerCallVoiceCall {
  serverId: string;
  callId: string;
  agentId: string;
  agentName: string;
  question: string;
  mode: OwnerCallVoiceMode;
}

export interface OwnerCallVoiceSnapshot {
  call: OwnerCallVoiceCall | null;
  open: boolean;
  phase: LiveConversationPhase;
  muted: boolean;
  caption: string;
  error: string | null;
  proposal: string | null;
}

interface OwnerCallVoiceControls {
  toggleMute: () => void;
  end: () => void;
}

const IDLE: OwnerCallVoiceSnapshot = {
  call: null,
  open: false,
  phase: "starting",
  muted: false,
  caption: "",
  error: null,
  proposal: null,
};

let snapshot = IDLE;
let controls: OwnerCallVoiceControls | null = null;
const listeners = new Set<() => void>();

function publish(next: OwnerCallVoiceSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isOwnerCallVoiceOf(call: OwnerCallVoiceCall | null, serverId: string, callId: string): boolean {
  return call !== null && call.serverId === serverId && call.callId === callId;
}

export function beginOwnerCallVoice(call: OwnerCallVoiceCall): void {
  if (isOwnerCallVoiceOf(snapshot.call, call.serverId, call.callId)) return;
  controls?.end();
  const voiceCall = useVoiceCall.getState().live;
  if (voiceCall?.open && !voiceCall.exit) voiceCall.end();
  publish({ ...IDLE, call });
}

export function ownerCallVoiceRunning(): boolean {
  return snapshot.call !== null;
}

export function endOwnerCallVoice(serverId: string, callId: string): void {
  if (!isOwnerCallVoiceOf(snapshot.call, serverId, callId)) return;
  controls?.end();
  publish(IDLE);
}

export function forgetOwnerCallVoice(): void {
  if (snapshot.call) publish(IDLE);
}

export function showOwnerCallVoice(change: Omit<OwnerCallVoiceSnapshot, "call" | "proposal">): void {
  if (!snapshot.call) return;
  const same =
    snapshot.open === change.open &&
    snapshot.phase === change.phase &&
    snapshot.muted === change.muted &&
    snapshot.caption === change.caption &&
    snapshot.error === change.error;
  if (!same) publish({ ...snapshot, ...change });
}

export function proposeOwnerCallDecision(serverId: string, callId: string, decision: string): void {
  if (isOwnerCallVoiceOf(snapshot.call, serverId, callId)) publish({ ...snapshot, proposal: decision });
}

export function setOwnerCallVoiceControls(next: OwnerCallVoiceControls | null): void {
  controls = next;
}

export function toggleOwnerCallVoiceMute(): void {
  controls?.toggleMute();
}

export function useOwnerCallVoice(): OwnerCallVoiceSnapshot {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
}
