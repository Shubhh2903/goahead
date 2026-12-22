import {
  WORKFLOW_CASE_LIMITS,
  WORKFLOW_CASE_OUTCOMES,
  WORKFLOW_CASE_PROBLEMS,
  WORKFLOW_CASE_TEXT_FIELDS,
} from "../ipc-workflow-cases";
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
import type { TeamProtocolV2Json } from "./webrtc-framing";

export const WORKFLOW_REGRESSION_CASES_CAPABILITY = "workflow-regression-cases-v1";

export const WORKFLOW_REGRESSION_CASES_ROUTES = {
  list: "/v1/workflows/cases/list",
  save: "/v1/workflows/cases/save",
  remove: "/v1/workflows/cases/remove",
  evaluate: "/v1/workflows/cases/evaluate",
} as const;

const sample = string(WORKFLOW_CASE_LIMITS.sampleBytes);
const branch = oneOf("yes", "no");

const triggerValue: AdminDecoder = (value) => {
  if (isBoolean(value)) return value;
  if (isNumber(value) && Number.isFinite(value)) return value;
  if (isString(value)) return sample(value);
  return list(sample, WORKFLOW_CASE_LIMITS.sampleBytes)(value);
};

const triggerFields: AdminDecoder = (value) => {
  if (!isDynamicRecord(value)) throw new Error("Invalid workflow case fields.");
  const entries = Object.entries(value);
  if (
    entries.length > WORKFLOW_CASE_LIMITS.triggerFields ||
    entries.some(
      ([name]) => !name.length || name === "__proto__" || name.length > WORKFLOW_CASE_LIMITS.triggerFieldName,
    )
  )
    throw new Error("Invalid workflow case fields.");
  const decoded: Record<string, TeamProtocolV2Json> = {};
  for (const [name, field] of entries) decoded[name] = triggerValue(field);
  return decoded;
};

const answerFixture = (kind: "agent" | "llm") => fields({ kind: oneOf(kind), nodeId: identifier, answer: sample });
const stateAssertion = (kind: "reached" | "skipped") => fields({ kind: oneOf(kind), nodeId: identifier });

const draftFields = {
  name: string(WORKFLOW_CASE_LIMITS.name),
  triggerNodeId: identifier,
  triggerFields,
  fixtures: list(
    variant({
      agent: answerFixture("agent"),
      llm: answerFixture("llm"),
      condition: fields({ kind: oneOf("condition"), nodeId: identifier, branch }),
    }),
    WORKFLOW_CASE_LIMITS.fixtures,
  ),
  assertions: list(
    variant({
      reached: stateAssertion("reached"),
      skipped: stateAssertion("skipped"),
      text: fields({
        kind: oneOf("text"),
        nodeId: identifier,
        field: oneOf(...WORKFLOW_CASE_TEXT_FIELDS),
        expected: sample,
      }),
    }),
    WORKFLOW_CASE_LIMITS.assertions,
  ),
};

const workflowCase = fields({
  workflowId: identifier,
  id: identifier,
  revision: count,
  updatedAt: string(64),
  ...draftFields,
});

const conflict = fields({ kind: oneOf("conflict"), current: nullable(workflowCase) });

const result = fields({
  caseId: identifier,
  caseRevision: count,
  outcome: oneOf(...WORKFLOW_CASE_OUTCOMES),
  problem: nullable(
    fields({
      reason: oneOf(...WORKFLOW_CASE_PROBLEMS),
      nodeId: nullable(identifier),
      names: string(WORKFLOW_CASE_LIMITS.names),
    }),
  ),
  path: list(
    fields({ nodeId: identifier, state: oneOf("done", "skipped"), branch: nullable(branch), supplied: boolean }),
    WORKFLOW_CASE_LIMITS.path,
  ),
  assertions: list(
    fields({ passed: boolean, reached: boolean, actual: nullable(sample), truncated: boolean }),
    WORKFLOW_CASE_LIMITS.assertions,
  ),
});

export const WORKFLOW_REGRESSION_CASES_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [
    WORKFLOW_REGRESSION_CASES_ROUTES.list,
    adminRoute(fields({ workflowId: identifier }), fields({ cases: list(workflowCase, WORKFLOW_CASE_LIMITS.cases) })),
  ],
  [
    WORKFLOW_REGRESSION_CASES_ROUTES.save,
    adminRoute(
      fields({
        workflowId: identifier,
        caseId: identifier,
        baseRevision: nullable(count),
        draft: fields(draftFields),
      }),
      variant({ saved: fields({ kind: oneOf("saved"), case: workflowCase }), conflict }),
    ),
  ],
  [
    WORKFLOW_REGRESSION_CASES_ROUTES.remove,
    adminRoute(
      fields({ workflowId: identifier, caseId: identifier, baseRevision: count }),
      variant({ removed: fields({ kind: oneOf("removed") }), conflict }),
    ),
  ],
  [
    WORKFLOW_REGRESSION_CASES_ROUTES.evaluate,
    adminRoute(
      fields({
        workflowId: identifier,
        revision: count,
        cases: list(fields({ caseId: identifier, revision: count }), WORKFLOW_CASE_LIMITS.cases),
      }),
      variant({
        evaluated: fields({
          kind: oneOf("evaluated"),
          revision: count,
          results: list(result, WORKFLOW_CASE_LIMITS.cases),
        }),
        stale: fields({ kind: oneOf("stale"), reason: oneOf("graph", "case"), revision: count }),
      }),
    ),
  ],
]);
