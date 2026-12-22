import { type DecisionInboxTarget, decisionInboxTarget } from "@openbot/contracts/decision-inbox";
import { isWorkflowBuilderAgentId } from "@openbot/contracts/ipc";
import {
  DECISION_INBOX_CAPABILITY,
  DECISION_INBOX_ROUTES,
  DECISION_TITLE_LIMIT,
  type DecisionPage,
  decodeDecisionPage,
  parseDecisionListInput,
  type WorkflowDecisionItem,
} from "@openbot/contracts/team-protocol/decision-inbox-v1";
import { Effect } from "effect";
import type { AgentService } from "../../backend/agent-service";
import { readDecisionPage } from "../../backend/decision-inbox";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { WorkflowsHandle } from "../../backend/workflows/workflows";
import type { RemoteServerManager } from "../remote-server-manager";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { scopedHandler } from "./scoped-handler";

const LOCAL_PERSON = { serverId: "local", personId: "local" };
const LOCAL_ANSWERS = { owner: true, admin: true, localDesktop: true, browserSecrets: true };

export interface DecisionIpcDependencies {
  service: Pick<AgentService, "listAgents" | "pendingDecisions">;
  workflows: Pick<WorkflowsHandle, "approvalWaits" | "listWithGraphs">;
  remoteServers: Pick<RemoteServerManager, "request" | "supportsCapability">;
  takePending: () => DecisionInboxTarget | null;
  openInMainWindow: (target: DecisionInboxTarget) => void;
}

function parseDecisionInboxTarget(value: unknown): DecisionInboxTarget {
  const target = decisionInboxTarget(value);
  if (!target) throw new Error("Invalid decision inbox target.");
  return target;
}

export function decisionIpcHandlers({
  service,
  workflows,
  remoteServers,
  takePending,
  openInMainWindow,
}: DecisionIpcDependencies): Pick<IpcGroupHandlers, "decisions"> {
  const localAgentIds = () =>
    new Set(
      service
        .listAgents()
        .map((agent) => agent.id)
        .filter((agentId) => !isWorkflowBuilderAgentId(agentId)),
    );
  const localWorkflows = Effect.fn("DecisionInbox.localWorkflows")(function* () {
    const waits = yield* workflows.approvalWaits();
    if (waits.length === 0) return [];
    const titles = new Map(
      (yield* workflows.listWithGraphs())
        .filter((workflow) => !workflow.needsNewerApp)
        .map(({ summary }) => [summary.id, summary.title]),
    );
    return waits.flatMap((wait): WorkflowDecisionItem[] => {
      const title = titles.get(wait.workflowId);
      if (title === undefined) return [];
      return [
        {
          kind: "workflow",
          id: wait.stepId,
          workflowId: wait.workflowId,
          title: title.slice(0, DECISION_TITLE_LIMIT),
          runId: wait.runId,
          attempt: wait.attempt,
          requestedAt: wait.waitingSince,
        },
      ];
    });
  });
  return {
    decisions: {
      list: scopedHandler(parseDecisionListInput, {
        local: (input): Promise<DecisionPage> =>
          runCauseEffect(
            readDecisionPage(
              [
                {
                  kinds: ["question", "approval", "browser"],
                  read: Effect.try(() => service.pendingDecisions(localAgentIds(), LOCAL_ANSWERS)),
                },
                { kinds: ["workflow"], read: localWorkflows() },
              ],
              LOCAL_PERSON,
              input,
            ).pipe(Effect.mapError((cause) => ({ cause }))),
          ),
        remote: async (input, serverId): Promise<DecisionPage | null> => {
          if (!remoteServers.supportsCapability(serverId, DECISION_INBOX_CAPABILITY)) return null;
          return runCauseEffect(
            remoteServers.request(serverId, DECISION_INBOX_ROUTES.list, decodeDecisionPage, {
              method: "POST",
              body: { ...input },
            }),
          );
        },
      }),
      takePending: handler(takePending),
      openInMainWindow: payloadHandler(parseDecisionInboxTarget, openInMainWindow),
    },
  };
}
