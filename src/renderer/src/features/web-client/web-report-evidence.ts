import type { AgentEvent, TeamRealtimeEvent } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { runTeamEffect } from "@openbot/team-client";
import { sendAgentTaskMessage, type TeamApiRequest } from "@openbot/team-client/team-api-requests";
import type { ReportEvidenceCalls } from "@openbot/ui/features/conversation/report-evidence-review";
import { Effect } from "effect";
import type { WebWorkspaceRuntime } from "./web-runtime";

export function webReportEvidenceCalls(
  remote: Pick<WebWorkspaceRuntime, "listReportEvidence" | "readReportPassage" | "send">,
  request: (() => TeamApiRequest) | undefined,
  onHostEvent: ((listener: (event: AgentEvent | TeamRealtimeEvent) => void) => () => void) | undefined,
): ReportEvidenceCalls | undefined {
  const { listReportEvidence, readReportPassage } = remote;
  if (!listReportEvidence || !readReportPassage) return undefined;
  return {
    list: (attachmentId) => listReportEvidence(attachmentId),
    passage: (attachmentId, claimId) => readReportPassage(attachmentId, claimId),
    sendCorrection: async ({ agentId, taskId, text, clientMessageId }) => {
      if (taskId === null) {
        await remote.send(agentId, text, [], null, clientMessageId);
        return;
      }
      if (!request) throw new Error(sourceText("error.backend.threadRemoteUnsupported"));
      await runTeamEffect(
        sendAgentTaskMessage(request(), { agentId, taskId, text, clientMessageId }).pipe(
          Effect.mapError((error) => error.cause),
        ),
      );
    },
    onAccessChanged: (listener) =>
      onHostEvent?.((event) => {
        if (event.type === "agent-access-changed") listener();
      }) ?? (() => undefined),
  };
}
