import type { ServerSummary } from "@openbot/contracts/ipc";
import { DECISION_INBOX_CAPABILITY } from "@openbot/contracts/team-protocol/decision-inbox-v1";
import { MISSION_CONTROL_CAPABILITY } from "@openbot/contracts/team-protocol/mission-control-v1";
import { serverSupportsCapability } from "../servers/server-capabilities";

export function serverHasMissionControl(server: ServerSummary | undefined): boolean {
  return (
    serverSupportsCapability(server, DECISION_INBOX_CAPABILITY) &&
    serverSupportsCapability(server, MISSION_CONTROL_CAPABILITY)
  );
}
