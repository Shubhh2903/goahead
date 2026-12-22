import { isBoundedString, isIdentifier } from "./ipc-bounded-values";
import type { WorkflowAnswerValue } from "./ipc-workflow-answers";
import { WORKFLOW_BRANCHES, type WorkflowBranch } from "./ipc-workflows";
import { type DynamicRecord, isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

export const WORKFLOW_CASE_LIMITS = {
  cases: 20,
  fixtures: 32,
  assertions: 32,
  triggerFields: 32,
  triggerFieldName: 64,
  name: 120,
  sampleBytes: 2_048,
  caseBytes: 32_768,
  path: 200,
  names: 1_000,
} as const;

export const WORKFLOW_CASE_FIXTURE_KINDS = ["agent", "llm", "condition"] as const;
export type WorkflowCaseFixtureKind = (typeof WORKFLOW_CASE_FIXTURE_KINDS)[number];

export type WorkflowCaseFixture =
  | { kind: "agent" | "llm"; nodeId: string; answer: string }
  | { kind: "condition"; nodeId: string; branch: WorkflowBranch };

export const WORKFLOW_CASE_TEXT_FIELDS = ["title", "body"] as const;
export type WorkflowCaseTextField = (typeof WORKFLOW_CASE_TEXT_FIELDS)[number];

export type WorkflowCaseAssertion =
  | { kind: "reached" | "skipped"; nodeId: string }
  | { kind: "text"; nodeId: string; field: WorkflowCaseTextField; expected: string };

export interface WorkflowCaseDraft {
  name: string;
  triggerNodeId: string;
  triggerFields: Record<string, WorkflowAnswerValue>;
  fixtures: WorkflowCaseFixture[];
  assertions: WorkflowCaseAssertion[];
}

export interface WorkflowCase extends WorkflowCaseDraft {
  workflowId: string;
  id: string;
  revision: number;
  updatedAt: string;
}

export interface SaveWorkflowCaseInput {
  workflowId: string;
  caseId: string;
  baseRevision: number | null;
  draft: WorkflowCaseDraft;
}

export interface RemoveWorkflowCaseInput {
  workflowId: string;
  caseId: string;
  baseRevision: number;
}

export interface WorkflowCaseRef {
  caseId: string;
  revision: number;
}

export interface EvaluateWorkflowCasesInput {
  workflowId: string;
  revision: number;
  cases: WorkflowCaseRef[];
}

export interface WorkflowCaseList {
  cases: WorkflowCase[];
}

export type WorkflowCaseSaveResult =
  | { kind: "saved"; case: WorkflowCase }
  | { kind: "conflict"; current: WorkflowCase | null };

export type WorkflowCaseRemoveResult = { kind: "removed" } | { kind: "conflict"; current: WorkflowCase | null };

export const WORKFLOW_CASE_OUTCOMES = ["passed", "failed", "incomplete"] as const;
export type WorkflowCaseOutcome = (typeof WORKFLOW_CASE_OUTCOMES)[number];

export const WORKFLOW_CASE_PROBLEMS = [
  "newer-format",
  "trigger-missing",
  "trigger-unsupported",
  "trigger-unconnected",
  "trigger-fields",
  "step-missing",
  "step-changed",
  "step-unsupported",
  "step-setup",
  "loop",
  "answer-missing",
  "answer-invalid",
] as const;
export type WorkflowCaseProblemReason = (typeof WORKFLOW_CASE_PROBLEMS)[number];

export interface WorkflowCaseProblem {
  reason: WorkflowCaseProblemReason;
  nodeId: string | null;
  names: string;
}

export interface WorkflowCasePathStep {
  nodeId: string;
  state: "done" | "skipped";
  branch: WorkflowBranch | null;
  supplied: boolean;
}

export interface WorkflowCaseAssertionResult {
  passed: boolean;
  reached: boolean;
  actual: string | null;
  truncated: boolean;
}

export interface WorkflowCaseResult {
  caseId: string;
  caseRevision: number;
  outcome: WorkflowCaseOutcome;
  problem: WorkflowCaseProblem | null;
  path: WorkflowCasePathStep[];
  assertions: WorkflowCaseAssertionResult[];
}

export type WorkflowCaseEvaluation =
  | { kind: "evaluated"; revision: number; results: WorkflowCaseResult[] }
  | { kind: "stale"; reason: "graph" | "case"; revision: number };

function isRevision(value: unknown): value is number {
  return isNumber(value) && Number.isSafeInteger(value) && value >= 0;
}

function isCaseRevision(value: unknown): value is number {
  return isRevision(value) && value > 0;
}

export function workflowCaseTextBytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function isSample(value: unknown): value is string {
  return (
    isBoundedString(value, WORKFLOW_CASE_LIMITS.sampleBytes) &&
    workflowCaseTextBytes(value) <= WORKFLOW_CASE_LIMITS.sampleBytes
  );
}

function isTriggerValue(value: unknown): value is WorkflowAnswerValue {
  if (isString(value)) return isSample(value);
  if (isNumber(value)) return Number.isFinite(value);
  if (isBoolean(value)) return true;
  return Array.isArray(value) && value.every(isString) && isSample(JSON.stringify(value));
}

function isTriggerFields(value: unknown): value is Record<string, WorkflowAnswerValue> {
  if (!isDynamicRecord(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= WORKFLOW_CASE_LIMITS.triggerFields &&
    entries.every(
      ([name, field]) =>
        name.length > 0 &&
        name !== "__proto__" &&
        name.length <= WORKFLOW_CASE_LIMITS.triggerFieldName &&
        isTriggerValue(field),
    )
  );
}

function isFixture(value: unknown): value is WorkflowCaseFixture {
  if (!isDynamicRecord(value) || !isIdentifier(value.nodeId)) return false;
  if (value.kind === "condition") return isOneOf(WORKFLOW_BRANCHES, value.branch);
  return (value.kind === "agent" || value.kind === "llm") && isSample(value.answer);
}

function isAssertion(value: unknown): value is WorkflowCaseAssertion {
  if (!isDynamicRecord(value) || !isIdentifier(value.nodeId)) return false;
  if (value.kind === "reached" || value.kind === "skipped") return true;
  return value.kind === "text" && isOneOf(WORKFLOW_CASE_TEXT_FIELDS, value.field) && isSample(value.expected);
}

function assertionKey(assertion: WorkflowCaseAssertion): string {
  return `${assertion.kind === "text" ? assertion.field : "state"}:${assertion.nodeId}`;
}

function distinct(keys: readonly string[]): boolean {
  return new Set(keys).size === keys.length;
}

export function isWorkflowCaseDraft(value: unknown): value is WorkflowCaseDraft {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.name, WORKFLOW_CASE_LIMITS.name) &&
    value.name.trim().length > 0 &&
    isIdentifier(value.triggerNodeId) &&
    isTriggerFields(value.triggerFields) &&
    Array.isArray(value.fixtures) &&
    value.fixtures.length <= WORKFLOW_CASE_LIMITS.fixtures &&
    value.fixtures.every(isFixture) &&
    distinct(value.fixtures.map((fixture) => fixture.nodeId)) &&
    Array.isArray(value.assertions) &&
    value.assertions.length > 0 &&
    value.assertions.length <= WORKFLOW_CASE_LIMITS.assertions &&
    value.assertions.every(isAssertion) &&
    distinct(value.assertions.map(assertionKey))
  );
}

export function knownWorkflowCaseDraft(draft: WorkflowCaseDraft): WorkflowCaseDraft {
  return {
    name: draft.name.trim(),
    triggerNodeId: draft.triggerNodeId,
    triggerFields: Object.fromEntries(
      Object.entries(draft.triggerFields).map(([name, value]) => [
        name,
        typeof value === "object" ? [...value] : value,
      ]),
    ),
    fixtures: draft.fixtures.map((fixture) =>
      fixture.kind === "condition"
        ? { kind: fixture.kind, nodeId: fixture.nodeId, branch: fixture.branch }
        : { kind: fixture.kind, nodeId: fixture.nodeId, answer: fixture.answer },
    ),
    assertions: draft.assertions.map((assertion) =>
      assertion.kind === "text"
        ? { kind: assertion.kind, nodeId: assertion.nodeId, field: assertion.field, expected: assertion.expected }
        : { kind: assertion.kind, nodeId: assertion.nodeId },
    ),
  };
}

export function workflowCaseFits(draft: WorkflowCaseDraft): boolean {
  return workflowCaseTextBytes(JSON.stringify(draft)) <= WORKFLOW_CASE_LIMITS.caseBytes;
}

export function isWorkflowCase(value: unknown): value is WorkflowCase {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.workflowId) &&
    isIdentifier(value.id) &&
    isCaseRevision(value.revision) &&
    isBoundedString(value.updatedAt, 64) &&
    isWorkflowCaseDraft(value)
  );
}

export function isWorkflowCaseList(value: unknown): value is WorkflowCaseList {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.cases) &&
    value.cases.length <= WORKFLOW_CASE_LIMITS.cases &&
    value.cases.every(isWorkflowCase)
  );
}

export function isSaveWorkflowCaseInput(value: unknown): value is SaveWorkflowCaseInput {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.workflowId) &&
    isIdentifier(value.caseId) &&
    (value.baseRevision === null || isCaseRevision(value.baseRevision)) &&
    isWorkflowCaseDraft(value.draft)
  );
}

export function isRemoveWorkflowCaseInput(value: unknown): value is RemoveWorkflowCaseInput {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.workflowId) &&
    isIdentifier(value.caseId) &&
    isCaseRevision(value.baseRevision)
  );
}

function isCaseRef(value: unknown): value is WorkflowCaseRef {
  return isDynamicRecord(value) && isIdentifier(value.caseId) && isCaseRevision(value.revision);
}

export function isEvaluateWorkflowCasesInput(value: unknown): value is EvaluateWorkflowCasesInput {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.workflowId) &&
    isRevision(value.revision) &&
    Array.isArray(value.cases) &&
    value.cases.length > 0 &&
    value.cases.length <= WORKFLOW_CASE_LIMITS.cases &&
    value.cases.every(isCaseRef) &&
    distinct(value.cases.map((ref) => ref.caseId))
  );
}

function isConflict(value: DynamicRecord): boolean {
  return value.kind === "conflict" && (value.current === null || isWorkflowCase(value.current));
}

export function isWorkflowCaseSaveResult(value: unknown): value is WorkflowCaseSaveResult {
  return isDynamicRecord(value) && ((value.kind === "saved" && isWorkflowCase(value.case)) || isConflict(value));
}

export function isWorkflowCaseRemoveResult(value: unknown): value is WorkflowCaseRemoveResult {
  return isDynamicRecord(value) && (value.kind === "removed" || isConflict(value));
}

function isProblem(value: unknown): value is WorkflowCaseProblem {
  return (
    isDynamicRecord(value) &&
    isOneOf(WORKFLOW_CASE_PROBLEMS, value.reason) &&
    (value.nodeId === null || isIdentifier(value.nodeId)) &&
    isBoundedString(value.names, WORKFLOW_CASE_LIMITS.names)
  );
}

function isPathStep(value: unknown): value is WorkflowCasePathStep {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.nodeId) &&
    (value.state === "done" || value.state === "skipped") &&
    (value.branch === null || isOneOf(WORKFLOW_BRANCHES, value.branch)) &&
    isBoolean(value.supplied)
  );
}

function isAssertionResult(value: unknown): value is WorkflowCaseAssertionResult {
  return (
    isDynamicRecord(value) &&
    isBoolean(value.passed) &&
    isBoolean(value.reached) &&
    (value.actual === null || isSample(value.actual)) &&
    isBoolean(value.truncated)
  );
}

function isCaseResult(value: unknown): value is WorkflowCaseResult {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.caseId) &&
    isCaseRevision(value.caseRevision) &&
    isOneOf(WORKFLOW_CASE_OUTCOMES, value.outcome) &&
    (value.outcome === "incomplete" ? isProblem(value.problem) : value.problem === null) &&
    Array.isArray(value.path) &&
    value.path.length <= WORKFLOW_CASE_LIMITS.path &&
    value.path.every(isPathStep) &&
    Array.isArray(value.assertions) &&
    value.assertions.length <= WORKFLOW_CASE_LIMITS.assertions &&
    value.assertions.every(isAssertionResult)
  );
}

export function isWorkflowCaseEvaluation(value: unknown): value is WorkflowCaseEvaluation {
  if (!isDynamicRecord(value) || !isRevision(value.revision)) return false;
  if (value.kind === "stale") return value.reason === "graph" || value.reason === "case";
  return (
    value.kind === "evaluated" &&
    Array.isArray(value.results) &&
    value.results.length <= WORKFLOW_CASE_LIMITS.cases &&
    value.results.every(isCaseResult)
  );
}
