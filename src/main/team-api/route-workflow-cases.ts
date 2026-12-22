import type {
  WorkflowCaseEvaluation,
  WorkflowCaseList,
  WorkflowCaseRemoveResult,
  WorkflowCaseSaveResult,
} from "@openbot/contracts/ipc";
import {
  WORKFLOW_REGRESSION_CASES_CAPABILITY,
  WORKFLOW_REGRESSION_CASES_ROUTES,
} from "@openbot/contracts/team-protocol/workflow-regression-cases-v1";
import { WORKFLOWS_CAPABILITY } from "@openbot/contracts/team-protocol/workflows-v1";
import { sourceText } from "@openbot/i18n/source";
import {
  parseEvaluateWorkflowCases,
  parseRemoveWorkflowCase,
  parseSaveWorkflowCase,
  parseWorkflowId,
} from "../ipc/workflow-inputs";
import type { TeamApiAgents, TeamApiWorkflows } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin, WEBRTC_FRAME_BODY_BUDGET } from "./request-helpers";
import { runWorkflowEffect as run, workflowVisibility } from "./workflow-visibility";

const PATHS: ReadonlySet<string> = new Set(Object.values(WORKFLOW_REGRESSION_CASES_ROUTES));

function parse<A>(decode: (value: unknown) => A, value: unknown): A {
  try {
    return decode(value);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "Invalid workflow case request.");
  }
}

export async function routeWorkflowCases(
  context: TeamApiRequestContext,
  workflows: TeamApiWorkflows | undefined,
  agents: Pick<TeamApiAgents, "listAgents">,
  hiddenAgentIds: ReadonlySet<string>,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || !PATHS.has(url.pathname)) return "unmatched";
  if (!workflows || !capabilities.has(WORKFLOWS_CAPABILITY) || !capabilities.has(WORKFLOW_REGRESSION_CASES_CAPABILITY))
    throw new HttpError(400, sourceText("error.workflow.serverTooOld"));
  requireAdmin(member);
  const body = await readJson(request);
  const { visibleDetail } = workflowVisibility(context, workflows, agents, hiddenAgentIds);
  const answer = (
    value: WorkflowCaseList | WorkflowCaseSaveResult | WorkflowCaseRemoveResult | WorkflowCaseEvaluation,
  ) => {
    if (Buffer.byteLength(JSON.stringify(value)) > WEBRTC_FRAME_BODY_BUDGET)
      throw new HttpError(413, sourceText("error.workflow.casesTooLargeToSend"));
    return json(200, value);
  };

  switch (url.pathname) {
    case WORKFLOW_REGRESSION_CASES_ROUTES.save: {
      const input = parse(parseSaveWorkflowCase, body);
      await visibleDetail(input.workflowId);
      return answer(await run(workflows.saveCase(input)));
    }
    case WORKFLOW_REGRESSION_CASES_ROUTES.remove: {
      const input = parse(parseRemoveWorkflowCase, body);
      await visibleDetail(input.workflowId);
      return answer(await run(workflows.removeCase(input)));
    }
    case WORKFLOW_REGRESSION_CASES_ROUTES.evaluate: {
      const input = parse(parseEvaluateWorkflowCases, body);
      await visibleDetail(input.workflowId);
      return answer(await run(workflows.evaluateCases(input)));
    }
    default: {
      const workflowId = parse(parseWorkflowId, body.workflowId);
      await visibleDetail(workflowId);
      return answer(await run(workflows.cases(workflowId)));
    }
  }
}
