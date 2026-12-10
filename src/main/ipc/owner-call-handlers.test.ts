// @vitest-environment node
import { EventEmitter } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { LOCAL_SERVER_ID, type OwnerCallServerEvent, type OwnerCallVoiceServerEvent } from "@openbot/contracts/ipc";
import { OWNER_CALLS_ROUTES } from "@openbot/contracts/team-protocol/owner-calls-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerCallService } from "../../backend/agent/owner-call-service";
import { OwnerCallVoice } from "../../backend/agent/owner-call-voice";
import { migrateOpenBotDatabase } from "../../backend/openbot-database-schema";
import { ownerCallIpcHandlers } from "./owner-call-handlers";

const { registrations } = vi.hoisted(() => ({
  registrations: new Map<string, (event: unknown, payload?: unknown) => unknown>(),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle(channel: string, listener: (event: unknown, payload?: unknown) => unknown) {
      registrations.set(channel, listener);
    },
  },
}));

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
beforeEach(() => registrations.clear());

class FakeContents extends EventEmitter {
  constructor(readonly id: number) {
    super();
  }
}

function register(options: { owner?: string | null; remoteCapable?: boolean; liveVoice?: boolean } = {}) {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  migrateOpenBotDatabase(db);
  db.prepare(`INSERT INTO projection_threads
    (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence)
    VALUES ('thread-mira', 'mira', 'Weekly sales report', 'turn-1', '2026-12-10', '2026-12-10', 1)`).run();
  const owner = { id: options.owner === undefined ? "member-owner" : options.owner };
  let next = 0;
  const ownerCalls = new OwnerCallService({
    database: () => db,
    ownerMemberId: () => owner.id,
    ownerKey: () => owner.id,
    questions: { isOpen: () => true, answer: () => Effect.void },
    now: () => new Date("2026-12-10T10:00:00.000Z"),
    newId: () => `call-${++next}`,
    agentName: () => "Mira",
  });
  if (owner.id) ownerCalls.setSettings(owner.id, { enabled: true, agentIds: ["mira"], quietHours: null });
  const forwarded: OwnerCallServerEvent[] = [];
  const windowEvents: Array<{ windowId: number; event: OwnerCallServerEvent }> = [];
  const windowIds = [1, 2];
  const remoteRequests: Array<{ serverId: string; path: string; body: unknown }> = [];
  const remoteEvents = new EventEmitter();
  const voiceStarts: string[] = [];
  const voiceStops: string[] = [];
  const voice = new OwnerCallVoice({
    calls: ownerCalls,
    engine: {
      start: (input, _voice, _owner, operation) =>
        Effect.sync(() => {
          voiceStarts.push(input.sdp);
          operation.emit({
            type: "transcript",
            sessionId: "voice-1",
            role: "assistant",
            text: "Which total?",
            final: true,
          });
          return { sessionId: "voice-1", sdp: "answer" };
        }),
      stop: (sessionId) => Effect.sync(() => void voiceStops.push(sessionId)),
    },
    agentName: () => "Mira",
    taskTitle: () => null,
    record: () => [],
    redact: (text) => text,
    answer: () => Effect.succeed(JSON.stringify({ say: "Net sales.", action: "answer", decision: "" })),
  });
  const voiceEvents: OwnerCallVoiceServerEvent[] = [];
  const handlers = ownerCallIpcHandlers({
    ownerCalls,
    ownerMemberId: () => owner.id,
    remoteServers: {
      supportsCapability: () => options.remoteCapable ?? true,
      request: (serverId, path, decode, init) => {
        remoteRequests.push({ serverId, path, body: init.body });
        return Effect.sync(() => decode({ ok: false, reason: "unknown", call: null }));
      },
      on: (name, listener) => remoteEvents.on(name, listener),
    },
    forwardChange: (eventFor) => {
      forwarded.push(eventFor(windowIds[0] ?? 0));
      for (const windowId of windowIds) windowEvents.push({ windowId, event: eventFor(windowId) });
    },
    voice,
    liveVoice: () => ({ enabled: options.liveVoice ?? true, voice: null }),
    forwardVoice: (event) => voiceEvents.push(event),
  });
  for (const [name, bind] of Object.entries(handlers.ownerCalls)) bind(`ownerCalls:${name}`);
  const call = (name: string, sender: FakeContents, payload: unknown, serverId = LOCAL_SERVER_ID) => {
    const listener = registrations.get(`ownerCalls:${name}`);
    if (!listener) throw new Error(`No handler for ${name}.`);
    return listener({ senderFrame: { url: "openbot-app://app/index.html" }, sender }, { serverId, payload });
  };
  const invite = () =>
    ownerCalls.invite({
      agentId: "mira",
      threadId: "thread-mira",
      turnId: "turn-1",
      requestId: "request-1",
      questionId: "owner-call",
      question: "Which total?",
    });
  return {
    ownerCalls,
    call,
    invite,
    forwarded,
    windowEvents,
    remoteRequests,
    remoteEvents,
    voiceStarts,
    voiceStops,
    voiceEvents,
  };
}

describe("owner call IPC", () => {
  it("binds a claim to the window that sent it, and ends the call when that window goes away", async () => {
    const { ownerCalls, call, invite } = register();
    invite();
    const main = new FakeContents(1);
    const chat = new FakeContents(2);
    expect(await call("claim", main, "call-1")).toMatchObject({ ok: true, call: { claimedHere: true } });
    expect(await call("confirm", chat, { callId: "call-1", decision: "Net" })).toMatchObject({
      ok: false,
      reason: "claimed",
      call: { claimedHere: false },
    });
    chat.emit("destroyed");
    expect(ownerCalls.call("call-1")?.status).toBe("claimed");
    main.emit("destroyed");
    expect(ownerCalls.call("call-1")?.status).toBe("ended");
  });

  it("tells only the window that claimed the call that it holds the call", async () => {
    const { call, invite, windowEvents } = register();
    invite();
    windowEvents.length = 0;
    await call("claim", new FakeContents(2), "call-1");
    expect(
      windowEvents.map(({ windowId, event }) => ({ windowId, claimedHere: event.change.call.claimedHere })),
    ).toEqual([
      { windowId: 1, claimedHere: false },
      { windowId: 2, claimedHere: true },
    ]);
  });

  it("forwards a ring of this computer's server and a joined server's change to the renderer", () => {
    const { invite, forwarded, remoteEvents } = register();
    invite();
    const change = { kind: "state", call: { callId: "remote-1" } };
    remoteEvents.emit("ownerCall", "server-2", { type: "owner-call", change });
    expect(forwarded).toMatchObject([
      {
        serverId: LOCAL_SERVER_ID,
        change: { kind: "ring", silent: false, call: { callId: "call-1", agentName: "Mira" } },
      },
      { serverId: "server-2", change },
    ]);
  });

  it("refuses settings and test rings on this computer when it has no server owner", async () => {
    const { call } = register({ owner: null });
    const window = new FakeContents(1);
    expect(await call("getSettings", window, null)).toEqual({ enabled: false, agentIds: [], quietHours: null });
    expect(await call("pending", window, null)).toEqual([]);
    await expect(
      (async () => call("setSettings", window, { enabled: true, agentIds: [], quietHours: null }))(),
    ).rejects.toThrow(sourceText("error.team.ownerRequired"));
    await expect((async () => call("testRing", window, null))()).rejects.toThrow(
      sourceText("error.team.ownerRequired"),
    );
  });

  it("carries a joined server's call through the Team API only when the host has owner-calls-v1", async () => {
    const capable = register();
    await capable.call("claim", new FakeContents(1), "call-9", "server-2");
    expect(capable.remoteRequests).toEqual([
      { serverId: "server-2", path: OWNER_CALLS_ROUTES.claim, body: { callId: "call-9" } },
    ]);
    const older = register({ remoteCapable: false });
    await expect((async () => older.call("claim", new FakeContents(1), "call-9", "server-2"))()).rejects.toThrow(
      sourceText("error.team.ownerCallsUnsupported"),
    );
    expect(older.remoteRequests).toEqual([]);
  });

  it("starts call voice only in the window that holds the claim, and ends it with the call", async () => {
    const { call, invite, voiceStarts, voiceStops, voiceEvents } = register();
    invite();
    const main = new FakeContents(1);
    const chat = new FakeContents(2);
    await call("claim", main, "call-1");
    await expect((async () => call("startVoice", chat, { callId: "call-1", sdp: "offer" }))()).rejects.toThrow(
      sourceText("error.voice.ownerCall.notLive"),
    );
    expect(await call("startVoice", main, { callId: "call-1", sdp: "offer" })).toEqual({
      voiceId: "voice-1",
      sdp: "answer",
    });
    expect(voiceStarts).toEqual(["offer"]);
    expect(voiceEvents).toContainEqual({
      serverId: LOCAL_SERVER_ID,
      voice: {
        kind: "transcript",
        callId: "call-1",
        voiceId: "voice-1",
        role: "assistant",
        text: "Which total?",
        final: true,
      },
    });
    main.emit("destroyed");
    await Effect.runPromise(Effect.yieldNow);
    expect(voiceStops).toEqual(["voice-1"]);
  });

  it("answers spoken turns only in the window that holds the claim, also when live voice is off", async () => {
    const { call, invite } = register({ liveVoice: false });
    invite();
    const main = new FakeContents(1);
    const chat = new FakeContents(2);
    await call("claim", main, "call-1");
    const turn = { callId: "call-1", text: "Which total?" };
    await expect((async () => call("voiceTurn", chat, turn))()).rejects.toThrow(
      sourceText("error.voice.ownerCall.notLive"),
    );
    expect(await call("voiceTurn", main, turn)).toEqual({
      say: "Net sales.",
      proposal: null,
      sent: false,
      notice: null,
    });
  });

  it("keeps call voice off when live voice is off, so the call stays in chat", async () => {
    const { call, invite, voiceStarts } = register({ liveVoice: false });
    invite();
    const main = new FakeContents(1);
    await call("claim", main, "call-1");
    await expect((async () => call("startVoice", main, { callId: "call-1", sdp: "offer" }))()).rejects.toThrow(
      sourceText("error.voice.live.off"),
    );
    expect(voiceStarts).toEqual([]);
  });

  it("decodes the payload before it reaches the service", () => {
    const { call } = register();
    expect(() => call("claim", new FakeContents(1), "x".repeat(200))).toThrow();
    expect(() => call("confirm", new FakeContents(1), { callId: "call-1", decision: "" })).toThrow();
  });
});
