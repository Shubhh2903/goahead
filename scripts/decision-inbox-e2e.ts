import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentAccessChange, AgentEvent, BrowserTab, WorkflowGraph, WorkflowNode } from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { TEAM_APP_VERSION_HEADER, TEAM_PROTOCOL_VERSION_HEADER } from "@openbot/contracts/team-protocol";
import { AGENT_ACCESS_CODECS, AGENT_ACCESS_ROUTES } from "@openbot/contracts/team-protocol/agent-access-v1";
import { teamCapabilitiesForProtocol, teamCapabilityHeaders } from "@openbot/contracts/team-protocol/current";
import {
  DECISION_INBOX_CAPABILITY,
  DECISION_INBOX_CODECS,
  DECISION_INBOX_ROUTES,
  type DecisionListInput,
  type DecisionPage,
  decodeDecisionPage,
  mayChangeDecisions,
} from "@openbot/contracts/team-protocol/decision-inbox-v1";
import { TEAM_PROTOCOL_V1_WEBSOCKET } from "@openbot/contracts/team-protocol/v1";
import { TEAM_PROTOCOL_V10 } from "@openbot/contracts/team-protocol/v10";
import { WORKFLOWS_ROUTES } from "@openbot/contracts/team-protocol/workflows-v1";
import { plugin } from "bun";
import { Effect } from "effect";
import { AttentionRegistry } from "../src/backend/agent/attention-registry";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { AgentLifecycleFailed, AgentService } from "../src/backend/agent-service";
import { AgentStore } from "../src/backend/agent-store";
import { CodexAppServerClient } from "../src/backend/app-server-client";
import { BrowserOperationError } from "../src/backend/browser-effects";
import { CustomAcpAgentsClient } from "../src/backend/custom-acp-agents-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import type { AppServerRequest, RequestId, ResponseDecoder } from "../src/backend/protocol";
import { SidebarLayoutStore } from "../src/backend/sidebar-layout-store";
import { WorkflowGitHubStore } from "../src/backend/workflows/workflow-github-store";
import { WorkflowRunStore } from "../src/backend/workflows/workflow-run-store";
import { WorkflowStore } from "../src/backend/workflows/workflow-store";
import { workflowScheduleDueAt } from "../src/backend/workflows/workflow-triggers";
import { createWorkflows, type WorkflowsHandle } from "../src/backend/workflows/workflows";
import type { TeamApiBrowser } from "../src/main/team-api/dependencies";
import { passwordJoin, passwordSignIn } from "./password-fixtures";

const OUT = resolve(import.meta.dirname, "../.openbot-build/decision-inbox-e2e");
const HOST_VERSION = "0.0.0-e2e";
const OWNER = { username: "owner-user", password: "owner-password-123" };
const MEMBER = { username: "member-user", password: "member-password-123" };
const ADMIN = { username: "admin-user", password: "admin-password-123" };
const STEP_DEADLINE_MS = 30_000;
const PROTOCOL = TEAM_PROTOCOL_V10;

plugin({
  name: "decision-inbox-electron-boundary",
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

const root = await mkdtemp(join(tmpdir(), "openbot-decision-inbox-"));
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

const threadOf = new Map<string, string>();
const agentOf = (threadId: string) => threadOf.get(threadId);
class SilentClient extends CodexAppServerClient {
  override get running(): boolean {
    return true;
  }
  readonly answered: RequestId[] = [];
  override respond(id: RequestId): void {
    this.answered.push(id);
  }
}
class QuestionAgent extends SilentClient {
  override start(): void {}
  override readonly request = <T>(method: string, _params: unknown, decoder: ResponseDecoder<T>) =>
    Effect.sync(() => decoder(method === "thread/start" ? { thread: { id: "session" } } : {}));
}
const tab: BrowserTab = {
  id: "tab-1",
  title: "Private page",
  url: "https://login.example/private",
  loading: false,
  ownerThreadId: null,
  ownerAgentId: null,
};
let secretFails = false;
const publish = (event: AgentEvent) => host?.agents.emit("event", event);
const client = new SilentClient("/nonexistent/agent");
const registry = new AttentionRegistry({
  conversation: {
    agentForThread: agentOf,
    publicThreadId: (_agentId, threadId) => threadId,
    ensureSnapshot: (agentId, threadId) => ({ agentId, threadId, activeTurnId: null, revision: 0, messages: [] }),
    emitConversation: () => {},
  },
  browser: {
    listTabs: () => [tab],
    toolCanUseTab: () => true,
    beginTakeover: () => Effect.succeed(false),
    endTakeover: () => {},
    prepareSecret: () =>
      secretFails
        ? Effect.fail(new BrowserOperationError({ cause: new Error("The page has no password field.") }))
        : Effect.succeed({
            request: { method: "password", origin: "https://login.example", digits: 6 },
            agentScriptedOrigin: false,
            agentScriptTabs: [],
            vaultFillable: false,
            withCode: false,
            submit: () => Effect.succeed("submitted" as const),
            cancel: () => {},
          }),
  },
  hostedSites: { prepareApproval: () => Effect.succeed(null), resolveApproval: () => Effect.void },
  routines: { markNeedsAttention: () => {}, markRunningForTurn: () => {}, runsTurn: () => false },
  emit: (event) => publish(event),
  emitError: () => {},
  emitRuntimeSnapshot: () => {
    if (host)
      publish({
        type: "runtime-snapshot",
        snapshot: { ...host.agents.getRuntimeSnapshot("local"), ...registry.runtimeAttention("local") },
      });
  },
});
let failAttention = false;

interface Host {
  database: OpenBotDatabase;
  agents: AgentService;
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
  agents.pendingDecisions = (agentIds, answers) => {
    if (failAttention) throw new Error("The request list is not available.");
    return registry.pendingDecisions(agentIds, answers);
  };
  const failed = (operation: string) => (failure: { readonly cause: unknown }) =>
    new AgentLifecycleFailed({ operation, cause: failure.cause });
  agents.agentIdForRequest = (requestId) => registry.agentIdForRequest(requestId);
  agents.respondToPrompt = (input, responder) =>
    registry.respondToPrompt(input, responder).pipe(Effect.mapError(failed("respondToPrompt")));
  agents.respondToApproval = (input, responder) =>
    registry.respondToApproval(input, responder).pipe(Effect.mapError(failed("respondToApproval")));
  agents.respondToBrowserTakeover = (input, fromMember) =>
    registry.respondToBrowserTakeover(input, fromMember).pipe(Effect.mapError(failed("respondToBrowserTakeover")));
  const workflows = await Effect.runPromise(
    createWorkflows({
      store: new WorkflowStore({ database, nextDueAt: workflowScheduleDueAt(() => "UTC") }),
      runs: new WorkflowRunStore({ database }),
      github: new WorkflowGitHubStore({ database }),
      githubApp: () => null,
      delivery: (deliveryId) => ({ status: "completed", turnId: `turn-${deliveryId}`, error: null }),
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
    workflows: { ...workflows, rotateWorkflowSecret: unused },
  });
  const port = await Effect.runPromise(server.start());
  return { database, agents, workflows, server, team, port };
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
  const response = await passwordSignIn(current().team, credentials);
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

const approvalGraph = (agentId?: string): WorkflowGraph => ({
  nodes: [
    node("trigger", "trigger", { trigger: "webhook" }, 0),
    node("approve", "approval", { question: "Approve order?" }, 300),
    ...(agentId ? [node("agent", "agent", { agentId, text: "Ship it." }, 600)] : []),
  ],
  edges: [
    { id: "e1", from: "trigger", to: "approve", type: "text" },
    ...(agentId ? [{ id: "e2", from: "approve", to: "agent", type: "text" as const }] : []),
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

async function read(
  token: string,
  input: DecisionListInput = {},
  capabilities = teamCapabilitiesForProtocol(PROTOCOL),
): Promise<DecisionPage> {
  const response = await call(DECISION_INBOX_ROUTES.list, { token, body: input, capabilities });
  assert.equal(response.status, 200, `The list returned ${response.status}: ${JSON.stringify(response.body)}`);
  const codec = DECISION_INBOX_CODECS.get(DECISION_INBOX_ROUTES.list);
  assert.ok(codec);
  const page = decodeDecisionPage(codec.response(200, response.body));
  assert.equal(page.complete, !failAttention);
  return page;
}

const requestIds = (page: DecisionPage) =>
  page.items.flatMap((item) => (item.kind === "workflow" ? [] : [item.requestId]));

async function openEvents(token: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${current().port}${TEAM_API_ROUTES.events}`, [
    TEAM_PROTOCOL_V1_WEBSOCKET,
    `openbot-token.${token}`,
  ]);
  const received: { type: string; text: string }[] = [];
  const waiters = new Set<() => void>();
  socket.addEventListener("message", (message) => {
    const event = record(JSON.parse(String(message.data)), "event");
    received.push({ type: text(event.type, "event type"), text: String(message.data) });
    for (const wake of [...waiters]) wake();
  });
  await new Promise<void>((opened, reject) => {
    socket.addEventListener("open", () => opened(), { once: true });
    socket.addEventListener("error", () => reject(new Error("The event socket did not open.")), { once: true });
  });
  let mark = 0;
  const next = (type: string) =>
    new Promise<string>((found) => {
      const look = () => {
        const event = received.slice(mark).find((candidate) => candidate.type === type);
        if (!event) return;
        waiters.delete(look);
        found(event.text);
      };
      waiters.add(look);
      look();
    });
  socket.send(
    JSON.stringify({
      type: "agent-event-scope",
      includeConversations: false,
      capabilities: teamCapabilitiesForProtocol(PROTOCOL),
    }),
  );
  await next("runtime-snapshot");
  return {
    next,
    clear: () => {
      mark = received.length;
    },
    changes: () => received.slice(mark).filter(mayChangeDecisions),
    text: () =>
      received
        .slice(mark)
        .map((event) => event.text)
        .join("\n"),
    close: () => socket.close(),
  };
}

const takeover = (id: string, tool: "request_takeover" | "submit_secret") =>
  Effect.runPromise(
    registry.surfaceBrowserTakeover(client, {
      id,
      method: "item/tool/call",
      params: {
        threadId: "Chatter-main",
        turnId: `turn-${id}`,
        callId: `call-${id}`,
        namespace: "openbot_browser",
        tool,
        arguments: { tabId: tab.id },
      },
    }),
  );

function ask(threadId: string, id: string | number): void {
  registry.surfaceDynamicPrompt(client, {
    id,
    method: "item/tool/call",
    params: {
      threadId,
      turnId: `turn-${id}`,
      callId: `call-${id}`,
      tool: "ask_user",
      arguments: { questions: [{ id: "q", header: "Secret plan", question: "Which one?", options: null }] },
    },
  });
}

const approvalRequest = (threadId: string, id: string | number) => ({
  id,
  method: "item/commandExecution/requestApproval",
  params: { threadId, turnId: `turn-${id}`, itemId: `item-${id}`, command: "rm private.txt", cwd: "/private" },
});

try {
  host = await startHost();
  const owner = await login(OWNER);
  const { member, admin, chatter, viewer, closed } = await step(
    "setup: a member with chat, view and no access",
    async () => {
      const { agents, team } = current();
      const create = async (name: string) => {
        const profile = { name, description: name, avatarSeed: name.toLowerCase(), avatarHue: null };
        const agentId = (await runCauseEffect(agents.createAgentProfile(profile))).id;
        threadOf.set(`${name}-main`, agentId).set(`${name}-side`, agentId);
        return agentId;
      };
      const viewer = await create("Viewer");
      const chatter = await create("Chatter");
      const closed = await create("Closed");
      const join = async (credentials: typeof MEMBER, role: "member" | "admin") => {
        const invite = await runCauseEffect(team.createInvite(role));
        const joined = await passwordJoin(current().team, { inviteToken: invite.token, ...credentials });
        assert.equal(joined.status, 201);
        return login(credentials);
      };
      const member = await join(MEMBER, "member");
      const admin = await join(ADMIN, "admin");
      await setLevels(owner, { [viewer]: "view", [chatter]: "chat", [closed]: "none" });
      return { viewer, chatter, closed, member, admin };
    },
    () => ({ agents: 3 }),
  );

  await step("an older client is refused, and an empty list is complete", async () => {
    const capabilities = teamCapabilitiesForProtocol(PROTOCOL).filter((name) => name !== DECISION_INBOX_CAPABILITY);
    const older = await call(DECISION_INBOX_ROUTES.list, { token: owner, body: {}, capabilities });
    assert.equal(older.status, 400);
    const empty = await read(owner);
    assert.deepEqual(empty.counts, { question: 0, approval: 0, browser: 0, workflow: 0 });
    assert.equal(empty.complete, true);
    return empty.counts;
  });

  await step("requests: each person reads and counts only what that person may answer", async () => {
    ask("Chatter-main", 7);
    ask("Chatter-side", "7");
    ask("Viewer-main", "viewer-question");
    ask("Closed-main", "closed-question");
    registry.surfaceApproval(client, approvalRequest("Chatter-main", "command"), "command");
    const ownerRequest = approvalRequest("Chatter-main", "owner-only");
    Effect.runFork(
      registry.awaitPhoneFeedbackApproval(client, ownerRequest, {
        requestId: "owner-only",
        agentId: chatter,
        threadId: "Chatter-main",
        turnId: "turn-owner-only",
        kind: "command",
        command: null,
        cwd: null,
        reason: null,
        grantRoot: null,
        permissions: null,
      }),
    );
    registry.surfaceLocalApproval(
      {
        key: "mail",
        agentId: chatter,
        threadId: "Chatter-main",
        turnId: "turn-mail",
        detail: "Private mail",
        complete: true,
      },
      async () => {},
    );
    const forMember = await read(member);
    const forOwner = await read(owner);
    assert.deepEqual(new Set(requestIds(forMember)), new Set([7, "7", "command"]));
    assert.deepEqual(forMember.counts, { question: 2, approval: 1, browser: 0, workflow: 0 });
    assert.deepEqual(forOwner.counts, { question: 4, approval: 2, browser: 0, workflow: 0 });
    assert.ok(requestIds(forOwner).includes("owner-only"));
    const wire = JSON.stringify([forMember, forOwner]);
    for (const hidden of ["Private mail", "local-only", "Secret plan", "rm private.txt", "/private"])
      assert.ok(!wire.includes(hidden), `The list shows "${hidden}".`);
    const local = registry.pendingDecisions(new Set([chatter]), {
      owner: true,
      admin: true,
      localDesktop: true,
      browserSecrets: true,
    });
    assert.ok(local.some((item) => String(item.requestId).startsWith("local-only:")));
    return { member: forMember.counts, owner: forOwner.counts };
  });

  await step("pages: every item shows once, and a changed list starts again", async () => {
    for (let index = 0; index < 130; index += 1) ask("Chatter-side", `bulk-${index}`);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: DecisionPage = await read(member, { kind: "question", limit: 50, ...(cursor ? { cursor } : {}) });
      assert.equal(page.counts.question, 132);
      assert.equal(page.restarted, false);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(seen.length, 132);
    assert.equal(new Set(seen).size, 132);
    const first = await read(member, { kind: "question", limit: 10 });
    assert.ok(first.nextCursor);
    for (const input of [{ kind: "approval" as const }, {}]) {
      const mixed = await call(DECISION_INBOX_ROUTES.list, {
        token: member,
        body: { ...input, cursor: first.nextCursor },
      });
      assert.equal(mixed.status, 400);
    }
    const stolen = await call(DECISION_INBOX_ROUTES.list, {
      token: owner,
      body: { kind: "question", cursor: first.nextCursor },
    });
    assert.equal(stolen.status, 400);
    await runCauseEffect(registry.respondToPrompt({ requestId: "bulk-0", answers: { q: ["A"] } }));
    const changed = await read(member, { kind: "question", limit: 10, cursor: first.nextCursor });
    assert.equal(changed.restarted, true);
    assert.equal(changed.counts.question, 131);
    for (let index = 1; index < 130; index += 1)
      await runCauseEffect(registry.respondToPrompt({ requestId: `bulk-${index}`, answers: { q: ["A"] } }));
    return { items: seen.length };
  });

  await step("a request ID that is used again is a new decision", async () => {
    const itemOf = async () =>
      (await read(member, { limit: 50 })).items.find((item) => item.kind !== "workflow" && item.requestId === 7)?.id;
    const before = await itemOf();
    await runCauseEffect(registry.respondToPrompt({ requestId: 7, answers: { q: ["A"] } }));
    assert.equal(await itemOf(), undefined);
    ask("Chatter-main", 7);
    const after = await itemOf();
    assert.ok(before && after && before !== after);
    return { changed: true };
  });

  const steps = (page: DecisionPage) =>
    page.items.flatMap((item) => (item.kind === "workflow" ? [{ id: item.id, title: item.title }] : []));

  await step("workflows: open approval steps follow access, and a decision removes the step", async () => {
    const open = await workflow("Orders", approvalGraph(chatter));
    const restricted = await workflow("Viewer orders", approvalGraph(viewer));
    await runCauseEffect(current().workflows.setConcurrency({ workflowId: open, mode: "parallel", limit: 2 }));
    await deliver(open, "order-1", "First");
    await deliver(open, "order-2", "Second");
    await deliver(restricted, "order-3", "Third");
    const forMember = await read(member, { kind: "workflow" });
    const forOwner = await read(owner, { kind: "workflow" });
    assert.deepEqual(
      steps(forMember).map((item) => item.title),
      ["Orders", "Orders"],
    );
    assert.equal(forOwner.counts.workflow, 3);
    const [older, newer] = steps(forMember);
    assert.ok(older && newer);
    const approved = await call(WORKFLOWS_ROUTES.decide, { token: member, body: { stepId: older.id, approved: true } });
    assert.equal(approved.status, 200);
    assert.deepEqual(
      steps(await read(member, { kind: "workflow" })).map((item) => item.id),
      [newer.id],
    );
    const rejected = await call(WORKFLOWS_ROUTES.decide, {
      token: member,
      body: { stepId: newer.id, approved: false },
    });
    assert.equal(rejected.status, 200);
    assert.equal((await read(member)).counts.workflow, 0);
    assert.equal((await read(owner)).counts.workflow, 1);
    return { member: forMember.counts.workflow, owner: forOwner.counts.workflow };
  });

  await step("a source that fails gives a partial list without its count", async () => {
    failAttention = true;
    const partial = await read(owner);
    failAttention = false;
    assert.equal(partial.complete, false);
    assert.deepEqual(partial.counts, { question: null, approval: null, browser: null, workflow: 1 });
    return partial.counts;
  });

  await step("events: a member learns of each change, and of nothing that is closed to that member", async () => {
    const events = await openEvents(member);
    try {
      events.clear();
      ask("Closed-main", "closed-event");
      await runCauseEffect(registry.respondToPrompt({ requestId: "closed-event", answers: { q: ["A"] } }));
      registry.surfaceLocalApproval(
        {
          key: "second-mail",
          agentId: chatter,
          threadId: "Chatter-main",
          turnId: "turn-second-mail",
          detail: "Second private mail",
          complete: true,
        },
        async () => {},
      );
      registry.dropLocalApprovals("second-mail");
      ask("Chatter-main", "open-event");
      assert.match(await events.next("prompt"), /open-event/u);
      assert.deepEqual(
        events.changes().map((event) => event.type),
        ["prompt"],
      );
      for (const hidden of [closed, "closed-event", "second-mail", "Second private mail"])
        assert.ok(!events.text().includes(hidden), `An event shows "${hidden}".`);

      events.clear();
      await runCauseEffect(registry.respondToPrompt({ requestId: "open-event", answers: { q: ["A"] } }));
      await events.next("agent-input-resolved");

      events.clear();
      registry.surfaceApproval(client, approvalRequest("Chatter-main", "approval-event"), "command");
      await events.next("approval");
      registry.cancelRequest(client, "approval-event");
      await events.next("agent-input-resolved");

      events.clear();
      const workflowId = await workflow("Event orders", approvalGraph(chatter));
      await events.next("workflows-changed");
      events.clear();
      await deliver(workflowId, "order-event", "Event");
      assert.deepEqual(JSON.parse(await events.next("workflows-changed")), { type: "workflows-changed", workflowId });
      const [waiting] = steps(await read(member, { kind: "workflow" }));
      assert.ok(waiting);
      events.clear();
      await runCauseEffect(current().workflows.decide({ stepId: waiting.id, approved: false }));
      await events.next("workflows-changed");
      assert.equal((await read(member)).counts.workflow, 0);

      events.clear();
      await setLevels(owner, { [viewer]: "view", [chatter]: "chat", [closed]: "none" }, 1);
      await events.next("agent-access-changed");
      return { covered: ["prompt", "approval", "workflow", "access"] };
    } finally {
      events.close();
    }
  });

  await step(
    "browser: a takeover is listed, resumed and cancelled, and needs the secure sign-in for a secret",
    async () => {
      tab.ownerAgentId = chatter;
      const events = await openEvents(member);
      const answer = (requestId: string | number, decision: "complete" | "cancel") =>
        call(TEAM_API_ROUTES.respond.browserTakeover, { token: member, body: { requestId, decision } });
      const listed = async (capabilities?: Parameters<typeof read>[2]) =>
        (await read(member, { kind: "browser" }, capabilities)).items.flatMap((item) =>
          item.kind === "browser" ? [item] : [],
        );
      const outcomes: string[] = [];
      try {
        for (const decision of ["complete", "cancel"] as const) {
          events.clear();
          const result = takeover(`takeover-${decision}`, "request_takeover");
          await events.next("browser-takeover-requested");
          const page = await read(member, { kind: "browser" });
          assert.equal(page.counts.browser, 1);
          assert.deepEqual(requestIds(page), [`takeover-${decision}`]);
          assert.ok(!JSON.stringify(page).includes("login.example"));
          assert.equal((await answer(`takeover-${decision}`, decision)).status, 204);
          outcomes.push(JSON.stringify((await result).contentItems));
          await events.next("browser-takeover-resolved");
          assert.deepEqual(await listed(), []);
        }
        assert.match(outcomes[0] ?? "", /"status\\*":\\*"completed/u);
        assert.match(outcomes[1] ?? "", /"status\\*":\\*"cancelled/u);
        events.clear();
        const secret = takeover("secret", "submit_secret");
        await events.next("browser-takeover-requested");
        const [item] = await listed();
        assert.ok(item);
        const older = teamCapabilitiesForProtocol(PROTOCOL).filter((name) => name !== "browser-secret-handoff");
        assert.deepEqual(await listed(older), []);
        assert.equal((await read(member, {}, older)).counts.browser, 0);
        assert.equal((await answer(item.requestId, "cancel")).status, 204);
        await secret;

        events.clear();
        secretFails = true;
        assert.equal((await takeover("secret-fails", "submit_secret")).success, false);
        await events.next("browser-takeover-resolved");
        assert.deepEqual(await listed(), []);
        return { resumed: true, cancelled: true, withoutSecureSignIn: 0 };
      } finally {
        secretFails = false;
        events.close();
      }
    },
  );

  await step("an admin-only question is listed for the admin and the owner only", async () => {
    registry.surfaceUiBlock(
      client,
      {
        id: "admin-only",
        method: "item/tool/call",
        params: { threadId: "Chatter-main", turnId: "turn-admin-only", callId: "call-admin-only" },
      },
      {
        blockId: "admin-block",
        spec: {
          type: "confirm",
          title: "Delete the records?",
          actions: [
            { id: "delete", label: "Delete", style: "danger" },
            { id: "keep", label: "Keep" },
          ],
        },
      },
    );
    const has = async (token: string) =>
      requestIds(await read(token, { kind: "question", limit: 50 })).includes("admin-only");
    const listed = { member: await has(member), admin: await has(admin), owner: await has(owner) };
    assert.deepEqual(listed, { member: false, admin: true, owner: true });
    registry.cancelRequest(client, "admin-only");
    return listed;
  });

  await step("two people answer at the same time, and one answer has an effect", async () => {
    ask("Chatter-main", "race");
    registry.surfaceApproval(client, approvalRequest("Chatter-main", "race-approval"), "command");
    const both = async (path: string, bodies: readonly [unknown, unknown]) =>
      (
        await Promise.all([
          call(path, { token: member, body: bodies[0] }),
          call(path, { token: admin, body: bodies[1] }),
        ])
      ).map((response) => response.status);
    const answers = (requestId: string) => client.answered.filter((id) => id === requestId).length;
    const prompt = await both(TEAM_API_ROUTES.respond.prompt, [
      { requestId: "race", answers: { q: ["A"] } },
      { requestId: "race", answers: { q: ["B"] } },
    ]);
    assert.deepEqual([...prompt].sort(), [204, 409]);
    assert.equal(answers("race"), 1);
    const approval = await both(TEAM_API_ROUTES.respond.approval, [
      { requestId: "race-approval", decision: "accept" },
      { requestId: "race-approval", decision: "decline" },
    ]);
    assert.deepEqual([...approval].sort(), [204, 409]);
    assert.equal(answers("race-approval"), 1);

    const workflowId = await workflow("Race orders", approvalGraph(chatter));
    await deliver(workflowId, "order-race", "Race");
    const [waiting] = steps(await read(member, { kind: "workflow" }));
    assert.ok(waiting);
    const decided = await both(WORKFLOWS_ROUTES.decide, [
      { stepId: waiting.id, approved: true },
      { stepId: waiting.id, approved: false },
    ]);
    assert.deepEqual([...decided].sort(), [200, 400]);
    return { prompt, approval, workflow: decided };
  });

  await step("an answer from before a restart cannot reach a new request of a custom agent", async () => {
    const question = async (turnId: string) => {
      const child = new QuestionAgent("/nonexistent/agent");
      const agent = new CustomAcpAgentsClient(
        () => [{ id: "alpha", name: "Alpha", command: "alpha", args: [], env: [], usagePrompt: null }],
        () => child,
        () => Effect.succeed("/nonexistent/agent"),
      );
      agent.start();
      const requested = new Promise<AppServerRequest>((resolveRequest) => agent.once("request", resolveRequest));
      const thread = await runCauseEffect(
        agent.request("thread/start", { model: "alpha/default", cwd: root }, (value) =>
          text(record(record(value, "response").thread, "thread").id, "thread ID"),
        ),
      );
      threadOf.set(thread, chatter);
      child.emit("request", {
        id: `child-${turnId}`,
        method: "item/tool/requestUserInput",
        params: {
          threadId: "session",
          turnId,
          questions: [{ id: "q", header: "Plan", question: "Which one?", options: null }],
        },
      });
      const request = await requested;
      registry.surfacePrompt(agent, request);
      return { id: request.id, answered: child.answered, close: () => registry.cancelRequest(agent, request.id) };
    };
    const before = await question("turn-before");
    before.close();
    const after = await question("turn-after");
    const stale = await call(TEAM_API_ROUTES.respond.prompt, {
      token: member,
      body: { requestId: before.id, answers: { q: ["A"] } },
    });
    assert.equal(stale.status, 409);
    assert.deepEqual(after.answered, []);
    after.close();
    return { stale: stale.status };
  });

  await step("access that ends removes the items at once", async () => {
    await setLevels(owner, { [chatter]: "view" }, 2);
    const page = await read(member);
    assert.ok(page.items.every((item) => item.kind === "workflow" || item.agentId !== chatter));
    return page.counts;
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
