// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import type { OwnerCallSettings } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { OwnerCallService, type OwnerCallServiceChange, type OwnerCallSource } from "./owner-call-service";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

interface Harness {
  service: OwnerCallService;
  db: DatabaseSync;
  answered: Array<{ requestId: string | number; answers: Record<string, string[]> }>;
  open: Set<string | number>;
  clock: { ms: number };
  owner: { id: string | null };
  changes: OwnerCallServiceChange[];
}

const ON: OwnerCallSettings = { enabled: true, agentIds: ["mira"], quietHours: null };

function harness(options: { failAnswer?: boolean; settings?: OwnerCallSettings | null } = {}): Harness {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  migrateOpenBotDatabase(db);
  db.prepare(`INSERT INTO projection_threads
    (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence)
    VALUES ('thread-mira', 'mira', 'Weekly sales', 'turn-1', '2026-12-10', '2026-12-10', 1)`).run();
  const answered: Harness["answered"] = [];
  const open = new Set<string | number>(["request-1", 7]);
  const clock = { ms: Date.parse("2026-12-10T10:00:00.000Z") };
  const owner: { id: string | null } = { id: "member-owner" };
  let next = 0;
  const service = new OwnerCallService({
    database: () => db,
    ownerMemberId: () => owner.id,
    ownerKey: () => owner.id,
    questions: {
      isOpen: (requestId) => open.has(requestId),
      answer: (requestId, answers) =>
        Effect.suspend(() => {
          if (options.failAnswer) return Effect.fail(new Error("provider gone"));
          answered.push({ requestId, answers });
          open.delete(requestId);
          return Effect.void;
        }),
    },
    now: () => new Date(clock.ms),
    newId: () => `call-${++next}`,
    ringMs: 60_000,
    agentName: (agentId) => (agentId === "mira" ? "Mira" : null),
  });
  const settings = options.settings === undefined ? ON : options.settings;
  if (settings) service.setSettings("member-owner", settings);
  const changes: OwnerCallServiceChange[] = [];
  service.subscribe((change) => changes.push(change));
  return { service, db, answered, open, clock, owner, changes };
}

const source: OwnerCallSource = {
  agentId: "mira",
  threadId: "thread-mira",
  turnId: "turn-1",
  requestId: "request-1",
  questionId: "q1",
  question: "Which total should I use in the weekly report?",
};

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

describe("OwnerCallService", () => {
  it("rings the current server owner once for one open question", () => {
    const { service } = harness();
    const first = service.invite(source);
    expect(first).toMatchObject({
      ring: true,
      call: { callId: "call-1", ownerMemberId: "member-owner", status: "ringing" },
    });
    expect(service.invite(source)).toMatchObject({ ring: false, call: { callId: "call-1" } });
    expect(service.pending("member-owner").map((call) => call.callId)).toEqual(["call-1"]);
  });

  it("places no call when the server has no owner", () => {
    const { service, owner } = harness();
    owner.id = null;
    expect(service.invite(source)).toBeNull();
  });

  it("keeps a second invitation silent while the owner is on a call", () => {
    const { service } = harness();
    service.invite(source);
    expect(service.claim("call-1", { memberId: "member-owner", sessionId: "desktop" })).toMatchObject({
      ok: true,
    });
    expect(service.invite({ ...source, requestId: 7 })).toMatchObject({ ring: false, call: { status: "ringing" } });
  });

  it("gives the call to the first device that claims it and refuses the rest", () => {
    const { service } = harness();
    service.invite(source);
    expect(service.claim("call-1", { memberId: "member-owner", sessionId: "phone" })).toMatchObject({
      ok: true,
      call: { status: "claimed", claimedBy: "phone" },
    });
    expect(service.claim("call-1", { memberId: "member-owner", sessionId: "desktop" })).toEqual({
      ok: false,
      reason: "claimed",
    });
    expect(service.pending("member-owner")).toEqual([]);
  });

  it("refuses a claim from a member who is not the current owner", () => {
    const { service, owner } = harness();
    service.invite(source);
    expect(service.claim("call-1", { memberId: "member-other", sessionId: "laptop" })).toEqual({
      ok: false,
      reason: "not-owner",
    });
    owner.id = "member-new-owner";
    expect(service.claim("call-1", { memberId: "member-owner", sessionId: "phone" })).toEqual({
      ok: false,
      reason: "not-owner",
    });
  });

  it("marks an unanswered ring as missed after its time limit and leaves the question open", () => {
    const { service, clock, open } = harness();
    service.invite(source);
    clock.ms += 60_001;
    expect(service.pending("member-owner")).toEqual([]);
    expect(service.claim("call-1", { memberId: "member-owner", sessionId: "phone" })).toEqual({
      ok: false,
      reason: "missed",
    });
    expect(open.has("request-1")).toBe(true);
  });

  it("leaves the question open when the owner declines or ends the call", () => {
    const { service, answered } = harness();
    service.invite(source);
    expect(service.decline("call-1", "member-owner")).toMatchObject({ ok: true, call: { status: "declined" } });
    service.invite({ ...source, requestId: 7 });
    service.claim("call-2", { memberId: "member-owner", sessionId: "phone" });
    expect(service.end("call-2", "member-owner")).toMatchObject({ ok: true, call: { status: "ended" } });
    expect(answered).toEqual([]);
  });

  it("delivers one confirmed decision to the original question and keeps a redacted receipt", async () => {
    const { service, answered } = harness();
    service.invite(source);
    service.claim("call-1", { memberId: "member-owner", sessionId: "phone" });
    const decision = "Use net sales, key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const result = await run(service.confirm("call-1", { memberId: "member-owner", sessionId: "phone", decision }));
    expect(result).toMatchObject({ ok: true, call: { status: "delivered" } });
    expect(answered).toEqual([{ requestId: "request-1", answers: { q1: [decision] } }]);
    expect(result.ok && result.call.decisionReceipt).not.toContain("abcdefghijklmnopqrstuvwxyz");
    const again = await run(service.confirm("call-1", { memberId: "member-owner", sessionId: "phone", decision }));
    expect(again).toMatchObject({ ok: true, call: { status: "delivered" } });
    expect(answered).toHaveLength(1);
  });

  it("refuses a decision from a device that did not claim the call", async () => {
    const { service, answered } = harness();
    service.invite(source);
    service.claim("call-1", { memberId: "member-owner", sessionId: "phone" });
    expect(
      await run(service.confirm("call-1", { memberId: "member-owner", sessionId: "desktop", decision: "Net" })),
    ).toEqual({ ok: false, reason: "claimed" });
    expect(answered).toEqual([]);
  });

  it("ends the call without a second answer when chat answered the question first", async () => {
    const { service, answered, open } = harness();
    service.invite(source);
    service.claim("call-1", { memberId: "member-owner", sessionId: "phone" });
    open.delete("request-1");
    expect(
      await run(service.confirm("call-1", { memberId: "member-owner", sessionId: "phone", decision: "Net" })),
    ).toEqual({ ok: false, reason: "question-closed" });
    expect(service.call("call-1")?.status).toBe("ended");
    expect(answered).toEqual([]);
  });

  it("recovers a confirmed decision after a restart: delivers it once, or keeps it unresolved", async () => {
    const first = harness({ failAnswer: true });
    first.service.invite(source);
    first.service.claim("call-1", { memberId: "member-owner", sessionId: "phone" });
    expect(
      await run(first.service.confirm("call-1", { memberId: "member-owner", sessionId: "phone", decision: "Net" })),
    ).toEqual({ ok: false, reason: "delivery-failed" });
    expect(first.service.call("call-1")?.status).toBe("confirmed");

    const restarted = new OwnerCallService({
      database: () => first.db,
      ownerMemberId: () => "member-owner",
      ownerKey: () => "member-owner",
      questions: {
        isOpen: (requestId) => requestId === "request-1",
        answer: (requestId, answers) => Effect.sync(() => void first.answered.push({ requestId, answers })),
      },
      now: () => new Date(first.clock.ms),
      newId: () => "unused",
    });
    await run(restarted.recover());
    await run(restarted.recover());
    expect(first.answered).toEqual([{ requestId: "request-1", answers: { q1: ["Net"] } }]);
    expect(restarted.call("call-1")?.status).toBe("delivered");

    const gone = harness({ failAnswer: true });
    gone.service.invite(source);
    gone.service.claim("call-1", { memberId: "member-owner", sessionId: "phone" });
    await run(gone.service.confirm("call-1", { memberId: "member-owner", sessionId: "phone", decision: "Net" }));
    gone.open.clear();
    await run(gone.service.recover());
    expect(gone.service.call("call-1")).toMatchObject({ status: "unresolved", decisionReceipt: "Net" });
  });

  it("lists a saved decision that did not resume its task with the owner's pending calls for a day", async () => {
    const { service, open, clock, owner } = harness({ failAnswer: true });
    service.invite(source);
    service.claim("call-1", { memberId: "member-owner", sessionId: "phone" });
    await run(service.confirm("call-1", { memberId: "member-owner", sessionId: "phone", decision: "Net" }));
    expect(service.pending("member-owner")).toMatchObject([{ callId: "call-1", status: "confirmed" }]);
    open.clear();
    await run(service.recover());
    expect(service.pending("member-owner")).toMatchObject([
      { callId: "call-1", status: "unresolved", decisionReceipt: "Net" },
    ]);
    expect(service.pending("member-other")).toEqual([]);
    clock.ms += 25 * 60 * 60 * 1_000;
    expect(service.pending("member-owner")).toEqual([]);
    clock.ms -= 25 * 60 * 60 * 1_000;
    owner.id = "member-new";
    expect(service.pending("member-owner")).toEqual([]);
  });

  it("keeps a numeric request id as a number", async () => {
    const { service, answered } = harness();
    service.invite({ ...source, requestId: 7 });
    service.claim("call-1", { memberId: "member-owner", sessionId: "phone" });
    await run(service.confirm("call-1", { memberId: "member-owner", sessionId: "phone", decision: "Gross" }));
    expect(answered).toEqual([{ requestId: 7, answers: { q1: ["Gross"] } }]);
  });

  it("starts with calls off: no call and no ring until the owner turns calls on", () => {
    const { service, db } = harness({ settings: null });
    expect(service.settings()).toEqual({ enabled: false, agentIds: [], quietHours: null });
    expect(service.invite(source)).toBeNull();
    expect(db.prepare("SELECT COUNT(*) AS count FROM owner_calls").get()).toEqual({ count: 0 });
    service.setSettings("member-owner", { ...ON, enabled: false });
    expect(service.invite(source)).toBeNull();
    service.setSettings("member-owner", ON);
    expect(service.invite(source)).toMatchObject({ ring: true });
  });

  it("rings only for the agents that the owner named", () => {
    const { service, db } = harness({ settings: { ...ON, agentIds: ["ada"] } });
    expect(service.invite(source)).toBeNull();
    expect(db.prepare("SELECT COUNT(*) AS count FROM owner_calls").get()).toEqual({ count: 0 });
  });

  it("places no call during quiet hours on the owner's clock", () => {
    const quiet = { start: "15:00", end: "16:00", timeZone: "Asia/Kolkata" };
    const { service, clock } = harness({ settings: { ...ON, quietHours: quiet } });
    expect(service.invite(source)).toBeNull();
    clock.ms += 60 * 60_000;
    expect(service.invite(source)).toMatchObject({ ring: true });
    expect(service.settings().quietHours).toEqual(quiet);
  });

  it("lets only the current owner change the settings, and a new owner starts with calls off", () => {
    const { service, owner } = harness();
    expect(service.setSettings("member-other", { ...ON, agentIds: ["ada"] })).toBeNull();
    expect(service.settings()).toEqual(ON);
    owner.id = "member-new-owner";
    expect(service.settings()).toEqual({ enabled: false, agentIds: [], quietHours: null });
    expect(service.invite(source)).toBeNull();
  });

  it("gives a test ring to the asking device only: no call, no task, and only for the owner", () => {
    const { service, db, changes } = harness({ settings: null });
    const ring = service.testRing("member-owner");
    expect(ring).toMatchObject({ test: true, state: "ringing", claimedHere: false, question: "" });
    expect(service.testRing("member-other")).toBeNull();
    expect(db.prepare("SELECT COUNT(*) AS count FROM owner_calls").get()).toEqual({ count: 0 });
    expect(changes).toEqual([]);
  });

  it("announces a new ring, keeps it silent during another call, and clears the other devices on claim", () => {
    const { service, changes } = harness();
    service.invite(source);
    service.invite(source);
    service.claim("call-1", { memberId: "member-owner", sessionId: "phone" });
    service.invite({ ...source, requestId: 7 });
    expect(
      changes.map((change) => [
        change.kind,
        change.call.callId,
        change.call.status,
        "silent" in change && change.silent,
      ]),
    ).toEqual([
      ["ring", "call-1", "ringing", false],
      ["state", "call-1", "claimed", false],
      ["ring", "call-2", "ringing", true],
    ]);
  });

  it("clears a ring when chat answers the question first", () => {
    const { service, open, changes } = harness();
    service.invite(source);
    open.delete("request-1");
    service.questionClosed("request-1");
    expect(service.call("call-1")?.status).toBe("ended");
    expect(changes.at(-1)).toMatchObject({ kind: "state", call: { callId: "call-1", status: "ended" } });
    service.invite({ ...source, requestId: 7 });
    open.delete(7);
    expect(service.claim("call-2", { memberId: "member-owner", sessionId: "phone" })).toEqual({
      ok: false,
      reason: "question-closed",
    });
    expect(service.pending("member-owner")).toEqual([]);
  });

  it("ends the call of a device whose session ends, and leaves the question open", () => {
    const { service, answered, changes } = harness();
    service.invite(source);
    service.claim("call-1", { memberId: "member-owner", sessionId: "phone" });
    service.releaseSession("desktop");
    expect(service.call("call-1")?.status).toBe("claimed");
    service.releaseSession("phone");
    expect(service.call("call-1")?.status).toBe("ended");
    expect(changes.at(-1)).toMatchObject({ kind: "state", call: { status: "ended" } });
    expect(answered).toEqual([]);
  });

  it("stops every ring and call of a former owner when the owner changes or access ends", () => {
    const { service, owner, changes } = harness();
    service.invite(source);
    service.invite({ ...source, requestId: 7 });
    service.claim("call-2", { memberId: "member-owner", sessionId: "phone" });
    service.enforceOwner();
    expect(service.call("call-1")?.status).toBe("ringing");
    owner.id = "member-new-owner";
    service.enforceOwner();
    expect(service.call("call-1")?.status).toBe("missed");
    expect(service.call("call-2")?.status).toBe("ended");
    expect(changes.slice(-2).map((change) => change.call.status)).toEqual(["missed", "ended"]);
  });

  it("ends every active call when the owner changes, even when the member id stays", () => {
    const { service, changes } = harness();
    service.invite(source);
    service.invite({ ...source, requestId: 7 });
    service.claim("call-2", { memberId: "member-owner", sessionId: "phone" });
    service.ownerChanged();
    expect(service.call("call-1")?.status).toBe("missed");
    expect(service.call("call-2")?.status).toBe("ended");
    expect(changes.slice(-2).map((change) => change.call.status)).toEqual(["missed", "ended"]);
  });

  it("shows the agent, the task and the question, and marks only the claiming device", () => {
    const { service, db } = harness();
    service.invite(source);
    service.claim("call-1", { memberId: "member-owner", sessionId: "phone" });
    const call = service.call("call-1");
    if (!call) throw new Error("no call");
    expect(service.view(call, "phone")).toEqual({
      callId: "call-1",
      agentId: "mira",
      agentName: "Mira",
      threadId: "thread-mira",
      taskTitle: "Weekly sales",
      question: "Which total should I use in the weekly report?",
      state: "claimed",
      expiresAt: "2026-12-10T10:01:00.000Z",
      claimedHere: true,
      decision: null,
      test: false,
    });
    expect(service.view(call, "desktop").claimedHere).toBe(false);
    db.prepare("UPDATE projection_threads SET title = '' WHERE thread_id = 'thread-mira'").run();
    expect(service.view(call, null).taskTitle).toBeNull();
  });
});
