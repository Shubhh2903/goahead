import type {
  OwnerCallDecisionInput,
  OwnerCallResult,
  OwnerCallServerEvent,
  OwnerCallView,
  OwnerCallVoiceServerEvent,
  OwnerCallVoiceStart,
  OwnerCallVoiceStop,
} from "@openbot/contracts/ipc";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OwnerCallsLayer, type OwnerCallTarget } from "./OwnerCallsLayer";
import type { OwnerCallsPort } from "./owner-calls-port";
import { createOwnerCallsStore } from "./stores/owner-calls-store";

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

const track = { kind: "audio", enabled: true, stop: vi.fn() };

class FakePeer {
  closed = false;
  remote: string | null = null;
  addTrack(): void {}
  addEventListener(): void {}
  createDataChannel() {
    return { addEventListener: () => undefined, close: () => undefined };
  }
  async createOffer() {
    return { type: "offer", sdp: "offer-sdp" };
  }
  async setLocalDescription(): Promise<void> {}
  async setRemoteDescription(description: { sdp: string }): Promise<void> {
    this.remote = description.sdp;
  }
  close(): void {
    this.closed = true;
  }
}

class FakeAudioContext {
  createAnalyser() {
    return { fftSize: 0, getFloatTimeDomainData: () => undefined };
  }
  createMediaStreamSource() {
    return { connect: () => undefined };
  }
  async close(): Promise<void> {}
}

function microphone(result: "allowed" | "refused") {
  const getUserMedia = vi.fn(async () => {
    if (result === "refused") throw new DOMException("No", "NotAllowedError");
    return { getAudioTracks: () => [track], getTracks: () => [track] };
  });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  vi.stubGlobal("RTCPeerConnection", FakePeer);
  vi.stubGlobal("AudioContext", FakeAudioContext);
}

afterEach(() => {
  vi.unstubAllGlobals();
  track.stop.mockClear();
});

function setup() {
  const changes = new Set<(event: OwnerCallServerEvent) => void>();
  const voices = new Set<(event: OwnerCallVoiceServerEvent) => void>();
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
      mode: async () => "realtime" as const,
      start: vi.fn(async (_serverId: string, _input: OwnerCallVoiceStart) => ({
        voiceId: "voice-1",
        sdp: "answer-sdp",
      })),
      stop: vi.fn(async (_serverId: string, _input: OwnerCallVoiceStop) => undefined),
      onVoice: (listener: (event: OwnerCallVoiceServerEvent) => void) => {
        voices.add(listener);
        return () => voices.delete(listener);
      },
    },
  } satisfies OwnerCallsPort;
  const store = createOwnerCallsStore(port, { hideDelayMs: 10 });
  const opened: OwnerCallTarget[] = [];
  render(() => (
    <OwnerCallsLayer
      store={store}
      serverName={() => "Studio"}
      context={() => ({ channelName: null, approval: false })}
      onOpenThread={(target) => opened.push(target)}
    />
  ));
  const voice = (event: OwnerCallVoiceServerEvent["voice"]) => {
    for (const listener of voices) listener({ serverId: SERVER, voice: event });
  };
  const change = (event: OwnerCallServerEvent["change"]) => {
    for (const listener of changes) listener({ serverId: SERVER, change: event });
  };
  return { port, store, opened, voice, change };
}

async function answer(store: ReturnType<typeof setup>["store"]) {
  await store.refresh(SERVER);
  const ring = await screen.findByRole("article", { name: "Mira is calling" });
  await fireEvent.click(within(ring).getByRole("button", { name: "Answer" }));
  return screen.findByRole("article", { name: "On a call with Mira" });
}

describe("owner call voice", () => {
  it("starts voice only after the owner answers, shows captions and mute, and ends the media and the claim on End call", async () => {
    microphone("allowed");
    const { port, store, voice } = setup();
    await store.refresh(SERVER);
    expect(port.voice.start).not.toHaveBeenCalled();
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    const live = await answer(store);
    await waitFor(() => expect(port.voice.start).toHaveBeenCalledWith(SERVER, { callId: "call-1", sdp: "offer-sdp" }));
    expect(await within(live).findByText("Listening")).toBeInTheDocument();
    voice({
      kind: "transcript",
      callId: "call-1",
      voiceId: "voice-1",
      role: "assistant",
      text: "Should I use gross sales or net sales?",
      final: true,
    });
    voice({
      kind: "transcript",
      callId: "call-1",
      voiceId: "voice-1",
      role: "user",
      text: "Which did we use",
      final: false,
    });
    const captions = await within(live).findByRole("list", { name: "Call captions" });
    expect(within(captions).getByText("Which did we use")).toBeInTheDocument();
    await fireEvent.click(within(live).getByRole("button", { name: "Mute" }));
    expect(track.enabled).toBe(false);
    expect(within(live).getByText("Microphone muted")).toBeInTheDocument();
    expect(within(live).queryByRole("button", { name: "Reply in chat" })).toBeNull();
    await fireEvent.click(within(live).getByRole("button", { name: "End call" }));
    expect(track.stop).toHaveBeenCalled();
    expect(port.voice.stop).toHaveBeenCalledWith(SERVER, { callId: "call-1", voiceId: "voice-1" });
    expect(port.end).toHaveBeenCalledWith(SERVER, "call-1");
  });

  it("fills the answer from the spoken proposal and confirms it once", async () => {
    microphone("allowed");
    const { port, store, voice } = setup();
    const live = await answer(store);
    await waitFor(() => expect(port.voice.start).toHaveBeenCalled());
    voice({ kind: "proposal", callId: "call-1", voiceId: "voice-1", decision: "Use net sales" });
    const box = await within(live).findByRole("textbox", { name: "Your answer" });
    await waitFor(() => expect(box).toHaveValue("Use net sales"));
    await fireEvent.click(within(live).getByRole("button", { name: "Confirm answer" }));
    await screen.findByText("Use net sales · Task resumed");
    expect(port.confirm).toHaveBeenCalledTimes(1);
    expect(port.voice.stop).toHaveBeenCalledWith(SERVER, { callId: "call-1", voiceId: "voice-1" });
  });

  it("keeps Reply in chat when the microphone is refused, and Reply in chat releases the call", async () => {
    microphone("refused");
    const { port, store, opened } = setup();
    const live = await answer(store);
    expect(await within(live).findByRole("alert")).toHaveTextContent("Type your answer or reply in chat.");
    expect(port.voice.start).not.toHaveBeenCalled();
    await fireEvent.click(within(live).getByRole("button", { name: "Reply in chat" }));
    await waitFor(() => expect(opened).toEqual([{ serverId: SERVER, agentId: "mira", threadId: "mira-sales" }]));
    expect(port.end).toHaveBeenCalledWith(SERVER, "call-1");
  });

  it("ends the media when the host ends the call, and when the voice session disconnects keeps Reply in chat", async () => {
    microphone("allowed");
    const first = setup();
    const live = await answer(first.store);
    await waitFor(() => expect(first.port.voice.start).toHaveBeenCalled());
    first.voice({ kind: "ended", callId: "call-1", voiceId: "voice-1", error: null });
    expect(await within(live).findByRole("button", { name: "Reply in chat" })).toBeInTheDocument();
    expect(track.stop).toHaveBeenCalled();
    track.stop.mockClear();
    await fireEvent.click(within(live).getByRole("button", { name: "Unmute" }));
    await waitFor(() => expect(first.port.voice.start).toHaveBeenCalledTimes(2));
    first.change({ kind: "state", call: call({ state: "ended", claimedHere: true }) });
    await waitFor(() => expect(track.stop).toHaveBeenCalled());
    expect(first.port.voice.stop).toHaveBeenCalledWith(SERVER, { callId: "call-1", voiceId: "voice-1" });
  });
});
