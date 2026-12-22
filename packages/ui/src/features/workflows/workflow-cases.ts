import {
  isWorkflowCaseDraft,
  WORKFLOW_CASE_LIMITS,
  WORKFLOW_CHECK_FIELD,
  WORKFLOW_STEP_NAME_FIELD,
  type WorkflowAnswerField,
  type WorkflowAnswerValue,
  type WorkflowCase,
  type WorkflowCaseAssertion,
  type WorkflowCaseDraft,
  type WorkflowCaseFixture,
  type WorkflowCaseOutcome,
  type WorkflowCaseProblem,
  type WorkflowCaseResult,
  type WorkflowCaseTextField,
  type WorkflowGraph,
  type WorkflowNode,
  workflowAnswerFieldsOf,
  workflowCaseFits,
  workflowCaseTextBytes,
} from "@openbot/contracts/ipc";
import type { AppTextKey, AppTranslate } from "@openbot/i18n";
import { KIND_LABEL } from "./WorkflowAddMenu";

export type WorkflowCaseWrite =
  | { kind: "done" }
  | { kind: "conflict"; current: WorkflowCase | null }
  | { kind: "failed"; message: string }
  | { kind: "left" };

export interface WorkflowCaseCheck {
  revision: number;
  title: string;
  graph: WorkflowGraph;
  cases: readonly WorkflowCase[];
  results: readonly WorkflowCaseResult[];
}

export type WorkflowCaseNotice = "unsaved" | "graph" | "case";

export interface WorkflowCasesView {
  readonly list: readonly WorkflowCase[] | undefined;
  readonly error: string | undefined;
  readonly check: WorkflowCaseCheck | undefined;
  readonly checking: boolean;
  readonly checkError: string | undefined;
  readonly notice: WorkflowCaseNotice | undefined;
  onOpenChange: (open: boolean) => void;
  onReload: () => void;
  onCheck: () => void;
  onSave: (input: {
    caseId: string;
    baseRevision: number | null;
    draft: WorkflowCaseDraft;
  }) => Promise<WorkflowCaseWrite>;
  onRemove: (input: { caseId: string; baseRevision: number }) => Promise<WorkflowCaseWrite>;
}

export interface WorkflowCaseForm {
  name: string;
  triggerNodeId: string;
  fields: Record<string, string>;
  savedFields: Record<string, WorkflowAnswerValue>;
  fixtures: WorkflowCaseFixture[];
  assertions: WorkflowCaseAssertion[];
}

export type WorkflowCaseFormProblem = "name" | "trigger" | "field" | "sample" | "expectation" | "counts" | "size";

const NAME_FIELDS = ["title", "task", "prompt", "rule", "message"] as const;
const NAME_LENGTH = 32;
const NOTIFY_TARGETS: readonly unknown[] = [undefined, "", "notify"];
const CASE_TRIGGERS: readonly unknown[] = [undefined, "manual", "webhook"];

const CASE_PROBLEM_TEXT = {
  "newer-format": "workflow.cases.problem.newerFormat",
  "trigger-missing": "workflow.cases.problem.triggerMissing",
  "trigger-unsupported": "workflow.cases.problem.triggerUnsupported",
  "trigger-unconnected": "workflow.cases.problem.triggerUnconnected",
  "step-missing": "workflow.cases.problem.stepMissing",
  "step-changed": "workflow.cases.problem.stepChanged",
  "step-unsupported": "workflow.cases.problem.stepUnsupported",
  "step-setup": "workflow.cases.problem.stepSetup",
  loop: "workflow.cases.problem.loop",
  "answer-missing": "workflow.cases.problem.answerMissing",
} as const satisfies Record<Exclude<WorkflowCaseProblem["reason"], "trigger-fields" | "answer-invalid">, AppTextKey>;

export function caseProblemText(t: AppTranslate, problem: WorkflowCaseProblem): string {
  const { reason, names } = problem;
  if (reason === "trigger-fields") return t("workflow.cases.problem.triggerFields", { names });
  if (reason === "answer-invalid") return t("workflow.cases.problem.answerInvalid", { names });
  if (reason === "step-setup" && names) return t("workflow.cases.problem.stepValues", { names });
  return t(CASE_PROBLEM_TEXT[reason]);
}

export function caseStepName(t: AppTranslate, graph: WorkflowGraph, nodeId: string): string {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return t("workflow.cases.removedStep");
  const text = (name: string) => {
    const value = node.fields[name];
    return typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
  };
  const custom = text(WORKFLOW_STEP_NAME_FIELD);
  if (custom) return custom;
  const words = NAME_FIELDS.map(text).find(Boolean);
  const label = t(KIND_LABEL[node.kind]);
  if (!words) return label;
  return `${label} · ${words.length > NAME_LENGTH ? `${words.slice(0, NAME_LENGTH - 1).trimEnd()}…` : words}`;
}

export function caseTriggers(graph: WorkflowGraph): WorkflowNode[] {
  return graph.nodes.filter((node) => node.kind === "trigger" && CASE_TRIGGERS.includes(node.fields.trigger));
}

export function isCaseOutput(node: WorkflowNode): boolean {
  return node.kind === "output" && NOTIFY_TARGETS.includes(node.fields.target);
}

export function caseScope(graph: WorkflowGraph, triggerNodeId: string): WorkflowNode[] {
  const reached = new Set([triggerNodeId]);
  for (const nodeId of reached) for (const edge of graph.edges) if (edge.from === nodeId) reached.add(edge.to);
  return graph.nodes.filter((node) => reached.has(node.id) && node.id !== triggerNodeId);
}

function ruleText(node: WorkflowNode): string {
  const rule = node.fields[WORKFLOW_CHECK_FIELD];
  return typeof rule === "string" ? rule.trim() : "";
}

export type WorkflowCaseAnswerNode = { id: string; kind: WorkflowCaseFixture["kind"]; fields: WorkflowAnswerField[] };

export function caseAnswerSteps(graph: WorkflowGraph, triggerNodeId: string): WorkflowCaseAnswerNode[] {
  return caseScope(graph, triggerNodeId).flatMap((node): WorkflowCaseAnswerNode[] => {
    if (node.kind === "agent" || node.kind === "llm")
      return [{ id: node.id, kind: node.kind, fields: workflowAnswerFieldsOf(node) }];
    return node.kind === "condition" && !ruleText(node) ? [{ id: node.id, kind: node.kind, fields: [] }] : [];
  });
}

export function caseTriggerFields(graph: WorkflowGraph, triggerNodeId: string): WorkflowAnswerField[] {
  const trigger = graph.nodes.find((node) => node.id === triggerNodeId);
  return trigger?.kind === "trigger" ? workflowAnswerFieldsOf(trigger) : [];
}

export function caseFieldText(value: WorkflowAnswerValue | undefined): string {
  if (value === undefined) return "";
  if (typeof value === "boolean") return value ? "yes" : "no";
  return typeof value === "object" ? value.join("\n") : String(value);
}

type ReadField = { value: WorkflowAnswerValue | undefined; valid: boolean };

export function readCaseField(field: WorkflowAnswerField, text: string): ReadField {
  if (!text.trim()) return { value: undefined, valid: true };
  if (field.type === "yes/no") return { value: text === "yes", valid: true };
  if (field.type === "list") {
    const items = text.split("\n").flatMap((line) => line.trim() || []);
    return { value: items, valid: true };
  }
  if (field.type !== "number" && field.type !== "integer") return { value: text, valid: true };
  const number = Number(text.trim());
  const valid = field.type === "integer" ? Number.isSafeInteger(number) : Number.isFinite(number);
  return { value: valid ? number : text, valid };
}

export function caseForm(graph: WorkflowGraph, draft: WorkflowCaseDraft | undefined): WorkflowCaseForm {
  if (!draft)
    return {
      name: "",
      triggerNodeId: caseTriggers(graph)[0]?.id ?? "",
      fields: {},
      savedFields: {},
      fixtures: [],
      assertions: [],
    };
  return {
    name: draft.name,
    triggerNodeId: draft.triggerNodeId,
    fields: {},
    savedFields: { ...draft.triggerFields },
    fixtures: draft.fixtures.map((fixture) => ({ ...fixture })),
    assertions: draft.assertions.map((assertion) => ({ ...assertion })),
  };
}

export function caseFormField(form: WorkflowCaseForm, name: string): string {
  return form.fields[name] ?? caseFieldText(form.savedFields[name]);
}

export function caseDraft(form: WorkflowCaseForm, declared: readonly WorkflowAnswerField[]): WorkflowCaseDraft {
  const names = new Set(declared.map((field) => field.name));
  const kept = Object.entries(form.savedFields).filter(([name]) => !names.has(name));
  const given = declared.flatMap((field): [string, WorkflowAnswerValue][] => {
    const typed = form.fields[field.name];
    const value = typed === undefined ? form.savedFields[field.name] : readCaseField(field, typed).value;
    return value === undefined ? [] : [[field.name, value]];
  });
  return {
    name: form.name.trim(),
    triggerNodeId: form.triggerNodeId,
    triggerFields: Object.fromEntries([...kept, ...given]),
    fixtures: form.fixtures,
    assertions: form.assertions,
  };
}

export function sampleTooLong(text: string): boolean {
  return workflowCaseTextBytes(text) > WORKFLOW_CASE_LIMITS.sampleBytes;
}

export function caseDraftBytes(draft: WorkflowCaseDraft): number {
  return workflowCaseTextBytes(JSON.stringify(draft));
}

export function caseFormProblem(
  form: WorkflowCaseForm,
  graph: WorkflowGraph,
  declared: readonly WorkflowAnswerField[],
): WorkflowCaseFormProblem | undefined {
  if (!form.name.trim() || form.name.trim().length > WORKFLOW_CASE_LIMITS.name) return "name";
  if (!caseTriggers(graph).some((trigger) => trigger.id === form.triggerNodeId)) return "trigger";
  if (declared.some((field) => !readCaseField(field, caseFormField(form, field.name)).valid)) return "field";
  if (form.assertions.length === 0) return "expectation";
  if (
    form.assertions.length > WORKFLOW_CASE_LIMITS.assertions ||
    form.fixtures.length > WORKFLOW_CASE_LIMITS.fixtures ||
    declared.length > WORKFLOW_CASE_LIMITS.triggerFields
  )
    return "counts";
  const draft = caseDraft(form, declared);
  if (!isWorkflowCaseDraft(draft)) return "sample";
  return workflowCaseFits(draft) ? undefined : "size";
}

export function caseAssertionsOf(assertions: readonly WorkflowCaseAssertion[], nodeId: string) {
  const own = assertions.filter((assertion) => assertion.nodeId === nodeId);
  const text = (field: WorkflowCaseTextField) =>
    own.flatMap((assertion) => (assertion.kind === "text" && assertion.field === field ? [assertion.expected] : []))[0];
  const state = own.find((assertion) => assertion.kind !== "text")?.kind;
  return {
    state: state === "reached" || state === "skipped" ? state : "none",
    title: text("title"),
    body: text("body"),
  };
}

export type WorkflowCaseStatus = { outcome: WorkflowCaseOutcome | "none"; outdated: boolean };

export function caseGraphOutdated(check: WorkflowCaseCheck, revision: number, title: string): boolean {
  return check.revision !== revision || check.title !== title;
}

export function caseStatus(
  check: WorkflowCaseCheck | undefined,
  entry: WorkflowCase,
  revision: number,
  title: string,
): WorkflowCaseStatus {
  const result = check?.results.find((candidate) => candidate.caseId === entry.id);
  if (!check || !result) return { outcome: "none", outdated: false };
  return {
    outcome: result.outcome,
    outdated: caseGraphOutdated(check, revision, title) || result.caseRevision !== entry.revision,
  };
}

export function caseCheckOutdated(
  check: WorkflowCaseCheck,
  list: readonly WorkflowCase[],
  revision: number,
  title: string,
): boolean {
  if (caseGraphOutdated(check, revision, title) || list.length !== check.results.length) return true;
  const revisions = new Map(check.results.map((result) => [result.caseId, result.caseRevision]));
  return list.some((entry) => revisions.get(entry.id) !== entry.revision);
}
