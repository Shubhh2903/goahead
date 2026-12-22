import type { FilePreview } from "@openbot/contracts/ipc";
import type {
  ReportEvidenceCalls,
  ReportEvidenceSubject,
} from "@openbot/ui/features/conversation/report-evidence-review";
import { noteAgentRequest } from "../../agent-requests";

export function desktopReportEvidenceCalls(serverId: string): ReportEvidenceCalls {
  const { agent, reportEvidence } = window.openbot;
  return {
    list: (attachmentId) => reportEvidence.list({ attachmentId }, serverId),
    passage: (attachmentId, claimId) => reportEvidence.passage({ attachmentId, claimId }, serverId),
    sendCorrection: async ({ agentId, taskId, text, clientMessageId }) => {
      noteAgentRequest(serverId, agentId);
      await agent.sendMessage({ agentId, ...(taskId === null ? {} : { taskId }), text, clientMessageId }, serverId);
    },
    onAccessChanged: (listener) =>
      agent.onScopedEvent((scoped) => {
        if (scoped.serverId === serverId && scoped.event.type === "agent-access-changed") listener();
      }),
  };
}

export function evidenceSubject(
  file: { id: string; name: string } | null | undefined,
  preview: Pick<FilePreview, "previewKind"> | null | undefined,
): ReportEvidenceSubject | null {
  return file && preview?.previewKind === "markdown" ? { id: file.id, name: file.name } : null;
}
