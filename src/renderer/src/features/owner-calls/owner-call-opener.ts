import type { OwnerCallTarget } from "./OwnerCallsLayer";

export interface OwnerCallOpenerDeps {
  activeServerId: () => string | null;
  selectServer: (serverId: string) => Promise<boolean>;
  selectThread: (selection: { agentId: string; threadId: string }) => void;
  selectAgent: (agentId: string) => void;
}

export async function openOwnerCallThread(target: OwnerCallTarget, deps: OwnerCallOpenerDeps): Promise<void> {
  if (target.serverId !== deps.activeServerId() && !(await deps.selectServer(target.serverId))) return;
  deps.selectThread({ agentId: target.agentId, threadId: target.threadId });
  deps.selectAgent(target.agentId);
}
