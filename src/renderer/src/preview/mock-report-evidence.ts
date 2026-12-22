import type { AttachmentSummary } from "@openbot/contracts/ipc";
import type {
  ReadReportPassageInput,
  ReportEvidenceList,
  ReportEvidencePassage,
} from "@openbot/contracts/team-protocol/report-evidence-v1";

export const STORY_EVIDENCE_REPORT: AttachmentSummary = {
  id: "report-weekly-summary",
  name: "weekly-report.md",
  size: 642,
  kind: "file",
  mimeType: "text/markdown",
  previewKind: "text",
  previewUrl: null,
};

export const STORY_EVIDENCE_REPORT_TEXT = `# Weekly report

18 of 24 projects met the deadline.

The support queue has 42 open requests.

Two customers asked for a later start date.

Most teams expect a quieter week.
`;

const source = { name: "weekly-summary.csv", firstLine: 12, lastLine: 13 };

const CLAIMS: readonly { id: string; text: string; passage: ReportEvidencePassage }[] = [
  {
    id: "claim-deadline",
    text: "18 of 24 projects met the deadline.",
    passage: { kind: "passage-found", source, excerpt: "2026-12-14,met,18\n2026-12-14,total,24" },
  },
  {
    id: "claim-queue",
    text: "The support queue has 42 open requests.",
    passage: {
      kind: "source-changed",
      source: { name: "support-queue.txt", firstLine: 3, lastLine: 3 },
      excerpt: null,
    },
  },
  {
    id: "claim-customers",
    text: "Two customers asked for a later start date.",
    passage: { kind: "unavailable" },
  },
  { id: "claim-forecast", text: "Most teams expect a quieter week.", passage: { kind: "unverified" } },
];

export function mockReportEvidenceList(attachmentId: string, agentId: string): ReportEvidenceList {
  if (attachmentId !== STORY_EVIDENCE_REPORT.id) return { claims: [], origin: null };
  return {
    claims: CLAIMS.map(({ id, text, passage }) => ({ id, text, hasSource: passage.kind !== "unverified" })),
    origin: { agentId, taskId: null, messageId: "message-weekly-report", acceptsMessages: true },
  };
}

export function mockReportPassage({ attachmentId, claimId }: ReadReportPassageInput): ReportEvidencePassage {
  const claim =
    attachmentId === STORY_EVIDENCE_REPORT.id ? CLAIMS.find((candidate) => candidate.id === claimId) : undefined;
  return claim?.passage ?? { kind: "unavailable" };
}
