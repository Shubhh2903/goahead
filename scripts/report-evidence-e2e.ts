import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentAccessChange, type AgentAccessRole } from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { TEAM_APP_VERSION_HEADER, TEAM_PROTOCOL_VERSION_HEADER } from "@openbot/contracts/team-protocol";
import { AGENT_ACCESS_ROUTES } from "@openbot/contracts/team-protocol/agent-access-v1";
import { AGENT_TASKS_ROUTES } from "@openbot/contracts/team-protocol/agent-tasks-v1";
import { teamCapabilitiesForProtocol, teamCapabilityHeaders } from "@openbot/contracts/team-protocol/current";
import {
  decodeReportEvidenceList,
  decodeReportEvidencePassage,
  REPORT_EVIDENCE_CAPABILITY,
  REPORT_EVIDENCE_CODECS,
  REPORT_EVIDENCE_LIMITS,
  REPORT_EVIDENCE_ROUTES,
  type ReportEvidenceList,
  type ReportEvidencePassage,
} from "@openbot/contracts/team-protocol/report-evidence-v1";
import { TEAM_PROTOCOL_V10 } from "@openbot/contracts/team-protocol/v10";
import { plugin } from "bun";
import { Effect } from "effect";
import { z } from "zod";
import type { ReportEvidenceArgument } from "../src/backend/agent/report-evidence-tool";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { TeamApiBrowser } from "../src/main/team-api/dependencies";
import { completeLines } from "./complete-lines";
import { passwordJoin, passwordSignIn } from "./password-fixtures";

const OUT = resolve(import.meta.dirname, "../.openbot-build/report-evidence");
const HOST_VERSION = "0.0.0-e2e";
const OWNER = { username: "owner-user", password: "owner-password-123" };
const READER = { username: "reader-user", password: "reader-password-123" };
const OUTSIDER = { username: "outsider-user", password: "outsider-password-123" };
const STEP_DEADLINE_MS = 60_000;
const PROTOCOL = TEAM_PROTOCOL_V10;
const SIDECAR = ".openbot-report-evidence.json";
const CALL_MARK = "EVIDENCE-CALL";
const CANARY = "canary-quote-text";

const root = await mkdtemp(join(tmpdir(), "openbot-report-evidence-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

plugin({
  name: "report-evidence-electron-boundary",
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

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { SidebarLayoutStore } = await import("../src/backend/sidebar-layout-store");
const { TeamApiServer } = await import("../src/main/team-api-server");
const { AGENT_ACCESS_FILE, AgentAccessStore } = await import("../src/main/agent-access-store");
const { TeamStore } = await import("../src/main/team-store");

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const waiting = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const log = (entry) => appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const finish = (threadId, turnId) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + process.pid + "-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + process.pid + "-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const calls = text.includes(${JSON.stringify(CALL_MARK)}) ? [...text.matchAll(/<<ARGS([\\s\\S]*?)ARGS>>/g)] : [];
      const match = calls.at(-1);
      if (!match) return setTimeout(() => finish(params.threadId, turnId), 20);
      const id = "tool-" + turnId;
      const args = JSON.parse(Buffer.from(match[1], "base64").toString("utf8"));
      const call = {
        method: "item/tool/call",
        params: {
          threadId: params.threadId,
          turnId,
          callId: "call-" + turnId,
          namespace: "openbot",
          tool: "attach_files_to_response",
          arguments: args,
        },
      };
      waiting.set(id, { threadId: params.threadId, turnId });
      return write({ id, ...call });
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
      else if (!message.method && waiting.has(message.id)) {
        const turn = waiting.get(message.id);
        waiting.delete(message.id);
        log({ turnId: turn.turnId, result: message.result ?? null, error: message.error ?? null });
        finish(turn.threadId, turn.turnId);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: { passed: boolean; fixtures: Record<string, string>; unverified: string[]; steps: Step[] } = {
  passed: false,
  fixtures: {},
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

const captured: string[] = [];
const writeOut = process.stdout.write.bind(process.stdout);
for (const level of ["log", "info", "warn", "error", "debug"] as const)
  console[level] = (...parts: unknown[]) => {
    captured.push(parts.map((part) => (typeof part === "string" ? part : Bun.inspect(part))).join(" "));
  };
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk: string | Uint8Array) => {
    captured.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return stream === process.stdout ? writeOut(chunk) : write(chunk);
  };
}

async function waitForAsync(label: string, read: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!(await read())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

async function waitFor<T>(label: string, read: () => T | null | undefined | false): Promise<T> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

const toolLogSchema = z.object({
  result: z
    .object({ success: z.boolean(), contentItems: z.array(z.object({ text: z.string().optional() })) })
    .nullable(),
});
const attachedSchema = z.object({
  messageId: z.string(),
  attachments: z.array(z.object({ id: z.string(), name: z.string() })),
  evidence: z.object({ claims: z.number(), unverified: z.array(z.number()) }).optional(),
});

function toolLogs() {
  try {
    return completeLines(readFileSync(fakeLog, "utf8"))
      .filter(Boolean)
      .map((line) => toolLogSchema.parse(JSON.parse(line)));
  } catch {
    return [];
  }
}

async function startHost() {
  mkdirSync(userData, { recursive: true });
  const database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
  const team = new TeamStore(join(userData, "openbot-team-server-v2.json"));
  const access = new AgentAccessStore(join(userData, AGENT_ACCESS_FILE));
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(team.initialize());
  assert.equal(await runCauseEffect(access.load()), true, "The roles file did not load.");
  if (!team.getIdentity()) await runCauseEffect(team.configure("E2E Host", OWNER.username, OWNER.password));
  const agents = new AgentService({
    store,
    mailbox,
    browser: agentBrowser,
    sidebarLayout: sidebar,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
    timezone: () => "UTC",
  });
  await runCauseEffect(agents.initialize());
  const server = new TeamApiServer({
    store: team,
    agents,
    mailbox,
    browser: teamBrowser,
    sidebarLayout: sidebar,
    appVersion: HOST_VERSION,
    hiddenAgents: agents,
    agentAccess: access,
    agentTasks: agents,
  });
  const port = await Effect.runPromise(server.start());
  return {
    database,
    agents,
    mailbox,
    server,
    team,
    port,
    generatedRoot: join(store.sharedRoot, "Transfers", "generated"),
  };
}

let host: Awaited<ReturnType<typeof startHost>> | null = null;

async function stopHost(): Promise<void> {
  if (!host) return;
  const stopping = host;
  host = null;
  await Effect.runPromise(stopping.server.stop()).catch(() => undefined);
  await runCauseEffect(stopping.agents.stop()).catch(() => undefined);
  stopping.database.close();
}

function current() {
  assert.ok(host, "The host is not running.");
  return host;
}

async function call(
  path: string,
  input: { token?: string; body?: object; capabilities?: readonly string[]; method?: string } = {},
): Promise<{ status: number; body: string }> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    [TEAM_PROTOCOL_VERSION_HEADER]: String(PROTOCOL),
    [TEAM_APP_VERSION_HEADER]: HOST_VERSION,
    ...teamCapabilityHeaders(PROTOCOL, input.capabilities ?? teamCapabilitiesForProtocol(PROTOCOL)),
  };
  if (input.body) headers["Content-Type"] = "application/json";
  if (input.token) headers.Authorization = `Bearer ${input.token}`;
  const response = await fetch(`http://127.0.0.1:${current().port}${path}`, {
    method: input.method ?? "POST",
    headers,
    body: input.body ? JSON.stringify(input.body) : null,
  });
  return { status: response.status, body: await response.text() };
}

async function login(credentials: { username: string; password: string }): Promise<string> {
  const response = await passwordSignIn(current().team, credentials);
  assert.equal(response.status, 200, `Sign-in returned ${response.status}.`);
  return z.object({ sessionToken: z.string() }).parse(response.body).sessionToken;
}

async function joinTeam(credentials: { username: string; password: string }) {
  const invite = await runCauseEffect(current().team.createInvite("member"));
  const joined = await passwordJoin(current().team, { inviteToken: invite.token, ...credentials });
  assert.equal(joined.status, 201);
  const token = await login(credentials);
  const member = current()
    .team.listMembers()
    .find((candidate) => candidate.username === credentials.username);
  assert.ok(member);
  return { token, id: member.id };
}

async function setRoles(
  token: string,
  revision: number,
  everyone: AgentAccessChange["everyone"],
  roles: AgentAccessRole[],
) {
  const response = await call(AGENT_ACCESS_ROUTES.set, { token, body: { revision, everyone, roles } });
  assert.equal(response.status, 200, `Saving the roles returned ${response.status}.`);
}

async function list(token: string, attachmentId: string): Promise<ReportEvidenceList> {
  const response = await call(REPORT_EVIDENCE_ROUTES.list, { token, body: { attachmentId } });
  assert.equal(response.status, 200, response.body);
  const codec = REPORT_EVIDENCE_CODECS.get(REPORT_EVIDENCE_ROUTES.list);
  assert.ok(codec);
  return decodeReportEvidenceList(codec.response(200, JSON.parse(response.body)));
}

async function passage(token: string, attachmentId: string, claimId: string): Promise<ReportEvidencePassage> {
  const response = await call(REPORT_EVIDENCE_ROUTES.passage, { token, body: { attachmentId, claimId } });
  assert.equal(response.status, 200, response.body);
  const codec = REPORT_EVIDENCE_CODECS.get(REPORT_EVIDENCE_ROUTES.passage);
  assert.ok(codec);
  return decodeReportEvidencePassage(codec.response(200, JSON.parse(response.body)));
}

const generatedFolders = () => {
  try {
    return readdirSync(current().generatedRoot).sort();
  } catch {
    return [];
  }
};

async function publish(agentId: string, paths: string[], evidence?: ReportEvidenceArgument, inThread = false) {
  const { agents } = current();
  const before = toolLogs().length;
  const args = Buffer.from(JSON.stringify({ paths, ...(evidence ? { evidence } : {}) })).toString("base64");
  const text = `${CALL_MARK} <<ARGS${args}ARGS>>`;
  const person = { id: "local", name: "Alex" };
  const task = inThread ? await runCauseEffect(agents.startTask({ agentId, text }, person)) : null;
  if (!task) await runCauseEffect(agents.sendMessage({ agentId, text }, person));
  const entry = await waitFor("the tool result", () => toolLogs()[before]);
  await waitFor("the turn to end", () =>
    agents
      .listQueue(agentId)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );
  const answer = entry.result?.contentItems.map((item) => item.text ?? "").join("\n") ?? "";
  return {
    taskId: task?.id ?? null,
    text: answer,
    attached: entry.result?.success ? attachedSchema.parse(JSON.parse(answer)) : null,
  };
}

const ABSENT: ReportEvidenceList = { claims: [], origin: null };
const UNAVAILABLE: ReportEvidencePassage = { kind: "unavailable" };
const DEADLINE = "18 of 24 projects met the deadline.";
const REPORT = [
  "# Weekly report",
  "",
  DEADLINE,
  "The support queue has 42 open requests.",
  "The team expects a quieter week.",
  "Same line.",
  "Same line.",
  "",
].join("\r\n");
const CSV = `period,state,count\r\n2026-12-14,met,18\r\n2026-12-14,total,24\r\n${CANARY},x,1\r\n`;

try {
  await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
  host = await startHost();
  let owner = await login(OWNER);
  const setup = await step(
    "setup: two members with different access to two agents",
    async () => {
      const create = async (name: string) => {
        const agent = await runCauseEffect(
          current().agents.createAgent({
            name,
            description: `${name} writes reports.`,
            avatarSeed: name.toLowerCase(),
            avatarHue: null,
            initialMessage: "Hello.",
          }),
        );
        await waitFor("the first turn", () =>
          current()
            .agents.listQueue(agent.id)
            .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
        );
        return agent;
      };
      const writer = await create("Writer");
      const other = await create("Other");
      const reader = await joinTeam(READER);
      const outsider = await joinTeam(OUTSIDER);
      await setRoles(owner, 0, { [writer.id]: "none", [other.id]: "none" }, [
        { id: "readers", name: "Readers", agents: { [writer.id]: "view" }, memberIds: [reader.id] },
        { id: "others", name: "Others", agents: { [other.id]: "chat" }, memberIds: [outsider.id] },
      ]);
      return { writer, other, reader: reader.token, outsider: outsider.token };
    },
    () => ({ agents: 2, members: 2 }),
  );
  const { writer, other, reader, outsider } = setup;
  const inWriter = (name: string) => join(writer.workspacePath, name);
  const outside = join(root, "outside.csv");
  await writeFile(outside, CSV);
  await writeFile(inWriter("report.md"), REPORT);
  await writeFile(inWriter("summary.csv"), CSV);
  await writeFile(inWriter("queue.txt"), "Open requests: 42\n");
  const source = (sourceRelativePath: string, firstLine: number, lastLine: number, quote: string) => ({
    sourceRelativePath,
    firstLine,
    lastLine,
    quote,
  });
  const deadlineSource = source("summary.csv", 2, 4, `2026-12-14,met,18\n2026-12-14,total,24\n${CANARY},x,1`);
  const evidence: ReportEvidenceArgument = [
    { claimText: DEADLINE, source: deadlineSource },
    { claimText: "The support queue has 42 open requests.", source: source("queue.txt", 1, 1, "Open requests: 41") },
    { claimText: "The team expects a quieter week.", source: null },
  ];

  await step("publishing refuses a bad anchor and leaves nothing behind", async () => {
    await symlink(outside, inWriter("linked.csv"));
    await writeFile(inWriter(".hidden.txt"), CSV);
    await writeFile(inWriter("binary.txt"), Buffer.from([0x61, 0xff, 0xfe, 0x0a]));
    await writeFile(inWriter("large.txt"), "a\n".repeat(REPORT_EVIDENCE_LIMITS.fileBytes / 2 + 1));
    await writeFile(join(other.workspacePath, "secret.txt"), CSV);
    const before = generatedFolders();
    const refused: string[] = [];
    const refuse = async (entries: ReportEvidenceArgument, paths = [inWriter("report.md")]) => {
      const result = await publish(writer.id, paths, entries);
      assert.equal(result.attached, null, "A bad anchor was accepted.");
      assert.ok(!result.text.includes(CANARY) && !result.text.includes(root), result.text);
      refused.push(result.text);
    };
    await refuse([{ claimText: "Same line." }]);
    await refuse([{ claimText: "This text is not in the report." }]);
    await refuse([{ claimText: DEADLINE }, { claimText: DEADLINE }]);
    for (const path of [
      outside,
      "../Other/secret.txt",
      `../${basename(other.workspacePath)}/secret.txt`,
      "linked.csv",
      ".hidden.txt",
      "binary.txt",
      "large.txt",
      "missing.txt",
    ])
      await refuse([{ claimText: DEADLINE, source: source(path, 2, 2, "2026-12-14,met,18") }]);
    await refuse([{ claimText: DEADLINE }], [inWriter("report.md"), inWriter("queue.txt")]);
    await refuse([{ claimText: DEADLINE }], [inWriter("summary.csv")]);
    const { mailbox } = current();
    const persist = mailbox.persistGeneratedAttachmentsWithConversation;
    mailbox.persistGeneratedAttachmentsWithConversation = () => {
      throw new Error("The database is not available.");
    };
    await refuse(evidence);
    mailbox.persistGeneratedAttachmentsWithConversation = persist;
    assert.deepEqual(generatedFolders(), before);
    return { refused: refused.length };
  });

  const published = await step("the real tool registers the claims, and names the unverified ones", async () => {
    const { attached } = await publish(writer.id, [inWriter("report.md")], evidence);
    assert.ok(attached?.attachments[0]);
    assert.deepEqual(attached.evidence, { claims: 3, unverified: [2, 3] });
    return { reportId: attached.attachments[0].id, messageId: attached.messageId };
  });
  const { reportId, messageId } = published;
  report.fixtures.report = reportId;
  const sidecarPath = () => join(current().generatedRoot, reportId, SIDECAR);

  await step("a report without evidence is an ordinary attachment", async () => {
    await writeFile(inWriter("plain.md"), "# Plain\n");
    const { attached } = await publish(writer.id, [inWriter("plain.md")]);
    const plain = attached?.attachments[0]?.id ?? "";
    assert.ok(plain);
    assert.equal(attached?.evidence, undefined);
    assert.deepEqual(readdirSync(join(current().generatedRoot, plain)).sort(), [".openbot-transfer.json", "plain.md"]);
    assert.deepEqual(await list(owner, plain), ABSENT);
    return { attachmentId: plain };
  });

  await stopHost();
  host = await startHost();
  owner = await login(OWNER);
  const claims = await step("after a restart, a view member reads the claims and the passage", async () => {
    const found = await list(reader, reportId);
    assert.deepEqual(
      found.claims.map(({ text, hasSource }) => ({ text, hasSource })),
      evidence.map(({ claimText }, index) => ({ text: claimText, hasSource: index === 0 })),
    );
    assert.deepEqual(found.origin, { agentId: writer.id, taskId: null, messageId, acceptsMessages: false });
    assert.equal((await list(owner, reportId)).origin?.acceptsMessages, true);
    const [deadline, queue, forecast] = found.claims;
    assert.ok(deadline && queue && forecast);
    assert.deepEqual(await passage(reader, reportId, deadline.id), {
      kind: "passage-found",
      source: { name: "summary.csv", firstLine: 2, lastLine: 4 },
      excerpt: deadlineSource.quote,
    });
    assert.deepEqual(await passage(reader, reportId, queue.id), { kind: "unverified" });
    assert.deepEqual(await passage(reader, reportId, forecast.id), { kind: "unverified" });
    return { deadline: deadline.id };
  });

  await step("the private file has no source text and no way out", async () => {
    const stored = readFileSync(sidecarPath(), "utf8");
    for (const hidden of [CANARY, "2026-12-14", DEADLINE, writer.workspacePath]) assert.ok(!stored.includes(hidden));
    const shared = `Transfers/generated/${reportId}`;
    const query = new URLSearchParams({ path: `${shared}/${SIDECAR}` });
    const direct = await call(`${TEAM_API_ROUTES.sharedFiles}?${query}`, { token: owner, method: "GET" });
    assert.equal(direct.status, 404);
    const workspaceQuery = new URLSearchParams({ botId: writer.id, path: sidecarPath() });
    const byWorkspace = await call(`${TEAM_API_ROUTES.workspaceFiles}?${workspaceQuery}`, {
      token: owner,
      method: "GET",
    });
    assert.equal(byWorkspace.status, 404);
    const { mailbox, agents } = current();
    const folder = await runCauseEffect(agents.listLocalWorkspaceDirectory(writer.id, dirname(sidecarPath())));
    assert.deepEqual(
      folder.entries.map((entry) => entry.name).filter((name) => name.includes("evidence")),
      [],
    );
    const exported = await runCauseEffect(mailbox.listExportAttachments());
    assert.ok(exported.some((file) => file.sourcePath.endsWith("report.md")));
    assert.ok(exported.every((file) => !file.sourcePath.endsWith(SIDECAR)));
    const report = await call(TEAM_API_ROUTES.attachment(reportId), { token: owner, method: "GET" });
    assert.equal(report.body, REPORT);
    return { exported: exported.length };
  });

  await step("a member with no access, another report and an old client learn nothing", async () => {
    assert.deepEqual(await list(outsider, reportId), ABSENT);
    assert.deepEqual(await list(outsider, "no-such-report"), ABSENT);
    assert.deepEqual(await passage(outsider, reportId, claims.deadline), UNAVAILABLE);
    await writeFile(join(other.workspacePath, "report.md"), REPORT);
    const { attached } = await publish(other.id, [join(other.workspacePath, "report.md")], [{ claimText: DEADLINE }]);
    const otherId = attached?.attachments[0]?.id ?? "";
    assert.equal((await list(outsider, otherId)).claims.length, 1);
    assert.deepEqual(await list(reader, otherId), ABSENT);
    assert.deepEqual(await passage(owner, otherId, claims.deadline), UNAVAILABLE);
    writeFileSync(join(current().generatedRoot, otherId, SIDECAR), readFileSync(sidecarPath()));
    assert.deepEqual(await list(owner, otherId), ABSENT);
    const capabilities = teamCapabilitiesForProtocol(PROTOCOL).filter((name) => name !== REPORT_EVIDENCE_CAPABILITY);
    const old = await call(REPORT_EVIDENCE_ROUTES.list, {
      token: owner,
      body: { attachmentId: reportId },
      capabilities,
    });
    assert.equal(old.status, 400);
    const download = await call(TEAM_API_ROUTES.attachment(reportId), { token: owner, method: "GET", capabilities });
    assert.equal(download.status, 200);
    return { otherId };
  });

  await step("a report from a side thread names its thread, and an archived thread takes no message", async () => {
    const { attached, taskId } = await publish(writer.id, [inWriter("report.md")], [{ claimText: DEADLINE }], true);
    const id = attached?.attachments[0]?.id ?? "";
    assert.ok(taskId);
    const open = await list(owner, id);
    assert.equal(open.origin?.taskId, taskId);
    assert.equal(open.origin?.acceptsMessages, true);
    await runCauseEffect(current().agents.closeTask({ agentId: writer.id, taskId }));
    assert.equal((await list(owner, id)).origin?.acceptsMessages, false);
    return { attachmentId: id };
  });

  await step("a correction that is sent again is one message in the thread of the report", async () => {
    const { attached, taskId } = await publish(writer.id, [inWriter("report.md")], [{ claimText: DEADLINE }], true);
    const origin = (await list(owner, attached?.attachments[0]?.id ?? "")).origin;
    assert.ok(taskId && origin?.acceptsMessages);
    assert.equal(origin.taskId, taskId);
    const { agents } = current();
    const otherThread = await runCauseEffect(
      agents.startTask({ agentId: writer.id, text: "Another thread." }, { id: "local", name: "Alex" }),
    );
    const text = `Please check and correct this claim: ${DEADLINE}`;
    const threadBody = { agentId: origin.agentId, taskId: origin.taskId, text, clientMessageId: "correction-thread" };
    const mainBody = { text, clientMessageId: "correction-main", attachmentDraftIds: [], replyToMessageId: null };
    const receipts = new Set<string>();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const sent = await call(AGENT_TASKS_ROUTES.send, { token: owner, body: threadBody });
      assert.equal(sent.status, 202, sent.body);
      receipts.add(z.object({ messageId: z.string() }).parse(JSON.parse(sent.body)).messageId);
    }
    assert.equal(receipts.size, 1);
    const corrections = (messages: readonly { author: string; text: string }[]) =>
      messages.filter((message) => message.author === "user" && message.text === text).length;
    const inThread = (id: string) => corrections(agents.readTask(writer.id, id, "background", "local").messages);
    const inMain = async () => {
      const page = await runCauseEffect(agents.readConversationPageFor(writer.id, "local"));
      return corrections(page.messages);
    };
    await waitForAsync("the correction in the thread", async () => inThread(taskId) === 1);
    assert.equal(inThread(otherThread.id), 0);
    assert.equal(await inMain(), 0);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const sent = await call(TEAM_API_ROUTES.agent.messages(writer.id), { token: owner, body: mainBody });
      assert.equal(sent.status, 202, sent.body);
    }
    await waitForAsync("the correction in the main chat", async () => (await inMain()) === 1);
    assert.equal(inThread(taskId), 1);
    await runCauseEffect(agents.closeTask({ agentId: writer.id, taskId }));
    const late = await call(AGENT_TASKS_ROUTES.send, {
      token: owner,
      body: { ...threadBody, clientMessageId: "correction-late" },
    });
    assert.ok(late.status >= 400, late.body);
    assert.equal(await inMain(), 1);
    return { threadMessages: inThread(taskId), mainMessages: await inMain(), archivedStatus: late.status };
  });

  await step("a changed source is never shown as found", async () => {
    const read = () => passage(reader, reportId, claims.deadline);
    const changed = { kind: "source-changed", source: { name: "summary.csv", firstLine: 2, lastLine: 4 } };
    await writeFile(inWriter("summary.csv"), `${CSV}2026-12-21,met,20\r\n`);
    assert.deepEqual(await read(), { ...changed, excerpt: deadlineSource.quote });
    await writeFile(inWriter("summary.csv"), CSV.replace("met,18", "met,17"));
    assert.deepEqual(await read(), { ...changed, excerpt: null });
    await writeFile(inWriter("summary.csv"), `${CSV}${"a\n".repeat(REPORT_EVIDENCE_LIMITS.fileBytes / 2)}`);
    assert.deepEqual(await read(), { ...changed, excerpt: null });
    await writeFile(inWriter("summary.csv"), Buffer.from([0xff, 0xfe, 0x0a]));
    assert.deepEqual(await read(), { ...changed, excerpt: null });
    await rm(inWriter("summary.csv"));
    assert.deepEqual(await read(), UNAVAILABLE);
    await symlink(outside, inWriter("summary.csv"));
    assert.deepEqual(await read(), UNAVAILABLE);
    await rm(inWriter("summary.csv"));
    await writeFile(inWriter("summary.csv"), CSV);
    assert.equal((await read()).kind, "passage-found");
    return { restored: true };
  });

  await step("a folder that becomes a link out of the workspace is not followed", async () => {
    mkdirSync(inWriter("data"));
    mkdirSync(join(root, "outside-data"));
    await writeFile(inWriter("data/summary.csv"), CSV);
    await writeFile(join(root, "outside-data", "summary.csv"), CSV);
    const nested = { ...deadlineSource, sourceRelativePath: "data/summary.csv" };
    const { attached } = await publish(writer.id, [inWriter("report.md")], [{ claimText: DEADLINE, source: nested }]);
    const id = attached?.attachments[0]?.id ?? "";
    const claimId = (await list(owner, id)).claims[0]?.id ?? "";
    assert.equal((await passage(owner, id, claimId)).kind, "passage-found");
    await rename(inWriter("data"), inWriter("data-before"));
    await symlink(join(root, "outside-data"), inWriter("data"));
    assert.deepEqual(await passage(owner, id, claimId), UNAVAILABLE);
    return { attachmentId: id };
  });

  await step("access that ends stops the next read", async () => {
    await setRoles(owner, 1, { [writer.id]: "none", [other.id]: "none" }, []);
    assert.deepEqual(await list(reader, reportId), ABSENT);
    assert.deepEqual(await passage(reader, reportId, claims.deadline), UNAVAILABLE);
    return { revoked: true };
  });

  await step("a changed report copy hides its claims, and deletion removes the private file", async () => {
    const reportPath = join(current().generatedRoot, reportId, "report.md");
    writeFileSync(reportPath, REPORT.replace("18 of 24", "19 of 24"));
    assert.deepEqual(await list(owner, reportId), ABSENT);
    writeFileSync(reportPath, REPORT);
    assert.equal((await list(owner, reportId)).claims.length, 3);
    await runCauseEffect(current().mailbox.deleteStoredFile(reportId));
    assert.ok(!readdirSync(dirname(sidecarPath())).some((name) => name === SIDECAR || name === "report.md"));
    assert.deepEqual(await list(owner, reportId), ABSENT);
    assert.deepEqual(await passage(owner, reportId, claims.deadline), UNAVAILABLE);
    return { deleted: true };
  });

  await step("the logs have no path, quote or claim", async () => {
    const logs = captured.join("\n");
    for (const hidden of [CANARY, "2026-12-14", DEADLINE, "summary.csv"]) assert.ok(!logs.includes(hidden));
    return { lines: captured.length };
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
