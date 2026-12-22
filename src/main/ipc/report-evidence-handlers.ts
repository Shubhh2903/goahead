import {
  decodeReportEvidenceList,
  decodeReportEvidencePassage,
  parseListReportEvidenceInput,
  parseReadReportPassageInput,
  REPORT_EVIDENCE_CAPABILITY,
  REPORT_EVIDENCE_ROUTES,
} from "@openbot/contracts/team-protocol/report-evidence-v1";
import { Effect } from "effect";
import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { ReportEvidenceAccess } from "../../backend/report-evidence";
import type { RemoteServerManager } from "../remote-server-manager";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler } from "./scoped-handler";

const LOCAL_PERSON: ReportEvidenceAccess = { mayRead: () => true, mayChat: () => true };

export interface ReportEvidenceIpcDependencies {
  service: Pick<AgentService, "listReportEvidence" | "readReportPassage">;
  remoteServers: Pick<RemoteServerManager, "request" | "supportsCapability">;
}

export function reportEvidenceIpcHandlers({
  service,
  remoteServers,
}: ReportEvidenceIpcDependencies): Pick<IpcGroupHandlers, "reportEvidence"> {
  return {
    reportEvidence: {
      list: scopedHandler(parseListReportEvidenceInput, {
        local: (input) => Effect.runPromise(service.listReportEvidence(input, LOCAL_PERSON)),
        remote: async (input, serverId) => {
          if (!remoteServers.supportsCapability(serverId, REPORT_EVIDENCE_CAPABILITY)) return null;
          return runCauseEffect(
            remoteServers.request(serverId, REPORT_EVIDENCE_ROUTES.list, decodeReportEvidenceList, {
              method: "POST",
              body: { ...input },
            }),
          );
        },
      }),
      passage: scopedHandler(parseReadReportPassageInput, {
        local: (input) => Effect.runPromise(service.readReportPassage(input, LOCAL_PERSON)),
        remote: async (input, serverId) => {
          if (!remoteServers.supportsCapability(serverId, REPORT_EVIDENCE_CAPABILITY)) return null;
          return runCauseEffect(
            remoteServers.request(serverId, REPORT_EVIDENCE_ROUTES.passage, decodeReportEvidencePassage, {
              method: "POST",
              body: { ...input },
            }),
          );
        },
      }),
    },
  };
}
