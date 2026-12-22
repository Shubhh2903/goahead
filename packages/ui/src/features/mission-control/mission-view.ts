import type {
  MissionHold,
  MissionRow,
  MissionSection,
  MissionSectionPage,
  MissionSummary,
} from "@openbot/contracts/team-protocol/mission-control-v1";
import type { AppTextKey } from "@openbot/i18n";
import type { UpcomingRoutine } from "@openbot/team-client/upcoming-routines";
import type { AgentProfile } from "@openbot/ui/data";

export type MissionPhase = "loading" | "ready" | "failed" | "offline" | "unsupported";
export type MissionListId = MissionSection | "upcoming";
export type MissionPart = "activity" | "calendar";

export interface MissionActivityView {
  phase: "loading" | "ready" | "failed";
  summary: MissionSummary | null;
  stale: boolean;
}

export interface MissionCalendarView {
  phase: "loading" | "ready" | "failed";
  upcoming: readonly UpcomingRoutine[];
  stale: boolean;
}

export interface MissionListView {
  section: MissionSection;
  phase: "loading" | "ready" | "failed";
  page: MissionSectionPage | null;
  loadingMore: boolean;
  stale: boolean;
}

export interface MissionPlace {
  key: string;
  index: number;
  scroll: number;
}

export interface MissionNames {
  agent: (agentId: string) => AgentProfile | undefined;
  thread: (agentId: string, threadId: string) => string;
  channel: (channelId: string) => string | undefined;
}

export type MissionItem = MissionRow | ({ kind: "upcoming"; id: string } & UpcomingRoutine);

export const missionPart = (list: MissionListId): MissionPart => (list === "upcoming" ? "calendar" : "activity");

export function upcomingItem(routine: UpcomingRoutine): MissionItem {
  return { kind: "upcoming", id: routine.routineId, ...routine };
}

export const missionItemKey = (list: MissionListId, item: MissionItem) => `${list}:${item.kind}:${item.id}`;

export const MISSION_LIST_LABELS = {
  active: "missionControl.section.active",
  queue: "missionControl.section.queue",
  problems: "missionControl.section.problems",
  workflowResults: "missionControl.section.workflowResults",
  routineResults: "missionControl.section.routineResults",
  taskResults: "missionControl.section.taskResults",
  upcoming: "missionControl.section.upcoming",
} as const satisfies Record<MissionListId, AppTextKey>;

export const MISSION_STATE_LABELS = {
  running: "missionControl.state.running",
  queued: "missionControl.state.queued",
  failed: "missionControl.state.failed",
  interrupted: "missionControl.state.interrupted",
  completed: "missionControl.state.completed",
  approval: "missionControl.state.approval",
  stopping: "missionControl.state.stopping",
  done: "missionControl.state.done",
  "needs-attention": "missionControl.state.needsAttention",
  succeeded: "missionControl.state.succeeded",
  scheduled: "missionControl.state.scheduled",
} as const satisfies Record<string, AppTextKey>;

export type MissionItemState = keyof typeof MISSION_STATE_LABELS;

export const MISSION_HOLD_LABELS = {
  "task-limit": "missionControl.hold.taskLimit",
  "agent-restarting": "conversation.threads.hold.agentRestarting",
  "usage-limit": "conversation.threads.hold.usageLimit",
  "server-busy": "conversation.threads.hold.serverBusy",
  "agent-busy": "conversation.threads.hold.agentBusy",
  "one-turn": "conversation.threads.hold.oneTurn",
  "sign-in": "conversation.threads.hold.signIn",
} as const satisfies Record<MissionHold, AppTextKey>;

export function missionItemState(item: MissionItem): MissionItemState {
  if (item.kind === "turn") return "running";
  return item.kind === "upcoming" ? "scheduled" : item.state;
}

type MissionTimeLabel =
  | "missionControl.time.started"
  | "missionControl.time.updated"
  | "missionControl.time.ended"
  | "missionControl.time.scheduled";

export function missionItemTime(item: MissionItem): { at: string; label: MissionTimeLabel } | null {
  switch (item.kind) {
    case "turn":
      return item.startedAt === null ? null : { at: item.startedAt, label: "missionControl.time.started" };
    case "task":
      return { at: item.updatedAt, label: "missionControl.time.updated" };
    case "workflow":
      return item.endedAt === null
        ? { at: item.startedAt, label: "missionControl.time.started" }
        : { at: item.endedAt, label: "missionControl.time.ended" };
    case "routine":
      return { at: item.scheduledFor, label: "missionControl.time.scheduled" };
    case "upcoming":
      return { at: item.at, label: "missionControl.time.scheduled" };
  }
}

export const MISSION_OPEN_LABELS = {
  turn: "missionControl.open.chat",
  task: "missionControl.open.task",
  workflow: "missionControl.open.run",
  routine: "missionControl.open.schedule",
  upcoming: "missionControl.open.schedule",
} as const satisfies Record<MissionItem["kind"], AppTextKey>;

export function keepHeldPlaces<Item>(
  before: readonly string[],
  items: readonly Item[],
  keyOf: (item: Item) => string,
  held: (key: string) => boolean,
): Item[] {
  const result = [...items];
  before.forEach((key, index) => {
    if (!held(key)) return;
    const at = result.findIndex((item) => keyOf(item) === key);
    if (at >= 0) result.splice(index, 0, ...result.splice(at, 1));
  });
  return result;
}
