import type { AgentTask, OpenBotDesktopApi } from "@openbot/contracts/ipc";
import {
  MISSION_PAGE_LIMIT,
  MISSION_SECTION_PREVIEW,
  MISSION_SECTIONS,
  type MissionRow,
  type MissionSection,
  type MissionSectionPage,
  type MissionTaskRow,
  type MissionWorkflowRow,
} from "@openbot/contracts/team-protocol/mission-control-v1";
import { calendarDayBounds, calendarDayOf } from "@openbot/team-client/routine-calendar-dates";

const MINUTE = 60_000;

function taskRow(task: AgentTask): MissionTaskRow[] {
  const state = task.state === "idle" ? task.outcome : task.state;
  if (state === null || state === "closed") return [];
  const { id, agentId, threadId, title, hold, activeTurnId, updatedAt } = task;
  return [{ kind: "task", id, agentId, threadId, title, state, hold, turnId: activeTurnId, updatedAt }];
}

function sampleRun(
  now: number,
  number: number,
  title: string,
  state: MissionWorkflowRow["state"],
  minutesAgo: number,
): MissionWorkflowRow {
  const ended = state === "done" || state === "failed";
  return {
    kind: "workflow",
    id: `preview-run-${number}`,
    workflowId: `preview-workflow-${number}`,
    title,
    number,
    state,
    startedAt: new Date(now - (minutesAgo + 2) * MINUTE).toISOString(),
    endedAt: ended ? new Date(now - minutesAgo * MINUTE).toISOString() : null,
  };
}

export function mockMissionControl(
  agentIds: () => readonly string[],
  tasksOf: (agentId: string) => readonly AgentTask[],
): OpenBotDesktopApi["missionControl"] {
  return {
    summary: async ({ timeZone, section, cursor, limit }) => {
      const now = Date.now();
      const ids = agentIds();
      const tasks = ids.flatMap((agentId) => tasksOf(agentId).flatMap(taskRow));
      const inState = (...states: MissionTaskRow["state"][]) => tasks.filter((task) => states.includes(task.state));
      const [first] = ids;
      const rows: Record<MissionSection, MissionRow[]> = {
        active: [...inState("running"), sampleRun(now, 3, "Weekly report", "approval", 8)],
        queue: inState("queued"),
        problems: [...inState("failed", "interrupted"), sampleRun(now, 2, "Import contacts", "failed", 40)],
        workflowResults: [sampleRun(now, 1, "Sales digest", "done", 95)],
        routineResults: first
          ? [
              {
                kind: "routine",
                id: "preview-routine-run",
                routineId: "preview-routine",
                owner: { kind: "agent", agentId: first },
                title: "Daily checks",
                state: "succeeded",
                scheduledFor: new Date(now - 120 * MINUTE).toISOString(),
                updatedAt: new Date(now - 118 * MINUTE).toISOString(),
              },
            ]
          : [],
        taskResults: inState("completed"),
      };
      const offset = Number(cursor ?? 0);
      const size = section ? (limit ?? MISSION_PAGE_LIMIT) : MISSION_SECTION_PREVIEW;
      const page = (name: MissionSection): MissionSectionPage => ({
        rows: rows[name].slice(offset, offset + size),
        nextCursor: offset + size < rows[name].length ? String(offset + size) : null,
        restarted: false,
        complete: true,
        recentOnly: false,
      });
      const date = calendarDayOf(new Date(now), timeZone);
      const day = calendarDayBounds(date, timeZone);
      return {
        observedAt: new Date(now).toISOString(),
        timeZone,
        day: { date, start: day.start.toISOString(), end: day.end.toISOString() },
        counts: {
          activeAgents: new Set(inState("running").map((task) => task.agentId)).size,
          queuedTasks: rows.queue.length,
        },
        sections: Object.fromEntries((section ? [section] : MISSION_SECTIONS).map((name) => [name, page(name)])),
        failedSources: [],
      };
    },
  };
}
