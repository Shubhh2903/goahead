import {
  LOCAL_SERVER_ID,
  type OpenBotDesktopApi,
  type OwnerCallChange,
  type OwnerCallResult,
  type OwnerCallServerEvent,
  type OwnerCallSettings,
  type OwnerCallView,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";

interface MockOwnerCallAgent {
  id: string;
  name: string;
}

const RING_MS = 60_000;

export function mockOwnerCalls(
  agents: () => readonly MockOwnerCallAgent[],
  ringing = false,
): OpenBotDesktopApi["ownerCalls"] {
  const listeners = new Set<(event: OwnerCallServerEvent) => void>();
  const agent = agents()[0] ?? { id: "mira", name: "Mira" };
  let settings: OwnerCallSettings = {
    enabled: true,
    agentIds: [agent.id],
    quietHours: { start: "22:00", end: "07:00", timeZone: "Europe/Berlin" },
  };
  const calls = new Map<string, OwnerCallView>(
    ringing
      ? [
          [
            "owner-call-sample",
            {
              callId: "owner-call-sample",
              agentId: agent.id,
              agentName: agent.name,
              threadId: `${agent.id}-weekly-sales`,
              taskTitle: "Weekly sales report",
              question:
                "Which total should I use in the weekly report: gross sales of $24,680 or net sales of $23,940?",
              state: "ringing",
              expiresAt: new Date(Date.now() + RING_MS).toISOString(),
              claimedHere: false,
              decision: null,
              test: false,
            },
          ],
        ]
      : [],
  );
  let tests = 0;

  const emit = (change: OwnerCallChange) => {
    for (const listener of listeners) listener({ serverId: LOCAL_SERVER_ID, change: structuredClone(change) });
  };
  const move = (
    callId: string,
    from: readonly OwnerCallView["state"][],
    next: Partial<OwnerCallView>,
  ): OwnerCallResult => {
    const call = calls.get(callId);
    if (!call) return { ok: false, reason: "unknown", call: null };
    if (!from.includes(call.state))
      return {
        ok: false,
        reason: call.state === "claimed" ? "claimed" : call.state === "missed" ? "missed" : "closed",
        call: structuredClone(call),
      };
    const moved = { ...call, ...next };
    calls.set(callId, moved);
    emit({ kind: "state", call: moved });
    return { ok: true, call: structuredClone(moved) };
  };

  return {
    pending: async () =>
      [...calls.values()].filter((call) => call.state === "ringing").map((call) => structuredClone(call)),
    state: async (callId) => structuredClone(calls.get(callId) ?? null),
    claim: async (callId) => move(callId, ["ringing"], { state: "claimed", claimedHere: true }),
    decline: async (callId) => move(callId, ["ringing"], { state: "declined" }),
    end: async (callId) => move(callId, ["ringing", "claimed"], { state: "ended" }),
    confirm: async ({ callId, decision }) => {
      const call = calls.get(callId);
      if (call?.state === "delivered") return { ok: true, call: structuredClone(call) };
      if (call?.state !== "claimed" || !call.claimedHere) return move(callId, [], {});
      return move(callId, ["claimed"], { state: "delivered", decision });
    },
    getSettings: async () => structuredClone(settings),
    setSettings: async (next) => {
      settings = structuredClone(next);
      return structuredClone(settings);
    },
    testRing: async () => ({
      callId: `test-${++tests}`,
      agentId: "owner-call-test",
      agentName: "",
      threadId: "",
      taskTitle: null,
      question: "",
      state: "ringing",
      expiresAt: new Date(Date.now() + RING_MS).toISOString(),
      claimedHere: false,
      decision: null,
      test: true,
    }),
    onChanged: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    startVoice: async () => {
      throw new Error(sourceText("error.voice.live.off"));
    },
    stopVoice: async () => undefined,
    voiceTurn: async () => {
      throw new Error(sourceText("error.voice.live.off"));
    },
    onVoice: () => () => undefined,
  };
}
