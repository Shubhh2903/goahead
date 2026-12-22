import { createHash } from "node:crypto";
import {
  DECISION_KINDS,
  DECISION_PAGE_DEFAULT,
  type DecisionItem,
  type DecisionKind,
  type DecisionListInput,
  type DecisionPage,
} from "@openbot/contracts/team-protocol/decision-inbox-v1";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Schema } from "effect";

const logger = createOpenBotLogger("decision-inbox");

export class DecisionCursorInvalid extends Schema.TaggedError<DecisionCursorInvalid>()("DecisionCursorInvalid", {}) {}

export interface DecisionSource {
  kinds: readonly DecisionKind[];
  read: Effect.Effect<readonly DecisionItem[], unknown>;
}

export interface DecisionReader {
  serverId: string;
  personId: string;
}

const digest = (parts: readonly string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 32);

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

function oldestFirst(left: DecisionItem, right: DecisionItem): number {
  if (left.requestedAt !== right.requestedAt) {
    if (left.requestedAt === null) return 1;
    if (right.requestedAt === null) return -1;
    return compareText(left.requestedAt, right.requestedAt);
  }
  return compareText(left.kind, right.kind) || compareText(left.id, right.id);
}

function cursorOffset(cursor: string, scope: string): { generation: string; offset: number } | null {
  const [cursorScope, generation, offset, ...rest] = cursor.split(".");
  if (cursorScope !== scope || !generation || !offset || rest.length > 0 || !/^\d{1,9}$/u.test(offset)) return null;
  return { generation, offset: Number(offset) };
}

export const readDecisionPage = Effect.fn("DecisionInbox.read")(function* (
  sources: readonly DecisionSource[],
  reader: DecisionReader,
  input: DecisionListInput,
): Effect.fn.Return<DecisionPage, DecisionCursorInvalid> {
  const scope = digest([reader.serverId, reader.personId, input.kind ?? "all"]);
  const cursor = input.cursor === undefined ? null : cursorOffset(input.cursor, scope);
  if (input.cursor !== undefined && cursor === null) return yield* new DecisionCursorInvalid();

  const counts: DecisionPage["counts"] = { question: 0, approval: 0, browser: 0, workflow: 0 };
  const found: DecisionItem[] = [];
  let complete = true;
  for (const source of sources) {
    const items = yield* source.read.pipe(
      Effect.catchCause(() =>
        Effect.sync(() => {
          logger.warn("A decision source did not answer.", { kinds: source.kinds.join(",") });
          return null;
        }),
      ),
    );
    if (items === null) {
      complete = false;
      for (const kind of source.kinds) counts[kind] = null;
      continue;
    }
    found.push(...items);
  }
  for (const kind of DECISION_KINDS)
    if (counts[kind] !== null) counts[kind] = found.filter((item) => item.kind === kind).length;

  const items = found.filter((item) => input.kind === undefined || item.kind === input.kind).sort(oldestFirst);
  const generation = digest([String(complete), ...items.map((item) => `${item.kind}:${item.id}`)]);
  const restarted = cursor !== null && cursor.generation !== generation;
  const start = cursor === null || restarted ? 0 : cursor.offset;
  const end = start + (input.limit ?? DECISION_PAGE_DEFAULT);
  return {
    counts,
    items: items.slice(start, end),
    nextCursor: end < items.length ? `${scope}.${generation}.${end}` : null,
    restarted,
    complete,
    observedAt: new Date().toISOString(),
  };
});
