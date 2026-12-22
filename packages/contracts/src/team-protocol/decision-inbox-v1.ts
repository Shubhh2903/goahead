import type { AgentEvent } from "../ipc-agent-events";
import { isBoolean, isDynamicRecord, isNumber, isString } from "../runtime-values";
import {
  type AdminDecoder,
  adminRoute,
  boolean,
  count,
  fields,
  identifier,
  list,
  nullable,
  type OptionalRouteCodec,
  oneOf,
  string,
  variant,
} from "./admin-wire";

export const DECISION_INBOX_CAPABILITY = "decision-inbox-v1";

export const DECISION_INBOX_ROUTES = {
  list: "/v1/decisions/list",
} as const;

export const DECISION_KINDS = ["question", "approval", "browser", "workflow"] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];
export type AttentionDecisionKind = Exclude<DecisionKind, "workflow">;

export const DECISION_CHANGE_EVENTS = [
  "prompt",
  "approval",
  "agent-input-resolved",
  "browser-takeover-requested",
  "browser-takeover-resolved",
  "workflows-changed",
  "agent-access-changed",
  "agents-changed",
] as const satisfies readonly AgentEvent["type"][];

export function mayChangeDecisions(event: { type: string }): boolean {
  return DECISION_CHANGE_EVENTS.some((type) => type === event.type);
}

export const DECISION_PAGE_DEFAULT = 25;
export const DECISION_PAGE_LIMIT = 50;
export const DECISION_TITLE_LIMIT = 200;
const CURSOR_LIMIT = 200;
const REQUEST_ID_LIMIT = 1_000;
const TIME_LIMIT = 64;

export interface AttentionDecisionItem {
  kind: AttentionDecisionKind;
  id: string;
  agentId: string;
  threadId: string;
  turnId: string;
  requestId: string | number;
  requestedAt: string | null;
}

export interface WorkflowDecisionItem {
  kind: "workflow";
  id: string;
  workflowId: string;
  title: string;
  runId: string | null;
  attempt: number;
  requestedAt: string | null;
}

export type DecisionItem = AttentionDecisionItem | WorkflowDecisionItem;

export interface DecisionListInput {
  kind?: DecisionKind;
  cursor?: string;
  limit?: number;
}

export interface DecisionPage {
  counts: Record<DecisionKind, number | null>;
  items: DecisionItem[];
  nextCursor: string | null;
  restarted: boolean;
  complete: boolean;
  observedAt: string;
}

export function isDecisionKind(value: unknown): value is DecisionKind {
  return isString(value) && DECISION_KINDS.some((kind) => kind === value);
}

const requestId: AdminDecoder = (value) => {
  if (isNumber(value) && Number.isFinite(value)) return value;
  if (isString(value) && value.length > 0 && value.length <= REQUEST_ID_LIMIT) return value;
  throw new Error("Invalid decision request ID.");
};

const pageLimit: AdminDecoder = (value) => {
  if (!isNumber(value) || !Number.isSafeInteger(value) || value < 1 || value > DECISION_PAGE_LIMIT)
    throw new Error("Invalid decision page limit.");
  return value;
};

const attention = (kind: AttentionDecisionKind) =>
  fields({
    kind: oneOf(kind),
    id: identifier,
    agentId: identifier,
    threadId: identifier,
    turnId: identifier,
    requestId,
    requestedAt: nullable(string(TIME_LIMIT)),
  });

const item = variant({
  question: attention("question"),
  approval: attention("approval"),
  browser: attention("browser"),
  workflow: fields({
    kind: oneOf("workflow"),
    id: identifier,
    workflowId: identifier,
    title: string(DECISION_TITLE_LIMIT),
    runId: nullable(identifier),
    attempt: count,
    requestedAt: nullable(string(TIME_LIMIT)),
  }),
});

const input = fields({}, { kind: oneOf(...DECISION_KINDS), cursor: string(CURSOR_LIMIT), limit: pageLimit });

const page = fields({
  counts: fields({
    question: nullable(count),
    approval: nullable(count),
    browser: nullable(count),
    workflow: nullable(count),
  }),
  items: list(item, DECISION_PAGE_LIMIT),
  nextCursor: nullable(string(CURSOR_LIMIT)),
  restarted: boolean,
  complete: boolean,
  observedAt: string(TIME_LIMIT),
});

export const DECISION_INBOX_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [DECISION_INBOX_ROUTES.list, adminRoute(input, page)],
]);

export function parseDecisionListInput(value: unknown): DecisionListInput {
  input(value);
  if (!isDynamicRecord(value)) throw new Error("Invalid decision list request.");
  return {
    ...(isDecisionKind(value.kind) ? { kind: value.kind } : {}),
    ...(isString(value.cursor) ? { cursor: value.cursor } : {}),
    ...(isNumber(value.limit) ? { limit: value.limit } : {}),
  };
}

function isDecisionPage(value: unknown): value is DecisionPage {
  page(value);
  return isDynamicRecord(value) && isBoolean(value.complete);
}

export function decodeDecisionPage(value: unknown): DecisionPage {
  if (!isDecisionPage(value)) throw new Error("Invalid decision page.");
  return value;
}

export function decodeOptionalDecisionPage(value: unknown): DecisionPage | null {
  return value === null ? null : decodeDecisionPage(value);
}
