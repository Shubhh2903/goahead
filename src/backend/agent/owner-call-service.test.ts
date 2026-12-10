// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { OwnerCallService, type OwnerCallSource } from "./owner-call-service";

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
}

function harness(options: { failAnswer?: boolean } = {}): Harness {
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
  });
  return { service, db, answered, open, clock, owner };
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

  it("keeps a numeric request id as a number", async () => {
    const { service, answered } = harness();
    service.invite({ ...source, requestId: 7 });
    service.claim("call-1", { memberId: "member-owner", sessionId: "phone" });
    await run(service.confirm("call-1", { memberId: "member-owner", sessionId: "phone", decision: "Gross" }));
    expect(answered).toEqual([{ requestId: 7, answers: { q1: ["Gross"] } }]);
  });
});
