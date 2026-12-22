import type {
  MissionHold,
  MissionRoutineState,
  MissionRow,
  MissionSection,
  MissionTaskState,
} from "@openbot/contracts/team-protocol/mission-control-v1";
import type { AppFormat, MobileTextKey, MobileTranslate } from "@openbot/i18n/mobile";
import { HOLD_TEXT, OUTCOME_TEXT } from "@/features/servers/model/agent-task-text";
import { RUN_STATUS_LABEL } from "@/features/workflows/model/workflow-steps";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";

export const SECTION_TITLE = {
  active: "mobile.server.mission.section.active",
  queue: "mobile.server.mission.section.queue",
  problems: "mobile.server.mission.section.problems",
  workflowResults: "mobile.server.mission.section.workflowResults",
  routineResults: "mobile.server.mission.section.routineResults",
  taskResults: "mobile.server.mission.section.taskResults",
} as const satisfies Record<MissionSection, MobileTextKey>;

export const SECTION_EMPTY = {
  active: "mobile.server.mission.empty.active",
  queue: "mobile.server.mission.empty.queue",
  problems: "mobile.server.mission.empty.problems",
  workflowResults: "mobile.server.mission.empty.workflowResults",
  routineResults: "mobile.server.mission.empty.routineResults",
  taskResults: "mobile.server.mission.empty.taskResults",
} as const satisfies Record<MissionSection, MobileTextKey>;

const SECTION_NOTE: Partial<Record<MissionSection, MobileTextKey>> = {
  routineResults: "mobile.server.mission.note.routineResults",
  taskResults: "mobile.server.mission.note.taskResults",
};

const TASK_STATE = {
  ...OUTCOME_TEXT,
  running: "mobile.server.threads.state.running",
  queued: "mobile.server.threads.state.queued",
} as const satisfies Record<MissionTaskState, MobileTextKey>;

const ROUTINE_STATE = {
  "needs-attention": "mobile.server.mission.routine.needsAttention",
  failed: "mobile.server.mission.routine.failed",
  interrupted: "mobile.server.mission.routine.interrupted",
  succeeded: "mobile.server.mission.routine.succeeded",
} as const satisfies Record<MissionRoutineState, MobileTextKey>;

const TASK_HOLD = {
  ...HOLD_TEXT,
  "task-limit": "mobile.server.mission.hold.taskLimit",
} as const satisfies Record<MissionHold, MobileTextKey>;

export function sectionNote(section: MissionSection, recentOnly: boolean, t: MobileTranslate): string | undefined {
  const note = SECTION_NOTE[section];
  const parts = [...(note ? [t(note)] : []), ...(recentOnly ? [t("mobile.server.mission.note.recentOnly")] : [])];
  return parts.length > 0 ? parts.join(" ") : undefined;
}

export function rowHold(row: MissionRow, t: MobileTranslate): string | undefined {
  return row.kind === "task" && row.state === "queued" && row.hold ? t(TASK_HOLD[row.hold]) : undefined;
}

function rowState(row: MissionRow, t: MobileTranslate): string {
  switch (row.kind) {
    case "turn":
      return t("mobile.server.mission.mainChat");
    case "task":
      return t(TASK_STATE[row.state]);
    case "workflow":
      return `${t("mobile.workflow.run.title", { number: row.number })} · ${t(RUN_STATUS_LABEL[row.state])}`;
    case "routine":
      return t(ROUTINE_STATE[row.state]);
  }
}

function rowTime(row: MissionRow, t: MobileTranslate, format: AppFormat): string {
  const time = (value: string) => formatUpdatedAt(value, format);
  switch (row.kind) {
    case "turn":
      return row.startedAt
        ? t("mobile.server.mission.time.started", { time: time(row.startedAt) })
        : t("mobile.server.mission.time.unknown");
    case "task":
      return t("mobile.server.mission.time.updated", { time: time(row.updatedAt) });
    case "workflow":
      return row.endedAt
        ? t("mobile.server.mission.time.ended", { time: time(row.endedAt) })
        : t("mobile.server.mission.time.started", { time: time(row.startedAt) });
    case "routine":
      return t("mobile.server.mission.time.scheduled", { time: time(row.scheduledFor) });
  }
}

export function rowDetail(row: MissionRow, owner: string | null, t: MobileTranslate, format: AppFormat): string {
  return [owner, rowState(row, t), rowTime(row, t, format)].filter(Boolean).join(" · ");
}
