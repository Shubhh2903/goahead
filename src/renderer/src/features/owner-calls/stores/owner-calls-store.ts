import type { OwnerCallChange, OwnerCallResult, OwnerCallView } from "@openbot/contracts/ipc";
import {
  type OwnerCallNotice,
  type OwnerCallPhase,
  ownerCallPhase,
  ownerCallPhaseHidesSoon,
  ownerCallRefusalNotice,
} from "@openbot/contracts/owner-call-phase";
import { currentText } from "@openbot/ui/text";
import { createSignal, createStore, flush } from "solid-js";
import { createOwnerCallVoice, type OwnerCallVoiceController } from "../owner-call-voice";
import type { OwnerCallsPort } from "../owner-calls-port";

export interface OwnerCallEntry {
  key: string;
  serverId: string;
  call: OwnerCallView;
  notice: OwnerCallNotice | null;
  busy: boolean;
  error: string | null;
  proposal: string | null;
}

export interface OwnerCallsStoreOptions {
  now?: () => number;
  hideDelayMs?: number;
}

const HIDE_DELAY_MS = 4_000;
const HELD_STATES: readonly OwnerCallView["state"][] = ["ringing", "claimed", "confirmed"];
const OUTCOME_STATES: readonly OwnerCallView["state"][] = ["confirmed", "unresolved"];

export function ownerCallKey(serverId: string, callId: string): string {
  return `${serverId}\n${callId}`;
}

export function entryPhase(entry: OwnerCallEntry): OwnerCallPhase {
  return ownerCallPhase(entry.call, entry.notice);
}

function heldHere(entry: OwnerCallEntry): boolean {
  return entry.call.state === "claimed" && entry.call.claimedHere && entry.notice === null && !entry.call.test;
}

export function createOwnerCallsStore(port: OwnerCallsPort, options: OwnerCallsStoreOptions = {}) {
  const now = options.now ?? Date.now;
  const hideDelayMs = options.hideDelayMs ?? HIDE_DELAY_MS;
  const [state, setState] = createStore<{ entries: OwnerCallEntry[] }>({ entries: [] });
  const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const hideTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const write = (change: (draft: { entries: OwnerCallEntry[] }) => void) => {
    setState(change);
    flush();
  };
  const find = (key: string) => state.entries.find((entry) => entry.key === key);
  const voices = new Map<string, OwnerCallVoiceController>();
  const [voicesChanged, setVoicesChanged] = createSignal(0);

  function changeVoices(): void {
    setVoicesChanged((count) => count + 1);
    flush();
  }

  function stopVoice(key: string): void {
    const voice = voices.get(key);
    if (!voice) return;
    voices.delete(key);
    voice.dispose();
    changeVoices();
  }

  function startVoice(key: string): void {
    const entry = find(key);
    const voicePort = port.voice;
    if (!entry || voices.has(key) || !voicePort?.available(entry.serverId) || !heldHere(entry)) return;
    const voice = createOwnerCallVoice(
      voicePort,
      {
        serverId: entry.serverId,
        callId: entry.call.callId,
        agentId: entry.call.agentId,
        question: entry.call.question,
      },
      (decision) =>
        update(key, (draft) => {
          draft.proposal = decision;
        }),
    );
    voices.set(key, voice);
    changeVoices();
  }

  function clearTimer(timers: Map<string, ReturnType<typeof setTimeout>>, key: string): void {
    const timer = timers.get(key);
    if (timer) clearTimeout(timer);
    timers.delete(key);
  }

  const dismissed = new Set<string>();

  function remove(key: string): void {
    stopVoice(key);
    clearTimer(expiryTimers, key);
    clearTimer(hideTimers, key);
    write((draft) => {
      draft.entries = draft.entries.filter((entry) => entry.key !== key);
    });
  }

  function update(key: string, change: (entry: OwnerCallEntry) => void): void {
    write((draft) => {
      const entry = draft.entries.find((item) => item.key === key);
      if (entry) change(entry);
    });
    const entry = find(key);
    if (voices.has(key) && (!entry || !heldHere(entry))) stopVoice(key);
    schedule(key);
  }

  function schedule(key: string): void {
    const entry = find(key);
    clearTimer(expiryTimers, key);
    if (!entry) return;
    if (entry.call.state === "ringing" && entry.notice === null) {
      const wait = Date.parse(entry.call.expiresAt) - now();
      expiryTimers.set(
        key,
        setTimeout(() => expire(key), Math.max(0, wait)),
      );
    }
    if (ownerCallPhaseHidesSoon(entryPhase(entry))) {
      if (!hideTimers.has(key))
        hideTimers.set(
          key,
          setTimeout(() => remove(key), hideDelayMs),
        );
    } else clearTimer(hideTimers, key);
  }

  function expire(key: string): void {
    expiryTimers.delete(key);
    const entry = find(key);
    if (entry?.call.state !== "ringing") return;
    if (entry.call.test) {
      remove(key);
      return;
    }
    update(key, (draft) => {
      draft.call.state = "missed";
    });
  }

  function upsert(serverId: string, call: OwnerCallView): void {
    const key = ownerCallKey(serverId, call.callId);
    if (find(key)) {
      update(key, (draft) => {
        draft.call = call;
      });
      return;
    }
    if (dismissed.has(key)) return;
    const shows = call.state === "ringing" ? Date.parse(call.expiresAt) > now() : OUTCOME_STATES.includes(call.state);
    if (!shows) return;
    write((draft) => {
      draft.entries.push({ key, serverId, call, notice: null, busy: false, error: null, proposal: null });
    });
    schedule(key);
  }

  function applyState(serverId: string, call: OwnerCallView): void {
    const key = ownerCallKey(serverId, call.callId);
    const entry = find(key);
    if (!entry) return;
    const wasOurs = entry.call.claimedHere;
    update(key, (draft) => {
      draft.call = call;
      if (call.state === "ended" && draft.notice === null) draft.notice = wasOurs ? null : "cleared";
    });
  }

  function apply(serverId: string, change: OwnerCallChange): void {
    if (change.kind === "ring") upsert(serverId, change.call);
    else applyState(serverId, change.call);
  }

  async function refreshHeld(serverId: string, entry: OwnerCallEntry): Promise<void> {
    const call = await port.state(serverId, entry.call.callId);
    if (call) return applyState(serverId, call);
    if (entry.call.claimedHere) {
      update(entry.key, (draft) => {
        draft.notice = "access-ended";
      });
      return;
    }
    remove(entry.key);
  }

  async function refresh(serverId: string): Promise<void> {
    const pending = await port.pending(serverId);
    for (const call of pending) upsert(serverId, call);
    const ringing = new Set(pending.map((call) => call.callId));
    const held = state.entries.filter(
      (entry) =>
        entry.serverId === serverId &&
        !entry.call.test &&
        entry.notice === null &&
        HELD_STATES.includes(entry.call.state) &&
        !ringing.has(entry.call.callId),
    );
    await Promise.all(held.map((entry) => refreshHeld(serverId, entry).catch(() => undefined)));
  }

  function forgetServer(serverId: string): void {
    for (const entry of state.entries.filter((item) => item.serverId === serverId)) {
      if (entry.call.claimedHere && HELD_STATES.includes(entry.call.state)) {
        update(entry.key, (draft) => {
          draft.notice = "access-ended";
          draft.busy = false;
        });
      } else remove(entry.key);
    }
  }

  function settle(key: string, result: OwnerCallResult): void {
    if (result.ok) {
      update(key, (draft) => {
        draft.call = result.call;
        draft.error = null;
      });
      return;
    }
    const notice = ownerCallRefusalNotice(result.reason);
    const call = result.call;
    update(key, (draft) => {
      if (call) draft.call = call;
      if (notice) draft.notice = notice;
      else if (!call) draft.notice = "cleared";
    });
    if (result.reason === "delivery-failed") {
      const entry = find(key);
      if (entry) void refreshHeld(entry.serverId, entry).catch(() => undefined);
    }
  }

  async function act(key: string, action: (entry: OwnerCallEntry) => Promise<OwnerCallResult>): Promise<void> {
    const entry = find(key);
    if (!entry || entry.busy) return;
    update(key, (draft) => {
      draft.busy = true;
      draft.error = null;
    });
    try {
      settle(key, await action(entry));
    } catch (error) {
      const text = currentText();
      update(key, (draft) => {
        draft.error = text.errorMessage(error, text.t("chat.ownerCall.actionFailed"));
      });
    } finally {
      update(key, (draft) => {
        draft.busy = false;
      });
    }
  }

  function answer(key: string): Promise<void> {
    const entry = find(key);
    if (entry?.call.test) {
      update(key, (draft) => {
        draft.notice = "test-answered";
      });
      return Promise.resolve();
    }
    return act(key, (current) => port.claim(current.serverId, current.call.callId)).then(() => startVoice(key));
  }

  function decline(key: string): Promise<void> {
    if (find(key)?.call.test) {
      remove(key);
      return Promise.resolve();
    }
    return act(key, (current) => port.decline(current.serverId, current.call.callId));
  }

  function end(key: string): Promise<void> {
    stopVoice(key);
    return act(key, (current) => port.end(current.serverId, current.call.callId));
  }

  function confirm(key: string, decision: string): Promise<void> {
    return act(key, (current) => port.confirm(current.serverId, { callId: current.call.callId, decision }));
  }

  async function replyInChat(key: string): Promise<OwnerCallEntry | null> {
    const entry = find(key);
    if (!entry) return null;
    const opened = { ...entry, call: { ...entry.call } };
    const held = heldHere(entry);
    remove(key);
    if (entry.call.state === "ringing" && !entry.call.test)
      await port.decline(entry.serverId, entry.call.callId).catch(() => undefined);
    if (held) await port.end(entry.serverId, entry.call.callId).catch(() => undefined);
    return opened;
  }

  function addTest(serverId: string, call: OwnerCallView): void {
    upsert(serverId, call);
  }

  const stopEvents = port.onChanged((event) => apply(event.serverId, event.change));

  function dispose(): void {
    for (const key of [...voices.keys()]) stopVoice(key);
    stopEvents();
    for (const timer of [...expiryTimers.values(), ...hideTimers.values()]) clearTimeout(timer);
    expiryTimers.clear();
    hideTimers.clear();
  }

  return {
    entries: () => state.entries,
    refresh,
    forgetServer,
    answer,
    decline,
    end,
    confirm,
    replyInChat,
    dismiss: (key: string) => {
      dismissed.add(key);
      remove(key);
    },
    addTest,
    voice: (key: string): OwnerCallVoiceController | null => {
      voicesChanged();
      return voices.get(key) ?? null;
    },
    toggleMute: (key: string) => voices.get(key)?.toggleMute(),
    dispose,
  };
}

export type OwnerCallsStore = ReturnType<typeof createOwnerCallsStore>;
