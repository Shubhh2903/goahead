import type { AgentEvent, TeamRealtimeEvent } from "@openbot/contracts/ipc";
import type { QueryClient } from "@tanstack/react-query";
import { type QueryScope, queryKeys } from "@/features/workspace/model/query-keys";
import { forgetRoutineReads } from "@/features/workspace/model/routine-read-cache";

type WorkspaceEvent = AgentEvent | TeamRealtimeEvent;
type MissionPart = "activity" | "calendar";

const REFRESH_MS = 1_000;
const BOTH_PARTS: readonly MissionPart[] = ["activity", "calendar"];
const scheduled = new Set<string>();

function changedParts(event: WorkspaceEvent): readonly MissionPart[] {
  switch (event.type) {
    case "turn-started":
    case "turn-completed":
    case "agent-tasks-changed":
    case "workflows-changed":
      return ["activity"];
    case "routines-changed":
    case "channel-routines-changed":
    case "channels-changed":
    case "agents-changed":
      return BOTH_PARTS;
    default:
      return [];
  }
}

export function refreshMission(
  queryClient: QueryClient,
  scope: QueryScope,
  serverId: string,
  parts: readonly MissionPart[] = BOTH_PARTS,
): void {
  for (const part of parts) {
    const filters = { queryKey: queryKeys.missionControl(scope, serverId, part) };
    const id = JSON.stringify(filters.queryKey);
    if (scheduled.has(id)) continue;
    scheduled.add(id);
    const refresh = () => {
      if (queryClient.isFetching(filters) > 0) {
        setTimeout(refresh, REFRESH_MS);
        return;
      }
      scheduled.delete(id);
      if (part === "calendar") forgetRoutineReads(serverId);
      void queryClient.invalidateQueries(filters);
    };
    setTimeout(refresh, REFRESH_MS);
  }
}

export function clearMission(queryClient: QueryClient, scope: QueryScope, serverId: string): void {
  void queryClient.resetQueries({ queryKey: queryKeys.missionControl(scope, serverId) });
}

export function applyMissionEvent(
  queryClient: QueryClient,
  scope: QueryScope,
  serverId: string,
  event: WorkspaceEvent,
): void {
  if (event.type === "agent-access-changed") clearMission(queryClient, scope, serverId);
  else refreshMission(queryClient, scope, serverId, changedParts(event));
}
