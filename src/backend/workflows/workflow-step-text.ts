import {
  fillWorkflowTemplate,
  type WorkflowAnswerField,
  type WorkflowGraph,
  type WorkflowNode,
  workflowAnswerFieldsOf,
} from "@openbot/contracts/ipc";
import { isNoUpdateAnswer } from "../agent/routine-quiet-runs";
import { type GitHubOutputFill, githubOutputInput } from "./github-output";
import {
  agentAnswerAsk,
  type ReadAnswer,
  readAnswer,
  readableAnswerInputs,
  readGivenAnswer,
  type TemplateReader,
  templateValues,
} from "./workflow-answers";
import type { StoredWorkflowStep } from "./workflow-run-store";
import { agentStepText, fieldText, inputText } from "./workflow-walk";

export function templateFiller(valuesOf: (reader: TemplateReader) => ReadonlyMap<string, string>): GitHubOutputFill {
  const values = new Map<TemplateReader, ReadonlyMap<string, string>>();
  return (text, reader) => {
    if (!text.includes("{{")) return text;
    const known = values.get(reader) ?? valuesOf(reader);
    values.set(reader, known);
    return fillWorkflowTemplate(text, known);
  };
}

export function notificationTitle(node: WorkflowNode, fill: GitHubOutputFill, workflowTitle: () => string): string {
  return fill(fieldText(node, "title"), "person").trim() || workflowTitle();
}

export function stepInputText(
  workflowTitle: () => string,
  node: WorkflowNode,
  inputs: readonly string[],
  graph: WorkflowGraph,
  latest: ReadonlyMap<string, StoredWorkflowStep>,
): string {
  if (node.kind === "output") {
    const message = fieldText(node, "message");
    const filled = message.trim()
      ? fillWorkflowTemplate(message, templateValues(graph, node.id, latest, "person"))
      : null;
    if (fieldText(node, "target") === "github") return githubOutputInput(inputs, filled);
    return filled ?? inputText(readableAnswerInputs(graph, node.id, latest, inputs));
  }
  const text = inputText(inputs);
  if (node.kind !== "agent") return text;
  const task = fillWorkflowTemplate(fieldText(node, "task"), templateValues(graph, node.id, latest));
  const fields = workflowAnswerFieldsOf(node);
  return agentStepText(
    workflowTitle(),
    fields.length > 0
      ? `${task.trim() || "Do this step of the workflow with the input below."}\n\n${agentAnswerAsk(fields)}`
      : task,
    text,
  );
}

export function readAgentAnswer(fields: readonly WorkflowAnswerField[], answer: string | null): ReadAnswer {
  const output = answer === null || isNoUpdateAnswer(answer) ? "" : answer;
  if (fields.length === 0) return { output };
  const quietAnswer = output === "" ? readGivenAnswer(fields, {}) : null;
  if (quietAnswer && "output" in quietAnswer) return quietAnswer;
  return readAnswer(fields, output);
}
