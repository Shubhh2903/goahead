import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentAccessChange, WorkflowGraph, WorkflowNode } from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { TEAM_APP_VERSION_HEADER, TEAM_PROTOCOL_VERSION_HEADER } from "@openbot/contracts/team-protocol";
import { AGENT_ACCESS_CODECS, AGENT_ACCESS_ROUTES } from "@openbot/contracts/team-protocol/agent-access-v1";
import { teamCapabilitiesForProtocol, teamCapabilityHeaders } from "@openbot/contracts/team-protocol/current";
import {
  decodeMissionSummary,
  MISSION_CONTROL_CAPABILITY,
  MISSION_CONTROL_CODECS,
  MISSION_CONTROL_ROUTES,
  type MissionSection,
  type MissionSummary,
  type MissionSummaryInput,
} from "@openbot/contracts/team-protocol/mission-control-v1";
import { TEAM_PROTOCOL_V10 } from "@openbot/contracts/team-protocol/v10";
import { calendarDayBounds, calendarDayOf } from "@openbot/team-client/routine-calendar-dates";
import { plugin } from "bun";
import { Effect } from "effect";
import { ACTIVE_TURNS_OF_THREADS, STARTS_OF_TURNS } from "../src/backend/agent/main-turns";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { AgentService } from "../src/backend/agent-service";
import { AgentStore } from "../src/backend/agent-store";
import { AgentThreadStore, OPEN_THREADS_OF_AGENTS } from "../src/backend/agent-threads/agent-thread-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { ListCursorInvalid } from "../src/backend/list-page";
import { MailboxStore } from "../src/backend/mailbox-store";
import { type MissionSources, missionWorkflowRuns, readMissionSummary } from "../src/backend/mission-control";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { ROUTINE_RUNS_READ_PER_ROUTINE, routineActivitySql } from "../src/backend/routine-store";
import { ROUTINE_TABLES } from "../src/backend/routine-tables";
import { SidebarLayoutStore } from "../src/backend/sidebar-layout-store";
import { WorkflowGitHubStore } from "../src/backend/workflows/workflow-github-store";
import {
  ENDED_RUN_ACTIVITY,
  OLDER_RUN_EXISTS,
  OPEN_RUN_ACTIVITY,
  RUNS_READ_PER_WORKFLOW,
  WorkflowRunStore,
} from "../src/backend/workflows/workflow-run-store";
import { WorkflowStore } from "../src/backend/workflows/workflow-store";
import { workflowScheduleDueAt } from "../src/backend/workflows/workflow-triggers";
import { createWorkflows, type WorkflowsHandle } from "../src/backend/workflows/workflows";
import type { TeamApiBrowser } from "../src/main/team-api/dependencies";

const OUT = resolve(import.meta.dirname, "../.openbot-build/mission-control-e2e");
const HOST_VERSION = "0.0.0-e2e";
const OWNER = { username: "owner-user", password: "owner-password-123" };
const MEMBER = { username: "member-user", password: "member-password-123" };
const STEP_DEADLINE_MS = 30_000;
const PROTOCOL = TEAM_PROTOCOL_V10;

plugin({
  name: "mission-control-electron-boundary",
  setup(build) {
    class Inert {}
    build.module("electron", () => ({
      loader: "object",
      exports: {
        app: { getPath: () => tmpdir(), getVersion: () => HOST_VERSION, isPackaged: false, on: () => undefined },
        BrowserWindow: Object.assign(class extends Inert {}, { getAllWindows: () => [] }),
        MessageChannelMain: class extends Inert {},
        Notification: Object.assign(class extends Inert {}, { isSupported: () => false }),
        clipboard: {},
        dialog: {},
        ipcMain: { handle: () => undefined, removeHandler: () => undefined, on: () => undefined },
        nativeImage: {},
        net: {},
        powerMonitor: { on: () => undefined },
        safeStorage: { isEncryptionAvailable: () => false },
        screen: {},
        session: {},
        shell: { openExternal: async () => undefined },
        systemPreferences: {},
        webContents: { getAllWebContents: () => [] },
      },
    }));
  },
});

const { TeamApiServer } = await import("../src/main/team-api-server");
const { AGENT_ACCESS_FILE, AgentAccessStore } = await import("../src/main/agent-access-store");
const { TeamStore } = await import("../src/main/team-store");

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: { passed: boolean; unverified: string[]; steps: Step[] } = {
  passed: false,
  unverified: ["Desktop, web and phone screens: this check covers the host and its Team API."],
  steps: [],
};

async function step<T>(
  name: string,
  run: () => Promise<T>,
  summarize: (value: T) => unknown = (value) => value,
): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error(`No result within ${STEP_DEADLINE_MS} ms.`)), STEP_DEADLINE_MS);
      }),
    ]);
    report.steps.push({ name, passed: true, detail: summarize(value) });
    return value;
  } catch (error) {
    report.steps.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown, label: string): JsonObject {
  assert.ok(isRecord(value), `${label} is not an object.`);
  return value;
}

function text(value: unknown, label: string): string {
  assert.equal(typeof value, "string", `${label} is not text.`);
  return String(value);
}

const unused = () => Effect.die(new Error("Not used by this check."));
const agentBrowser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};
const teamBrowser: TeamApiBrowser = {
  listTabs: () => [],
  getControlState: () => ({ sessions: [] }),
  open: unused,
  activate: unused,
  navigate: unused,
  reload: unused,
  stop: unused,
  answerPermission: unused,
  takeUserControl: unused,
  startTeach: unused,
  stopTeach: () => [],
  releaseUserControl: () => {},
  releaseUserControlHeldBy: () => {},
  releaseUserControlRefused: () => {},
  close: unused,
  capturePreview: unused,
  setVisible: unused,
  getDisplayState: () => ({ tabs: [], activeTabId: null }),
  loadUrl: unused,
  isPrivate: () => false,
  startView: unused,
  dispatchViewInput: unused,
  copyViewSelection: unused,
  answerViewDialog: unused,
  importSignIn: unused,
  answerHttpSignIn: unused,
  changeElementNotes: unused,
  takeElementNotes: unused,
};

const root = await mkdtemp(join(tmpdir(), "openbot-mission-control-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
writeFileSync(
  fakeCodex,
  `#!/usr/bin/env node
if (process.argv.includes("--version")) { process.stdout.write("codex-cli 99.0.0\\n"); process.exit(0); }
process.stdin.on("end", () => process.exit(0));
setInterval(() => {}, 1000);
`,
  { mode: 0o755 },
);
process.env.OPENBOT_CODEX_PATH = fakeCodex;
process.env.CODEX_HOME = join(home, ".codex");

let failing: "turns" | "tasks" | "workflows" | "routines" | null = null;
let deliveryStatus: "completed" | "running" = "completed";

interface Host {
  database: OpenBotDatabase;
  agents: AgentService;
  mailbox: MailboxStore;
  agentStore: AgentStore;
  workflows: WorkflowsHandle;
  server: InstanceType<typeof TeamApiServer>;
  team: InstanceType<typeof TeamStore>;
  port: number;
}

let host: Host | null = null;

async function startHost(): Promise<Host> {
  mkdirSync(userData, { recursive: true });
  const database = new OpenBotDatabase(userData);
  const agentStore = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, agentStore.sharedRoot, agentStore.database);
  const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
  const team = new TeamStore(join(userData, "openbot-team-server-v2.json"));
  const access = new AgentAccessStore(join(userData, AGENT_ACCESS_FILE));
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(agentStore.initialize());
  await runCauseEffect(mailbox.initialize());
  await runCauseEffect(team.initialize());
  assert.equal(await runCauseEffect(access.load()), true, "The roles file did not load.");
  if (!team.getIdentity()) await runCauseEffect(team.configure("E2E Host", OWNER.username, OWNER.password));
  const agents = new AgentService({ store: agentStore, mailbox, browser: agentBrowser, sidebarLayout: sidebar });
  const missionReads = agents.missionReads.bind(agents);
  agents.missionReads = (agentIds, channelIds) => {
    const reads = missionReads(agentIds, channelIds);
    const broken = Effect.fail(new Error("Private database text."));
    return {
      turns: failing === "turns" ? broken : reads.turns,
      tasks: failing === "tasks" ? broken : reads.tasks,
      routines: failing === "routines" ? () => broken : reads.routines,
    };
  };
  const workflows = await Effect.runPromise(
    createWorkflows({
      store: new WorkflowStore({ database, nextDueAt: workflowScheduleDueAt(() => "UTC") }),
      runs: new WorkflowRunStore({ database }),
      github: new WorkflowGitHubStore({ database }),
      githubApp: () => null,
      delivery: (deliveryId) => ({ status: deliveryStatus, turnId: `turn-${deliveryId}`, error: null }),
      turnAnswer: () => "Done.",
      sendHandoff: ({ idempotencyKey }) => Effect.succeed(`delivery-${idempotencyKey}`),
      stopDelivery: () => Effect.void,
      generateText: () => Effect.fail({ message: "No model step runs in this check." }),
      notify: () => {},
      connectionOn: () => false,
      post: () => Effect.succeed({ posted: true as const }),
      changed: (workflowId) => agents.notifyWorkflowsChanged(workflowId),
      rearm: () => {},
      timezone: () => "UTC",
    }),
  );
  const server = new TeamApiServer({
    store: team,
    agents,
    mailbox,
    browser: teamBrowser,
    sidebarLayout: sidebar,
    appVersion: HOST_VERSION,
    hiddenAgents: agents,
    agentAccess: access,
    channels: agents.channels,
    workflows: {
      ...workflows,
      rotateWorkflowSecret: unused,
      runActivity: (input) => (failing === "workflows" ? unused() : workflows.runActivity(input)),
    },
  });
  const port = await Effect.runPromise(server.start());
  return { database, agents, mailbox, agentStore, workflows, server, team, port };
}

async function stopHost(): Promise<void> {
  if (!host) return;
  const stopping = host;
  host = null;
  await Effect.runPromise(stopping.server.stop()).catch(() => undefined);
  await Effect.runPromise(stopping.workflows.close()).catch(() => undefined);
  await runCauseEffect(stopping.agents.stop()).catch(() => undefined);
  stopping.database.close();
}

function current(): Host {
  assert.ok(host, "The host is not running.");
  return host;
}

async function call(
  path: string,
  input: { token?: string; body?: unknown; capabilities?: readonly string[] } = {},
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    [TEAM_PROTOCOL_VERSION_HEADER]: String(PROTOCOL),
    [TEAM_APP_VERSION_HEADER]: HOST_VERSION,
    ...teamCapabilityHeaders(PROTOCOL, input.capabilities ?? teamCapabilitiesForProtocol(PROTOCOL)),
  };
  if (input.body !== undefined) headers["Content-Type"] = "application/json";
  if (input.token) headers.Authorization = `Bearer ${input.token}`;
  const response = await fetch(`http://127.0.0.1:${current().port}${path}`, {
    method: "POST",
    headers,
    body: input.body === undefined ? null : JSON.stringify(input.body),
  });
  const body = await response.text();
  return { status: response.status, body: body ? JSON.parse(body) : null };
}

async function login(credentials: { username: string; password: string }): Promise<string> {
  const response = await call(TEAM_API_ROUTES.auth.login, { body: credentials });
  assert.equal(response.status, 200, `Sign-in returned ${response.status}.`);
  return text(record(response.body, "login").sessionToken, "session token");
}

async function setLevels(ownerToken: string, everyone: AgentAccessChange["everyone"], revision = 0) {
  const codec = AGENT_ACCESS_CODECS.get(AGENT_ACCESS_ROUTES.set);
  assert.ok(codec);
  const body: AgentAccessChange = { revision, everyone, roles: [] };
  codec.request(body);
  const response = await call(AGENT_ACCESS_ROUTES.set, { token: ownerToken, body });
  assert.equal(response.status, 200, `Saving the roles returned ${response.status}.`);
}

const node = (id: string, kind: WorkflowNode["kind"], fields: WorkflowNode["fields"], x: number): WorkflowNode => ({
  id,
  kind,
  at: { x, y: 0 },
  fields,
});

const approvalGraph = (agentId: string): WorkflowGraph => ({
  nodes: [
    node("trigger", "trigger", { trigger: "webhook" }, 0),
    node("approve", "approval", { question: "Private approval question" }, 300),
    node("agent", "agent", { agentId, text: "Private step text" }, 300),
  ],
  edges: [
    { id: "e1", from: "trigger", to: "approve", type: "text" },
    { id: "e2", from: "trigger", to: "agent", type: "text" },
  ],
  strokes: [],
});

async function workflow(title: string, graph: WorkflowGraph): Promise<string> {
  return (await runCauseEffect(current().workflows.create({ title, graph }))).summary.id;
}

async function deliver(workflowId: string, deliveryId: string, subject: string) {
  const now = new Date().toISOString();
  return runCauseEffect(
    current().workflows.receiveWebhook({
      workflowId,
      nodeId: "trigger",
      event: { deliveryId, eventType: subject, data: { subject }, occurredAt: now, receivedAt: now },
    }),
  );
}

const ZONE = "Asia/Kolkata";
const PRIVATE_TEXT = [
  "Private approval question",
  "Private step text",
  "Private routine text",
  "Private message",
  "Private error",
  "Private database text",
];
const wireLog: string[] = [];

async function read(token: string, input: Partial<MissionSummaryInput> = {}): Promise<MissionSummary> {
  const response = await call(MISSION_CONTROL_ROUTES.summary, { token, body: { timeZone: ZONE, ...input } });
  assert.equal(response.status, 200, `The summary returned ${response.status}: ${JSON.stringify(response.body)}`);
  const codec = MISSION_CONTROL_CODECS.get(MISSION_CONTROL_ROUTES.summary);
  assert.ok(codec);
  wireLog.push(JSON.stringify(response.body));
  return decodeMissionSummary(codec.response(200, response.body));
}

async function refused(token: string, body: unknown): Promise<void> {
  assert.equal((await call(MISSION_CONTROL_ROUTES.summary, { token, body })).status, 400, JSON.stringify(body));
}

function page(summary: MissionSummary, section: MissionSection) {
  const found = summary.sections[section];
  assert.ok(found, `The summary has no ${section} section.`);
  return found;
}

const ids = (summary: MissionSummary, section: MissionSection) =>
  page(summary, section)
    .rows.map((row) => row.id)
    .sort();

const sql = (statement: string, ...values: (string | number | null)[]) =>
  current()
    .database.connection.prepare(statement)
    .run(...values);

function insertRoutineRun(
  owner: { kind: "agent" | "channel"; id: string },
  routineId: string,
  status: string,
  scheduledFor: string,
  updatedAt = scheduledFor,
): string {
  const { runTable, ownerColumn } = ROUTINE_TABLES[owner.kind];
  const runId = randomUUID();
  sql(
    `INSERT INTO ${runTable} (run_id, routine_id, ${ownerColumn}, run_kind, scheduled_for, routine_name, instruction,
      status, error, created_at, updated_at, last_event_sequence)
     VALUES (?, ?, ?, 'scheduled', ?, 'Morning check', 'Private routine text', ?, 'Private error', ?, ?, 0)`,
    runId,
    routineId,
    owner.id,
    scheduledFor,
    status,
    scheduledFor,
    updatedAt,
  );
  return runId;
}

function insertWorkflowRun(
  workflowId: string,
  number: number,
  status: string,
  startedAt: string,
  endedAt: string | null,
  graph: WorkflowGraph,
): string {
  const runId = randomUUID();
  sql(
    `INSERT INTO workflow_runs (run_id, workflow_id, number, source, idempotency_key, graph_revision, graph_json,
      status, error, started_at, ended_at, updated_at)
     VALUES (?, ?, ?, 'manual', ?, 0, ?, ?, 'Private error', ?, ?, ?)`,
    runId,
    workflowId,
    number,
    runId,
    JSON.stringify(graph),
    status,
    startedAt,
    endedAt,
    endedAt ?? startedAt,
  );
  return runId;
}

const newTask = (agentId: string, title: string, links: { routineId?: string; workflowId?: string } = {}) =>
  new AgentThreadStore(current().database).create({
    agentId,
    origin: "user",
    title,
    titleSource: "agent",
    ...links,
  });

const newRoutine = (agentId: string, name: string) =>
  current().agents.createRoutine({
    agentId,
    name,
    instruction: "Private routine text",
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  }).id;

async function deliverTask(agentId: string, taskId: string, turnId: string | null): Promise<void> {
  const { mailbox } = current();
  const receipt = await runCauseEffect(
    mailbox.enqueue({ taskId, sender: { kind: "user" }, recipientAgentIds: [agentId], text: "Private message" }),
  );
  const delivery = receipt.deliveries[0];
  assert.ok(delivery);
  if (!turnId) return;
  await runCauseEffect(mailbox.markStarting(delivery.id));
  await runCauseEffect(mailbox.markRunning(delivery.id, turnId));
}

function startMainTurn(agentId: string, turnId: string): void {
  const threadId = threadOf(agentId);
  const now = new Date().toISOString();
  sql(
    `INSERT INTO projection_threads (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence)
     VALUES (?, ?, '', ?, ?, ?, 0) ON CONFLICT(thread_id) DO UPDATE SET active_turn_id = excluded.active_turn_id`,
    threadId,
    agentId,
    turnId,
    now,
    now,
  );
  sql(
    `INSERT INTO projection_turns (turn_id, thread_id, status, started_at, last_event_sequence)
     VALUES (?, ?, 'running', ?, 0)`,
    turnId,
    threadId,
    now,
  );
}

const threadOf = (agentId: string) => current().agentStore.ensureThreadIdNow(agentId);

const localSources = (agentIds: readonly string[], channelIds: readonly string[] = []): MissionSources => ({
  ...current().agents.missionReads(new Set(agentIds), channelIds),
  workflows: (day) => missionWorkflowRuns(current().workflows, () => true, day),
});
const PERSON = { serverId: "server", personId: "person" };

const HISTORY = { agents: 40, openTasks: 25, closedTasks: 500, workflows: 20, routines: 20, runs: 2000 };

try {
  host = await startHost();
  const owner = await login(OWNER);
  const { member, open, shut } = await step(
    "setup: a member who may see one agent of two",
    async () => {
      const { agents, team } = current();
      const create = async (name: string) =>
        (
          await runCauseEffect(
            agents.createAgentProfile({
              name,
              description: name,
              avatarSeed: name.toLowerCase(),
              avatarHue: null,
            }),
          )
        ).id;
      const open = await create("Open");
      const shut = await create("Shut");
      const invite = await runCauseEffect(team.createInvite("member"));
      const joined = await call(TEAM_API_ROUTES.join.server, { body: { inviteToken: invite.token, ...MEMBER } });
      assert.equal(joined.status, 201);
      await setLevels(owner, { [open]: "view", [shut]: "none" });
      return { open, shut, member: await login(MEMBER) };
    },
    () => ({ agents: 2 }),
  );

  await step("an older client and a wrong request are refused, and an idle server is complete", async () => {
    const capabilities = teamCapabilitiesForProtocol(PROTOCOL).filter((name) => name !== MISSION_CONTROL_CAPABILITY);
    const older = await call(MISSION_CONTROL_ROUTES.summary, { token: owner, body: { timeZone: ZONE }, capabilities });
    assert.equal(older.status, 400);
    for (const body of [
      {},
      { timeZone: "Mars/Base" },
      { timeZone: "+05:30" },
      { timeZone: ZONE, limit: 5 },
      { timeZone: ZONE, section: "active", limit: 26 },
      { timeZone: ZONE, section: "active", cursor: "wrong" },
    ])
      await refused(owner, body);
    const idle = await read(owner);
    assert.deepEqual(idle.counts, { activeAgents: 0, queuedTasks: 0 });
    assert.deepEqual(idle.failedSources, []);
    for (const section of Object.values(idle.sections)) assert.ok(section.complete && section.rows.length === 0);
    assert.equal(Object.keys(idle.sections).length, 6);
    return idle.day;
  });

  const work = await step("one agent with a main chat and two tasks counts once", async () => {
    startMainTurn(open, "main-turn");
    const first = newTask(open, "First task");
    const second = newTask(open, "Second task");
    const waiting = newTask(open, "Waiting task");
    const closed = newTask(open, "Closed task");
    const finished = newTask(open, "Finished task");
    const failed = newTask(open, "Failed task");
    const store = new AgentThreadStore(current().database);
    await deliverTask(open, first.taskId, "turn-first");
    await deliverTask(open, second.taskId, "turn-second");
    await deliverTask(open, waiting.taskId, null);
    store.close(closed.taskId);
    store.setOutcome(finished.taskId, "completed");
    store.setOutcome(failed.taskId, "failed");
    store.setError(failed.taskId, "Private error");
    const summary = await read(member);
    assert.deepEqual(summary.counts, { activeAgents: 1, queuedTasks: 1 });
    assert.deepEqual(ids(summary, "active"), ["main-turn", first.taskId, second.taskId].sort());
    assert.deepEqual(ids(summary, "queue"), [waiting.taskId]);
    assert.deepEqual(ids(summary, "problems"), [failed.taskId]);
    assert.deepEqual(ids(summary, "taskResults"), [finished.taskId]);
    const main = page(summary, "active").rows.find((row) => row.kind === "turn");
    assert.ok(main?.kind === "turn" && main.startedAt && main.threadId === threadOf(open));
    return { counts: summary.counts, failed: failed.taskId };
  });

  const runs = await step("parallel runs with a waiting step show once each", async () => {
    const orders = await workflow("Orders", approvalGraph(open));
    await runCauseEffect(current().workflows.setConcurrency({ workflowId: orders, mode: "parallel", limit: 3 }));
    deliveryStatus = "running";
    await deliver(orders, "order-1", "First");
    await deliver(orders, "order-2", "Second");
    const now = new Date().toISOString();
    const done = insertWorkflowRun(orders, 100, "done", now, now, approvalGraph(open));
    const failed = insertWorkflowRun(orders, 101, "failed", now, now, approvalGraph(open));
    const stopped = insertWorkflowRun(orders, 102, "stopped", now, now, approvalGraph(open));
    const summary = await read(member);
    const active = page(summary, "active").rows.filter((row) => row.kind === "workflow");
    assert.equal(active.length, 2);
    assert.equal(new Set(active.map((row) => row.id)).size, 2);
    assert.ok(active.every((row) => row.kind === "workflow" && row.state === "running" && row.title === "Orders"));
    assert.deepEqual(ids(summary, "workflowResults"), [done]);
    assert.ok(ids(summary, "problems").includes(failed));
    assert.ok(!JSON.stringify(summary).includes(stopped));
    assert.equal(summary.counts.activeAgents, 1);
    return { orders, active: active.length };
  });

  await step("routine rows use the scheduled day, and a linked task does not repeat a run", async () => {
    const routineId = newRoutine(open, "Morning check");
    const { start } = (await read(owner)).day;
    const at = (minutes: number) => new Date(Date.parse(start) + minutes * 60_000).toISOString();
    const agent = { kind: "agent", id: open } as const;
    const before = insertRoutineRun(agent, routineId, "succeeded", at(-1), at(1));
    const first = insertRoutineRun(agent, routineId, "succeeded", at(0));
    const failed = insertRoutineRun(agent, routineId, "failed", at(1));
    const cancelled = insertRoutineRun(agent, routineId, "cancelled", at(2));
    const attention = insertRoutineRun(agent, routineId, "needs-attention", at(-3000));
    const linked = newTask(open, "Morning check", { routineId });
    new AgentThreadStore(current().database).setOutcome(linked.taskId, "failed");
    const summary = await read(owner);
    assert.deepEqual(ids(summary, "routineResults"), [first]);
    const problems = ids(summary, "problems");
    assert.ok(problems.includes(failed) && problems.includes(attention));
    for (const hidden of [before, cancelled, linked.taskId]) assert.ok(!problems.includes(hidden));
    return { results: 1, problems: problems.length };
  });

  await step("a member does not see work of an agent, workflow or channel without access", async () => {
    startMainTurn(shut, "shut-turn");
    const hiddenTask = newTask(shut, "Hidden task");
    await deliverTask(shut, hiddenTask.taskId, "turn-hidden");
    const hiddenWorkflow = await workflow("Hidden workflow", approvalGraph(shut));
    await deliver(hiddenWorkflow, "order-3", "Third");
    const now = new Date().toISOString();
    const oldGraphRun = insertWorkflowRun(runs.orders, 103, "done", now, now, approvalGraph(shut));
    const channelId = randomUUID();
    await runCauseEffect(
      current().agents.channels.command(
        {
          type: "save",
          operationId: randomUUID(),
          channelId,
          draft: {
            name: "Hidden channel",
            title: "",
            instructions: "",
            members: [{ agentId: shut }],
            leadAgentId: shut,
          },
        },
        { id: "local", name: "Owner" },
      ),
    );
    const routine = current().agents.createChannelRoutine({
      channelId,
      name: "Hidden routine",
      instruction: "Private routine text",
      active: false,
      timezone: "UTC",
      schedule: { kind: "daily", time: "09:00" },
    });
    const channelRun = insertRoutineRun({ kind: "channel", id: channelId }, routine.id, "needs-attention", now);
    const secret = [shut, hiddenTask.taskId, hiddenWorkflow, oldGraphRun, channelId, channelRun, "Hidden", "shut-turn"];
    const forMember = await read(member);
    for (const value of secret) assert.ok(!JSON.stringify(forMember).includes(value), `The member sees ${value}.`);
    assert.equal(forMember.counts.activeAgents, 1);
    const forOwner = await read(owner);
    assert.equal(forOwner.counts.activeAgents, 2);
    assert.ok(ids(forOwner, "workflowResults").includes(oldGraphRun));
    assert.ok(
      page(forOwner, "problems").rows.some(
        (row) => row.id === channelRun && row.kind === "routine" && row.owner.kind === "channel",
      ),
    );
    return { member: forMember.counts, owner: forOwner.counts };
  });

  await step("a source that fails is incomplete and has no count", async () => {
    const checks = [
      { source: "turns", activeAgents: null, queuedTasks: 1, incomplete: ["active"] },
      {
        source: "tasks",
        activeAgents: null,
        queuedTasks: null,
        incomplete: ["active", "problems", "queue", "taskResults"],
      },
      { source: "workflows", activeAgents: 2, queuedTasks: 1, incomplete: ["active", "problems", "workflowResults"] },
      { source: "routines", activeAgents: 2, queuedTasks: 1, incomplete: ["problems", "routineResults"] },
    ] as const;
    for (const { source, activeAgents, queuedTasks, incomplete } of checks) {
      failing = source;
      const summary = await read(owner);
      failing = null;
      assert.deepEqual(summary.failedSources, [source]);
      assert.deepEqual(summary.counts, { activeAgents, queuedTasks });
      const open = Object.entries(summary.sections).flatMap(([name, section]) => (section.complete ? [] : [name]));
      assert.deepEqual(open.sort(), [...incomplete]);
    }
    return { sources: checks.length };
  });

  await step("day bounds follow midnight and daylight saving", async () => {
    const hours = (instant: string, zone: string) => {
      const day = calendarDayOf(new Date(instant), zone);
      const { start, end } = calendarDayBounds(day, zone);
      assert.equal(calendarDayOf(start, zone), day);
      assert.notEqual(calendarDayOf(new Date(start.getTime() - 1), zone), day);
      assert.equal(calendarDayOf(new Date(end.getTime() - 1), zone), day);
      assert.notEqual(calendarDayOf(end, zone), day);
      return (end.getTime() - start.getTime()) / 3_600_000;
    };
    const found = {
      "New York, spring": hours("2026-03-08T12:00:00Z", "America/New_York"),
      "New York, autumn": hours("2026-11-01T12:00:00Z", "America/New_York"),
      "Santiago, no midnight": hours("2026-09-06T12:00:00Z", "America/Santiago"),
      "Lord Howe, half hour": hours("2026-04-05T00:00:00Z", "Australia/Lord_Howe"),
      Kolkata: hours("2026-12-22T12:00:00Z", ZONE),
    };
    assert.deepEqual(Object.values(found), [23, 25, 23, 24.5, 24]);

    const zone = "America/New_York";
    const routineId = newRoutine(open, "Night check");
    const agent = { kind: "agent", id: open } as const;
    const inside = [
      insertRoutineRun(agent, routineId, "succeeded", "2026-11-01T04:00:00.000Z"),
      insertRoutineRun(agent, routineId, "succeeded", "2026-11-02T04:59:59.999Z"),
    ].sort();
    insertRoutineRun(agent, routineId, "succeeded", "2026-11-01T03:59:59.999Z");
    insertRoutineRun(agent, routineId, "succeeded", "2026-11-02T05:00:00.000Z");
    const at = (now: string, input: Partial<MissionSummaryInput> = {}) =>
      readMissionSummary(localSources([open]), PERSON, { timeZone: zone, ...input }, new Date(now));
    const day = await Effect.runPromise(at("2026-11-01T12:00:00Z"));
    assert.deepEqual(ids(day, "routineResults"), inside);
    const first = await Effect.runPromise(at("2026-11-02T04:59:00Z", { section: "routineResults", limit: 1 }));
    const cursor = page(first, "routineResults").nextCursor;
    assert.ok(cursor);
    const late = await Effect.runPromise(
      at("2026-11-02T05:01:00Z", { section: "routineResults", cursor }).pipe(Effect.flip),
    );
    assert.ok(late instanceof ListCursorInvalid);
    return found;
  });

  const large = await step("a large workspace with a long history: bounded reads with indexes", async () => {
    const { database, agents } = current();
    const db = database.connection;
    const now = Date.now();
    const time = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
    const profiles: string[] = [];
    for (let index = 0; index < HISTORY.agents; index += 1)
      profiles.push(
        (
          await runCauseEffect(
            agents.createAgentProfile({
              name: `Large ${index}`,
              description: "",
              avatarSeed: `large-${index}`,
              avatarHue: null,
            }),
          )
        ).id,
      );
    const workflows: string[] = [];
    for (let index = 0; index < HISTORY.workflows; index += 1)
      workflows.push(await workflow(`Large ${index}`, approvalGraph(profiles[index] ?? open)));
    const routines = profiles.slice(0, HISTORY.routines).map((id) => ({ id, routineId: newRoutine(id, "Large") }));
    db.exec("BEGIN");
    const thread = db.prepare(
      `INSERT INTO projection_threads (thread_id, agent_id, title, created_at, updated_at, last_event_sequence)
         VALUES (?, ?, '', ?, ?, 0)`,
    );
    const task = db.prepare(
      `INSERT INTO projection_agent_threads (thread_id, agent_id, origin, title, title_source, outcome, created_at,
          updated_at, archived_at, last_event_sequence) VALUES (?, ?, 'user', 'Large task', 'agent', ?, ?, ?, ?, 0)`,
    );
    for (const agentId of profiles)
      for (let index = 0; index < HISTORY.openTasks + HISTORY.closedTasks; index += 1) {
        const id = `large-${agentId}-${index}`;
        const at = time(index);
        thread.run(id, agentId, at, at);
        task.run(id, agentId, index % 2 ? "failed" : "completed", at, at, index < HISTORY.openTasks ? null : at);
      }
    for (const [index, workflowId] of workflows.entries()) {
      const graph = approvalGraph(profiles[index] ?? open);
      for (let run = 1; run <= HISTORY.runs; run += 1)
        insertWorkflowRun(workflowId, run, run % 5 ? "done" : "failed", time(run * 30), time(run * 30), graph);
    }
    for (const { id, routineId } of routines)
      for (let run = 1; run <= HISTORY.runs; run += 1)
        insertRoutineRun({ kind: "agent", id }, routineId, run % 5 ? "succeeded" : "failed", time(run * 30));
    db.exec("COMMIT");

    const timings: number[] = [];
    let summary = await read(owner);
    for (let index = 0; index < 5; index += 1) {
      const started = performance.now();
      summary = await read(owner);
      timings.push(Math.round(performance.now() - started));
    }
    const bytes = JSON.stringify(summary).length;
    assert.ok(bytes < 32_000, `The summary has ${bytes} bytes.`);
    for (const section of Object.values(summary.sections)) assert.ok(section.rows.length <= 5);

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const part = page(await read(owner, { section: "problems", ...(cursor ? { cursor } : {}) }), "problems");
      assert.ok(part.rows.length <= 25 && !part.restarted);
      seen.push(...part.rows.map((row) => row.id));
      cursor = part.nextCursor;
    } while (cursor);
    assert.equal(new Set(seen).size, seen.length);
    assert.ok(seen.length >= HISTORY.agents * Math.floor(HISTORY.openTasks / 2));

    const list = JSON.stringify(profiles);
    const workflowList = JSON.stringify(workflows);
    const agentRoutines = routineActivitySql(ROUTINE_TABLES.agent);
    const channelRoutines = routineActivitySql(ROUTINE_TABLES.channel);
    const from = summary.day.start;
    const plans: Record<string, string[]> = {};
    const plan = (name: string, statement: string, ...values: (string | number)[]) => {
      const lines = db
        .prepare(`EXPLAIN QUERY PLAN ${statement}`)
        .all(...values)
        .map((row) => String(record(row, "query plan").detail));
      plans[name] = lines;
      for (const line of lines)
        assert.ok(!line.startsWith("SCAN") || line.includes("VIRTUAL TABLE"), `${name} reads a full table: ${line}`);
    };
    plan("active tasks", OPEN_THREADS_OF_AGENTS, list);
    assert.ok(plans["active tasks"]?.some((line) => line.includes("agent_threads_open")));
    plan("main turns", ACTIVE_TURNS_OF_THREADS, list);
    plan("turn starts", STARTS_OF_TURNS, list);
    plan("open workflow runs", OPEN_RUN_ACTIVITY, workflowList);
    plan("recent workflow runs", ENDED_RUN_ACTIVITY, workflowList, RUNS_READ_PER_WORKFLOW, from, summary.day.end);
    plan("older workflow runs", OLDER_RUN_EXISTS, workflowList, RUNS_READ_PER_WORKFLOW);
    plan("agent routines that wait", agentRoutines.attention, list);
    plan("agent routines of the day", agentRoutines.day, list, from, ROUTINE_RUNS_READ_PER_ROUTINE);
    plan("channel routines that wait", channelRoutines.attention, list);
    plan("channel routines of the day", channelRoutines.day, list, from, ROUTINE_RUNS_READ_PER_ROUTINE);
    return { history: HISTORY, bytes, timings, problemRows: seen.length, plans };
  });
  assert.ok(large.timings.length === 5);

  await step("a page checks its scope and the access again", async () => {
    const first = await read(member, { section: "active", limit: 2 });
    const cursor = page(first, "active").nextCursor;
    assert.ok(cursor);
    assert.deepEqual(Object.keys(first.sections), ["active"]);
    await refused(owner, { timeZone: ZONE, section: "active", cursor });
    await refused(member, { timeZone: ZONE, section: "queue", cursor });
    await refused(member, { timeZone: "Europe/Warsaw", section: "active", cursor });
    const next = page(await read(member, { section: "active", limit: 2, cursor }), "active");
    assert.equal(next.restarted, false);
    assert.ok(next.rows.length > 0);
    await setLevels(owner, { [open]: "none", [shut]: "none" }, 1);
    const revoked = await read(member, { section: "active", limit: 2, cursor });
    assert.ok(page(revoked, "active").restarted);
    const after = await read(member);
    for (const summary of [revoked, after])
      for (const value of [open, work.failed, runs.orders, "Orders", "First task"])
        assert.ok(!JSON.stringify(summary).includes(value), `The member still sees ${value}.`);
    return after.counts;
  });

  await step("no chat text, step text, error or graph leaves the host", async () => {
    const wire = wireLog.join("\n");
    for (const value of PRIVATE_TEXT) assert.ok(!wire.includes(value), `The summary shows "${value}".`);
    return { responses: wireLog.length };
  });
  report.passed = true;
} finally {
  await stopHost();
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "PASSED" : "FAILED"}: ${join(OUT, "report.json")}\n`);
}
process.exit(report.passed ? 0 : 1);
