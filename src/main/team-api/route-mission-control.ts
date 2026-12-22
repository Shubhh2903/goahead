import { CHANNEL_CHATS_CAPABILITY, canAdministerServer, isWorkflowBuilderAgentId } from "@openbot/contracts/ipc";
import { AGENT_TASKS_CAPABILITY } from "@openbot/contracts/team-protocol/agent-tasks-v1";
import {
  MISSION_CONTROL_CAPABILITY,
  MISSION_CONTROL_ROUTES,
  type MissionSummaryInput,
  parseMissionSummaryInput,
} from "@openbot/contracts/team-protocol/mission-control-v1";
import { WORKFLOWS_CAPABILITY } from "@openbot/contracts/team-protocol/workflows-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import type { ChannelService } from "../../backend/channel-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import { ListCursorInvalid } from "../../backend/list-page";
import { missionWorkflowRuns, readMissionSummary } from "../../backend/mission-control";
import type { TeamApiAgents, TeamApiWorkflows } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson } from "./request-helpers";
import { seesChannel } from "./route-channels";
import { workflowAgentsVisible, workflowGraphVisible } from "./workflow-visibility";

export interface MissionControlRouteSources {
  agents: Pick<TeamApiAgents, "missionReads" | "listAgents">;
  workflows: Pick<TeamApiWorkflows, "listWithGraphs" | "runActivity"> | undefined;
  channels: Pick<ChannelService, "store"> | undefined;
  hiddenAgentIds: ReadonlySet<string>;
  serverId: string | undefined;
}

export async function routeMissionControl(
  context: TeamApiRequestContext,
  { agents, workflows, channels, hiddenAgentIds, serverId }: MissionControlRouteSources,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || url.pathname !== MISSION_CONTROL_ROUTES.summary) return "unmatched";
  if (!capabilities.has(MISSION_CONTROL_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.missionControlUnsupported"));
  const input = summaryInput(await readJson(request));
  const admin = canAdministerServer(member.role);
  const known = new Set(agents.listAgents().map((agent) => agent.id));
  const agentIds = new Set(
    [...known].filter(
      (agentId) =>
        !hiddenAgentIds.has(agentId) && !isWorkflowBuilderAgentId(agentId) && context.agentLevel(agentId) !== "none",
    ),
  );
  const channelHiddenAgentIds: ReadonlySet<string> = admin ? new Set() : hiddenAgentIds;
  const channelIds =
    channels && capabilities.has(CHANNEL_CHATS_CAPABILITY)
      ? channels.store
          .list(member.id)
          .filter((channel) => !channel.archived && seesChannel(channel.members, channelHiddenAgentIds))
          .map((channel) => channel.id)
      : [];
  const viewer = { admin, protocol: context.protocol, hiddenAgentIds };
  const { turns, tasks, routines } = agents.missionReads(agentIds, channelIds);
  const summary = await runCauseEffect(
    readMissionSummary(
      {
        turns,
        tasks: capabilities.has(AGENT_TASKS_CAPABILITY) ? tasks : null,
        workflows:
          workflows && capabilities.has(WORKFLOWS_CAPABILITY)
            ? (day) =>
                missionWorkflowRuns(
                  workflows,
                  (graph, stepAgentIds) =>
                    workflowGraphVisible(viewer, graph, known) && workflowAgentsVisible(viewer, stepAgentIds, known),
                  day,
                )
            : null,
        routines,
      },
      { serverId: serverId ?? "", personId: member.id },
      input,
    ).pipe(Effect.mapError((cause) => ({ cause }))),
  ).catch((error: unknown) => {
    if (error instanceof ListCursorInvalid) throw new HttpError(400, sourceText("error.team.missionCursorInvalid"));
    throw error;
  });
  return json(200, summary);
}

function summaryInput(body: unknown): MissionSummaryInput {
  try {
    return parseMissionSummaryInput(body);
  } catch {
    throw new HttpError(400, sourceText("error.team.missionSummaryInvalid"));
  }
}
