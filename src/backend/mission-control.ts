import type { WorkflowGraph } from "@openbot/contracts/ipc";
import {
  MISSION_PAGE_LIMIT,
  MISSION_SECTION_PREVIEW,
  MISSION_SECTIONS,
  MISSION_TITLE_LIMIT,
  type MissionRoutineRow,
  type MissionRow,
  type MissionSection,
  type MissionSource,
  type MissionSummary,
  type MissionSummaryInput,
  type MissionTaskRow,
  type MissionTurnRow,
  type MissionWorkflowRow,
} from "@openbot/contracts/team-protocol/mission-control-v1";
import { createOpenBotLogger } from "@openbot/logging";
import { calendarDayBounds, calendarDayOf } from "@openbot/team-client/routine-calendar-dates";
import { Effect } from "effect";
import { type ListCursorInvalid, listPage, listScope, readListCursor } from "./list-page";
import type { WorkflowsHandle } from "./workflows/workflows";

const logger = createOpenBotLogger("mission-control");

const SECTION_BYTES = 32_000;

export interface MissionDay {
  start: Date;
  end: Date;
}

export interface MissionTask {
  row: MissionTaskRow;
  routineId: string | null;
  workflowId: string | null;
}

export interface MissionRuns<Row> {
  rows: Row[];
  recentOnly: boolean;
}

export interface MissionSources {
  turns: Effect.Effect<readonly MissionTurnRow[], unknown>;
  tasks: Effect.Effect<readonly MissionTask[], unknown> | null;
  workflows: ((day: MissionDay) => Effect.Effect<MissionRuns<MissionWorkflowRow>, unknown>) | null;
  routines: (day: MissionDay) => Effect.Effect<MissionRuns<MissionRoutineRow>, unknown>;
}

export interface MissionReader {
  serverId: string;
  personId: string;
}

interface SectionRule {
  shows: readonly MissionSource[];
  compares: readonly MissionSource[];
}

const SECTION_RULES: Record<MissionSection, SectionRule> = {
  active: { shows: ["turns", "tasks", "workflows"], compares: [] },
  queue: { shows: ["tasks"], compares: [] },
  problems: { shows: ["tasks", "workflows", "routines"], compares: [] },
  workflowResults: { shows: ["workflows"], compares: [] },
  routineResults: { shows: ["routines"], compares: [] },
  taskResults: { shows: ["tasks"], compares: ["workflows", "routines"] },
};

const OPEN_WORKFLOW_STATES: ReadonlySet<string> = new Set(["running", "approval", "stopping"]);

const NO_RUNS = { rows: [], recentOnly: false };

export type MayReadRun = (graph: WorkflowGraph, stepAgentIds: readonly string[]) => boolean;

export const missionWorkflowRuns = Effect.fn("MissionControl.workflowRuns")(function* (
  workflows: Pick<WorkflowsHandle, "listWithGraphs" | "runActivity">,
  mayRead: MayReadRun,
  day: MissionDay,
) {
  const titles = new Map(
    (yield* workflows.listWithGraphs())
      .filter(({ graph, needsNewerApp }) => !needsNewerApp && mayRead(graph, []))
      .map(({ summary }) => [summary.id, summary.title]),
  );
  const { runs, recentOnly } = yield* workflows.runActivity({
    workflowIds: [...titles.keys()],
    endedFrom: day.start.toISOString(),
    endedBefore: day.end.toISOString(),
    mayRead,
  });
  const rows = runs.map(
    (run): MissionWorkflowRow => ({
      kind: "workflow",
      id: run.id,
      workflowId: run.workflowId,
      title: (titles.get(run.workflowId) ?? "").slice(0, MISSION_TITLE_LIMIT),
      number: run.number,
      state: run.state,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
    }),
  );
  return { rows, recentOnly };
});

function eventTime(row: MissionRow): string {
  switch (row.kind) {
    case "turn":
      return row.startedAt ?? "";
    case "task":
      return row.updatedAt;
    case "workflow":
      return row.endedAt ?? row.startedAt;
    case "routine":
      return row.state === "succeeded" ? row.scheduledFor : row.updatedAt;
  }
}

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

function newestFirst(left: MissionRow, right: MissionRow): number {
  return (
    compareText(eventTime(right), eventTime(left)) ||
    compareText(left.kind, right.kind) ||
    compareText(left.id, right.id)
  );
}

function withoutLinkedTasks(
  tasks: readonly MissionTask[],
  runs: readonly (MissionWorkflowRow | MissionRoutineRow)[],
): MissionTaskRow[] {
  const linked = new Set(runs.map((run) => (run.kind === "workflow" ? run.workflowId : run.routineId)));
  return tasks
    .filter(
      ({ routineId, workflowId }) => !(routineId && linked.has(routineId)) && !(workflowId && linked.has(workflowId)),
    )
    .map((task) => task.row);
}

export const readMissionSummary = Effect.fn("MissionControl.read")(function* (
  sources: MissionSources,
  reader: MissionReader,
  input: MissionSummaryInput,
  now: Date = new Date(),
): Effect.fn.Return<MissionSummary, ListCursorInvalid> {
  const { timeZone, section } = input;
  const date = calendarDayOf(now, timeZone);
  const day = calendarDayBounds(date, timeZone);
  const scopeOf = (name: MissionSection) =>
    listScope([reader.serverId, reader.personId, name, timeZone, day.start.toISOString()]);
  const cursor = section ? yield* readListCursor(input.cursor, scopeOf(section)) : null;

  const sections = section ? [section] : MISSION_SECTIONS;
  const wanted = new Set<MissionSource>(
    sections.flatMap((name) => [...SECTION_RULES[name].shows, ...SECTION_RULES[name].compares]),
  );
  const failed = new Set<MissionSource>();
  const read = <A>(source: MissionSource, operation: Effect.Effect<A, unknown>, otherwise: A): Effect.Effect<A> =>
    operation.pipe(
      Effect.catchCause(() =>
        Effect.sync(() => {
          failed.add(source);
          logger.warn("An activity source did not answer.", { source });
          return otherwise;
        }),
      ),
    );

  const turns = yield* read("turns", sources.turns, []);
  const tasks = sources.tasks ? yield* read("tasks", sources.tasks, []) : [];
  const workflows =
    sources.workflows && wanted.has("workflows") ? yield* read("workflows", sources.workflows(day), NO_RUNS) : NO_RUNS;
  const routines = wanted.has("routines") ? yield* read("routines", sources.routines(day), NO_RUNS) : NO_RUNS;

  const tasksIn = (...states: MissionTaskRow["state"][]) => tasks.filter(({ row }) => states.includes(row.state));
  const running = tasksIn("running").map((task) => task.row);
  const queued = tasksIn("queued").map((task) => task.row);
  const taskThreads = new Set(tasks.map((task) => task.row.threadId));
  const mainTurns = turns.filter((turn) => !taskThreads.has(turn.threadId));
  const failedRuns = workflows.rows.filter((run) => run.state === "failed");
  const doneRuns = workflows.rows.filter((run) => run.state === "done");
  const routineProblems = routines.rows.filter((run) => run.state !== "succeeded");
  const routineResults = routines.rows.filter((run) => run.state === "succeeded");
  const rowsOf = (name: MissionSection): MissionRow[] => {
    switch (name) {
      case "active":
        return [...mainTurns, ...running, ...workflows.rows.filter((run) => OPEN_WORKFLOW_STATES.has(run.state))];
      case "queue":
        return queued;
      case "problems": {
        const runs = [...failedRuns, ...routineProblems];
        return [...withoutLinkedTasks(tasksIn("failed", "interrupted"), runs), ...runs];
      }
      case "workflowResults":
        return doneRuns;
      case "routineResults":
        return routineResults;
      case "taskResults":
        return withoutLinkedTasks(tasksIn("completed"), [...doneRuns, ...routineResults]);
    }
  };

  const summary: MissionSummary = {
    observedAt: now.toISOString(),
    timeZone,
    day: { date, start: day.start.toISOString(), end: day.end.toISOString() },
    counts: {
      activeAgents:
        !sources.tasks || failed.has("turns") || failed.has("tasks")
          ? null
          : new Set([...turns, ...running].map((row) => row.agentId)).size,
      queuedTasks: !sources.tasks || failed.has("tasks") ? null : queued.length,
    },
    sections: {},
    failedSources: [...failed],
  };
  for (const name of sections) {
    const shows = SECTION_RULES[name].shows.filter((source) => sources[source] !== null);
    if (shows.length === 0) continue;
    const complete = !shows.some((source) => failed.has(source));
    const { items, nextCursor, restarted } = listPage(rowsOf(name).sort(newestFirst), {
      scope: scopeOf(name),
      state: String(complete),
      cursor,
      limit: section ? (input.limit ?? MISSION_PAGE_LIMIT) : MISSION_SECTION_PREVIEW,
      maxBytes: SECTION_BYTES,
      key: (row) => `${row.kind}:${row.id}`,
    });
    summary.sections[name] = {
      rows: items,
      nextCursor,
      restarted,
      complete,
      recentOnly:
        name !== "active" &&
        ((shows.includes("workflows") && workflows.recentOnly) || (shows.includes("routines") && routines.recentOnly)),
    };
  }
  return summary;
});
