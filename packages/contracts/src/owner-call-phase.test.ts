import { describe, expect, it } from "vitest";
import type { OwnerCallView } from "./ipc";
import { ownerCallPhase } from "./owner-call-phase";

const call: OwnerCallView = {
  callId: "call-1",
  agentId: "mira",
  agentName: "Mira",
  threadId: "thread-mira",
  taskTitle: "Weekly sales",
  question: "Gross or net?",
  state: "ringing",
  expiresAt: "2026-12-10T10:01:00.000Z",
  claimedHere: false,
  decision: null,
  test: false,
};
const beforeExpiry = Date.parse("2026-12-10T10:00:59.000Z");
const atExpiry = Date.parse("2026-12-10T10:01:00.000Z");

describe("owner call phase", () => {
  it("rings until the ring expires, then shows a missed call", () => {
    expect(ownerCallPhase(call, null, beforeExpiry)).toBe("ringing");
    expect(ownerCallPhase(call, null, atExpiry)).toBe("missed");
  });

  it("ends an expired test ring instead of reporting a missed agent call", () => {
    expect(ownerCallPhase({ ...call, test: true }, null, atExpiry)).toBe("ended");
  });

  it("keeps a live call live after the ring time", () => {
    expect(ownerCallPhase({ ...call, state: "claimed", claimedHere: true }, null, atExpiry)).toBe("live");
  });
});
