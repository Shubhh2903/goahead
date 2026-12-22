import type { AttentionDecisionItem, DecisionItem } from "@openbot/contracts/team-protocol/decision-inbox-v1";
import { useQueryClient } from "@tanstack/react-query";
import type { Href } from "expo-router";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { useBrowserFeature } from "@/features/browser/components/use-browser-feature";
import { asksForSecret } from "@/features/chat/components/browser-secret-card";
import { type DecisionList, decisionKey } from "@/features/decisions/model/decision-list";
import {
  type MobileWorkspaceContextValue,
  useMobileWorkspaceReader,
} from "@/features/workspace/context/mobile-workspace-context";
import { outsideDestination, type SideThreadDestination } from "@/features/workspace/model/outside-target";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { type ExactOpenResult, type OpenNotice, useExactOpen } from "@/features/workspace/model/use-exact-open";
import { haptics } from "@/shared/lib/haptics";

const CHANNEL_LIST_WAIT_MS = 8_000;

const UNCHECKED: OpenNotice = {
  noticeTitle: "mobile.server.decisions.uncheckedTitle",
  noticeBody: "mobile.server.decisions.uncheckedBody",
};
const GONE: OpenNotice = {
  noticeTitle: "mobile.server.decisions.goneTitle",
  noticeBody: "mobile.server.decisions.goneBody",
};
const NO_SOURCE: OpenNotice = {
  noticeTitle: "mobile.server.decisions.noSourceTitle",
  noticeBody: "mobile.server.decisions.noSourceBody",
};

interface SideThread {
  id: string;
  threadId: string;
}

interface SideThreadReads {
  known: (agentId: string) => readonly SideThread[] | undefined;
  load: (agentId: string) => Promise<readonly SideThread[]>;
}

function threadHref({ serverId, agentId, taskId }: Omit<SideThreadDestination, "type">): Href {
  return { pathname: "/task/[taskId]", params: { serverId, agentId, taskId } };
}

interface ChatSource {
  agentId: string;
  threadId: string;
  asksQuestion?: boolean;
}

async function chatHref(
  workspace: MobileWorkspaceContextValue,
  serverId: string,
  { agentId, threadId, asksQuestion }: ChatSource,
  threads: SideThreadReads,
): Promise<Href | null> {
  const destination = await outsideDestination(
    { agentId, serverId, threadId },
    {
      channels: async () => (await workspace.channelStore.whenListed(serverId, CHANNEL_LIST_WAIT_MS)).channels,
      knownThreads: () => threads.known(agentId),
    },
  );
  if (destination.type === "thread") return threadHref(destination);
  if (destination.type === "channel")
    return {
      pathname: "/channel/[channelId]",
      params: {
        channelId: destination.channelId,
        serverId,
        ...(asksQuestion ? { questionAgentId: agentId } : {}),
      },
    };
  const mainChat: Href = { pathname: "/chat/[agentId]", params: { agentId, serverId } };
  if (workspace.conversationStore.get(agentId)?.threadId === threadId) return mainChat;
  const thread = (await threads.load(agentId)).find((candidate) => candidate.threadId === threadId);
  if (thread) return threadHref({ serverId, agentId, taskId: thread.id });
  return (await workspace.loadConversation(agentId, serverId)).threadId === threadId ? mainChat : null;
}

function requestedBrowserTab(
  workspace: MobileWorkspaceContextValue,
  serverId: string,
  item: AttentionDecisionItem,
): string | null {
  if (item.kind !== "browser" || !workspace.browserViewSupport(serverId).view) return null;
  const request = (workspace.liveState.get().browserRequests[serverId] ?? []).find(
    (candidate) => candidate.agentId === item.agentId && !asksForSecret(candidate),
  );
  if (
    !request ||
    request.requestId !== item.requestId ||
    request.turnId !== item.turnId ||
    request.reason === "sign-in-blocked"
  )
    return null;
  return request.tabId;
}

function workflowHref(serverId: string, item: Extract<DecisionItem, { kind: "workflow" }>): Href {
  const { workflowId, runId, id: stepId } = item;
  if (runId === null) return { pathname: "/server-workflows/workflow", params: { serverId, workflowId, stepId } };
  return { pathname: "/server-workflows/run", params: { serverId, workflowId, runId, stepId } };
}

export function useChatHref(serverId: string): (source: ChatSource) => Promise<Href | null> {
  const queryClient = useQueryClient();
  const queryScope = useQueryScope();
  const readWorkspace = useMobileWorkspaceReader();
  return async (source): Promise<Href | null> => {
    const workspace = readWorkspace();
    if (!workspace.agents.some((agent) => agent.id === source.agentId && agent.serverId === serverId)) return null;
    const threadsKey = (agentId: string) => queryKeys.agentTasks(queryScope, serverId, agentId);
    return chatHref(workspace, serverId, source, {
      known: (agentId) => queryClient.getQueryData<{ tasks: SideThread[] }>(threadsKey(agentId))?.tasks,
      load: async (agentId) => {
        if (!workspace.canUseTasks(serverId)) return [];
        const snapshot = await queryClient.fetchQuery({
          queryKey: threadsKey(agentId),
          queryFn: () => readWorkspace().loadAgentTasks(agentId, serverId),
          staleTime: 0,
        });
        return snapshot.tasks;
      },
    });
  };
}

export function useOpenDecision(serverId: string, reload: () => Promise<DecisionList | undefined>) {
  const readWorkspace = useMobileWorkspaceReader();
  const browserAllowed = useBrowserFeature();
  const chatHrefOf = useChatHref(serverId);
  const { open: openExact, openingKey } = useExactOpen(
    "mobile.server.decisions.openFailed",
    "mobile.server.decisions.uncheckedBody",
  );

  const destinationOf = async (item: DecisionItem): Promise<Href | null> => {
    if (item.kind === "workflow") return workflowHref(serverId, item);
    const { agentId, threadId } = item;
    const workspace = readWorkspace();
    if (!workspace.agents.some((agent) => agent.id === agentId && agent.serverId === serverId)) return null;
    const browserTabId = browserAllowed ? requestedBrowserTab(workspace, serverId, item) : null;
    if (browserTabId !== null)
      return { pathname: "/browser/[agentId]", params: { agentId, serverId, tabId: browserTabId } };
    return chatHrefOf({ agentId, threadId, asksQuestion: item.kind === "question" });
  };

  const open = async (item: DecisionItem) => {
    if (openingKey !== null) return;
    void haptics.selection();
    const key = decisionKey(item);
    await openExact(key, async (): Promise<ExactOpenResult> => {
      const list = await reload();
      const current = list?.items.find((candidate) => decisionKey(candidate) === key);
      if (!list || (!current && (list.truncated || list.counts[item.kind] === null))) return UNCHECKED;
      if (!current) return GONE;
      const href = await destinationOf(current);
      if (href) return href;
      return NO_SOURCE;
    });
  };

  return { open, openingKey };
}
