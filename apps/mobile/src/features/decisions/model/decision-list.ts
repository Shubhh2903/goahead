import {
  DECISION_PAGE_LIMIT,
  type DecisionItem,
  type DecisionListInput,
  type DecisionPage,
} from "@openbot/contracts/team-protocol/decision-inbox-v1";

const MAX_PAGE_READS = 10;

export interface DecisionList extends Pick<DecisionPage, "counts" | "items" | "complete" | "observedAt"> {
  truncated: boolean;
}

export async function readDecisionList(
  readPage: (input: DecisionListInput) => Promise<DecisionPage>,
): Promise<DecisionList> {
  let page = await readPage({ limit: DECISION_PAGE_LIMIT });
  let items = page.items;
  for (let reads = 1; page.nextCursor !== null && reads < MAX_PAGE_READS; reads += 1) {
    page = await readPage({ limit: DECISION_PAGE_LIMIT, cursor: page.nextCursor });
    items = page.restarted ? page.items : [...items, ...page.items];
  }
  const { counts, complete, observedAt, nextCursor } = page;
  return { counts, items, complete, observedAt, truncated: nextCursor !== null };
}

export function decisionKey(item: DecisionItem): string {
  return `${item.kind}:${item.id}`;
}

export function decisionTotal({ counts }: Pick<DecisionList, "counts">): { count: number; exact: boolean } {
  const known = Object.values(counts).filter((count) => count !== null);
  return {
    count: known.reduce((sum, count) => sum + count, 0),
    exact: known.length === Object.keys(counts).length,
  };
}
