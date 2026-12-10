import type {
  OwnerCallDecisionInput,
  OwnerCallResult,
  OwnerCallServerEvent,
  OwnerCallView,
} from "@openbot/contracts/ipc";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { OwnerCallsLayer, type OwnerCallTarget } from "./OwnerCallsLayer";
import type { OwnerCallsPort } from "./owner-calls-port";
import { createOwnerCallsStore } from "./stores/owner-calls-store";

const SERVER = "studio";

function ringing(overrides: Partial<OwnerCallView> = {}): OwnerCallView {
  return {
    callId: "call-1",
    agentId: "mira",
    agentName: "Mira",
    threadId: "mira-sales",
    taskTitle: "Weekly sales report",
    question: "Which total should I use in the weekly report?",
    state: "ringing",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    claimedHere: false,
    decision: null,
    test: false,
    ...overrides,
  };
}

function fakePort(initial: OwnerCallView[]) {
  const listeners = new Set<(event: OwnerCallServerEvent) => void>();
  const port = {
    pending: vi.fn(async (_serverId: string) => initial),
    state: vi.fn<(serverId: string, callId: string) => Promise<OwnerCallView | null>>(async () => null),
    claim: vi.fn(
      async (_serverId: string, callId: string): Promise<OwnerCallResult> => ({
        ok: true,
        call: ringing({ callId, state: "claimed", claimedHere: true }),
      }),
    ),
    decline: vi.fn(
      async (_serverId: string, callId: string): Promise<OwnerCallResult> => ({
        ok: true,
        call: ringing({ callId, state: "declined" }),
      }),
    ),
    end: vi.fn(
      async (_serverId: string, callId: string): Promise<OwnerCallResult> => ({
        ok: true,
        call: ringing({ callId, state: "ended", claimedHere: true }),
      }),
    ),
    confirm: vi.fn(
      async (_serverId: string, input: OwnerCallDecisionInput): Promise<OwnerCallResult> => ({
        ok: true,
        call: ringing({ callId: input.callId, state: "delivered", claimedHere: true, decision: input.decision }),
      }),
    ),
    onChanged: (listener: (event: OwnerCallServerEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } satisfies OwnerCallsPort;
  const emit = (event: OwnerCallServerEvent["change"]) => {
    for (const listener of listeners) listener({ serverId: SERVER, change: event });
  };
  return { port, emit };
}

interface Setup {
  channel?: string | null;
  approval?: boolean;
  unknownContext?: boolean;
  calls?: OwnerCallView[];
}

async function setup(options: Setup = {}) {
  const fake = fakePort(options.calls ?? [ringing()]);
  const store = createOwnerCallsStore(fake.port, { hideDelayMs: 10 });
  const opened: OwnerCallTarget[] = [];
  render(() => (
    <OwnerCallsLayer
      store={store}
      serverName={() => "Studio"}
      context={() =>
        options.unknownContext ? null : { channelName: options.channel ?? null, approval: options.approval ?? false }
      }
      onOpenThread={(target) => opened.push(target)}
    />
  ));
  await store.refresh(SERVER);
  return { ...fake, store, opened };
}

async function answerCall() {
  const ring = await screen.findByRole("article", { name: "Mira is calling" });
  await fireEvent.click(within(ring).getByRole("button", { name: "Answer" }));
  return screen.findByRole("article", { name: "On a call with Mira" });
}

describe("OwnerCallsLayer", () => {
  it("rings with the agent, server, task and question, and shows the receipt after a confirmed answer", async () => {
    const { port } = await setup();
    const ring = await screen.findByRole("article", { name: "Mira is calling" });
    expect(within(ring).getByText("Studio")).toBeInTheDocument();
    expect(within(ring).getByText("Weekly sales report")).toBeInTheDocument();
    expect(within(ring).getByText("Which total should I use in the weekly report?")).toBeInTheDocument();

    const live = await answerCall();
    expect(port.claim).toHaveBeenCalledWith(SERVER, "call-1");
    await fireEvent.input(within(live).getByRole("textbox", { name: "Your answer" }), {
      target: { value: "Use net sales, $23,940" },
    });
    await fireEvent.click(within(live).getByRole("button", { name: "Confirm answer" }));

    const receipt = await screen.findByRole("article", { name: "Decision saved" });
    expect(within(receipt).getByRole("status")).toHaveTextContent("Use net sales, $23,940 · Task resumed");
    expect(port.confirm).toHaveBeenCalledWith(SERVER, { callId: "call-1", decision: "Use net sales, $23,940" });
  });

  it("shows a call that another device answered first, then clears the ring", async () => {
    const { port } = await setup();
    port.claim.mockResolvedValueOnce({ ok: false, reason: "claimed", call: ringing({ state: "claimed" }) });
    const ring = await screen.findByRole("article", { name: "Mira is calling" });
    await fireEvent.click(within(ring).getByRole("button", { name: "Answer" }));

    expect(await screen.findByText("Answered on another device.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("article")).not.toBeInTheDocument());
  });

  it("clears the ring when the question is answered in chat on another device", async () => {
    const { emit } = await setup();
    await screen.findByRole("article", { name: "Mira is calling" });
    emit({ kind: "state", call: ringing({ state: "ended" }) });
    await waitFor(() => expect(screen.queryByRole("article")).not.toBeInTheDocument());
  });

  it("tells the owner that a chat answer closed the question when they try to answer", async () => {
    const { port } = await setup();
    port.claim.mockResolvedValueOnce({ ok: false, reason: "question-closed", call: ringing({ state: "ended" }) });
    const ring = await screen.findByRole("article", { name: "Mira is calling" });
    await fireEvent.click(within(ring).getByRole("button", { name: "Answer" }));
    expect(await screen.findByText("This question was answered in chat.")).toBeInTheDocument();
  });

  it("stops a live call when the owner loses access to the server", async () => {
    const { store } = await setup();
    await answerCall();
    store.forgetServer(SERVER);
    const ended = await screen.findByRole("article", { name: "Call ended" });
    expect(within(ended).getByRole("status")).toHaveTextContent(
      "Your access to this server ended, so the call stopped.",
    );
    expect(within(ended).queryByRole("button", { name: "End call" })).not.toBeInTheDocument();
  });

  it("ends the live call when the host stops it", async () => {
    const { emit } = await setup();
    await answerCall();
    emit({ kind: "state", call: ringing({ state: "ended", claimedHere: true }) });
    const ended = await screen.findByRole("article", { name: "Call ended" });
    expect(within(ended).getByRole("button", { name: "Reply in chat" })).toBeInTheDocument();
  });

  it("shows the saved but unresolved decision after the host restarts between confirmation and delivery", async () => {
    const { port, store } = await setup();
    const live = await answerCall();
    port.confirm.mockRejectedValueOnce(new Error("The server is offline."));
    await fireEvent.input(within(live).getByRole("textbox", { name: "Your answer" }), {
      target: { value: "Use net sales" },
    });
    await fireEvent.click(within(live).getByRole("button", { name: "Confirm answer" }));
    expect(await within(live).findByRole("alert")).toBeInTheDocument();

    port.pending.mockResolvedValueOnce([]);
    port.state.mockResolvedValueOnce(ringing({ state: "unresolved", claimedHere: true, decision: "Use net sales" }));
    await store.refresh(SERVER);

    const unresolved = await screen.findByRole("article", { name: "Task did not resume" });
    expect(within(unresolved).getByRole("status")).toHaveTextContent("Use net sales");
    expect(within(unresolved).getByRole("button", { name: "Open task" })).toBeInTheDocument();
  });

  it("marks a ring missed when it expires and keeps the question in chat", async () => {
    await setup({ calls: [ringing({ expiresAt: new Date(Date.now() + 30).toISOString() })] });
    const missed = await screen.findByRole("article", { name: "Missed call" });
    expect(within(missed).getByRole("button", { name: "Reply in chat" })).toBeInTheDocument();
  });

  it("declines the ring and opens the exact thread on Reply in chat", async () => {
    const { port, opened } = await setup();
    const ring = await screen.findByRole("article", { name: "Mira is calling" });
    await fireEvent.click(within(ring).getByRole("button", { name: "Reply in chat" }));
    await waitFor(() => expect(opened).toEqual([{ serverId: SERVER, agentId: "mira", threadId: "mira-sales" }]));
    expect(port.decline).toHaveBeenCalledWith(SERVER, "call-1");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("asks for a separate confirmation of the text a shared channel receives", async () => {
    const { port } = await setup({ channel: "sales" });
    const live = await answerCall();
    await fireEvent.input(within(live).getByRole("textbox", { name: "Your answer" }), {
      target: { value: "Use net sales" },
    });
    await fireEvent.click(within(live).getByRole("button", { name: "Confirm answer" }));

    expect(within(live).getByText("Members of #sales will see this answer:")).toBeInTheDocument();
    expect(within(live).getByText("Use net sales")).toBeInTheDocument();
    expect(port.confirm).not.toHaveBeenCalled();
    await fireEvent.click(within(live).getByRole("button", { name: "Share in #sales" }));
    await waitFor(() =>
      expect(port.confirm).toHaveBeenCalledWith(SERVER, { callId: "call-1", decision: "Use net sales" }),
    );
  });

  it("links a protected operation to its approval card instead of approving it in the call", async () => {
    const { opened } = await setup({ approval: true });
    const live = await answerCall();
    expect(
      within(live).getByText(
        "This question is about an action that needs approval. Only its approval card can allow it.",
      ),
    ).toBeInTheDocument();
    await fireEvent.click(within(live).getByRole("button", { name: "Open approval" }));
    expect(opened).toEqual([{ serverId: SERVER, agentId: "mira", threadId: "mira-sales" }]);
  });

  it("keeps a test ring on this device and does not call the host", async () => {
    const { port, store } = await setup({ calls: [] });
    store.addTest(SERVER, ringing({ callId: "test-1", agentId: "owner-call-test", agentName: "", test: true }));
    const ring = await screen.findByRole("article", { name: "Test call" });
    await fireEvent.click(within(ring).getByRole("button", { name: "Answer" }));
    expect(await screen.findByText("Calls work on this device.")).toBeInTheDocument();
    expect(port.claim).not.toHaveBeenCalled();
  });
  it("takes no answer until the call's server can tell who will see it, and offers to open the task there", async () => {
    const { port, opened } = await setup({ unknownContext: true });
    const live = await answerCall();
    expect(within(live).queryByRole("textbox", { name: "Your answer" })).not.toBeInTheDocument();
    expect(within(live).queryByRole("button", { name: "Confirm answer" })).not.toBeInTheDocument();
    expect(within(live).getByRole("note")).toHaveTextContent("Open Studio to answer");
    await fireEvent.click(within(live).getByRole("button", { name: "Open task" }));
    expect(opened).toEqual([{ serverId: SERVER, agentId: "mira", threadId: "mira-sales" }]);
    expect(port.confirm).not.toHaveBeenCalled();
  });

  it("shows a saved decision that did not resume its task after the app starts again, until it is closed", async () => {
    const unresolved = ringing({ callId: "call-9", state: "unresolved", decision: "Use net sales" });
    const sending = ringing({ callId: "call-8", agentName: "Theo", state: "confirmed", decision: "Ship it" });
    const { store } = await setup({ calls: [unresolved, sending] });
    const card = await screen.findByRole("article", { name: "Task did not resume" });
    expect(within(card).getByRole("status")).toHaveTextContent("Use net sales");
    expect(await screen.findByRole("article", { name: "Sending answer" })).toBeInTheDocument();
    await fireEvent.click(within(card).getByRole("button", { name: "Close" }));
    await store.refresh(SERVER);
    expect(screen.queryByRole("article", { name: "Task did not resume" })).not.toBeInTheDocument();
  });
});
