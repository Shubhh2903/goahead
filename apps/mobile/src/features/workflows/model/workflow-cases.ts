import {
  isWorkflowCaseDraft,
  WORKFLOW_CASE_LIMITS,
  WORKFLOW_CHECK_FIELD,
  type WorkflowAnswerField,
  type WorkflowAnswerValue,
  type WorkflowCase,
  type WorkflowCaseAssertion,
  type WorkflowCaseDraft,
  type WorkflowCaseEvaluation,
  type WorkflowCaseFixture,
  type WorkflowCaseOutcome,
  type WorkflowCaseProblemReason,
  type WorkflowCaseResult,
  type WorkflowCaseTextField,
  type WorkflowGraph,
  type WorkflowNode,
  workflowAnswerFieldsOf,
  workflowAnswerValueText,
  workflowCaseFits,
  workflowCaseTextBytes,
} from "@openbot/contracts/ipc";
import type { MobileTextKey, MobileTranslate } from "@openbot/i18n/mobile";
import { fieldText } from "@/features/workflows/model/workflow-node-fields";
import { stepLabel, stepText, triggerType } from "@/features/workflows/model/workflow-steps";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";

type CaseFieldKind = "text" | "number" | "yes/no" | "list";

export interface CaseField {
  key: string;
  name: string;
  kind: CaseFieldKind;
  text: string;
  saved: WorkflowAnswerValue | null;
}

export interface CaseForm {
  name: string;
  triggerNodeId: string;
  fields: CaseField[];
  fixtures: WorkflowCaseFixture[];
  assertions: WorkflowCaseAssertion[];
}

export type CaseReach = "unchecked" | "reached" | "skipped";

export const CASE_OUTCOME_LABEL = {
  passed: "mobile.workflow.cases.outcome.passed",
  failed: "mobile.workflow.cases.outcome.failed",
  incomplete: "mobile.workflow.cases.outcome.incomplete",
} as const satisfies Record<WorkflowCaseOutcome, MobileTextKey>;

export const CASE_PROBLEM_LABEL = {
  "newer-format": "mobile.workflow.cases.problem.newerFormat",
  "trigger-missing": "mobile.workflow.cases.problem.triggerMissing",
  "trigger-unsupported": "mobile.workflow.cases.problem.triggerUnsupported",
  "trigger-unconnected": "mobile.workflow.cases.problem.triggerUnconnected",
  "trigger-fields": "mobile.workflow.cases.problem.triggerFields",
  "step-missing": "mobile.workflow.cases.problem.stepMissing",
  "step-changed": "mobile.workflow.cases.problem.stepChanged",
  "step-unsupported": "mobile.workflow.cases.problem.stepUnsupported",
  "step-setup": "mobile.workflow.cases.problem.stepSetup",
  loop: "mobile.workflow.cases.problem.loop",
  "answer-missing": "mobile.workflow.cases.problem.answerMissing",
  "answer-invalid": "mobile.workflow.cases.problem.answerInvalid",
} as const satisfies Record<WorkflowCaseProblemReason, MobileTextKey>;

const NAME_TEXT_LIMIT = 80;

export function supportsCases(trigger: WorkflowNode): boolean {
  const type = triggerType(trigger);
  return type === "manual" || type === "webhook";
}

export function caseTriggers(graph: WorkflowGraph): WorkflowNode[] {
  return graph.nodes.filter((node) => node.kind === "trigger" && supportsCases(node));
}

function isNotification(node: WorkflowNode): boolean {
  const target = fieldText(node, "target");
  return node.kind === "output" && (target === "" || target === "notify");
}

function takesSampleAnswer(node: WorkflowNode): boolean {
  if (node.kind === "condition") return !fieldText(node, WORKFLOW_CHECK_FIELD).trim();
  return node.kind === "agent" || node.kind === "llm";
}

function nodesInFlowOrder(graph: WorkflowGraph, triggerNodeId: string): { node: WorkflowNode; reachable: boolean }[] {
  const reached = new Set([triggerNodeId]);
  for (const from of reached) for (const edge of graph.edges) if (edge.from === from) reached.add(edge.to);
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const inFlow = [...reached].flatMap((id) => {
    const node = byId.get(id);
    return node ? [{ node, reachable: true }] : [];
  });
  return [
    ...inFlow,
    ...graph.nodes.filter((node) => !reached.has(node.id)).map((node) => ({ node, reachable: false })),
  ];
}

export function caseSteps(graph: WorkflowGraph, form: Pick<CaseForm, "triggerNodeId" | "fixtures" | "assertions">) {
  const nodes = nodesInFlowOrder(graph, form.triggerNodeId);
  const kinds = new Map(graph.nodes.map((node) => [node.id, node.kind]));
  const outputs = new Set(graph.nodes.filter(isNotification).map((node) => node.id));
  const answered = new Set(form.fixtures.map((fixture) => fixture.nodeId));
  const asserted = new Set(form.assertions.map((assertion) => assertion.nodeId));
  return {
    answers: nodes
      .filter(
        ({ node, reachable }) =>
          (reachable && takesSampleAnswer(node)) ||
          (answered.has(node.id) && (node.kind === "agent" || node.kind === "llm" || node.kind === "condition")),
      )
      .map(({ node }) => node),
    outputs: nodes
      .filter(({ node, reachable }) => outputs.has(node.id) && (reachable || asserted.has(node.id)))
      .map(({ node }) => node),
    goneAnswers: form.fixtures.filter((fixture) => kinds.get(fixture.nodeId) !== fixture.kind),
    goneOutputs: [...asserted].filter((nodeId) => !outputs.has(nodeId)),
  };
}

function clipped(text: string): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > NAME_TEXT_LIMIT ? `${line.slice(0, NAME_TEXT_LIMIT).trimEnd()}…` : line;
}

export function caseStepNames(
  graph: WorkflowGraph,
  agents: readonly MobileAgent[],
  t: MobileTranslate,
): (nodeId: string) => string {
  const names = new Map<string, string>();
  const used = new Map<string, number>();
  for (const node of graph.nodes) {
    const label = isNotification(node) ? t("mobile.workflow.output.notify") : stepLabel(node, agents, t);
    const detail = isNotification(node)
      ? fieldText(node, "title") || fieldText(node, "message")
      : node.kind === "trigger"
        ? ""
        : stepText(node, t);
    const name = detail.trim() ? t("mobile.workflow.cases.stepName", { step: label, detail: clipped(detail) }) : label;
    const count = (used.get(name) ?? 0) + 1;
    used.set(name, count);
    names.set(node.id, count === 1 ? name : t("mobile.workflow.cases.stepNumbered", { step: name, number: count }));
  }
  return (nodeId) => names.get(nodeId) ?? t("mobile.workflow.cases.removedStep");
}

function savedField(name: string, value: WorkflowAnswerValue, key: string): CaseField {
  const field = { key, name, saved: value };
  if (typeof value === "string") return { ...field, kind: "text", text: value };
  if (typeof value === "number") return { ...field, kind: "number", text: String(value) };
  if (typeof value === "boolean") return { ...field, kind: "yes/no", text: String(value) };
  return { ...field, kind: "list", text: value.join("\n") };
}

export function caseForm(entry: WorkflowCaseDraft): CaseForm {
  return {
    name: entry.name,
    triggerNodeId: entry.triggerNodeId,
    fields: Object.entries(entry.triggerFields).map(([name, value]) => savedField(name, value, `saved:${name}`)),
    fixtures: [...entry.fixtures],
    assertions: [...entry.assertions],
  };
}

export function newCaseForm(graph: WorkflowGraph): CaseForm {
  return { name: "", triggerNodeId: caseTriggers(graph)[0]?.id ?? "", fields: [], fixtures: [], assertions: [] };
}

export function declaredFields(graph: WorkflowGraph, triggerNodeId: string): WorkflowAnswerField[] {
  const trigger = graph.nodes.find((node) => node.id === triggerNodeId);
  return trigger ? workflowAnswerFieldsOf(trigger) : [];
}

function fieldKind(field: WorkflowAnswerField): CaseFieldKind {
  if (field.type === "integer" || field.type === "number") return "number";
  return field.type === "yes/no" || field.type === "list" ? field.type : "text";
}

export function setDeclaredField(form: CaseForm, declared: WorkflowAnswerField, text: string): CaseForm {
  const kept = form.fields.filter((field) => field.name !== declared.name);
  if (!text) return { ...form, fields: kept };
  const current = form.fields.find((field) => field.name === declared.name);
  const next: CaseField = {
    key: current?.key ?? `declared:${declared.name}`,
    name: declared.name,
    kind: fieldKind(declared),
    text,
    saved: null,
  };
  return {
    ...form,
    fields: current ? form.fields.map((field) => (field === current ? next : field)) : [...kept, next],
  };
}

export function changeField(form: CaseForm, key: string, change: { name?: string; text?: string }): CaseForm {
  return {
    ...form,
    fields: form.fields.map((field) =>
      field.key === key ? { ...field, ...change, saved: change.text === undefined ? field.saved : null } : field,
    ),
  };
}

export function sampleText(form: CaseForm, nodeId: string): string {
  const fixture = form.fixtures.find((item) => item.nodeId === nodeId);
  if (!fixture) return "";
  return fixture.kind === "condition" ? fixture.branch : fixture.answer;
}

export function setSample(form: CaseForm, node: WorkflowNode, text: string): CaseForm {
  const fixture = sampleFixture(node, text);
  const known = form.fixtures.some((item) => item.nodeId === node.id);
  if (!fixture) return { ...form, fixtures: form.fixtures.filter((item) => item.nodeId !== node.id) };
  return {
    ...form,
    fixtures: known
      ? form.fixtures.map((item) => (item.nodeId === node.id ? fixture : item))
      : [...form.fixtures, fixture],
  };
}

function sampleFixture(node: WorkflowNode, text: string): WorkflowCaseFixture | null {
  if (node.kind === "condition")
    return text === "yes" || text === "no" ? { kind: "condition", nodeId: node.id, branch: text } : null;
  if (!text || (node.kind !== "agent" && node.kind !== "llm")) return null;
  return { kind: node.kind, nodeId: node.id, answer: text };
}

export function reachOf(form: CaseForm, nodeId: string): CaseReach {
  for (const assertion of form.assertions)
    if (assertion.nodeId === nodeId && assertion.kind !== "text") return assertion.kind;
  return "unchecked";
}

export function setReach(form: CaseForm, nodeId: string, reach: CaseReach): CaseForm {
  const kept = form.assertions.filter(
    (assertion) => assertion.nodeId !== nodeId || (assertion.kind === "text" && reach !== "skipped"),
  );
  return { ...form, assertions: reach === "unchecked" ? kept : [...kept, { kind: reach, nodeId }] };
}

export function expectedText(form: CaseForm, nodeId: string, field: WorkflowCaseTextField): string | null {
  for (const assertion of form.assertions)
    if (assertion.kind === "text" && assertion.nodeId === nodeId && assertion.field === field)
      return assertion.expected;
  return null;
}

export function setExpectedText(
  form: CaseForm,
  nodeId: string,
  field: WorkflowCaseTextField,
  expected: string | null,
): CaseForm {
  const matches = (assertion: WorkflowCaseAssertion) =>
    assertion.kind === "text" && assertion.nodeId === nodeId && assertion.field === field;
  if (expected === null) return { ...form, assertions: form.assertions.filter((assertion) => !matches(assertion)) };
  const next: WorkflowCaseAssertion = { kind: "text", nodeId, field, expected };
  return {
    ...form,
    assertions: form.assertions.some(matches)
      ? form.assertions.map((assertion) => (matches(assertion) ? next : assertion))
      : [...form.assertions, next],
  };
}

function fieldValue(field: CaseField): WorkflowAnswerValue | null {
  if (field.saved !== null) return field.saved;
  switch (field.kind) {
    case "text":
      return field.text;
    case "yes/no":
      return field.text === "true";
    case "number": {
      const value = Number(field.text.trim());
      return field.text.trim() && Number.isFinite(value) ? value : null;
    }
    case "list":
      return field.text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
  }
}

export function caseFormDraft(form: CaseForm, t: MobileTranslate): { draft: WorkflowCaseDraft } | { problem: string } {
  if (!form.name.trim()) return { problem: t("mobile.workflow.cases.form.needsName") };
  if (!form.triggerNodeId) return { problem: t("mobile.workflow.cases.form.needsTrigger") };
  const fields = new Map<string, WorkflowAnswerValue>();
  for (const field of form.fields) {
    const name = field.name.trim();
    if (!name || name === "__proto__") return { problem: t("mobile.workflow.cases.form.needsFieldName") };
    if (fields.has(name)) return { problem: t("mobile.workflow.cases.form.sameField", { name }) };
    const value = fieldValue(field);
    if (value === null) return { problem: t("mobile.workflow.cases.form.needsNumber", { name }) };
    fields.set(name, value);
  }
  if (form.assertions.length === 0) return { problem: t("mobile.workflow.cases.form.needsExpectation") };
  const texts = [
    ...[...fields.values()].map((value) => (typeof value === "string" ? value : JSON.stringify(value))),
    ...form.fixtures.map((fixture) => (fixture.kind === "condition" ? "" : fixture.answer)),
    ...form.assertions.map((assertion) => (assertion.kind === "text" ? assertion.expected : "")),
  ];
  if (texts.some((text) => workflowCaseTextBytes(text) > WORKFLOW_CASE_LIMITS.sampleBytes))
    return { problem: t("mobile.workflow.cases.form.textTooLong") };
  if (
    fields.size > WORKFLOW_CASE_LIMITS.triggerFields ||
    form.fixtures.length > WORKFLOW_CASE_LIMITS.fixtures ||
    form.assertions.length > WORKFLOW_CASE_LIMITS.assertions
  )
    return { problem: t("mobile.workflow.cases.form.tooMany") };
  const draft: WorkflowCaseDraft = {
    name: form.name.trim(),
    triggerNodeId: form.triggerNodeId,
    triggerFields: Object.fromEntries(fields),
    fixtures: form.fixtures,
    assertions: form.assertions,
  };
  return isWorkflowCaseDraft(draft) && workflowCaseFits(draft)
    ? { draft }
    : { problem: t("mobile.workflow.cases.form.tooLarge") };
}

export function caseFormValue(form: CaseForm): string {
  return JSON.stringify([
    form.name,
    form.triggerNodeId,
    form.fields.map(({ name, kind, text }) => [name, kind, text]),
    form.fixtures,
    form.assertions,
  ]);
}

export interface ShownCaseResult {
  result: WorkflowCaseResult;
  outdated: boolean;
  sameCase: boolean;
}

export function shownCaseResult(
  entry: WorkflowCase,
  evaluation: WorkflowCaseEvaluation | undefined,
  graphRevision: number | undefined,
): ShownCaseResult | null {
  if (evaluation?.kind !== "evaluated") return null;
  const result = evaluation.results.find((item) => item.caseId === entry.id);
  if (!result) return null;
  const sameCase = result.caseRevision === entry.revision;
  return { result, sameCase, outdated: !sameCase || evaluation.revision !== graphRevision };
}

export function evaluationOutdated(
  cases: readonly WorkflowCase[],
  evaluation: WorkflowCaseEvaluation | undefined,
  graphRevision: number | undefined,
): boolean {
  return (
    evaluation?.kind === "evaluated" &&
    (evaluation.results.length !== cases.length ||
      cases.some((entry) => shownCaseResult(entry, evaluation, graphRevision)?.outdated !== false))
  );
}

export function fieldValueText(value: WorkflowAnswerValue, t: MobileTranslate): string {
  if (typeof value === "boolean") return t(value ? "mobile.workflow.cases.yes" : "mobile.workflow.cases.no");
  return workflowAnswerValueText(value) || t("mobile.workflow.cases.emptyText");
}
