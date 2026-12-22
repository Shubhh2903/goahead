import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type AgentAccessChange,
  WORKFLOW_CASE_LIMITS,
  type WorkflowBranch,
  type WorkflowCase,
  type WorkflowCaseDraft,
  type WorkflowCaseEvaluation,
  type WorkflowCaseProblemReason,
  type WorkflowCaseResult,
  type WorkflowCaseSaveResult,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { TEAM_APP_VERSION_HEADER, TEAM_PROTOCOL_VERSION_HEADER } from "@openbot/contracts/team-protocol";
import { AGENT_ACCESS_ROUTES } from "@openbot/contracts/team-protocol/agent-access-v1";
import { teamCapabilitiesForProtocol, teamCapabilityHeaders } from "@openbot/contracts/team-protocol/current";
import { TEAM_PROTOCOL_V10 } from "@openbot/contracts/team-protocol/v10";
import {
  WORKFLOW_REGRESSION_CASES_CAPABILITY,
  WORKFLOW_REGRESSION_CASES_CODECS,
  WORKFLOW_REGRESSION_CASES_ROUTES,
} from "@openbot/contracts/team-protocol/workflow-regression-cases-v1";
import { WORKFLOWS_ROUTES } from "@openbot/contracts/team-protocol/workflows-v1";
import {
  decodeRemoteWorkflowCaseEvaluation,
  decodeRemoteWorkflowCaseRemoved,
  decodeRemoteWorkflowCaseSaved,
  decodeRemoteWorkflowCases,
} from "@openbot/team-client/workflow-decoding";
import { plugin } from "bun";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { AgentService } from "../src/backend/agent-service";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { SidebarLayoutStore } from "../src/backend/sidebar-layout-store";
import { WorkflowGitHubStore } from "../src/backend/workflows/workflow-github-store";
import { WorkflowRunStore } from "../src/backend/workflows/workflow-run-store";
import { WorkflowStore } from "../src/backend/workflows/workflow-store";
import { createWorkflows, type WorkflowsHandle } from "../src/backend/workflows/workflows";
import { exportWorkflows } from "../src/main/instance-transfer-workflows";
import type { TeamApiBrowser } from "../src/main/team-api/dependencies";
import { createWorkflowFileExporter } from "../src/main/workflow-file-export";

const OUT = resolve(import.meta.dirname, "../.openbot-build/workflow-regression-cases");
const HOST_VERSION = "0.0.0-e2e";
const OWNER = { username: "owner-user", password: "owner-password-123" };
const ADMIN = { username: "admin-user", password: "admin-password-123" };
const MEMBER = { username: "member-user", password: "member-password-123" };
const STEP_DEADLINE_MS = 30_000;
const PROTOCOL = TEAM_PROTOCOL_V10;
const SAMPLE = "Zephyrine sample order";
const ROUTES = WORKFLOW_REGRESSION_CASES_ROUTES;

plugin({
  name: "workflow-cases-electron-boundary",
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
  unverified: [
    "Screens, the IPC handlers, the web client adapter and the preview: this check covers the host and its Team API.",
  ],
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

const root = await mkdtemp(join(tmpdir(), "openbot-workflow-cases-"));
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

const printed: string[] = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk: string | Uint8Array) => {
    printed.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return write(chunk);
  };
}

const sideEffects: string[] = [];
const events: string[] = [];
const touched = (name: string) =>
  Effect.sync(() => {
    sideEffects.push(name);
  });

interface Host {
  database: OpenBotDatabase;
  store: WorkflowStore;
  agents: AgentService;
  workflows: WorkflowsHandle;
  server: InstanceType<typeof TeamApiServer>;
  team: InstanceType<typeof TeamStore>;
  port: number;
}

let host: Host | null = null;
const notices: { workflowTitle: string; text: string }[] = [];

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
  const store = new WorkflowStore({ database });
  const workflows = await Effect.runPromise(
    createWorkflows({
      store,
      runs: new WorkflowRunStore({ database }),
      github: new WorkflowGitHubStore({ database }),
      githubApp: () => null,
      delivery: () => null,
      turnAnswer: () => null,
      sendHandoff: () => touched("handoff").pipe(Effect.as("delivery")),
      stopDelivery: () => touched("stop delivery"),
      generateText: ({ outputSchema }) =>
        touched("model").pipe(Effect.as(outputSchema ? JSON.stringify({ level: "urgent", summary: SAMPLE }) : "yes")),
      notify: ({ workflowTitle, text }) => {
        sideEffects.push("notification");
        notices.push({ workflowTitle, text });
      },
      connectionOn: () => {
        sideEffects.push("connection");
        return true;
      },
      post: () => touched("post").pipe(Effect.as({ posted: true as const })),
      changed: (workflowId) => events.push(workflowId),
      rearm: () => sideEffects.push("rearm"),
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
    workflows: { ...workflows, rotateWorkflowSecret: unused },
  });
  const port = await Effect.runPromise(server.start());
  return { database, store, agents, workflows, server, team, port };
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
    "Content-Type": "application/json",
    [TEAM_PROTOCOL_VERSION_HEADER]: String(PROTOCOL),
    [TEAM_APP_VERSION_HEADER]: HOST_VERSION,
    ...teamCapabilityHeaders(PROTOCOL, input.capabilities ?? teamCapabilitiesForProtocol(PROTOCOL)),
  };
  if (input.token) headers.Authorization = `Bearer ${input.token}`;
  const response = await fetch(`http://127.0.0.1:${current().port}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(input.body ?? {}),
  });
  const body = await response.text();
  return { status: response.status, body: body ? JSON.parse(body) : null };
}

async function login(credentials: { username: string; password: string }): Promise<string> {
  const response = await call(TEAM_API_ROUTES.auth.login, { body: credentials });
  assert.equal(response.status, 200, `Sign-in returned ${response.status}.`);
  return text(record(response.body, "login").sessionToken, "session token");
}

async function joinAs(role: "admin" | "member", credentials: { username: string; password: string }): Promise<string> {
  const invite = await runCauseEffect(current().team.createInvite(role));
  const joined = await call(TEAM_API_ROUTES.join.server, { body: { inviteToken: invite.token, ...credentials } });
  assert.equal(joined.status, 201);
  return login(credentials);
}

async function remote<T>(token: string, path: string, decode: (value: unknown) => T, body: unknown): Promise<T> {
  const codec = WORKFLOW_REGRESSION_CASES_CODECS.get(path);
  assert.ok(codec);
  assert.deepEqual(codec.request(body), body, "The request codec changed the request.");
  const response = await call(path, { token, body });
  assert.equal(response.status, 200, `${path} returned ${response.status}: ${JSON.stringify(response.body)}`);
  const wire = codec.response(200, response.body);
  assert.deepEqual(wire, response.body, "The response codec dropped a value.");
  return decode(wire);
}

const node = (id: string, kind: WorkflowNode["kind"], fields: WorkflowNode["fields"], x: number): WorkflowNode => ({
  id,
  kind,
  at: { x, y: 0 },
  fields,
});
const edge = (from: string, to: string, branch?: WorkflowBranch): WorkflowEdge => ({
  id: `${from}-${to}`,
  from,
  to,
  type: "text",
  ...(branch ? { branch } : {}),
});

const triage = (options: { swapped?: boolean; title?: string } = {}): WorkflowGraph => ({
  nodes: [
    node("start", "trigger", { trigger: "webhook", answer: "subject: text\ncount?: integer" }, 0),
    node("sort", "llm", { prompt: "Sort {{subject}}.", answer: "level: urgent | routine\nsummary: text" }, 300),
    node("urgent", "condition", { condition: "Is it urgent?" }, 600),
    node("escalate", "output", { target: "notify", title: options.title ?? "Now: {{summary}}", message: "" }, 900),
    node("digest", "output", { target: "notify", title: "", message: "Later: {{summary}}" }, 901),
    node("memo", "note", { text: "A note for people." }, 902),
  ],
  edges: [
    edge("start", "sort"),
    edge("sort", "urgent"),
    edge("urgent", "escalate", options.swapped ? "no" : "yes"),
    edge("urgent", "digest", options.swapped ? "yes" : "no"),
  ],
  strokes: [],
});

const triageCase = (branch: WorkflowBranch): WorkflowCaseDraft => {
  const urgent = branch === "yes";
  return {
    name: urgent ? "Urgent order" : "Routine order",
    triggerNodeId: "start",
    triggerFields: { subject: SAMPLE, count: 2 },
    fixtures: [
      {
        kind: "llm",
        nodeId: "sort",
        answer: JSON.stringify({ level: urgent ? "urgent" : "routine", summary: SAMPLE }),
      },
      { kind: "condition", nodeId: "urgent", branch },
    ],
    assertions: urgent
      ? [
          { kind: "reached", nodeId: "escalate" },
          { kind: "skipped", nodeId: "digest" },
          { kind: "text", nodeId: "escalate", field: "title", expected: `Now: ${SAMPLE}` },
        ]
      : [
          { kind: "reached", nodeId: "digest" },
          { kind: "skipped", nodeId: "escalate" },
          { kind: "text", nodeId: "digest", field: "title", expected: "Order triage" },
          { kind: "text", nodeId: "digest", field: "body", expected: `Later: ${SAMPLE}` },
        ],
  };
};

async function create(title: string, graph: WorkflowGraph): Promise<string> {
  return (await runCauseEffect(current().workflows.create({ title, graph }))).summary.id;
}

async function revisionOf(workflowId: string): Promise<number> {
  return (await runCauseEffect(current().workflows.get(workflowId))).revision;
}

async function edit(workflowId: string, graph: WorkflowGraph): Promise<void> {
  const baseRevision = await revisionOf(workflowId);
  const result = await runCauseEffect(current().workflows.saveGraph({ workflowId, baseRevision, graph }));
  assert.equal(result.ok, true);
}

function saved(result: WorkflowCaseSaveResult): WorkflowCase {
  assert.equal(result.kind, "saved");
  return result.kind === "saved" ? result.case : assert.fail();
}

async function add(workflowId: string, caseId: string, draft: WorkflowCaseDraft): Promise<WorkflowCase> {
  return saved(await runCauseEffect(current().workflows.saveCase({ workflowId, caseId, baseRevision: null, draft })));
}

async function selection(workflowId: string) {
  const { cases } = await runCauseEffect(current().workflows.cases(workflowId));
  return {
    workflowId,
    revision: await revisionOf(workflowId),
    cases: cases.map(({ id, revision }) => ({ caseId: id, revision })),
  };
}

function resultsOf(evaluation: WorkflowCaseEvaluation): WorkflowCaseResult[] {
  assert.equal(evaluation.kind, "evaluated", JSON.stringify(evaluation));
  return evaluation.kind === "evaluated" ? evaluation.results : assert.fail();
}

async function check(workflowId: string): Promise<WorkflowCaseResult[]> {
  return resultsOf(await runCauseEffect(current().workflows.evaluateCases(await selection(workflowId))));
}

function tableContents(): string {
  const db = current().database.connection;
  const names = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_search%'
       ORDER BY name`,
    )
    .all()
    .map((row) => String(row.name));
  assert.ok(names.includes("workflow_runs") && names.includes("workflow_versions") && names.includes("workflow_steps"));
  return JSON.stringify(names.map((name) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]));
}

async function quietly<T>(work: () => Promise<T>): Promise<T> {
  const before = { database: tableContents(), effects: sideEffects.length, events: events.length };
  const value = await work();
  assert.equal(tableContents(), before.database, "An evaluation changed the database.");
  assert.deepEqual(sideEffects.slice(before.effects), [], "An evaluation used a provider or a delivery.");
  assert.equal(events.length, before.events, "An evaluation sent a change event.");
  return value;
}

const outcomes = (results: readonly WorkflowCaseResult[]) => results.map((result) => result.outcome);

async function incomplete(
  reason: WorkflowCaseProblemReason,
  nodeId: string,
  graph: WorkflowGraph,
  draft: WorkflowCaseDraft,
): Promise<string> {
  const workflowId = await create(`Incomplete ${reason} ${nodeId}`, graph);
  await add(workflowId, "case", draft);
  const [result] = await quietly(() => check(workflowId));
  assert.equal(result?.outcome, "incomplete", `${reason} at ${nodeId}: ${JSON.stringify(result)}`);
  assert.equal(result.problem?.reason, reason);
  assert.equal(result.problem.nodeId, nodeId);
  assert.deepEqual(result.assertions, []);
  return `${reason}: ${nodeId}`;
}

try {
  host = await startHost();
  const owner = await login(OWNER);
  const admin = await joinAs("admin", ADMIN);
  const member = await joinAs("member", MEMBER);
  const main = await create("Order triage", triage());

  await step("two fixed answers reach different outputs, with no side effect", async () => {
    await add(main, "urgent", triageCase("yes"));
    await add(main, "routine", triageCase("no"));
    const results = await quietly(() => check(main));
    assert.deepEqual(outcomes(results), ["passed", "passed"], JSON.stringify(results));
    assert.deepEqual(results[0]?.path, [
      { nodeId: "start", state: "done", branch: null, supplied: false },
      { nodeId: "sort", state: "done", branch: null, supplied: true },
      { nodeId: "urgent", state: "done", branch: "yes", supplied: true },
      { nodeId: "escalate", state: "done", branch: null, supplied: false },
      { nodeId: "digest", state: "skipped", branch: null, supplied: false },
    ]);
    return results;
  });

  await step("the text of a passing case equals the text of a real run", async () => {
    const live = await create("Live order", triage());
    const draft = triageCase("yes");
    const now = new Date().toISOString();
    const started = await runCauseEffect(
      current().workflows.receiveWebhook({
        workflowId: live,
        nodeId: "start",
        event: {
          deliveryId: "live-1",
          eventType: "order",
          data: { subject: SAMPLE },
          occurredAt: now,
          receivedAt: now,
        },
      }),
    );
    assert.equal(started.kind, "started");
    const runId = started.kind === "started" ? started.run.id : assert.fail();
    const deadline = Date.now() + 10_000;
    while ((await runCauseEffect(current().workflows.run(runId))).run.status !== "done") {
      assert.ok(Date.now() < deadline, "The live run did not end.");
      await new Promise((done) => setTimeout(done, 20));
    }
    assert.ok(sideEffects.includes("model") && sideEffects.includes("notification"), "The boundaries were not used.");
    const notice = notices.at(-1);
    assert.ok(notice);
    await add(live, "same", {
      ...draft,
      assertions: [
        { kind: "text", nodeId: "escalate", field: "title", expected: notice.workflowTitle },
        { kind: "text", nodeId: "escalate", field: "body", expected: notice.text },
      ],
    });
    const results = await quietly(() => check(live));
    assert.deepEqual(outcomes(results), ["passed"], JSON.stringify(results));
    return notice;
  });

  await step("reversed branch edges fail both cases, and a new title fails with the actual text", async () => {
    await edit(main, triage({ swapped: true }));
    const swapped = await quietly(() => check(main));
    assert.deepEqual(outcomes(swapped), ["failed", "failed"]);
    await edit(main, triage({ title: "Soon: {{summary}}" }));
    const [urgent, routine] = await quietly(() => check(main));
    assert.equal(urgent?.outcome, "failed");
    assert.deepEqual(urgent.assertions[2], {
      passed: false,
      reached: true,
      actual: `Soon: ${SAMPLE}`,
      truncated: false,
    });
    assert.equal(routine?.outcome, "passed");
    const { cases } = await runCauseEffect(current().workflows.cases(main));
    assert.deepEqual(cases[0]?.assertions, triageCase("yes").assertions, "A failure changed an expected value.");
    await edit(main, triage());
    return outcomes(swapped);
  });

  await step("a case that cannot be checked is incomplete with a reason", async () => {
    const draft = triageCase("yes");
    const without = (id: string): WorkflowGraph => ({
      ...triage(),
      nodes: triage().nodes.filter((item) => item.id !== id),
      edges: triage().edges.filter((item) => item.from !== id && item.to !== id),
    });
    const replaced = (id: string, kind: WorkflowNode["kind"], fields: WorkflowNode["fields"]): WorkflowGraph => ({
      ...triage(),
      nodes: triage().nodes.map((item) => (item.id === id ? { ...item, kind, fields } : item)),
    });
    const looped: WorkflowGraph = { ...triage(), edges: [...triage().edges, edge("urgent", "sort", "no")] };
    return [
      await incomplete("answer-missing", "sort", triage(), { ...draft, fixtures: draft.fixtures.slice(1) }),
      await incomplete("answer-invalid", "sort", triage(), {
        ...draft,
        fixtures: [{ kind: "llm", nodeId: "sort", answer: '{"level":"other"}' }, ...draft.fixtures.slice(1)],
      }),
      await incomplete("step-missing", "digest", without("digest"), draft),
      await incomplete("step-changed", "sort", replaced("sort", "agent", { agentId: "", task: "Sort it." }), draft),
      await incomplete("trigger-missing", "start", without("start"), draft),
      await incomplete("trigger-fields", "start", triage(), { ...draft, triggerFields: {} }),
      await incomplete("trigger-unsupported", "start", replaced("start", "trigger", { trigger: "github" }), draft),
      await incomplete(
        "trigger-unconnected",
        "start",
        { ...triage(), edges: triage().edges.filter((item) => item.from !== "start") },
        draft,
      ),
      await incomplete(
        "step-unsupported",
        "approve",
        {
          ...triage(),
          nodes: [...triage().nodes, node("approve", "approval", { question: "Send?" }, 1200)],
          edges: [...triage().edges, edge("sort", "approve")],
        },
        draft,
      ),
      await incomplete(
        "step-unsupported",
        "digest",
        replaced("digest", "output", { target: "email", message: "Hello" }),
        draft,
      ),
      await incomplete("loop", "sort", looped, draft),
    ];
  });

  await step("saved cases survive a restart and give the same result two times", async () => {
    const before = await quietly(() => check(main));
    await stopHost();
    host = await startHost();
    const first = await quietly(() => check(main));
    const second = await quietly(() => check(main));
    assert.deepEqual(first, second);
    assert.deepEqual(first, before);
    return outcomes(first);
  });

  const input = await selection(main);
  await step("a remote admin gets the same cases and results as the local owner", async () => {
    const local = await runCauseEffect(current().workflows.evaluateCases(input));
    const remotely = await quietly(() => remote(admin, ROUTES.evaluate, decodeRemoteWorkflowCaseEvaluation, input));
    assert.deepEqual(remotely, local);
    const list = await remote(admin, ROUTES.list, decodeRemoteWorkflowCases, { workflowId: main });
    assert.deepEqual(list, await runCauseEffect(current().workflows.cases(main)));
    return { cases: list.cases.length };
  });

  await step("two edits of one case give a conflict, and a stale check asks for a fresh one", async () => {
    const draft = { ...triageCase("yes"), name: "Urgent order, edited" };
    const change = { workflowId: main, caseId: "urgent", baseRevision: 1, draft };
    const mine = saved(await remote(admin, ROUTES.save, decodeRemoteWorkflowCaseSaved, change));
    assert.equal(mine.revision, 2);
    const theirs = await remote(owner, ROUTES.save, decodeRemoteWorkflowCaseSaved, change);
    assert.deepEqual(theirs, { kind: "conflict", current: mine });
    const removal = { workflowId: main, caseId: "urgent", baseRevision: 1 };
    assert.deepEqual(await remote(owner, ROUTES.remove, decodeRemoteWorkflowCaseRemoved, removal), {
      kind: "conflict",
      current: mine,
    });
    const evaluate = (body: typeof input) =>
      quietly(() => remote(admin, ROUTES.evaluate, decodeRemoteWorkflowCaseEvaluation, body));
    assert.deepEqual(await evaluate(input), { kind: "stale", reason: "case", revision: input.revision });
    const fresh = await selection(main);
    await edit(main, triage());
    assert.deepEqual(await evaluate(fresh), { kind: "stale", reason: "graph", revision: fresh.revision + 1 });
    await add(main, "extra", triageCase("no"));
    const suite = await selection(main);
    const removed = { workflowId: main, caseId: "extra", baseRevision: 1 };
    assert.deepEqual(await remote(admin, ROUTES.remove, decodeRemoteWorkflowCaseRemoved, removed), {
      kind: "removed",
    });
    assert.deepEqual(await evaluate(suite), { kind: "stale", reason: "case", revision: suite.revision });
    assert.deepEqual(outcomes(await check(main)), ["passed", "passed"]);
    return { conflict: mine.revision };
  });

  await step("limits: 20 cases, 2 KiB for a text, 32 KiB for a case, one or more checks", async () => {
    const full = await create("Full", triage());
    for (let index = 0; index < WORKFLOW_CASE_LIMITS.cases; index += 1)
      await add(full, `case-${index}`, triageCase("yes"));
    const save = (caseId: string, draft: WorkflowCaseDraft, workflowId = main) =>
      call(ROUTES.save, { token: owner, body: { workflowId, caseId, baseRevision: null, draft } });
    const refusals = await Promise.all([
      save("one-more", triageCase("yes"), full),
      save("long", { ...triageCase("yes"), triggerFields: { subject: "界".repeat(700) } }),
      save("no-check", { ...triageCase("yes"), assertions: [] }),
      save("large", {
        ...triageCase("yes"),
        triggerFields: Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`f${index}`, "x".repeat(2_000)])),
      }),
    ]);
    assert.deepEqual(
      refusals.map((response) => response.status),
      [400, 400, 400, 400],
    );
    const messages = refusals.map((response) => text(record(response.body, "refusal").error, "error"));
    return messages;
  });

  await step("a secret in a case is masked before it is stored", async () => {
    const secret = `sk-ant-api03-${"a1B2".repeat(20)}`;
    const stored = await add(main, "secret", {
      ...triageCase("yes"),
      triggerFields: { subject: `Use ${secret}`, password: "hunter-secret-2" },
    });
    await runCauseEffect(current().workflows.removeCase({ workflowId: main, caseId: "secret", baseRevision: 1 }));
    const kept = JSON.stringify(stored);
    assert.ok(!kept.includes(secret) && !kept.includes("hunter-secret-2"), "A secret was stored.");
    return stored.triggerFields;
  });

  await step("old clients, members, ended access and other workflows are refused", async () => {
    const { agents, team } = current();
    const profile = { name: "Private", description: "Private", avatarSeed: "private", avatarHue: null };
    const agentId = (await runCauseEffect(agents.createAgentProfile(profile))).id;
    const levels: AgentAccessChange = { revision: 0, everyone: { [agentId]: "none" }, roles: [] };
    assert.equal((await call(AGENT_ACCESS_ROUTES.set, { token: owner, body: levels })).status, 200);
    const plain: WorkflowGraph = {
      nodes: [node("start", "trigger", { trigger: "manual" }, 0), node("tell", "output", { target: "notify" }, 600)],
      edges: [edge("start", "tell")],
      strokes: [],
    };
    const restricted: WorkflowGraph = {
      ...plain,
      nodes: [...plain.nodes, node("work", "agent", { agentId, task: "Do it." }, 300)],
      edges: [edge("start", "work"), edge("work", "tell")],
    };
    const workflowId = await create("Private work", restricted);
    await add(workflowId, "private", {
      name: "Private",
      triggerNodeId: "start",
      triggerFields: { subject: SAMPLE },
      fixtures: [{ kind: "agent", nodeId: "work", answer: "[[no-update]]" }],
      assertions: [{ kind: "reached", nodeId: "tell" }],
    });
    const requests = (id: string) => [
      { path: ROUTES.list, body: { workflowId: id } },
      { path: ROUTES.save, body: { workflowId: id, caseId: "x", baseRevision: null, draft: triageCase("yes") } },
      { path: ROUTES.remove, body: { workflowId: id, caseId: "private", baseRevision: 1 } },
      { path: ROUTES.evaluate, body: { workflowId: id, revision: 0, cases: [{ caseId: "private", revision: 1 }] } },
    ];
    const statuses = async (token: string, id: string, capabilities?: readonly string[]) => {
      const responses = await Promise.all(
        requests(id).map(({ path, body }) => call(path, { token, body, ...(capabilities ? { capabilities } : {}) })),
      );
      for (const response of responses)
        assert.ok(!JSON.stringify(response.body).includes(SAMPLE), "A refusal shows case text.");
      return responses.map((response) => response.status);
    };
    assert.deepEqual(await statuses(member, workflowId), [403, 403, 403, 403]);
    await edit(workflowId, plain);
    assert.equal((await call(WORKFLOWS_ROUTES.get, { token: member, body: { workflowId } })).status, 200);
    assert.deepEqual(await statuses(member, workflowId), [403, 403, 403, 403]);
    const old = teamCapabilitiesForProtocol(PROTOCOL).filter((name) => name !== WORKFLOW_REGRESSION_CASES_CAPABILITY);
    assert.deepEqual(await statuses(owner, workflowId, old), [400, 400, 400, 400]);
    assert.deepEqual(await statuses(owner, "unknown-workflow"), [404, 404, 404, 404]);
    const other = await call(ROUTES.evaluate, {
      token: admin,
      body: { workflowId: main, revision: await revisionOf(main), cases: [{ caseId: "private", revision: 1 }] },
    });
    assert.deepEqual(other.body, { kind: "stale", reason: "case", revision: await revisionOf(main) });
    const person = team.listMembers().find((candidate) => candidate.username === ADMIN.username);
    assert.ok(person);
    assert.equal((await call(ROUTES.list, { token: admin, body: { workflowId } })).status, 200);
    await runCauseEffect(team.updateMember(person.id, { role: "member" }));
    assert.deepEqual(await statuses(admin, workflowId), [403, 403, 403, 403]);
    await runCauseEffect(team.updateMember(person.id, { disabled: true }));
    assert.deepEqual(await statuses(admin, workflowId), [401, 401, 401, 401]);
    return { member: 403, oldClient: 400, unknownWorkflow: 404, demotedAdmin: 403, disabledAdmin: 401 };
  });

  await step("export, copy, transfer, versions, events and logs hold no case text", async () => {
    const { workflows, store, database } = current();
    const detail = await runCauseEffect(workflows.get(main));
    const exporter = createWorkflowFileExporter({
      agents: () => [],
      channelName: () => null,
      attachment: () => Effect.succeed(null),
      timezone: () => "UTC",
      appVersion: HOST_VERSION,
    });
    const file = await Effect.runPromise(exporter.source(detail));
    const transfer = exportWorkflows(
      store.listWithGraphs().map(({ summary, graph }) => ({ title: summary.title, graph })),
      new Map(),
      new Map(),
      [],
    );
    assert.ok(transfer.some((workflow) => workflow.title === "Order triage"));
    assert.ok(!JSON.stringify([detail, file, transfer]).includes(SAMPLE));
    const copy = await runCauseEffect(workflows.createCopy({ title: "Copy", graph: detail.graph }));
    assert.deepEqual(await runCauseEffect(workflows.cases(copy.summary.id)), { cases: [] });
    const versions = database.connection.prepare("SELECT * FROM workflow_versions").all();
    assert.ok(versions.length > 0 && !JSON.stringify(versions).includes(SAMPLE));
    assert.ok(!printed.join("").includes(SAMPLE), "A log line shows case text.");
    return { versions: versions.length, copyCases: 0 };
  });

  await step("a deleted workflow removes only its own cases", async () => {
    const { workflows, database } = current();
    const count = () =>
      database.connection
        .prepare("SELECT workflow_id, COUNT(*) AS total FROM workflow_cases GROUP BY workflow_id ORDER BY workflow_id")
        .all();
    const before = count();
    assert.ok(before.some((row) => row.workflow_id === main));
    await runCauseEffect(workflows.remove(main));
    assert.deepEqual(
      count(),
      before.filter((row) => row.workflow_id !== main),
    );
    return { workflowsWithCases: before.length - 1 };
  });

  report.passed = true;
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
} finally {
  await stopHost();
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "PASSED" : "FAILED"}: ${join(OUT, "report.json")}\n`);
}
process.exit(report.passed ? 0 : 1);
