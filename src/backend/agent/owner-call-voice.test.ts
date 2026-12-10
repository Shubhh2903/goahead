// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import type { OwnerCallVoiceEvent, VoiceLiveStart } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import type { LiveVoiceCall } from "./live-voice";
import { OwnerCallService } from "./owner-call-service";
import { OwnerCallVoice, ownerCallTaskRecord } from "./owner-call-voice";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const OWNER = { memberId: "member-owner", sessionId: "phone" };

function harness() {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  migrateOpenBotDatabase(db);
  db.prepare(`INSERT INTO projection_threads
    (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence)
    VALUES ('thread-mira', 'mira', 'Weekly sales', 'turn-1', '2026-12-10', '2026-12-10', 1)`).run();
  const answered: Array<Record<string, string[]>> = [];
  const open = new Set<string | number>(["request-1"]);
  let next = 0;
  const calls = new OwnerCallService({
    database: () => db,
    ownerMemberId: () => "member-owner",
    ownerKey: () => "member-owner",
    questions: {
      isOpen: (requestId) => open.has(requestId),
      answer: (requestId, answers) =>
        Effect.sync(() => {
          answered.push(answers);
          open.delete(requestId);
        }),
    },
    now: () => new Date("2026-12-10T10:00:00.000Z"),
    newId: () => `call-${++next}`,
  });
  calls.setSettings("member-owner", { enabled: true, agentIds: ["mira"], quietHours: null });
  const started: Array<{ input: VoiceLiveStart; call: LiveVoiceCall; sessionId: string }> = [];
  const stopped: string[] = [];
  const voice = new OwnerCallVoice({
    calls,
    engine: {
      start: (input, _voice, _owner, call) =>
        Effect.sync(() => {
          const sessionId = `voice-${started.length + 1}`;
          started.push({ input, call, sessionId });
          return { sessionId, sdp: "answer-sdp" };
        }),
      stop: (sessionId) => Effect.sync(() => void stopped.push(sessionId)),
    },
    agentName: () => "Mira",
    taskTitle: () => "Weekly sales report",
    record: () => [
      { author: "user", text: "Make the weekly sales report." },
      { author: "assistant", text: "Gross sales are $24,680. Net sales after refunds are $23,940. key=sk-live-1" },
    ],
    redact: (text) => text.replace("sk-live-1", "[redacted]"),
  });
  const events: OwnerCallVoiceEvent[] = [];
  voice.subscribe((event) => events.push(event));
  const invited = calls.invite({
    agentId: "mira",
    threadId: "thread-mira",
    turnId: "turn-1",
    requestId: "request-1",
    questionId: "q1",
    question: "Should I use gross sales or net sales?",
  });
  if (!invited) throw new Error("No call.");
  return { calls, voice, started, stopped, events, answered, callId: invited.call.callId };
}

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

describe("OwnerCallVoice", () => {
  it("starts only on the device that holds the claim, and speaks the saved question first", async () => {
    const { calls, voice, started, callId } = harness();
    await expect(run(voice.start({ callId, sdp: "offer" }, null, OWNER))).rejects.toThrow();
    calls.claim(callId, OWNER);
    await expect(
      run(voice.start({ callId, sdp: "offer" }, null, { memberId: "member-owner", sessionId: "laptop" })),
    ).rejects.toThrow();
    expect(started).toHaveLength(0);
    const session = await run(voice.start({ callId, sdp: "offer" }, null, OWNER));
    expect(session).toEqual({ voiceId: "voice-1", sdp: "answer-sdp" });
    const operation = started[0]?.call;
    expect(started[0]?.input).toEqual({ agentId: "mira", sdp: "offer" });
    expect(operation?.opening).toBe("Should I use gross sales or net sales?");
    expect(operation?.instructions).toContain("Net sales after refunds are $23,940.");
    expect(operation?.instructions).toContain("Weekly sales report");
    expect(operation?.instructions).not.toContain("sk-live-1");
    expect(operation?.tools.map((tool) => tool.name)).toEqual(["propose_decision", "confirm_decision"]);
  });

  it("reads back a proposal and confirms it through the source request once", async () => {
    const { calls, voice, started, events, answered, callId } = harness();
    calls.claim(callId, OWNER);
    await run(voice.start({ callId, sdp: "offer" }, null, OWNER));
    const operation = started[0]?.call;
    if (!operation) throw new Error("Not started.");
    const early = await run(operation.use("confirm_decision", {}));
    expect(early.success).toBe(false);
    expect(answered).toHaveLength(0);
    const proposed = await run(operation.use("propose_decision", { decision: " Use net sales " }));
    expect(proposed).toMatchObject({ success: true });
    expect(proposed.text).toContain("Use net sales");
    expect(events).toContainEqual({ kind: "proposal", callId, voiceId: "voice-1", decision: "Use net sales" });
    const [first, second] = await Promise.all([
      run(operation.use("confirm_decision", {})),
      run(operation.use("confirm_decision", {})),
    ]);
    expect([first.success, second.success]).toContain(true);
    expect(await run(operation.use("confirm_decision", {}))).toMatchObject({ success: true });
    expect(answered).toEqual([{ q1: ["Use net sales"] }]);
    expect(calls.call(callId)).toMatchObject({ status: "delivered", decisionReceipt: "Use net sales" });
  });

  it("ends the media when the claim ends, and ignores a stop from another device", async () => {
    const { calls, voice, stopped, events, callId } = harness();
    calls.claim(callId, OWNER);
    await run(voice.start({ callId, sdp: "offer" }, null, OWNER));
    await run(voice.stop({ callId, voiceId: "voice-1" }, { memberId: "member-owner", sessionId: "laptop" }));
    expect(stopped).toEqual([]);
    calls.end(callId, "member-owner");
    await Effect.runPromise(Effect.yieldNow);
    expect(stopped).toEqual(["voice-1"]);
    expect(events.filter((event) => event.kind === "proposal")).toEqual([]);
  });

  it("refuses a proposal after the question was answered in chat", async () => {
    const { calls, voice, started, callId } = harness();
    calls.claim(callId, OWNER);
    await run(voice.start({ callId, sdp: "offer" }, null, OWNER));
    const operation = started[0]?.call;
    if (!operation) throw new Error("Not started.");
    await run(operation.use("propose_decision", { decision: "Use net sales" }));
    calls.questionClosed("request-1");
    expect(await run(operation.use("confirm_decision", {}))).toMatchObject({ success: false });
  });

  it("keeps the newest task record within its limit", () => {
    const lines = Array.from({ length: 400 }, (_, index) => ({
      author: "assistant",
      text: `line ${index} ${"x".repeat(80)}`,
    }));
    const record = ownerCallTaskRecord(lines, (text) => text);
    expect(record.length).toBeLessThanOrEqual(12_000);
    expect(record).toContain("line 399");
    expect(record).not.toContain("line 0 ");
  });
});
