import type { MissionSection, MissionSectionPage } from "@openbot/contracts/team-protocol/mission-control-v1";
import {
  MissionControlPage,
  type MissionControlPageProps,
} from "@openbot/ui/features/mission-control/MissionControlPage";
import type { MissionListId, MissionListView } from "@openbot/ui/features/mission-control/mission-view";
import { createSignal } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { requireFixture, STORY_AGENTS } from "./fixtures";

const MINUTE = 60_000;
const NOW = Date.now();
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
const storyAgent = (id: string) =>
  requireFixture(
    STORY_AGENTS.find((agent) => agent.id === id),
    id,
  );
const chief = storyAgent("chief");
const research = storyAgent("research");

const page = (rows: MissionSectionPage["rows"], next: Partial<MissionSectionPage> = {}): MissionSectionPage => ({
  rows,
  nextCursor: null,
  restarted: false,
  complete: true,
  recentOnly: false,
  ...next,
});

const task = (id: string, title: string, state: "running" | "queued" | "failed" | "completed", minutes: number) => ({
  kind: "task" as const,
  id,
  agentId: research.id,
  threadId: `thread-${id}`,
  title,
  state,
  hold: state === "queued" ? ("task-limit" as const) : null,
  turnId: null,
  updatedAt: at(-minutes),
});

const SECTIONS: Record<MissionSection, MissionSectionPage> = {
  active: page([
    { kind: "turn", id: "turn-1", agentId: chief.id, threadId: "main", startedAt: at(-4) },
    {
      kind: "workflow",
      id: "run-12",
      workflowId: "report",
      title: "Weekly launch report",
      number: 12,
      state: "approval",
      startedAt: at(-22),
      endedAt: null,
    },
  ]),
  queue: page([task("queued-1", "Compare the prices of the three largest suppliers", "queued", 6)]),
  problems: page([task("failed-1", "Update the contact list", "failed", 48)]),
  workflowResults: page([
    {
      kind: "workflow",
      id: "run-11",
      workflowId: "digest",
      title: "Sales digest",
      number: 11,
      state: "done",
      startedAt: at(-130),
      endedAt: at(-126),
    },
  ]),
  routineResults: page(
    [
      {
        kind: "routine",
        id: "routine-run-1",
        routineId: "routine-1",
        owner: { kind: "channel", channelId: "launch" },
        title: "Morning summary",
        state: "succeeded",
        scheduledFor: at(-240),
        updatedAt: at(-236),
      },
    ],
    { recentOnly: true },
  ),
  taskResults: page([task("done-1", "Draft the press note", "completed", 300)], { nextCursor: "next" }),
};
const NO_ROWS = page([]);
const NO_SECTIONS: Record<MissionSection, MissionSectionPage> = {
  active: NO_ROWS,
  queue: NO_ROWS,
  problems: NO_ROWS,
  workflowResults: NO_ROWS,
  routineResults: NO_ROWS,
  taskResults: NO_ROWS,
};

const summary = (
  sections: Partial<Record<MissionSection, MissionSectionPage>>,
  activeAgents: number | null,
  queuedTasks: number | null,
) => ({
  observedAt: at(0),
  timeZone: "Europe/Berlin",
  day: { date: at(0).slice(0, 10), start: at(-600), end: at(600) },
  counts: { activeAgents, queuedTasks },
  sections,
  failedSources: [],
});

function MissionStory(props: MissionControlPageProps) {
  const [openList, setOpenList] = createSignal<MissionListId | null>(null);
  const list = (): MissionListView | null => {
    const section = openList();
    if (section === null || section === "upcoming") return null;
    const shown = props.activity.summary?.sections[section] ?? null;
    return { section, phase: "ready", page: shown, loadingMore: false, stale: false };
  };
  return (
    <div style={{ height: "100vh" }}>
      <MissionControlPage {...props} openList={openList()} list={list()} onOpenList={setOpenList} />
    </div>
  );
}

const meta = {
  title: "Pages/Mission Control",
  component: MissionStory,
  parameters: { layout: "fullscreen" },
  args: {
    phase: "ready",
    activity: { phase: "ready", summary: summary(SECTIONS, 2, 1), stale: false },
    calendar: {
      phase: "ready",
      upcoming: [
        {
          routineId: "routine-1",
          owner: { kind: "channel", channelId: "launch" },
          title: "Evening summary",
          at: at(90),
        },
        { routineId: "routine-2", owner: { kind: "agent", agentId: chief.id }, title: "Check the mail", at: at(200) },
      ],
      stale: false,
    },
    openList: null,
    list: null,
    decisions: null,
    decisionTotal: { count: 0, exact: true },
    names: {
      agent: (agentId) => STORY_AGENTS.find((agent) => agent.id === agentId),
      thread: () => "Main chat",
      channel: () => "launch",
    },
    hasAgents: true,
    hostName: "Studio",
    timeZone: "Europe/Berlin",
    onPlaceChange: fn(),
    onOpen: fn(),
    onOpenList: fn(),
    onLoadMore: fn(),
    onRefresh: fn(),
    onRetry: fn(),
    onBack: fn(),
  },
} satisfies Meta<typeof MissionStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Ready: Story = {};

export const Narrow: Story = {
  render: (args) => (
    <div style={{ width: "380px" }}>
      <MissionStory {...args} />
    </div>
  ),
};

export const Quiet: Story = {
  args: {
    activity: { phase: "ready", summary: summary(NO_SECTIONS, 0, 0), stale: false },
    calendar: { phase: "ready", upcoming: [], stale: false },
  },
};

export const NoAgents: Story = { args: { ...Quiet.args, hasAgents: false } };

export const PartlyLoaded: Story = {
  args: {
    activity: {
      phase: "ready",
      summary: summary(
        { ...SECTIONS, active: page([], { complete: false }), queue: page([], { complete: false }) },
        null,
        null,
      ),
      stale: false,
    },
    decisionTotal: { count: 0, exact: false },
  },
};

export const Loading: Story = {
  args: {
    activity: { phase: "loading", summary: null, stale: false },
    calendar: { phase: "loading", upcoming: [], stale: false },
  },
};

export const ReadsFailed: Story = {
  args: {
    activity: { phase: "failed", summary: null, stale: false },
    calendar: { phase: "failed", upcoming: [], stale: false },
  },
};

export const Stale: Story = {
  args: { activity: { phase: "ready", summary: summary(SECTIONS, 2, 1), stale: true } },
};

export const Offline: Story = { args: { phase: "offline" } };

export const OldServer: Story = { args: { phase: "unsupported" } };
