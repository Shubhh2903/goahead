import { describe, expect, it, vi } from "vitest";
import { openOwnerCallThread } from "./owner-call-opener";

function deps(active: string, switches = true) {
  const calls: string[] = [];
  return {
    calls,
    activeServerId: () => active,
    selectServer: vi.fn(async (serverId: string) => {
      calls.push(`server ${serverId}`);
      return switches;
    }),
    selectThread: (selection: { agentId: string; threadId: string }) =>
      calls.push(`thread ${selection.agentId} ${selection.threadId}`),
    selectAgent: (agentId: string) => calls.push(`agent ${agentId}`),
  };
}

const target = { serverId: "studio", agentId: "mira", threadId: "mira-sales" };

describe("openOwnerCallThread", () => {
  it("switches to the call's server and opens the exact thread there", async () => {
    const open = deps("home");
    await openOwnerCallThread(target, open);
    expect(open.calls).toEqual(["server studio", "thread mira mira-sales", "agent mira"]);
  });

  it("opens the exact thread on the active server without switching", async () => {
    const open = deps("studio");
    await openOwnerCallThread(target, open);
    expect(open.calls).toEqual(["thread mira mira-sales", "agent mira"]);
  });

  it("opens nothing when the server switch fails", async () => {
    const open = deps("home", false);
    await openOwnerCallThread(target, open);
    expect(open.calls).toEqual(["server studio"]);
  });
});
