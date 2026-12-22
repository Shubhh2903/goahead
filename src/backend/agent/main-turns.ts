import type { AgentSummary } from "@openbot/contracts/ipc";
import type { MissionTurnRow } from "@openbot/contracts/team-protocol/mission-control-v1";
import { databaseRows, optionalStringColumn, requiredStringColumn } from "../database/database-rows";
import { cachedStatement } from "../database/statement-cache";
import type { OpenBotDatabase } from "../openbot-database";
import type { ConversationRuntime } from "./conversation-runtime";

export const ACTIVE_TURNS_OF_THREADS = `
  SELECT thread.thread_id, thread.agent_id, thread.active_turn_id FROM json_each(?) AS wanted
  CROSS JOIN projection_threads AS thread ON thread.thread_id = wanted.value
  WHERE thread.active_turn_id IS NOT NULL`;

export const STARTS_OF_TURNS = `
  SELECT turn.turn_id, turn.started_at FROM json_each(?) AS wanted
  CROSS JOIN projection_turns AS turn ON turn.turn_id = wanted.value`;

export function readMainTurns(
  agents: readonly Pick<AgentSummary, "id" | "threadId">[],
  conversation: Pick<ConversationRuntime, "loadedSnapshot">,
  database: Pick<OpenBotDatabase, "connection">,
): MissionTurnRow[] {
  const stored = new Map(
    databaseRows(
      cachedStatement(database.connection, ACTIVE_TURNS_OF_THREADS).all(
        JSON.stringify(agents.flatMap((agent) => agent.threadId ?? [])),
      ),
    ).map((row) => [
      `${requiredStringColumn(row, "agent_id")}:${requiredStringColumn(row, "thread_id")}`,
      optionalStringColumn(row, "active_turn_id"),
    ]),
  );
  const active = agents.flatMap(({ id: agentId, threadId }) => {
    if (!threadId) return [];
    const live = conversation.loadedSnapshot(agentId);
    const turnId = live ? live.activeTurnId : stored.get(`${agentId}:${threadId}`);
    return turnId ? [{ agentId, threadId, turnId }] : [];
  });
  const starts = new Map(
    databaseRows(
      cachedStatement(database.connection, STARTS_OF_TURNS).all(JSON.stringify(active.map((turn) => turn.turnId))),
    ).map((row) => [requiredStringColumn(row, "turn_id"), requiredStringColumn(row, "started_at")]),
  );
  return active.map(({ agentId, threadId, turnId }) => ({
    kind: "turn",
    id: turnId,
    agentId,
    threadId,
    startedAt: starts.get(turnId) ?? null,
  }));
}
