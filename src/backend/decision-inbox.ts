import {
  DECISION_KINDS,
  DECISION_PAGE_DEFAULT,
  type DecisionItem,
  type DecisionKind,
  type DecisionListInput,
  type DecisionPage,
} from "@openbot/contracts/team-protocol/decision-inbox-v1";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect } from "effect";
import { type ListCursorInvalid, listPage, listScope, readListCursor } from "./list-page";

const logger = createOpenBotLogger("decision-inbox");

export interface DecisionSource {
  kinds: readonly DecisionKind[];
  read: Effect.Effect<readonly DecisionItem[], unknown>;
}

export interface DecisionReader {
  serverId: string;
  personId: string;
}

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

function oldestFirst(left: DecisionItem, right: DecisionItem): number {
  if (left.requestedAt !== right.requestedAt) {
    if (left.requestedAt === null) return 1;
    if (right.requestedAt === null) return -1;
    return compareText(left.requestedAt, right.requestedAt);
  }
  return compareText(left.kind, right.kind) || compareText(left.id, right.id);
}

export const readDecisionPage = Effect.fn("DecisionInbox.read")(function* (
  sources: readonly DecisionSource[],
  reader: DecisionReader,
  input: DecisionListInput,
): Effect.fn.Return<DecisionPage, ListCursorInvalid> {
  const scope = listScope([reader.serverId, reader.personId, input.kind ?? "all"]);
  const cursor = yield* readListCursor(input.cursor, scope);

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
  const page = listPage(items, {
    scope,
    state: String(complete),
    cursor,
    limit: input.limit ?? DECISION_PAGE_DEFAULT,
    key: (item) => `${item.kind}:${item.id}`,
  });
  return { counts, ...page, complete, observedAt: new Date().toISOString() };
});
