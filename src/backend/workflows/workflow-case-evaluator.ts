import {
  isWorkflowStepKind,
  nodeAgentId,
  parseWorkflowCheck,
  WORKFLOW_CASE_LIMITS,
  WORKFLOW_CHECK_FIELD,
  type WorkflowCase,
  type WorkflowCaseAssertion,
  type WorkflowCaseAssertionResult,
  type WorkflowCaseFixture,
  type WorkflowCasePathStep,
  type WorkflowCaseProblem,
  type WorkflowCaseProblemReason,
  type WorkflowCaseResult,
  type WorkflowGraph,
  type WorkflowNode,
  workflowAnswerFieldsOf,
  workflowCaseTextBytes,
  workflowCheckPasses,
  workflowLoopEdges,
} from "@openbot/contracts/ipc";
import type { EventJsonValue } from "@openbot/contracts/ipc-events";
import { redactSecrets } from "@openbot/logging";
import type { ReceivedWebhookEvent } from "../routine-store";
import {
  answerProblemNames,
  readAnswer,
  runInputProblems,
  stepAnswer,
  stepAnswerGap,
  templateValues,
  webhookAnswerEvent,
} from "./workflow-answers";
import type { StoredWorkflowStep, WorkflowStepEnd } from "./workflow-run-store";
import { notificationTitle, readAgentAnswer, stepInputText, templateFiller } from "./workflow-step-text";
import { workflowWebhookPayload } from "./workflow-triggers";
import { endedWithoutAnswer, fieldText, nextActions, runScope, unsupportedNode } from "./workflow-walk";

const CASE_TIME = "2000-01-01T00:00:00.000Z";
const CASE_EVENT = "test-case";
const NOTIFY_TARGETS: ReadonlySet<string> = new Set(["", "notify"]);
const STEP_KINDS: ReadonlySet<WorkflowNode["kind"]> = new Set<WorkflowNode["kind"]>([
  "prompt",
  "agent",
  "llm",
  "condition",
]);

export interface WorkflowCaseSubject {
  title: string;
  graph: WorkflowGraph;
  needsNewerApp: boolean;
}

interface RenderedOutput {
  title: string;
  body: string;
}

class CaseProblem extends Error {
  readonly problem: WorkflowCaseProblem;

  constructor(reason: WorkflowCaseProblemReason, nodeId: string | null = null, names = "") {
    super(reason);
    this.problem = { reason, nodeId, names: names.slice(0, WORKFLOW_CASE_LIMITS.names) };
  }
}

interface CaseWalk {
  latest: Map<string, StoredWorkflowStep>;
  path: WorkflowCasePathStep[];
  outputs: Map<string, RenderedOutput>;
}

export function evaluateWorkflowCase(subject: WorkflowCaseSubject, entry: WorkflowCase): WorkflowCaseResult {
  const walk: CaseWalk = { latest: new Map(), path: [], outputs: new Map() };
  const result = { caseId: entry.id, caseRevision: entry.revision };
  try {
    walkCase(subject, entry, walk);
  } catch (error) {
    if (!(error instanceof CaseProblem)) throw error;
    return { ...result, outcome: "incomplete", problem: error.problem, path: walk.path, assertions: [] };
  }
  const assertions = entry.assertions.map((assertion) => checkAssertion(assertion, walk.outputs));
  return {
    ...result,
    outcome: assertions.every((assertion) => assertion.passed) ? "passed" : "failed",
    problem: null,
    path: walk.path,
    assertions,
  };
}

function walkCase(subject: WorkflowCaseSubject, entry: WorkflowCase, walk: CaseWalk): void {
  if (subject.needsNewerApp) throw new CaseProblem("newer-format");
  const { graph } = subject;
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const trigger = startingTrigger(nodes.get(entry.triggerNodeId), entry.triggerNodeId);
  const scope = runScope(graph, { triggerNodeId: trigger.id, fromNodeId: null }, new Set()).nodes;
  if (scope.size < 2) throw new CaseProblem("trigger-unconnected", trigger.id);
  requireKnownSteps(entry, nodes);
  requireSupportedScope(graph, scope, trigger.id);
  const triggerOutput = caseTriggerOutput(trigger, entry);
  const fixtures = new Map(entry.fixtures.map((fixture) => [fixture.nodeId, fixture]));
  for (;;) {
    const actions = nextActions(graph, scope, walk.latest);
    if (actions.length === 0) return;
    const before = new Map(walk.latest);
    for (const action of actions) {
      const node = nodes.get(action.nodeId);
      if (!node) throw new CaseProblem("step-missing", action.nodeId);
      if (action.action === "skip") {
        record(walk, node, "", { status: "skipped" }, false);
        continue;
      }
      const input = stepInputText(() => subject.title, node, action.inputs, graph, before);
      if (node.id === trigger.id) {
        record(walk, node, input, { status: "done", output: triggerOutput }, false);
        continue;
      }
      const fixture = fixtures.get(node.id);
      const { end, supplied } = runCaseStep(graph, node, input, fixture, walk.latest);
      if (node.kind === "output") walk.outputs.set(node.id, renderNotification(subject, node, input, walk.latest));
      record(walk, node, input, end, supplied);
    }
  }
}

function startingTrigger(node: WorkflowNode | undefined, nodeId: string): WorkflowNode {
  if (!node) throw new CaseProblem("trigger-missing", nodeId);
  if (node.kind !== "trigger") throw new CaseProblem("step-changed", nodeId);
  const type = node.fields.trigger ?? "manual";
  if (type !== "manual" && type !== "webhook") throw new CaseProblem("trigger-unsupported", nodeId);
  return node;
}

function requireKnownSteps(entry: WorkflowCase, nodes: ReadonlyMap<string, WorkflowNode>): void {
  for (const { nodeId, kind } of entry.fixtures) requireKind(nodes, nodeId, kind);
  for (const { nodeId } of entry.assertions) {
    const node = requireKind(nodes, nodeId, "output");
    if (!NOTIFY_TARGETS.has(fieldText(node, "target"))) throw new CaseProblem("step-unsupported", nodeId);
  }
}

function requireKind(
  nodes: ReadonlyMap<string, WorkflowNode>,
  nodeId: string,
  kind: WorkflowNode["kind"],
): WorkflowNode {
  const node = nodes.get(nodeId);
  if (!node) throw new CaseProblem("step-missing", nodeId);
  if (node.kind !== kind) throw new CaseProblem("step-changed", nodeId);
  return node;
}

function requireSupportedScope(graph: WorkflowGraph, scope: ReadonlySet<string>, triggerNodeId: string): void {
  for (const node of graph.nodes)
    if (scope.has(node.id) && node.id !== triggerNodeId && !supportedStep(node))
      throw new CaseProblem("step-unsupported", node.id);
  const steps = graph.nodes.filter((node) => isWorkflowStepKind(node.kind) && scope.has(node.id));
  const edges = graph.edges.filter((edge) => scope.has(edge.from) && scope.has(edge.to));
  const loops = workflowLoopEdges(steps, edges);
  const loop = edges.find((edge) => loops.has(edge.id));
  if (loop) throw new CaseProblem("loop", loop.to);
}

function supportedStep(node: WorkflowNode): boolean {
  if (unsupportedNode(node)) return false;
  return STEP_KINDS.has(node.kind) || (node.kind === "output" && NOTIFY_TARGETS.has(fieldText(node, "target")));
}

function caseTriggerOutput(trigger: WorkflowNode, entry: WorkflowCase): string {
  const data: Record<string, EventJsonValue> = Object.fromEntries(
    Object.entries(entry.triggerFields).map(([name, value]) => [name, typeof value === "object" ? [...value] : value]),
  );
  const refused = (names: string) => new CaseProblem("trigger-fields", trigger.id, names);
  if (trigger.fields.trigger === "webhook") {
    const event: ReceivedWebhookEvent = {
      deliveryId: CASE_EVENT,
      eventType: CASE_EVENT,
      data,
      occurredAt: CASE_TIME,
      receivedAt: CASE_TIME,
    };
    const checked = webhookAnswerEvent(trigger, event);
    if ("problems" in checked) throw refused(answerProblemNames(checked.problems));
    return workflowWebhookPayload(trigger.id, checked.event);
  }
  const input = JSON.stringify(data);
  const problems = runInputProblems(trigger, input);
  if (problems.length > 0) throw refused(answerProblemNames(problems));
  return Object.keys(data).length === 0 ? "" : input;
}

function runCaseStep(
  graph: WorkflowGraph,
  node: WorkflowNode,
  input: string,
  fixture: WorkflowCaseFixture | undefined,
  latest: ReadonlyMap<string, StoredWorkflowStep>,
): { end: WorkflowStepEnd; supplied: boolean } {
  const gap = stepAnswerGap(graph, node, (nodeId) => endedWithoutAnswer(graph, nodeId, latest));
  if (gap) throw new CaseProblem("step-setup", node.id, gap.names);
  if (node.kind === "prompt") return { end: { status: "done", output: fieldText(node, "text") }, supplied: false };
  if (node.kind === "output") return { end: { status: "done", output: input }, supplied: false };
  if (node.kind === "agent" && nodeAgentId(node) === null) throw new CaseProblem("step-setup", node.id);
  if (node.kind === "condition" && fieldText(node, WORKFLOW_CHECK_FIELD).trim()) {
    const check = parseWorkflowCheck(fieldText(node, WORKFLOW_CHECK_FIELD));
    if (!check) throw new CaseProblem("step-setup", node.id);
    const branch = workflowCheckPasses(check, stepAnswer(graph, node.id, latest)) ? "yes" : "no";
    return { end: { status: "done", output: input, branch }, supplied: false };
  }
  if (!fixture) throw new CaseProblem("answer-missing", node.id);
  if (fixture.kind === "condition")
    return { end: { status: "done", output: input, branch: fixture.branch }, supplied: true };
  const fields = workflowAnswerFieldsOf(node);
  const read =
    node.kind === "agent"
      ? readAgentAnswer(fields, fixture.answer)
      : fields.length > 0
        ? readAnswer(fields, fixture.answer)
        : { output: fixture.answer };
  if ("problems" in read) throw new CaseProblem("answer-invalid", node.id, answerProblemNames(read.problems));
  return { end: { status: "done", output: read.output }, supplied: true };
}

function renderNotification(
  subject: WorkflowCaseSubject,
  node: WorkflowNode,
  body: string,
  latest: ReadonlyMap<string, StoredWorkflowStep>,
): RenderedOutput {
  const fill = templateFiller((reader) => templateValues(subject.graph, node.id, latest, reader));
  return { title: notificationTitle(node, fill, () => subject.title), body };
}

function record(walk: CaseWalk, node: WorkflowNode, input: string, end: WorkflowStepEnd, supplied: boolean): void {
  const branch = end.branch ?? null;
  walk.latest.set(node.id, {
    id: node.id,
    workflowId: "",
    runId: null,
    nodeId: node.id,
    attempt: 1,
    agentId: nodeAgentId(node),
    status: end.status,
    output: end.output ?? null,
    branch,
    error: null,
    startedAt: null,
    endedAt: null,
    kind: node.kind,
    input,
    settings: null,
    sources: null,
    deliveryId: null,
    turnId: null,
    createdAt: CASE_TIME,
    sequence: walk.latest.size + 1,
  });
  walk.path.push({ nodeId: node.id, state: end.status === "skipped" ? "skipped" : "done", branch, supplied });
}

function checkAssertion(
  assertion: WorkflowCaseAssertion,
  outputs: ReadonlyMap<string, RenderedOutput>,
): WorkflowCaseAssertionResult {
  const output = outputs.get(assertion.nodeId);
  const reached = output !== undefined;
  if (assertion.kind !== "text")
    return { passed: reached === (assertion.kind === "reached"), reached, actual: null, truncated: false };
  if (!output) return { passed: false, reached, actual: null, truncated: false };
  const actual = output[assertion.field];
  const shown = redactSecrets(actual);
  const clipped = clipSample(shown);
  return {
    passed: actual === assertion.expected || shown === assertion.expected,
    reached,
    actual: clipped,
    truncated: clipped.length < shown.length,
  };
}

function clipSample(text: string): string {
  const limit = WORKFLOW_CASE_LIMITS.sampleBytes;
  if (workflowCaseTextBytes(text) <= limit) return text;
  let clipped = "";
  let bytes = 0;
  for (const character of text) {
    bytes += workflowCaseTextBytes(character);
    if (bytes > limit) break;
    clipped += character;
  }
  return clipped;
}
