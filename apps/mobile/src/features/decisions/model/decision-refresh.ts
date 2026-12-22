import type { AgentEvent, TeamRealtimeEvent } from "@openbot/contracts/ipc";
import type { QueryClient } from "@tanstack/react-query";
import { type QueryScope, queryKeys } from "@/features/workspace/model/query-keys";

type WorkspaceEvent = AgentEvent | TeamRealtimeEvent;

const REFRESH_MS = 250;
const scheduled = new Set<string>();

const DECISION_EVENTS: ReadonlySet<WorkspaceEvent["type"]> = new Set<WorkspaceEvent["type"]>([
  "prompt",
  "approval",
  "browser-takeover-requested",
  "browser-takeover-resolved",
  "agent-input-resolved",
  "turn-completed",
  "runtime-snapshot",
  "workflows-changed",
]);

export function refreshDecisions(queryClient: QueryClient, scope: QueryScope, serverId: string): void {
  const filters = { queryKey: queryKeys.decisions(scope, serverId), exact: true };
  const id = JSON.stringify(filters.queryKey);
  if (scheduled.has(id)) return;
  scheduled.add(id);
  const refresh = () => {
    if (queryClient.isFetching(filters) > 0) {
      setTimeout(refresh, REFRESH_MS);
      return;
    }
    scheduled.delete(id);
    void queryClient.invalidateQueries(filters);
  };
  setTimeout(refresh, REFRESH_MS);
}

export function clearDecisions(queryClient: QueryClient, scope: QueryScope, serverId: string): void {
  void queryClient.resetQueries({ queryKey: queryKeys.decisions(scope, serverId), exact: true });
}

export function applyDecisionEvent(
  queryClient: QueryClient,
  scope: QueryScope,
  serverId: string,
  event: WorkspaceEvent,
): void {
  if (event.type === "agent-access-changed") clearDecisions(queryClient, scope, serverId);
  else if (DECISION_EVENTS.has(event.type)) refreshDecisions(queryClient, scope, serverId);
}
