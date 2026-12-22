import type { AttentionDecisionItem, DecisionItem } from "@openbot/contracts/team-protocol/decision-inbox-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { useQueryClient } from "@tanstack/react-query";
import { type Href, router, useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { showFailureAlert } from "@/features/analytics/failure-reports";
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
import { haptics } from "@/shared/lib/haptics";
import { presentFailureSheet } from "@/shared/lib/state-feedback";
import { currentText } from "@/shared/lib/text";

const CHANNEL_LIST_WAIT_MS = 8_000;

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

async function chatHref(
  workspace: MobileWorkspaceContextValue,
  serverId: string,
  item: AttentionDecisionItem,
  threads: SideThreadReads,
): Promise<Href | null> {
  const { agentId, threadId } = item;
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
        ...(item.kind === "question" ? { questionAgentId: agentId } : {}),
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
  return runId === null
    ? { pathname: "/server-workflows/workflow", params: { serverId, workflowId, stepId } }
    : { pathname: "/server-workflows/run", params: { serverId, workflowId, runId, stepId } };
}

function showNotice(title: MobileTextKey, message: MobileTextKey): void {
  const { t } = currentText();
  presentFailureSheet({ kind: "warning", title: t(title), message: t(message) });
}

export function useOpenDecision(serverId: string, reload: () => Promise<DecisionList | undefined>) {
  const queryClient = useQueryClient();
  const queryScope = useQueryScope();
  const readWorkspace = useMobileWorkspaceReader();
  const browserAllowed = useBrowserFeature();
  const [openingKey, setOpeningKey] = useState<string | null>(null);
  const opens = useRef(0);
  useFocusEffect(
    useCallback(
      () => () => {
        opens.current += 1;
        setOpeningKey(null);
      },
      [],
    ),
  );

  const destinationOf = async (item: DecisionItem): Promise<Href | null> => {
    if (item.kind === "workflow") return workflowHref(serverId, item);
    const workspace = readWorkspace();
    if (!workspace.agents.some((agent) => agent.id === item.agentId && agent.serverId === serverId)) return null;
    const browserTabId = browserAllowed ? requestedBrowserTab(workspace, serverId, item) : null;
    if (browserTabId !== null)
      return { pathname: "/browser/[agentId]", params: { agentId: item.agentId, serverId, tabId: browserTabId } };
    const threadsKey = (agentId: string) => queryKeys.agentTasks(queryScope, serverId, agentId);
    return chatHref(workspace, serverId, item, {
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

  const open = async (item: DecisionItem) => {
    const key = decisionKey(item);
    if (openingKey !== null) return;
    void haptics.selection();
    opens.current += 1;
    const order = opens.current;
    const superseded = () => opens.current !== order;
    setOpeningKey(key);
    try {
      const list = await reload();
      if (superseded()) return;
      const current = list?.items.find((candidate) => decisionKey(candidate) === key);
      if (!list || (!current && (list.truncated || list.counts[item.kind] === null))) {
        showNotice("mobile.server.decisions.uncheckedTitle", "mobile.server.decisions.uncheckedBody");
        return;
      }
      if (!current) {
        showNotice("mobile.server.decisions.goneTitle", "mobile.server.decisions.goneBody");
        return;
      }
      const href = await destinationOf(current);
      if (superseded()) return;
      if (href) router.push(href);
      else showNotice("mobile.server.decisions.noSourceTitle", "mobile.server.decisions.noSourceBody");
    } catch (cause) {
      if (superseded()) return;
      const text = currentText();
      showFailureAlert(
        cause,
        "team",
        text.t("mobile.server.decisions.openFailed"),
        text.errorMessage(cause, text.t("mobile.server.decisions.uncheckedBody")),
      );
    } finally {
      if (!superseded()) setOpeningKey(null);
    }
  };

  return { open, openingKey };
}
