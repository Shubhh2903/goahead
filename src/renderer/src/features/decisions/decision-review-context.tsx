import { channelForThread } from "@openbot/team-client/channel-notifications";
import { onCleanup, untrack } from "solid-js";
import { useNavigation } from "../../navigation";
import { createSimpleContext } from "../../simple-context";
import { useTurns } from "../../turns";
import { useAgentTasks } from "../agent-tasks/agent-tasks-context";
import { useAgentThreads } from "../agent-threads/agent-threads-context";
import { attentionOfAgent } from "../agents/agent-runtime-snapshot";
import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import { useConversationController } from "../conversation/conversation-controller-context";
import { useDirectMessages } from "../conversation/direct-messages-context";
import { useServers } from "../servers/servers-context";
import { useWindowPage } from "../window/window-page-context";
import { createDecisionReview } from "./decision-review";
import { useDecisions } from "./decisions-context";

const Review = createSimpleContext({
  name: "Decision review",
  init: () => {
    const decisions = useDecisions();
    const windowPage = useWindowPage();
    const { activeServerId } = useServers();
    const { agentList, activeAgentId } = useAgents();
    const { activeDirectMember } = useDirectMessages();
    const { selectAgent } = useNavigation();
    const { pendingPrompts } = useTurns();
    const { setBrowserTakeoverPageRequest } = useConversationController();
    const channels = useChannels();
    const tasks = useAgentTasks();
    const tabs = useAgentThreads();

    const review = createDecisionReview({
      decisions,
      navigation: {
        place() {
          if (windowPage.page() !== "agents") return windowPage.page();
          const channelId = channels.state.selectedId;
          if (channelId) return `channel:${channelId}`;
          const member = activeDirectMember();
          if (member) return `person:${member.id}`;
          const agentId = activeAgentId();
          return agentId ? `agent:${agentId}:${tabs.activeId(agentId)}` : "agents";
        },
        agent: (agentId) => agentList().find((agent) => agent.id === agentId),
        threads: () => ({ tasks, tabs }),
        canChat: tabs.canChat,
        channelName: (threadId) => channelForThread(channels.state.channels, threadId)?.name,
        async findChannel(threadId) {
          if (!untrack(channels.supported)) return undefined;
          const listed = untrack(() => channels.state.listed)
            ? untrack(() => channels.state.channels)
            : await channels.port().agent.listChannels();
          const open = listed.filter((channel) => !channel.archived);
          return channelForThread(open, threadId)?.id;
        },
        selectAgent,
        showsAgent: (agentId) => windowPage.page() === "agents" && activeAgentId() === agentId,
        openChannel: (channelId) => {
          windowPage.showAgents();
          void channels.open(channelId);
        },
        openTakeover(agentId, requestId) {
          const event = attentionOfAgent(untrack(pendingPrompts), agentId).find(
            (candidate) =>
              candidate.type === "browser-takeover-requested" &&
              String(candidate.request.requestId) === String(requestId),
          );
          if (event?.type === "browser-takeover-requested")
            setBrowserTakeoverPageRequest({ agentId, tabId: event.request.tabId });
        },
        openWorkflow: (workflowId, step) =>
          windowPage.openWorkflows(null, { serverId: untrack(activeServerId), workflowId, step }),
        openRoutine: (routine) => windowPage.openSchedule(null, routine),
        openList: () => windowPage.openDecisions(null),
      },
    });
    decisions.setReviewBack(review.back);
    onCleanup(() => decisions.setReviewBack(null));
    return review;
  },
});

export const DecisionReviewProvider = Review.provider;
export const useDecisionReview = Review.use;
