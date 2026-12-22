import { runTeamEffect } from "@openbot/team-client";
import { readMissionSummary, type TeamApiRequest } from "@openbot/team-client/team-api-requests";
import { Effect } from "effect";
import { type MissionPort, missionChange } from "../mission-control/mission-port";
import type { ScheduleSource } from "../schedule/schedule-port";
import type { WebWorkspace } from "./web-client-context";

export function webMissionPort(
  workspace: Pick<WebWorkspace, "state" | "onHostEvent" | "onHostResync">,
  hostRequest: (serverId?: string) => TeamApiRequest,
  schedule: Pick<ScheduleSource, "calendar">,
): MissionPort {
  const connected = (serverId: string) => workspace.state.host?.hostId === serverId;
  return {
    summary: (input, serverId) =>
      runTeamEffect(readMissionSummary(hostRequest(serverId), input).pipe(Effect.mapError((error) => error.cause))),
    calendar: (input, serverId) => schedule.calendar(input, serverId),
    onChange(serverId, changed) {
      const stopEvents = workspace.onHostEvent((event) => {
        if (!connected(serverId)) return;
        const change = missionChange(event);
        if (change) changed(change);
      });
      const stopResync = workspace.onHostResync(() => {
        if (connected(serverId)) changed("both");
      });
      return () => {
        stopEvents();
        stopResync();
      };
    },
  };
}
