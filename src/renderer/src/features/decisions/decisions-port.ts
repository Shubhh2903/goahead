import type { AgentEvent, TeamRealtimeEvent } from "@openbot/contracts/ipc";
import {
  type DecisionListInput,
  type DecisionPage,
  mayChangeDecisions,
} from "@openbot/contracts/team-protocol/decision-inbox-v1";

export type DecisionsChange = "items" | "access";

export interface DecisionsPort {
  list(input: DecisionListInput, serverId: string): Promise<DecisionPage | null>;
  onChange(serverId: string, changed: (change: DecisionsChange) => void): () => void;
}

export function decisionsChange(event: AgentEvent | TeamRealtimeEvent): DecisionsChange | null {
  if (event.type === "agent-access-changed") return "access";
  return mayChangeDecisions(event) ? "items" : null;
}

export function desktopDecisionsPort(): DecisionsPort {
  const api = window.openbot;
  return {
    list: (input, serverId) => api.decisions.list(input, serverId),
    onChange(serverId, changed) {
      const stopEvents = api.agent.onScopedEvent((scoped) => {
        if (scoped.serverId !== serverId) return;
        const change = decisionsChange(scoped.event);
        if (change) changed(change);
      });
      let online = true;
      const stopServers = api.servers.onEvent((servers) => {
        const now = servers.some((server) => server.id === serverId && server.state === "online");
        if (now && !online) changed("items");
        online = now;
      });
      return () => {
        stopEvents();
        stopServers();
      };
    },
  };
}
