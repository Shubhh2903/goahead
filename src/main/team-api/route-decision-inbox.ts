import { agentAccessRank, canAdministerServer, isWorkflowBuilderAgentId } from "@openbot/contracts/ipc";
import {
  DECISION_INBOX_CAPABILITY,
  DECISION_INBOX_ROUTES,
  DECISION_TITLE_LIMIT,
  type DecisionListInput,
  parseDecisionListInput,
  type WorkflowDecisionItem,
} from "@openbot/contracts/team-protocol/decision-inbox-v1";
import { WORKFLOWS_CAPABILITY } from "@openbot/contracts/team-protocol/workflows-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { readDecisionPage } from "../../backend/decision-inbox";
import { runCauseEffect } from "../../backend/effect-boundary";
import { ListCursorInvalid } from "../../backend/list-page";
import type { TeamApiAgents, TeamApiWorkflows } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson } from "./request-helpers";
import { workflowVisibility } from "./workflow-visibility";

export async function routeDecisionInbox(
  context: TeamApiRequestContext,
  agents: Pick<TeamApiAgents, "pendingDecisions" | "listAgents">,
  workflows: Pick<TeamApiWorkflows, "approvalWaits" | "get"> | undefined,
  hiddenAgentIds: ReadonlySet<string>,
  serverId: string | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || url.pathname !== DECISION_INBOX_ROUTES.list) return "unmatched";
  if (!capabilities.has(DECISION_INBOX_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.decisionInboxUnsupported"));
  const input = listInput(await readJson(request));
  const agentIds = new Set(
    agents
      .listAgents()
      .map((agent) => agent.id)
      .filter(
        (agentId) =>
          !hiddenAgentIds.has(agentId) &&
          !isWorkflowBuilderAgentId(agentId) &&
          agentAccessRank(context.agentLevel(agentId)) >= agentAccessRank("chat"),
      ),
  );
  const answers = {
    owner: member.role === "owner",
    admin: canAdministerServer(member.role),
    localDesktop: false,
    browserSecrets: capabilities.has("browser-secret-handoff"),
  };
  const page = await runCauseEffect(
    readDecisionPage(
      [
        {
          kinds: ["question", "approval", "browser"],
          read: Effect.try(() => agents.pendingDecisions(agentIds, answers)),
        },
        {
          kinds: ["workflow"],
          read: Effect.tryPromise(() =>
            workflows && capabilities.has(WORKFLOWS_CAPABILITY)
              ? workflowDecisions(context, workflows, agents, hiddenAgentIds)
              : Promise.resolve([]),
          ),
        },
      ],
      { serverId: serverId ?? "", personId: member.id },
      input,
    ).pipe(Effect.mapError((cause) => ({ cause }))),
  ).catch((error: unknown) => {
    if (error instanceof ListCursorInvalid) throw new HttpError(400, sourceText("error.team.decisionCursorInvalid"));
    throw error;
  });
  return json(200, page);
}

function listInput(body: unknown): DecisionListInput {
  try {
    return parseDecisionListInput(body);
  } catch {
    throw new HttpError(400, sourceText("error.team.decisionListInvalid"));
  }
}

async function workflowDecisions(
  context: TeamApiRequestContext,
  workflows: Pick<TeamApiWorkflows, "approvalWaits" | "get">,
  agents: Pick<TeamApiAgents, "listAgents">,
  hiddenAgentIds: ReadonlySet<string>,
): Promise<WorkflowDecisionItem[]> {
  const { usableDetail, requireRunAgents } = workflowVisibility(context, workflows, agents, hiddenAgentIds);
  const titles = new Map<string, string | null>();
  const items: WorkflowDecisionItem[] = [];
  for (const wait of await runCauseEffect(workflows.approvalWaits())) {
    let title = titles.get(wait.workflowId);
    if (title === undefined) {
      title = await allowed(async () => (await usableDetail(wait.workflowId, "chat")).summary.title);
      titles.set(wait.workflowId, title);
    }
    if (title === null) continue;
    const mayDecide = await allowed(async () => {
      requireRunAgents(wait.agentIds, () => new HttpError(404, sourceText("error.workflow.stepMissing")));
      return true;
    });
    if (!mayDecide) continue;
    items.push({
      kind: "workflow",
      id: wait.stepId,
      workflowId: wait.workflowId,
      title: title.slice(0, DECISION_TITLE_LIMIT),
      runId: wait.runId,
      attempt: wait.attempt,
      requestedAt: wait.waitingSince,
    });
  }
  return items;
}

async function allowed<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof HttpError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  }
}
