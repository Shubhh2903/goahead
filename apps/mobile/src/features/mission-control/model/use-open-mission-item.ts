import type {
  MissionRoutineOwner,
  MissionRow,
  MissionTaskRow,
  MissionWorkflowRow,
} from "@openbot/contracts/team-protocol/mission-control-v1";
import { errorReference } from "@openbot/user-errors/reference";
import type { Href } from "expo-router";
import { useChatHref } from "@/features/decisions/model/use-open-decision";
import { missionRowKey, type UpcomingRun } from "@/features/mission-control/model/use-mission";
import { useMobileWorkspaceReader } from "@/features/workspace/context/mobile-workspace-context";
import { type ExactOpenResult, type OpenNotice, useExactOpen } from "@/features/workspace/model/use-exact-open";

const CHANNEL_LIST_WAIT_MS = 8_000;

const GONE: OpenNotice = {
  noticeTitle: "mobile.server.mission.goneTitle",
  noticeBody: "mobile.server.mission.goneBody",
};
const UNCHECKED: OpenNotice = {
  noticeTitle: "mobile.server.mission.uncheckedTitle",
  noticeBody: "mobile.server.mission.uncheckedBody",
};

function missingOnHost(cause: unknown): boolean {
  return /^(?:http|host)\/404(?:\/|$)/u.test(errorReference(cause) ?? "");
}

export function useOpenMissionItem(serverId: string, refresh: () => void) {
  const readWorkspace = useMobileWorkspaceReader();
  const chatHrefOf = useChatHref(serverId);
  const { open, openingKey } = useExactOpen("mobile.server.mission.openFailed", "mobile.server.mission.uncheckedBody");

  const hasAgent = (agentId: string) =>
    readWorkspace().agents.some((agent) => agent.id === agentId && agent.serverId === serverId);

  const taskHref = async ({ id, agentId, threadId }: MissionTaskRow): Promise<Href | null> => {
    if (!hasAgent(agentId)) return null;
    const { tasks } = await readWorkspace().loadAgentTasks(agentId, serverId);
    return tasks.some((task) => task.id === id && task.threadId === threadId)
      ? { pathname: "/task/[taskId]", params: { serverId, agentId, taskId: id } }
      : null;
  };

  const runHref = async ({ id, workflowId }: MissionWorkflowRow): Promise<Href | null> => {
    const { run } = await readWorkspace().loadWorkflowRun(id, serverId);
    return run.id === id && run.workflowId === workflowId
      ? { pathname: "/server-workflows/run", params: { serverId, workflowId, runId: id } }
      : null;
  };

  const routineHref = async (owner: MissionRoutineOwner, routineId: string): Promise<ExactOpenResult | null> => {
    const workspace = readWorkspace();
    const matches = (routines: readonly { id: string }[]) => routines.some((routine) => routine.id === routineId);
    if (owner.kind === "agent") {
      const { agentId } = owner;
      if (!hasAgent(agentId)) return null;
      const found =
        matches(await workspace.loadAgentRoutines(agentId, serverId)) ||
        matches(await workspace.loadOnceAgentRoutines(agentId, serverId)) ||
        (workspace.canManageEvents(serverId) &&
          matches(await workspace.listEventRoutines({ kind: "agent", id: agentId }, serverId)));
      return found
        ? { pathname: "/server-routines/agent-routine", params: { agentId, serverId, recordId: routineId } }
        : null;
    }
    const { channelId } = owner;
    const { channelStore } = workspace;
    const { channels, listed } = await channelStore.whenListed(serverId, CHANNEL_LIST_WAIT_MS);
    if (!listed) return UNCHECKED;
    if (!channels.some((channel) => channel.id === channelId && !channel.archived)) return null;
    const found =
      matches(await channelStore.routines(serverId, channelId)) ||
      matches(await channelStore.onceRoutines(serverId, channelId)) ||
      (workspace.canManageEvents(serverId) &&
        matches(await workspace.listEventRoutines({ kind: "channel", id: channelId }, serverId)));
    return found
      ? { pathname: "/server-routines/channel-routine", params: { channelId, serverId, recordId: routineId } }
      : null;
  };

  const openExact = (key: string, find: () => Promise<ExactOpenResult | null>) =>
    void open(key, async (): Promise<ExactOpenResult> => {
      try {
        const result = await find();
        if (result) return result;
      } catch (cause) {
        if (!missingOnHost(cause)) throw cause;
      }
      refresh();
      return GONE;
    });

  const destinationOf = (row: MissionRow): Promise<ExactOpenResult | null> => {
    switch (row.kind) {
      case "turn":
        return chatHrefOf({ agentId: row.agentId, threadId: row.threadId });
      case "task":
        return taskHref(row);
      case "workflow":
        return runHref(row);
      case "routine":
        return routineHref(row.owner, row.routineId);
    }
  };

  return {
    openingKey,
    openRow: (row: MissionRow) => openExact(missionRowKey(row), () => destinationOf(row)),
    openUpcoming: ({ id, routine }: UpcomingRun) => openExact(id, () => routineHref(routine.owner, routine.id)),
  };
}
