// @vitest-environment node
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { DatabaseSync } from "node:sqlite";
import type { AgentAccessLevel, OwnerCallSettings, TeamMemberSummary } from "@openbot/contracts/ipc";
import { TEAM_PROTOCOL_VERSION_HEADER } from "@openbot/contracts/team-protocol";
import { OWNER_CALLS_CAPABILITY, OWNER_CALLS_ROUTES } from "@openbot/contracts/team-protocol/owner-calls-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { OwnerCallService } from "../../backend/agent/owner-call-service";
import { OwnerCallVoice } from "../../backend/agent/owner-call-voice";
import { migrateOpenBotDatabase } from "../../backend/openbot-database-schema";
import { HttpError } from "./http-error";
import type { TeamApiRequestContext } from "./request-context";
import { routeOwnerCallVoice } from "./route-owner-call-voice";
import { ownerCallEventFor, routeOwnerCalls } from "./route-owner-calls";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const ON: OwnerCallSettings = { enabled: true, agentIds: ["mira"], quietHours: null };

function host() {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  migrateOpenBotDatabase(db);
  db.prepare(`INSERT INTO projection_threads
    (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence)
    VALUES ('thread-mira', 'mira', 'Weekly sales report', 'turn-1', '2026-12-10', '2026-12-10', 1)`).run();
  const open = new Set<string | number>(["request-1", "request-2"]);
  const answered: unknown[] = [];
  const owner: { id: string | null } = { id: "member-owner" };
  let next = 0;
  const ownerCalls = new OwnerCallService({
    database: () => db,
    ownerMemberId: () => owner.id,
    ownerKey: () => owner.id,
    questions: {
      isOpen: (requestId) => open.has(requestId),
      answer: (requestId, answers) =>
        Effect.sync(() => {
          answered.push({ requestId, answers });
          open.delete(requestId);
        }),
    },
    now: () => new Date("2026-12-10T10:00:00.000Z"),
    newId: () => `call-${++next}`,
    agentName: (agentId) => (agentId === "mira" ? "Mira" : null),
  });
  ownerCalls.setSettings("member-owner", ON);
  const invite = (requestId: string) =>
    ownerCalls.invite({
      agentId: "mira",
      threadId: "thread-mira",
      turnId: "turn-1",
      requestId,
      questionId: "owner-call",
      question: "Which total should I use in the weekly report?",
    });
  const voiceStops: string[] = [];
  const voice = new OwnerCallVoice({
    calls: ownerCalls,
    engine: {
      start: () => Effect.succeed({ sessionId: "voice-1", sdp: "answer" }),
      stop: (sessionId) => Effect.sync(() => void voiceStops.push(sessionId)),
    },
    agentName: () => "Mira",
    taskTitle: () => null,
    record: () => [],
    redact: (text) => text,
    answer: () => Effect.succeed(JSON.stringify({ say: "Net sales are $23,940.", action: "answer", decision: "" })),
  });
  const live = new Set(["phone", "desktop"]);
  const hidden = new Set<string>();
  const levels = new Map<string, AgentAccessLevel>();
  const request = async (
    path: string,
    body: unknown,
    device: { memberId?: string; sessionId?: string; capabilities?: string[] } = {},
  ): Promise<{ status: number; body: unknown }> => {
    const memberId = device.memberId ?? "member-owner";
    const member: TeamMemberSummary = {
      id: memberId,
      username: memberId,
      email: null,
      name: null,
      role: memberId === "member-owner" ? "owner" : "member",
      createdAt: "2026-12-01T00:00:00.000Z",
      disabled: false,
    };
    const incoming = new IncomingMessage(new Socket());
    incoming.url = path;
    incoming.method = "POST";
    incoming.headers = { [TEAM_PROTOCOL_VERSION_HEADER.toLowerCase()]: "1" };
    incoming.push(Buffer.from(JSON.stringify(body)));
    incoming.push(null);
    let reply: { status: number; body: unknown } = { status: 0, body: null };
    const context: TeamApiRequestContext = {
      request: incoming,
      response: new ServerResponse(incoming),
      method: "POST",
      url: new URL(path, "http://127.0.0.1"),
      protocol: 10,
      capabilities: new Set(device.capabilities ?? [OWNER_CALLS_CAPABILITY]),
      member,
      token: "token",
      sessionId: device.sessionId ?? "phone",
      sessionExpiresAt: "2027-01-01T00:00:00.000Z",
      fromChrome: false,
      agentLevel: (agentId) => levels.get(agentId) ?? "manage",
      json: (status, value) => {
        reply = { status, body: value };
        return "handled";
      },
      empty: (status) => {
        reply = { status, body: null };
        return "handled";
      },
    };
    const hasEventConnection = (sessionId: string, member: string) => member === memberId && live.has(sessionId);
    try {
      const voiced = await routeOwnerCallVoice(context, {
        voice,
        ownerCalls,
        ownerMemberId: () => owner.id,
        hiddenAgentIds: hidden,
        hasEventConnection,
      });
      if (voiced === "handled") return reply;
      const outcome = await routeOwnerCalls(context, {
        ownerCalls,
        ownerMemberId: () => owner.id,
        hiddenAgentIds: hidden,
        hasEventConnection,
      });
      if (outcome === "unmatched") return { status: 404, body: null };
    } catch (error) {
      if (error instanceof HttpError) return { status: error.status, body: error.message };
      throw error;
    }
    return reply;
  };
  return { db, ownerCalls, invite, request, owner, open, answered, live, hidden, levels, voiceStops };
}

describe("owner calls Team API route", () => {
  it("answers a spoken turn only for the device session that holds the claim", async () => {
    const { request, invite, live } = host();
    invite("request-1");
    const turn = { callId: "call-1", text: "What are net sales?" };
    expect(await request(OWNER_CALLS_ROUTES.voiceTurn, turn)).toEqual({
      status: 409,
      body: sourceText("error.voice.ownerCall.notLive"),
    });
    await request(OWNER_CALLS_ROUTES.claim, { callId: "call-1" });
    expect(await request(OWNER_CALLS_ROUTES.voiceTurn, turn, { sessionId: "desktop" })).toEqual({
      status: 409,
      body: sourceText("error.voice.ownerCall.notLive"),
    });
    expect(await request(OWNER_CALLS_ROUTES.voiceTurn, { callId: "call-1", text: " " })).toMatchObject({ status: 400 });
    live.delete("phone");
    expect(await request(OWNER_CALLS_ROUTES.voiceTurn, turn)).toEqual({
      status: 409,
      body: sourceText("error.team.ownerCallDeviceOffline"),
    });
    live.add("phone");
    expect(await request(OWNER_CALLS_ROUTES.voiceTurn, turn)).toEqual({
      status: 200,
      body: { say: "Net sales are $23,940.", proposal: null, sent: false, notice: null },
    });
  });

  it("starts call voice only for the device session that holds the claim", async () => {
    const { request, invite, live, hidden, voiceStops } = host();
    invite("request-1");
    const start = { callId: "call-1", sdp: "offer", voice: "juniper" };
    expect(await request(OWNER_CALLS_ROUTES.voiceStart, start)).toEqual({
      status: 409,
      body: sourceText("error.voice.ownerCall.notLive"),
    });
    await request(OWNER_CALLS_ROUTES.claim, { callId: "call-1" });
    expect(await request(OWNER_CALLS_ROUTES.voiceStart, start, { sessionId: "desktop" })).toEqual({
      status: 409,
      body: sourceText("error.voice.ownerCall.notLive"),
    });
    expect(await request(OWNER_CALLS_ROUTES.voiceStart, { ...start, voice: "nobody" })).toMatchObject({
      status: 400,
    });
    live.delete("phone");
    expect(await request(OWNER_CALLS_ROUTES.voiceStart, start)).toEqual({
      status: 409,
      body: sourceText("error.team.ownerCallDeviceOffline"),
    });
    live.add("phone");
    hidden.add("mira");
    expect(await request(OWNER_CALLS_ROUTES.voiceStart, start)).toMatchObject({ status: 404 });
    hidden.delete("mira");
    expect(await request(OWNER_CALLS_ROUTES.voiceStart, start)).toEqual({
      status: 200,
      body: { voiceId: "voice-1", sdp: "answer" },
    });
    expect(
      await request(OWNER_CALLS_ROUTES.voiceStop, { callId: "call-1", voiceId: "voice-1" }, { sessionId: "desktop" }),
    ).toEqual({
      status: 200,
      body: {},
    });
    expect(voiceStops).toEqual([]);
    expect(await request(OWNER_CALLS_ROUTES.voiceStop, { callId: "call-1", voiceId: "voice-1" })).toEqual({
      status: 200,
      body: {},
    });
    expect(voiceStops).toEqual(["voice-1"]);
  });

  it("serves only a peer with owner-calls-v1, and only the actual server owner", async () => {
    const { request, invite } = host();
    invite("request-1");
    expect(await request(OWNER_CALLS_ROUTES.pending, {}, { capabilities: [] })).toEqual({
      status: 400,
      body: sourceText("error.team.ownerCallsUnsupported"),
    });
    for (const path of Object.values(OWNER_CALLS_ROUTES))
      expect(await request(path, { callId: "call-1" }, { memberId: "member-admin" })).toEqual({
        status: 403,
        body: sourceText("error.team.ownerRequired"),
      });
  });

  it("lists the pending ring with the agent, task and question, and reads one call by its id after a reconnect", async () => {
    const { request, invite } = host();
    invite("request-1");
    const pending = await request(OWNER_CALLS_ROUTES.pending, {});
    expect(pending).toMatchObject({
      status: 200,
      body: {
        calls: [
          {
            callId: "call-1",
            agentName: "Mira",
            taskTitle: "Weekly sales report",
            question: "Which total should I use in the weekly report?",
            state: "ringing",
            claimedHere: false,
          },
        ],
      },
    });
    expect(await request(OWNER_CALLS_ROUTES.state, { callId: "call-1" })).toMatchObject({
      status: 200,
      body: { call: { callId: "call-1", state: "ringing" } },
    });
    expect(await request(OWNER_CALLS_ROUTES.state, { callId: "call-404" })).toEqual({
      status: 200,
      body: { call: null },
    });
  });

  it("gives the call to the first device; the second one sees the current state", async () => {
    const { request, invite } = host();
    invite("request-1");
    const [first, second] = await Promise.all([
      request(OWNER_CALLS_ROUTES.claim, { callId: "call-1" }, { sessionId: "phone" }),
      request(OWNER_CALLS_ROUTES.claim, { callId: "call-1" }, { sessionId: "desktop" }),
    ]);
    expect(first).toMatchObject({ status: 200, body: { ok: true, call: { state: "claimed", claimedHere: true } } });
    expect(second).toMatchObject({
      status: 200,
      body: { ok: false, reason: "claimed", call: { state: "claimed", claimedHere: false } },
    });
  });

  it("refuses a claim or a decision from a device session without a live event connection", async () => {
    const { request, invite, live } = host();
    invite("request-1");
    live.delete("tablet");
    expect(await request(OWNER_CALLS_ROUTES.claim, { callId: "call-1" }, { sessionId: "tablet" })).toEqual({
      status: 409,
      body: sourceText("error.team.ownerCallDeviceOffline"),
    });
    await request(OWNER_CALLS_ROUTES.claim, { callId: "call-1" }, { sessionId: "phone" });
    live.delete("phone");
    expect(
      await request(OWNER_CALLS_ROUTES.confirm, { callId: "call-1", decision: "Net" }, { sessionId: "phone" }),
    ).toMatchObject({ status: 409 });
  });

  it("refuses a call about an agent the owner can no longer see or chat with", async () => {
    const { request, invite, hidden, levels } = host();
    invite("request-1");
    levels.set("mira", "view");
    expect(await request(OWNER_CALLS_ROUTES.claim, { callId: "call-1" })).toEqual({
      status: 403,
      body: sourceText("error.team.agentViewOnly"),
    });
    expect(await request(OWNER_CALLS_ROUTES.pending, {})).toEqual({ status: 200, body: { calls: [] } });
    levels.delete("mira");
    hidden.add("mira");
    expect(await request(OWNER_CALLS_ROUTES.claim, { callId: "call-1" })).toEqual({
      status: 404,
      body: sourceText("error.team.agentNotFound"),
    });
    expect(await request(OWNER_CALLS_ROUTES.state, { callId: "call-1" })).toEqual({
      status: 200,
      body: { call: null },
    });
  });

  it("delivers one confirmed decision from the claiming device and shows the same receipt", async () => {
    const { request, invite, answered } = host();
    invite("request-1");
    await request(OWNER_CALLS_ROUTES.claim, { callId: "call-1" }, { sessionId: "phone" });
    expect(
      await request(OWNER_CALLS_ROUTES.confirm, { callId: "call-1", decision: "Net" }, { sessionId: "desktop" }),
    ).toMatchObject({ body: { ok: false, reason: "claimed" } });
    expect(
      await request(
        OWNER_CALLS_ROUTES.confirm,
        { callId: "call-1", decision: "Use net sales" },
        { sessionId: "phone" },
      ),
    ).toMatchObject({ status: 200, body: { ok: true, call: { state: "delivered", decision: "Use net sales" } } });
    expect(answered).toEqual([{ requestId: "request-1", answers: { "owner-call": ["Use net sales"] } }]);
    expect(await request(OWNER_CALLS_ROUTES.confirm, { callId: "call-1", decision: "" })).toMatchObject({
      status: 400,
    });
    expect(answered).toHaveLength(1);
  });

  it("stops a call when the owner changes and refuses the former owner", async () => {
    const { request, invite, owner, ownerCalls } = host();
    invite("request-1");
    await request(OWNER_CALLS_ROUTES.claim, { callId: "call-1" }, { sessionId: "phone" });
    owner.id = "member-new-owner";
    ownerCalls.enforceOwner();
    expect(await request(OWNER_CALLS_ROUTES.confirm, { callId: "call-1", decision: "Net" })).toMatchObject({
      status: 403,
    });
    expect(ownerCalls.call("call-1")?.status).toBe("ended");
  });

  it("keeps the settings with the owner's time zone, and gives a test ring to the asking device only", async () => {
    const { request, db } = host();
    expect(await request(OWNER_CALLS_ROUTES.settings, {})).toEqual({ status: 200, body: ON });
    const quiet = { ...ON, quietHours: { start: "22:00", end: "07:00", timeZone: "Europe/Berlin" } };
    expect(await request(OWNER_CALLS_ROUTES.changeSettings, quiet)).toEqual({ status: 200, body: quiet });
    expect(
      await request(OWNER_CALLS_ROUTES.changeSettings, {
        ...quiet,
        quietHours: { ...quiet.quietHours, timeZone: "Nowhere" },
      }),
    ).toMatchObject({ status: 400 });
    expect(await request(OWNER_CALLS_ROUTES.testRing, {})).toMatchObject({
      status: 200,
      body: { test: true, state: "ringing" },
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM owner_calls").get()).toEqual({ count: 0 });
  });

  it("sends a ring only to the owner's sessions and the state to the call's owner, with each device's claim", () => {
    const { ownerCalls, invite, owner } = host();
    const changes: Parameters<Parameters<OwnerCallService["subscribe"]>[0]>[0][] = [];
    ownerCalls.subscribe((change) => changes.push(change));
    invite("request-1");
    ownerCalls.claim("call-1", { memberId: "member-owner", sessionId: "phone" });
    const [ring, claimed] = changes;
    if (!ring || !claimed) throw new Error("no changes");
    const sees = () => true;
    const phone = { memberId: "member-owner", sessionId: "phone", seesAgent: sees };
    const desktop = { memberId: "member-owner", sessionId: "desktop", seesAgent: sees };
    expect(ownerCallEventFor(ownerCalls, ring, phone, "member-owner")).toMatchObject({
      type: "owner-call",
      change: { kind: "ring", silent: false, call: { callId: "call-1" } },
    });
    expect(
      ownerCallEventFor(
        ownerCalls,
        ring,
        { memberId: "member-other", sessionId: "x", seesAgent: sees },
        "member-owner",
      ),
    ).toBeNull();
    expect(ownerCallEventFor(ownerCalls, ring, { ...phone, seesAgent: () => false }, "member-owner")).toBeNull();
    expect(ownerCallEventFor(ownerCalls, claimed, phone, "member-owner")?.change.call.claimedHere).toBe(true);
    expect(ownerCallEventFor(ownerCalls, claimed, desktop, "member-owner")?.change.call.claimedHere).toBe(false);
    owner.id = "member-new-owner";
    expect(ownerCallEventFor(ownerCalls, ring, phone, "member-new-owner")).toBeNull();
    expect(ownerCallEventFor(ownerCalls, claimed, phone, "member-new-owner")).not.toBeNull();
  });
});
