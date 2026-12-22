import { agentAccessRank } from "@openbot/contracts/ipc";
import {
  parseListReportEvidenceInput,
  parseReadReportPassageInput,
  REPORT_EVIDENCE_CAPABILITY,
  REPORT_EVIDENCE_ROUTES,
} from "@openbot/contracts/team-protocol/report-evidence-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import type { ReportEvidenceAccess } from "../../backend/report-evidence";
import type { TeamApiAgents } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson } from "./request-helpers";

export async function routeReportEvidence(
  context: TeamApiRequestContext,
  agents: Pick<TeamApiAgents, "listReportEvidence" | "readReportPassage">,
  hiddenAgentIds: ReadonlySet<string>,
): Promise<RouteOutcome> {
  const { method, url, capabilities, request, json } = context;
  if (method !== "POST" || !Object.values(REPORT_EVIDENCE_ROUTES).some((path) => path === url.pathname))
    return "unmatched";
  if (!capabilities.has(REPORT_EVIDENCE_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.reportEvidenceUnsupported"));
  const allows = (agentId: string, level: "view" | "chat") =>
    !hiddenAgentIds.has(agentId) && agentAccessRank(context.agentLevel(agentId)) >= agentAccessRank(level);
  const access: ReportEvidenceAccess = {
    mayRead: (agentId) => allows(agentId, "view"),
    mayChat: (agentId) => allows(agentId, "chat"),
  };
  const body = await readJson(request);
  if (url.pathname === REPORT_EVIDENCE_ROUTES.list)
    return json(
      200,
      await Effect.runPromise(agents.listReportEvidence(decoded(parseListReportEvidenceInput, body), access)),
    );
  return json(
    200,
    await Effect.runPromise(agents.readReportPassage(decoded(parseReadReportPassageInput, body), access)),
  );
}

function decoded<Input>(parse: (body: unknown) => Input, body: unknown): Input {
  try {
    return parse(body);
  } catch {
    throw new HttpError(400, sourceText("error.team.reportEvidenceInvalid"));
  }
}
