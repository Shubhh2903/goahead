// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { OwnerCallService } from "../backend/agent/owner-call-service";
import { migrateOpenBotDatabase } from "../backend/openbot-database-schema";
import { watchOwnerForCalls } from "./owner-call-owner-watch";
import { TeamStore } from "./team-store";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function callsFor(store: TeamStore, db: DatabaseSync, newId: () => string) {
  return new OwnerCallService({
    database: () => db,
    ownerMemberId: () => (store.configured ? store.getOwnerMemberId() : null),
    ownerKey: () => store.getOwnerKey(),
    questions: { isOpen: () => true, answer: () => Effect.void },
    now: () => new Date("2026-12-10T10:00:00.000Z"),
    newId,
    ringMs: 60_000,
  });
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "owner-call-owner-watch-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const store = new TeamStore(join(root, "team.json"));
  await Effect.runPromise(store.initialize());
  const identity = await Effect.runPromise(store.configure("Owner Call Host", "owner", "correct horse battery"));
  await Effect.runPromise(
    store.activateAccount({ id: "account-first", email: "first@example.com", name: "First", avatarUrl: null }),
  );
  const db = new DatabaseSync(":memory:");
  cleanups.push(() => db.close());
  migrateOpenBotDatabase(db);
  db.prepare(`INSERT INTO projection_threads
    (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence)
    VALUES ('thread-mira', 'mira', 'Weekly sales', 'turn-1', '2026-12-10', '2026-12-10', 1)`).run();
  let next = 0;
  const ownerCalls = callsFor(store, db, () => `call-${++next}`);
  const owner = store.getOwnerMemberId();
  if (!owner) throw new Error("no owner");
  ownerCalls.setSettings(owner, { enabled: true, agentIds: ["mira"], quietHours: null });
  cleanups.push(watchOwnerForCalls(store, ownerCalls));
  const ring = () =>
    ownerCalls.invite({
      agentId: "mira",
      threadId: "thread-mira",
      turnId: "turn-1",
      requestId: `request-${next + 1}`,
      questionId: "q1",
      question: "Which total should I use?",
    });
  return { store, ownerCalls, serverId: identity.serverId, owner, ring, root, db };
}

describe("watchOwnerForCalls", () => {
  it("ends the ringing and the claimed call when the server moves to a new owner", async () => {
    const { store, ownerCalls, serverId, owner, ring } = await setup();
    const ringing = ring();
    const claimed = ring();
    if (!ringing || !claimed) throw new Error("no call");
    ownerCalls.claim(claimed.call.callId, { memberId: owner, sessionId: "phone" });
    await Effect.runPromise(
      store.transferOwnership(serverId, {
        id: "account-second",
        email: "second@example.com",
        name: "Second",
        avatarUrl: null,
      }),
    );
    expect(store.getOwnerMemberId()).toBe(owner);
    expect(ownerCalls.call(ringing.call.callId)?.status).toBe("missed");
    expect(ownerCalls.call(claimed.call.callId)?.status).toBe("ended");
  });

  it("ends the call when the owner signs out", async () => {
    const { store, ownerCalls, ring } = await setup();
    const ringing = ring();
    if (!ringing) throw new Error("no call");
    await Effect.runPromise(store.deactivate());
    expect(ownerCalls.call(ringing.call.callId)?.status).toBe("missed");
  });

  it("leaves the call alone when a write keeps the same owner", async () => {
    const { store, ownerCalls, ring } = await setup();
    const ringing = ring();
    if (!ringing) throw new Error("no call");
    await Effect.runPromise(store.createInvite("member"));
    expect(ownerCalls.call(ringing.call.callId)?.status).toBe("ringing");
  });

  it("starts the new owner with calls off when the transfer keeps the owner member id", async () => {
    const { store, ownerCalls, serverId, owner, ring } = await setup();
    await Effect.runPromise(
      store.transferOwnership(serverId, {
        id: "account-second",
        email: "second@example.com",
        name: "Second",
        avatarUrl: null,
      }),
    );
    expect(store.getOwnerMemberId()).toBe(owner);
    expect(ownerCalls.settings()).toEqual({ enabled: false, agentIds: [], quietHours: null });
    expect(ring()).toBeNull();
  });

  it("keeps the owner's settings across a sign-out and sign-in of the same owner", async () => {
    const { store, ownerCalls } = await setup();
    await Effect.runPromise(store.deactivate());
    await Effect.runPromise(
      store.activateAccount({ id: "account-first", email: "first@example.com", name: "First", avatarUrl: null }),
    );
    expect(ownerCalls.settings()).toEqual({ enabled: true, agentIds: ["mira"], quietHours: null });
  });

  it("keeps the owner's settings across a restart", async () => {
    const { root, db } = await setup();
    const reopened = new TeamStore(join(root, "team.json"));
    await Effect.runPromise(reopened.initialize());
    const restarted = callsFor(reopened, db, () => "call-after-restart");
    expect(restarted.settings()).toEqual({ enabled: true, agentIds: ["mira"], quietHours: null });
  });
});
