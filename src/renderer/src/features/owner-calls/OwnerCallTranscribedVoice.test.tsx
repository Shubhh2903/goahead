import type {
  OwnerCallDecisionInput,
  OwnerCallResult,
  OwnerCallServerEvent,
  OwnerCallView,
  OwnerCallVoiceReply,
  OwnerCallVoiceTurn,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import type { OwnerCallVoiceView } from "@openbot/ui/features/conversation/OwnerCallCard";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { onCleanup } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OwnerCallsLayer } from "./OwnerCallsLayer";
import type { OwnerCallListenInput, OwnerCallSpeaker } from "./owner-call-transcribed-voice";
import type { OwnerCallVoiceMode } from "./owner-call-voice";
import type { OwnerCallsPort } from "./owner-calls-port";
import { createOwnerCallsStore } from "./stores/owner-calls-store";

interface Opened {
  input: OwnerCallListenInput;
  disposed: boolean;
}

const speech: {
  steps: string[];
  spoken: Array<{ agentId: string; text: string }>;
  silenced: string[];
  opened: Opened[];
} = { steps: [], spoken: [], silenced: [], opened: [] };

const SERVER = "studio";

function call(overrides: Partial<OwnerCallView> = {}): OwnerCallView {
  return {
    callId: "call-1",
    agentId: "mira",
    agentName: "Mira",
    threadId: "mira-sales",
    taskTitle: "Weekly sales report",
    question: "Should I use gross sales or net sales?",
    state: "ringing",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    claimedHere: false,
    decision: null,
    test: false,
    ...overrides,
  };
}

afterEach(() => {
  speech.steps.length = 0;
  speech.spoken.length = 0;
  speech.silenced.length = 0;
  speech.opened.length = 0;
});

function setup(mode: OwnerCallVoiceMode | null, replies: OwnerCallVoiceReply[] = []) {
  const changes = new Set<(event: OwnerCallServerEvent) => void>();
  const turn = vi.fn(async (_serverId: string, _input: OwnerCallVoiceTurn) => {
    const next = replies.shift();
    if (!next) throw new Error("No reply.");
    return next;
  });
  const port = {
    pending: vi.fn(async () => [call()]),
    state: vi.fn(async () => null),
    claim: vi.fn(
      async (_serverId: string, callId: string): Promise<OwnerCallResult> => ({
        ok: true,
        call: call({ callId, state: "claimed", claimedHere: true }),
      }),
    ),
    decline: vi.fn(async (): Promise<OwnerCallResult> => ({ ok: true, call: call({ state: "declined" }) })),
    end: vi.fn(async (): Promise<OwnerCallResult> => ({ ok: true, call: call({ state: "ended", claimedHere: true }) })),
    confirm: vi.fn(
      async (_serverId: string, input: OwnerCallDecisionInput): Promise<OwnerCallResult> => ({
        ok: true,
        call: call({ state: "delivered", claimedHere: true, decision: input.decision }),
      }),
    ),
    onChanged: (listener: (event: OwnerCallServerEvent) => void) => {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    voice: {
      available: () => true,
      mode: async () => mode,
      transcribed: {
        turn,
        speak: async (speaker: OwnerCallSpeaker, text: string) => {
          speech.steps.push(`speak:${text}`);
          speech.spoken.push({ agentId: speaker.agentId, text });
        },
        silence: (speaker: OwnerCallSpeaker) => {
          speech.silenced.push(speaker.agentId);
        },
        listen: (input: OwnerCallListenInput) => {
          speech.steps.push("listen");
          const opened: Opened = { input, disposed: false };
          speech.opened.push(opened);
          onCleanup(() => {
            opened.disposed = true;
          });
          return {
            phase: (): OwnerCallVoiceView["step"] => "listening",
            muted: () => false,
            error: () => null,
            toggleMute: () => undefined,
          };
        },
      },
      start: vi.fn(async () => ({ voiceId: "voice-1", sdp: "answer-sdp" })),
      stop: vi.fn(async () => undefined),
      onVoice: () => () => undefined,
    },
  } satisfies OwnerCallsPort;
  const store = createOwnerCallsStore(port, { hideDelayMs: 10 });
  render(() => (
    <OwnerCallsLayer
      store={store}
      serverName={() => "Studio"}
      context={() => ({ channelName: null, approval: false })}
      onOpenThread={() => undefined}
    />
  ));
  const change = (event: OwnerCallServerEvent["change"]) => {
    for (const listener of changes) listener({ serverId: SERVER, change: event });
  };
  return { port, store, turn, change };
}

async function answer(store: ReturnType<typeof setup>["store"]) {
  await store.refresh(SERVER);
  const ring = await screen.findByRole("article", { name: "Mira is calling" });
  await fireEvent.click(within(ring).getByRole("button", { name: "Answer" }));
  return screen.findByRole("article", { name: "On a call with Mira" });
}

function submitTurn(text: string): Promise<boolean> {
  const opened = speech.opened.at(-1);
  if (!opened) throw new Error("Not listening.");
  return opened.input.submit(text);
}

describe("owner call voice with speech-to-text and text-to-speech", () => {
  it("speaks the question first, then sends each spoken turn to the call and speaks the reply", async () => {
    const { port, store, turn } = setup("transcribed", [
      { say: "Net sales are $23,940.", proposal: null, sent: false, notice: null },
      { say: "You want net sales. Is that right?", proposal: "Use net sales", sent: false, notice: null },
    ]);
    const live = await answer(store);
    await waitFor(() => expect(speech.steps).toEqual(["speak:Should I use gross sales or net sales?", "listen"]));
    expect(speech.spoken[0]?.agentId).toBe("owner-call:call-1");
    expect(port.voice.start).not.toHaveBeenCalled();
    expect(speech.opened[0]?.input).toMatchObject({ serverId: SERVER, agentId: "owner-call:call-1" });
    expect(await submitTurn("What are net sales?")).toBe(true);
    expect(turn).toHaveBeenCalledWith(SERVER, { callId: "call-1", text: "What are net sales?" });
    expect(speech.spoken.at(-1)?.text).toBe("Net sales are $23,940.");
    const captions = await within(live).findByRole("list", { name: "Call captions" });
    expect(within(captions).getByText("What are net sales?")).toBeInTheDocument();
    await submitTurn("Use net sales.");
    const box = await within(live).findByRole("textbox", { name: "Your answer" });
    await waitFor(() => expect(box).toHaveValue("Use net sales"));
    expect(speech.spoken.at(-1)?.text).toBe("You want net sales. Is that right?");
  });

  it("speaks the refusal when a confirm comes before the read-back, and a failed turn is not sent", async () => {
    const { store } = setup("transcribed", [
      { say: "", proposal: null, sent: false, notice: sourceText("error.voice.ownerCall.noDecision") },
    ]);
    await answer(store);
    await waitFor(() => expect(speech.steps).toContain("listen"));
    await submitTurn("Just do it.");
    expect(speech.spoken.at(-1)?.text).toBe("Tell me your decision first.");
    expect(await submitTurn("Hello?")).toBe(false);
  });

  it("stops listening and speaking when the call ends", async () => {
    const { store, change } = setup("transcribed");
    await answer(store);
    await waitFor(() => expect(speech.steps).toContain("listen"));
    change({ kind: "state", call: call({ state: "ended", claimedHere: true }) });
    await waitFor(() => expect(speech.opened[0]?.disposed).toBe(true));
    expect(speech.silenced).toContain("owner-call:call-1");
  });

  it("keeps Reply in chat when no voice mode is available", async () => {
    const { port, store } = setup(null);
    const live = await answer(store);
    expect(await within(live).findByRole("alert")).toHaveTextContent("Type your answer or reply in chat.");
    expect(within(live).getByRole("button", { name: "Reply in chat" })).toBeInTheDocument();
    expect(port.voice.start).not.toHaveBeenCalled();
    expect(speech.steps).toEqual([]);
  });
});
