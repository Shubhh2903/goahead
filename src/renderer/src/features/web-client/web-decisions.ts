import { runTeamEffect } from "@openbot/team-client";
import { listDecisions, type TeamApiRequest } from "@openbot/team-client/team-api-requests";
import { Effect } from "effect";
import { type DecisionsPort, decisionsChange } from "../decisions/decisions-port";
import type { WebWorkspace } from "./web-client-context";

export function webDecisionsPort(
  workspace: Pick<WebWorkspace, "state" | "onHostEvent" | "onHostResync">,
  hostRequest: (serverId?: string) => TeamApiRequest,
): DecisionsPort {
  const connected = (serverId: string) => workspace.state.host?.hostId === serverId;
  return {
    list: (input, serverId) =>
      runTeamEffect(listDecisions(hostRequest(serverId), input).pipe(Effect.mapError((error) => error.cause))),
    onChange(serverId, changed) {
      const stopEvents = workspace.onHostEvent((event) => {
        if (!connected(serverId)) return;
        const change = decisionsChange(event);
        if (change) changed(change);
      });
      const stopResync = workspace.onHostResync(() => {
        if (connected(serverId)) changed("items");
      });
      return () => {
        stopEvents();
        stopResync();
      };
    },
  };
}
