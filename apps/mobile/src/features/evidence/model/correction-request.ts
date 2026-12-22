import type {
  ReportEvidenceList,
  ReportEvidenceOrigin,
  ReportEvidencePassage,
} from "@openbot/contracts/team-protocol/report-evidence-v1";
import * as Crypto from "expo-crypto";
import { PASSAGE_STATE } from "@/features/evidence/model/passage-text";
import type { MobileWorkspaceContextValue } from "@/features/workspace/model/workspace-types";
import type { MobileText } from "@/shared/lib/text";

type CorrectionTarget = Pick<ReportEvidenceOrigin, "agentId" | "taskId">;

export interface CorrectionRequest {
  target: CorrectionTarget;
  text: string;
}

export function correctionTarget(
  evidence: ReportEvidenceList | undefined,
  workspace: Pick<MobileWorkspaceContextValue, "canRetryMessage" | "canUseTasks">,
  serverId: string,
): CorrectionTarget | null {
  const origin = evidence?.origin;
  if (!origin?.acceptsMessages) return null;
  const { agentId, taskId } = origin;
  const sends = taskId === null ? workspace.canRetryMessage(serverId) : workspace.canUseTasks(serverId);
  return sends ? { agentId, taskId } : null;
}

export function correctionDraft(
  report: string,
  claim: string,
  state: ReportEvidencePassage["kind"],
  { t }: MobileText,
): string {
  return t("mobile.chat.evidence.draft", { report, claim, state: t(PASSAGE_STATE[state]) });
}

export function createCorrectionSender(
  serverId: string,
  { agentId, taskId }: CorrectionTarget,
  { sendMessage, sendAgentTaskMessage }: Pick<MobileWorkspaceContextValue, "sendMessage" | "sendAgentTaskMessage">,
): (text: string) => Promise<void> {
  let attempt: { text: string; clientMessageId: string } | null = null;
  return async (text) => {
    if (attempt?.text !== text) attempt = { text, clientMessageId: Crypto.randomUUID() };
    const { clientMessageId } = attempt;
    if (taskId === null) await sendMessage(agentId, text, [], null, serverId, clientMessageId);
    else await sendAgentTaskMessage({ agentId, taskId, text, clientMessageId }, serverId);
  };
}
