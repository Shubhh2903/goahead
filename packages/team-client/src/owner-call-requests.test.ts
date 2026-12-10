import type { OwnerCallView } from "@openbot/contracts/ipc";
import { OWNER_CALLS_ROUTES } from "@openbot/contracts/team-protocol/owner-calls-v1";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  changeOwnerCallSettings,
  claimOwnerCall,
  confirmOwnerCall,
  ownerCallSettings,
  ownerCallState,
  pendingOwnerCalls,
  type TeamApiRequest,
  testOwnerCallRing,
} from "./team-api-requests";

const call: OwnerCallView = {
  callId: "call-1",
  agentId: "mira",
  agentName: "Mira",
  threadId: "thread-mira",
  taskTitle: "Weekly sales report",
  question: "Which total?",
  state: "ringing",
  expiresAt: "2026-12-10T10:01:00.000Z",
  claimedHere: false,
  decision: null,
  test: false,
};

function host(responses: ReadonlyMap<string, unknown>) {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  const request: TeamApiRequest = async (method, path, decode, body) => {
    sent.push({ method, path, body });
    return decode(responses.get(path));
  };
  return { request, sent };
}

describe("owner call requests", () => {
  it("carries each owner call request to its route and decodes the bounded answer", async () => {
    const settings = { enabled: true, agentIds: ["mira"], quietHours: null };
    const { request, sent } = host(
      new Map<string, unknown>([
        [OWNER_CALLS_ROUTES.pending, { calls: [call] }],
        [OWNER_CALLS_ROUTES.state, { call: null }],
        [OWNER_CALLS_ROUTES.claim, { ok: true, call: { ...call, state: "claimed", claimedHere: true } }],
        [OWNER_CALLS_ROUTES.confirm, { ok: false, reason: "question-closed", call: { ...call, state: "ended" } }],
        [OWNER_CALLS_ROUTES.settings, settings],
        [OWNER_CALLS_ROUTES.changeSettings, settings],
        [OWNER_CALLS_ROUTES.testRing, { ...call, callId: "test-1", test: true }],
      ]),
    );
    expect(await Effect.runPromise(pendingOwnerCalls(request))).toEqual([call]);
    expect(await Effect.runPromise(ownerCallState(request, "call-1"))).toBeNull();
    expect(await Effect.runPromise(claimOwnerCall(request, "call-1"))).toMatchObject({ ok: true });
    expect(
      await Effect.runPromise(confirmOwnerCall(request, { callId: "call-1", decision: "Use net sales" })),
    ).toMatchObject({ ok: false, reason: "question-closed" });
    expect(await Effect.runPromise(ownerCallSettings(request))).toEqual(settings);
    expect(await Effect.runPromise(changeOwnerCallSettings(request, settings))).toEqual(settings);
    expect(await Effect.runPromise(testOwnerCallRing(request))).toMatchObject({ test: true });
    expect(sent.map(({ method, path, body }) => [method, path, body])).toEqual([
      ["POST", OWNER_CALLS_ROUTES.pending, {}],
      ["POST", OWNER_CALLS_ROUTES.state, { callId: "call-1" }],
      ["POST", OWNER_CALLS_ROUTES.claim, { callId: "call-1" }],
      ["POST", OWNER_CALLS_ROUTES.confirm, { callId: "call-1", decision: "Use net sales" }],
      ["POST", OWNER_CALLS_ROUTES.settings, {}],
      ["POST", OWNER_CALLS_ROUTES.changeSettings, settings],
      ["POST", OWNER_CALLS_ROUTES.testRing, {}],
    ]);
  });

  it("fails on a malformed host answer", async () => {
    const { request } = host(new Map([[OWNER_CALLS_ROUTES.claim, { ok: true, call: { ...call, state: "answered" } }]]));
    await expect(Effect.runPromise(claimOwnerCall(request, "call-1"))).rejects.toThrow();
  });
});
