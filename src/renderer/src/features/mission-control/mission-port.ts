import type { AgentEvent, RoutineCalendar, RoutineCalendarInput, TeamRealtimeEvent } from "@openbot/contracts/ipc";
import type { MissionSummary, MissionSummaryInput } from "@openbot/contracts/team-protocol/mission-control-v1";

export type MissionChange = "activity" | "calendar" | "both" | "access";

export interface MissionPort {
  summary(input: MissionSummaryInput, serverId: string): Promise<MissionSummary | null>;
  calendar(input: RoutineCalendarInput, serverId: string): Promise<RoutineCalendar>;
  onChange(serverId: string, changed: (change: MissionChange) => void): () => void;
}

export function missionChange(event: AgentEvent | TeamRealtimeEvent): MissionChange | null {
  switch (event.type) {
    case "agent-access-changed":
      return "access";
    case "turn-completed":
      return event.origin === "routine" ? "both" : "activity";
    case "turn-started":
    case "agent-tasks-changed":
    case "workflows-changed":
      return "activity";
    case "routines-changed":
    case "channel-routines-changed":
    case "channels-changed":
    case "agents-changed":
      return "both";
    default:
      return null;
  }
}

export function desktopMissionPort(): MissionPort {
  const api = window.openbot;
  return {
    summary: (input, serverId) => api.missionControl.summary(input, serverId),
    calendar: (input, serverId) => api.agent.routineCalendar(input, serverId),
    onChange(serverId, changed) {
      const stopEvents = api.agent.onScopedEvent((scoped) => {
        if (scoped.serverId !== serverId) return;
        const change = missionChange(scoped.event);
        if (change) changed(change);
      });
      let online = true;
      const stopServers = api.servers.onEvent((servers) => {
        const now = servers.some((server) => server.id === serverId && server.state === "online");
        if (now && !online) changed("both");
        online = now;
      });
      return () => {
        stopEvents();
        stopServers();
      };
    },
  };
}
