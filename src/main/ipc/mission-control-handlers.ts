import { isWorkflowBuilderAgentId } from "@openbot/contracts/ipc";
import {
  decodeMissionSummary,
  MISSION_CONTROL_CAPABILITY,
  MISSION_CONTROL_ROUTES,
  type MissionSummary,
  parseMissionSummaryInput,
} from "@openbot/contracts/team-protocol/mission-control-v1";
import { Effect } from "effect";
import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import { missionWorkflowRuns, readMissionSummary } from "../../backend/mission-control";
import type { WorkflowsHandle } from "../../backend/workflows/workflows";
import type { RemoteServerManager } from "../remote-server-manager";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler } from "./scoped-handler";

const LOCAL_PERSON = { serverId: "local", personId: "local" };

export interface MissionControlIpcDependencies {
  service: Pick<AgentService, "listAgents" | "missionReads" | "channels">;
  workflows: Pick<WorkflowsHandle, "listWithGraphs" | "runActivity">;
  remoteServers: Pick<RemoteServerManager, "request" | "supportsCapability">;
}

export function missionControlIpcHandlers({
  service,
  workflows,
  remoteServers,
}: MissionControlIpcDependencies): Pick<IpcGroupHandlers, "missionControl"> {
  return {
    missionControl: {
      summary: scopedHandler(parseMissionSummaryInput, {
        local: (input): Promise<MissionSummary> => {
          const agentIds = service
            .listAgents()
            .map((agent) => agent.id)
            .filter((agentId) => !isWorkflowBuilderAgentId(agentId));
          const archived = service.channels.store.archivedIds();
          const channelIds = service.channels.store.ids().filter((channelId) => !archived.has(channelId));
          return runCauseEffect(
            readMissionSummary(
              {
                ...service.missionReads(new Set(agentIds), channelIds),
                workflows: (day) => missionWorkflowRuns(workflows, () => true, day),
              },
              LOCAL_PERSON,
              input,
            ).pipe(Effect.mapError((cause) => ({ cause }))),
          );
        },
        remote: async (input, serverId): Promise<MissionSummary | null> => {
          if (!remoteServers.supportsCapability(serverId, MISSION_CONTROL_CAPABILITY)) return null;
          return runCauseEffect(
            remoteServers.request(serverId, MISSION_CONTROL_ROUTES.summary, decodeMissionSummary, {
              method: "POST",
              body: { ...input },
            }),
          );
        },
      }),
    },
  };
}
