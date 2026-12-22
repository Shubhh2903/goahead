import { isDynamicRecord, isNumber, isOneOf, isString } from "../runtime-values";
import {
  type AdminDecoder,
  adminRoute,
  boolean,
  count,
  fields,
  identifier,
  list,
  nullable,
  type OptionalRouteCodec,
  oneOf,
  string,
  variant,
} from "./admin-wire";

export const MISSION_CONTROL_CAPABILITY = "mission-control-v1";

export const MISSION_CONTROL_ROUTES = {
  summary: "/v1/mission-control/summary",
} as const;

export const MISSION_SECTIONS = [
  "active",
  "queue",
  "problems",
  "workflowResults",
  "routineResults",
  "taskResults",
] as const;
export type MissionSection = (typeof MISSION_SECTIONS)[number];

export const MISSION_SOURCES = ["turns", "tasks", "workflows", "routines"] as const;
export type MissionSource = (typeof MISSION_SOURCES)[number];

export const MISSION_TASK_STATES = ["running", "queued", "failed", "interrupted", "completed"] as const;
export type MissionTaskState = (typeof MISSION_TASK_STATES)[number];

export const MISSION_HOLDS = [
  "task-limit",
  "agent-restarting",
  "usage-limit",
  "server-busy",
  "agent-busy",
  "one-turn",
  "sign-in",
] as const;
export type MissionHold = (typeof MISSION_HOLDS)[number];

export const MISSION_WORKFLOW_STATES = ["running", "approval", "stopping", "failed", "done"] as const;
export type MissionWorkflowState = (typeof MISSION_WORKFLOW_STATES)[number];

export const MISSION_ROUTINE_STATES = ["needs-attention", "failed", "interrupted", "succeeded"] as const;
export type MissionRoutineState = (typeof MISSION_ROUTINE_STATES)[number];

export const MISSION_SECTION_PREVIEW = 5;
export const MISSION_PAGE_LIMIT = 25;
export const MISSION_TITLE_LIMIT = 200;
const CURSOR_LIMIT = 200;
const TIME_ZONE_LIMIT = 64;
const TIME_LIMIT = 64;

export interface MissionTurnRow {
  kind: "turn";
  id: string;
  agentId: string;
  threadId: string;
  startedAt: string | null;
}

export interface MissionTaskRow {
  kind: "task";
  id: string;
  agentId: string;
  threadId: string;
  title: string;
  state: MissionTaskState;
  hold: MissionHold | null;
  turnId: string | null;
  updatedAt: string;
}

export interface MissionWorkflowRow {
  kind: "workflow";
  id: string;
  workflowId: string;
  title: string;
  number: number;
  state: MissionWorkflowState;
  startedAt: string;
  endedAt: string | null;
}

export type MissionRoutineOwner = { kind: "agent"; agentId: string } | { kind: "channel"; channelId: string };

export interface MissionRoutineRow {
  kind: "routine";
  id: string;
  routineId: string;
  owner: MissionRoutineOwner;
  title: string;
  state: MissionRoutineState;
  scheduledFor: string;
  updatedAt: string;
}

export type MissionRow = MissionTurnRow | MissionTaskRow | MissionWorkflowRow | MissionRoutineRow;

export interface MissionSectionPage {
  rows: MissionRow[];
  nextCursor: string | null;
  restarted: boolean;
  complete: boolean;
  recentOnly: boolean;
}

export interface MissionSummaryInput {
  timeZone: string;
  section?: MissionSection;
  cursor?: string;
  limit?: number;
}

export interface MissionSummary {
  observedAt: string;
  timeZone: string;
  day: { date: string; start: string; end: string };
  counts: { activeAgents: number | null; queuedTasks: number | null };
  sections: Partial<Record<MissionSection, MissionSectionPage>>;
  failedSources: MissionSource[];
}

const time = string(TIME_LIMIT);
const title = string(MISSION_TITLE_LIMIT);

const pageLimit: AdminDecoder = (value) => {
  if (!isNumber(value) || !Number.isSafeInteger(value) || value < 1 || value > MISSION_PAGE_LIMIT)
    throw new Error("Invalid mission control page limit.");
  return value;
};

const row = variant({
  turn: fields({
    kind: oneOf("turn"),
    id: identifier,
    agentId: identifier,
    threadId: identifier,
    startedAt: nullable(time),
  }),
  task: fields({
    kind: oneOf("task"),
    id: identifier,
    agentId: identifier,
    threadId: identifier,
    title,
    state: oneOf(...MISSION_TASK_STATES),
    hold: nullable(oneOf(...MISSION_HOLDS)),
    turnId: nullable(identifier),
    updatedAt: time,
  }),
  workflow: fields({
    kind: oneOf("workflow"),
    id: identifier,
    workflowId: identifier,
    title,
    number: count,
    state: oneOf(...MISSION_WORKFLOW_STATES),
    startedAt: time,
    endedAt: nullable(time),
  }),
  routine: fields({
    kind: oneOf("routine"),
    id: identifier,
    routineId: identifier,
    owner: variant({
      agent: fields({ kind: oneOf("agent"), agentId: identifier }),
      channel: fields({ kind: oneOf("channel"), channelId: identifier }),
    }),
    title,
    state: oneOf(...MISSION_ROUTINE_STATES),
    scheduledFor: time,
    updatedAt: time,
  }),
});

const sectionPage = fields({
  rows: list(row, MISSION_PAGE_LIMIT),
  nextCursor: nullable(string(CURSOR_LIMIT)),
  restarted: boolean,
  complete: boolean,
  recentOnly: boolean,
});

const input = fields(
  { timeZone: string(TIME_ZONE_LIMIT) },
  { section: oneOf(...MISSION_SECTIONS), cursor: string(CURSOR_LIMIT), limit: pageLimit },
);

const summary = fields({
  observedAt: time,
  timeZone: string(TIME_ZONE_LIMIT),
  day: fields({ date: string(10), start: time, end: time }),
  counts: fields({ activeAgents: nullable(count), queuedTasks: nullable(count) }),
  sections: fields(
    {},
    {
      active: sectionPage,
      queue: sectionPage,
      problems: sectionPage,
      workflowResults: sectionPage,
      routineResults: sectionPage,
      taskResults: sectionPage,
    },
  ),
  failedSources: list(oneOf(...MISSION_SOURCES), MISSION_SOURCES.length),
});

export const MISSION_CONTROL_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [MISSION_CONTROL_ROUTES.summary, adminRoute(input, summary)],
]);

function isTimeZoneName(value: string): boolean {
  if (!/^[A-Za-z]/u.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function parseMissionSummaryInput(value: unknown): MissionSummaryInput {
  input(value);
  if (!isDynamicRecord(value) || !isString(value.timeZone) || !isTimeZoneName(value.timeZone))
    throw new Error("Invalid mission control request.");
  const section = isOneOf(MISSION_SECTIONS, value.section) ? value.section : undefined;
  if (section === undefined && (value.cursor !== undefined || value.limit !== undefined))
    throw new Error("A mission control page needs a section.");
  return {
    timeZone: value.timeZone,
    ...(section ? { section } : {}),
    ...(isString(value.cursor) ? { cursor: value.cursor } : {}),
    ...(isNumber(value.limit) ? { limit: value.limit } : {}),
  };
}

function isMissionSummary(value: unknown): value is MissionSummary {
  summary(value);
  return isDynamicRecord(value) && isDynamicRecord(value.sections);
}

export function decodeMissionSummary(value: unknown): MissionSummary {
  if (!isMissionSummary(value)) throw new Error("Invalid mission control summary.");
  return value;
}

export function decodeOptionalMissionSummary(value: unknown): MissionSummary | null {
  return value === null ? null : decodeMissionSummary(value);
}
