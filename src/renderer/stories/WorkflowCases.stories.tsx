import type { WorkflowCase, WorkflowCaseResult, WorkflowGraph, WorkflowNode } from "@openbot/contracts/ipc";
import { WorkflowCasesDrawer } from "@openbot/ui/features/workflows/WorkflowCasesDrawer";
import type { WorkflowCaseCheck, WorkflowCasesView } from "@openbot/ui/features/workflows/workflow-cases";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { WorkflowStory } from "./workflow-story-host";

const WORKFLOW_ID = "order-triage";
const REVISION = 12;
const TITLE = "Order triage";

const node = (
  id: string,
  kind: WorkflowNode["kind"],
  fields: WorkflowNode["fields"],
  x: number,
  y = 0,
): WorkflowNode => ({ id, kind, at: { x, y }, fields });

const GRAPH: WorkflowGraph = {
  nodes: [
    node("start", "trigger", { trigger: "webhook", answer: "subject: text\ncount?: integer\nvip?: yes/no" }, 0),
    node("sort", "llm", { prompt: "Sort {{subject}}.", answer: "level: urgent | routine\nsummary: text" }, 420),
    node("urgent", "condition", { rule: "The order is urgent" }, 840),
    node("escalate", "output", { target: "notify", title: "Now: {{summary}}" }, 1240, -160),
    node("digest", "output", { target: "notify", title: "Later", message: "Later: {{summary}}" }, 1240, 240),
  ],
  edges: [
    { id: "start>sort", from: "start", to: "sort", type: "text" },
    { id: "sort>urgent", from: "sort", to: "urgent", type: "text" },
    { id: "urgent>escalate", from: "urgent", to: "escalate", type: "text", branch: "yes" },
    { id: "urgent>digest", from: "urgent", to: "digest", type: "text", branch: "no" },
  ],
  strokes: [],
};

const entry = (id: string, name: string, change: Partial<WorkflowCase> = {}): WorkflowCase => ({
  workflowId: WORKFLOW_ID,
  id,
  name,
  revision: 1,
  updatedAt: "2026-12-22T09:00:00.000Z",
  triggerNodeId: "start",
  triggerFields: { subject: "Order 100", count: 2 },
  fixtures: [
    { kind: "llm", nodeId: "sort", answer: '{"level":"urgent","summary":"Order 100"}' },
    { kind: "condition", nodeId: "urgent", branch: "yes" },
  ],
  assertions: [
    { kind: "reached", nodeId: "escalate" },
    { kind: "skipped", nodeId: "digest" },
    { kind: "text", nodeId: "escalate", field: "title", expected: "Now: Order 100" },
  ],
  ...change,
});

const CASES = [
  entry("urgent", "Urgent order"),
  entry("title", "Urgent order with the old title", {
    assertions: [{ kind: "text", nodeId: "escalate", field: "title", expected: "Soon: Order 100" }],
  }),
  entry("answer", "Order with no sample answer", { fixtures: [] }),
];

const PATH: WorkflowCaseResult["path"] = [
  { nodeId: "start", state: "done", branch: null, supplied: false },
  { nodeId: "sort", state: "done", branch: null, supplied: true },
  { nodeId: "urgent", state: "done", branch: "yes", supplied: true },
  { nodeId: "escalate", state: "done", branch: null, supplied: false },
  { nodeId: "digest", state: "skipped", branch: null, supplied: false },
];

const CHECK: WorkflowCaseCheck = {
  revision: REVISION,
  title: TITLE,
  graph: GRAPH,
  cases: CASES,
  results: [
    {
      caseId: "urgent",
      caseRevision: 1,
      outcome: "passed",
      problem: null,
      path: PATH,
      assertions: [
        { passed: true, reached: true, actual: null, truncated: false },
        { passed: true, reached: false, actual: null, truncated: false },
        { passed: true, reached: true, actual: "Now: Order 100", truncated: false },
      ],
    },
    {
      caseId: "title",
      caseRevision: 1,
      outcome: "failed",
      problem: null,
      path: PATH,
      assertions: [{ passed: false, reached: true, actual: "Now: Order 100", truncated: false }],
    },
    {
      caseId: "answer",
      caseRevision: 1,
      outcome: "incomplete",
      problem: { reason: "answer-missing", nodeId: "sort", names: "" },
      path: PATH.slice(0, 1),
      assertions: [],
    },
  ],
};

const view = (change: Partial<WorkflowCasesView> = {}): WorkflowCasesView => ({
  list: CASES,
  error: undefined,
  check: undefined,
  checking: false,
  checkError: undefined,
  notice: undefined,
  onOpenChange: fn(),
  onReload: fn(),
  onCheck: fn(),
  onSave: fn(async () => ({ kind: "done" as const })),
  onRemove: fn(async () => ({ kind: "done" as const })),
  ...change,
});

function DrawerStory(props: { view: WorkflowCasesView; revision?: number }) {
  return (
    <main class="wfn-stage wfn-canvas" style={{ height: "100vh" }}>
      <WorkflowCasesDrawer
        view={props.view}
        graph={GRAPH}
        revision={props.revision ?? REVISION}
        title={TITLE}
        onShowStep={fn()}
        onClose={fn()}
        onLeaveGuard={fn()}
      />
    </main>
  );
}

const meta = {
  title: "Workflow test cases",
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

export const OnTheCanvas: Story = {
  name: "On the canvas",
  render: () => <WorkflowStory workflows={[{ id: WORKFLOW_ID, title: TITLE, graph: GRAPH }]} defaultCasesOpen />,
};

export const Empty: Story = { render: () => <DrawerStory view={view({ list: [] })} /> };

export const NotChecked: Story = { name: "Not checked", render: () => <DrawerStory view={view()} /> };

export const Results: Story = { render: () => <DrawerStory view={view({ check: CHECK })} /> };

export const OutOfDate: Story = {
  name: "Out of date",
  render: () => <DrawerStory view={view({ check: CHECK })} revision={REVISION + 1} />,
};

export const Checking: Story = { render: () => <DrawerStory view={view({ checking: true })} /> };

export const ChangedDuringCheck: Story = {
  name: "Changed during the check",
  render: () => <DrawerStory view={view({ notice: "graph" })} />,
};

export const SaveConflict: Story = {
  name: "Conflict after Edit and Save",
  render: () => (
    <DrawerStory
      view={view({
        onSave: async () => ({
          kind: "conflict",
          current: entry("urgent", "Urgent order, changed by another person", { revision: 2 }),
        }),
      })}
    />
  ),
};

export const Loading: Story = { render: () => <DrawerStory view={view({ list: undefined })} /> };

export const LoadFailed: Story = {
  name: "Load failed",
  render: () => (
    <DrawerStory view={view({ list: undefined, error: "GoAhead could not do this with the test cases. Try again." })} />
  ),
};
