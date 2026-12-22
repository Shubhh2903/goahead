import { DECISION_KINDS, type DecisionKind } from "@openbot/contracts/team-protocol/decision-inbox-v1";
import type { AppTextKey } from "@openbot/i18n";
import type { AgentProfile } from "@openbot/ui/data";

export type DecisionsPhase = "loading" | "ready" | "offline" | "unsupported" | "failed";
export type DecisionFilter = DecisionKind | "all";
export type DecisionCounts = Record<DecisionKind, number | null>;

export interface DecisionRowView {
  key: string;
  kind: DecisionKind;
  name: string;
  agent?: AgentProfile | undefined;
  place: string;
  requestedAt: string | null;
}

export interface DecisionTotal {
  count: number;
  exact: boolean;
}

export interface DecisionListPlace {
  key: string;
  index: number;
  scroll: number;
}

export const NO_DECISIONS: DecisionTotal = { count: 0, exact: false };

export const DECISION_KIND_LABELS = {
  question: "decisions.kind.question",
  approval: "decisions.kind.approval",
  browser: "decisions.kind.browser",
  workflow: "decisions.kind.workflow",
} as const satisfies Record<DecisionKind, AppTextKey>;

export const DECISION_FILTER_LABELS = {
  all: "decisions.filter.all",
  question: "decisions.filter.question",
  approval: "decisions.filter.approval",
  browser: "decisions.filter.browser",
  workflow: "decisions.filter.workflow",
} as const satisfies Record<DecisionFilter, AppTextKey>;

export const DECISION_FILTERS: readonly DecisionFilter[] = ["all", ...DECISION_KINDS];

export function isDecisionFilter(value: string): value is DecisionFilter {
  return DECISION_FILTERS.some((filter) => filter === value);
}

export function decisionTotal(counts: DecisionCounts | null): DecisionTotal {
  if (!counts) return NO_DECISIONS;
  const known = DECISION_KINDS.map((kind) => counts[kind]);
  return {
    count: known.reduce<number>((sum, count) => sum + (count ?? 0), 0),
    exact: known.every((count) => count !== null),
  };
}

export function filterCount(counts: DecisionCounts | null, filter: DecisionFilter): number | null {
  if (!counts) return null;
  if (filter !== "all") return counts[filter];
  const total = decisionTotal(counts);
  return total.exact ? total.count : null;
}
