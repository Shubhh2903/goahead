import { isDynamicRecord } from "./runtime-values";

const SERVER_ID_LIMIT = 256;

export interface DecisionInboxTarget {
  serverId: string;
}

export function decisionInboxTarget(value: unknown): DecisionInboxTarget | null {
  if (!isDynamicRecord(value)) return null;
  const { serverId } = value;
  if (typeof serverId !== "string" || serverId.length === 0 || serverId.length > SERVER_ID_LIMIT) return null;
  return { serverId };
}
