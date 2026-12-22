import { DecisionInbox, type DecisionInboxProps } from "@openbot/ui/features/decisions/DecisionInbox";
import { DecisionPreviewList } from "@openbot/ui/features/decisions/DecisionPreviewList";
import {
  type DecisionCounts,
  type DecisionFilter,
  type DecisionRowView,
  decisionTotal,
} from "@openbot/ui/features/decisions/decision-view";
import { createSignal } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { requireFixture, STORY_AGENTS } from "./fixtures";

const MINUTE = 60_000;
const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * MINUTE).toISOString();
const storyAgent = (id: string) =>
  requireFixture(
    STORY_AGENTS.find((agent) => agent.id === id),
    id,
  );
const chief = storyAgent("chief");
const research = storyAgent("research");
const sales = storyAgent("sales");

const ROWS: DecisionRowView[] = [
  {
    key: "browser:1",
    kind: "browser",
    name: sales.name,
    agent: sales,
    place: "Main chat",
    requestedAt: null,
  },
  { key: "workflow:1", kind: "workflow", name: "Weekly launch report", place: "Run 12", requestedAt: ago(4_000) },
  {
    key: "question:1",
    kind: "question",
    name: chief.name,
    agent: chief,
    place: "Main chat",
    requestedAt: ago(190),
  },
  {
    key: "approval:1",
    kind: "approval",
    name: research.name,
    agent: research,
    place: "Compare the prices of the three largest suppliers for the spring campaign",
    requestedAt: ago(8),
  },
  { key: "question:2", kind: "question", name: research.name, agent: research, place: "#launch", requestedAt: ago(0) },
];

const COUNTS: DecisionCounts = { question: 2, approval: 1, browser: 1, workflow: 1 };
const NO_COUNTS: DecisionCounts = { question: 0, approval: 0, browser: 0, workflow: 0 };

function Inbox(props: DecisionInboxProps) {
  const [filter, setFilter] = createSignal<DecisionFilter>("all");
  const rows = () => props.rows.filter((row) => filter() === "all" || row.kind === filter());
  return (
    <div style={{ height: "640px" }}>
      <DecisionInbox {...props} rows={rows()} filter={filter()} onFilterChange={setFilter} />
    </div>
  );
}

const meta = {
  title: "Pages/Needs you",
  component: Inbox,
  parameters: { layout: "fullscreen" },
  args: {
    phase: "ready",
    rows: ROWS,
    counts: COUNTS,
    filter: "all",
    complete: true,
    stale: false,
    restarted: false,
    hasMore: false,
    loadingMore: false,
    hostName: "Studio Mac",
    onFilterChange: fn(),
    onLoadMore: fn(),
    onRetry: fn(),
    onReview: fn(),
    onBack: fn(),
  },
} satisfies Meta<typeof Inbox>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Filled: Story = {};
export const MorePages: Story = { args: { hasMore: true } };
export const Empty: Story = { args: { rows: [], counts: NO_COUNTS } };
export const Loading: Story = { args: { phase: "loading", rows: [], counts: null } };
export const Partial: Story = {
  args: { rows: ROWS.filter((row) => row.kind !== "workflow"), counts: { ...COUNTS, workflow: null }, complete: false },
};
export const PartialWithNoRows: Story = {
  args: { rows: [], counts: { ...NO_COUNTS, workflow: null }, complete: false },
};
export const Stale: Story = { args: { stale: true } };
export const Failed: Story = { args: { phase: "failed", rows: [], counts: null } };
export const Offline: Story = { args: { phase: "offline", rows: [], counts: null } };
export const Unsupported: Story = { args: { phase: "unsupported", rows: [], counts: null } };

export const Preview: Story = {
  render: (args) => (
    <div style={{ width: "420px", padding: "24px" }}>
      <DecisionPreviewList
        phase={args.phase}
        rows={args.rows}
        total={decisionTotal(args.counts)}
        complete={args.complete}
        stale={args.stale}
        hostName={args.hostName}
        onReview={args.onReview}
        onViewAll={fn()}
        onRetry={args.onRetry}
      />
    </div>
  ),
};
export const PreviewEmpty: Story = { ...Preview, args: { rows: [], counts: NO_COUNTS } };
export const PreviewPartial: Story = { ...Preview, args: { counts: { ...COUNTS, workflow: null }, complete: false } };
