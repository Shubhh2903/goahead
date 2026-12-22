import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { AgentAccessChange, ChannelMessage, WorkflowGraph, WorkflowNode } from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { TEAM_APP_VERSION_HEADER, TEAM_PROTOCOL_VERSION_HEADER } from "@openbot/contracts/team-protocol";
import { AGENT_ACCESS_ROUTES } from "@openbot/contracts/team-protocol/agent-access-v1";
import { AGENT_THREAD_FILES_ROUTES } from "@openbot/contracts/team-protocol/agent-thread-files-v1";
import { attachmentRangePath } from "@openbot/contracts/team-protocol/attachment-ranges-v1";
import { CHANNEL_ROUTES } from "@openbot/contracts/team-protocol/channels-v1";
import { teamCapabilitiesForProtocol, teamCapabilityHeaders } from "@openbot/contracts/team-protocol/current";
import { SPOKEN_MESSAGE_ROUTES } from "@openbot/contracts/team-protocol/spoken-message-v1";
import { SPREADSHEET_CELLS_ROUTES } from "@openbot/contracts/team-protocol/spreadsheet-cells-v1";
import { TEAM_PROTOCOL_V10 } from "@openbot/contracts/team-protocol/v10";
import { WORKFLOWS_MEDIA_ROUTES } from "@openbot/contracts/team-protocol/workflows-media-v1";
import { WORKFLOWS_ROUTES } from "@openbot/contracts/team-protocol/workflows-v1";
import { WORKSPACE_DIRECTORY_ROUTES } from "@openbot/contracts/team-protocol/workspace-directory-v1";
import { sourceText } from "@openbot/i18n/source";
import { plugin } from "bun";
import { Effect } from "effect";
import { strToU8, zipSync } from "fflate";
import { z } from "zod";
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
import { workflowScheduleDueAt } from "../src/backend/workflows/workflow-triggers";
import { createWorkflows } from "../src/backend/workflows/workflows";
import type { TeamApiBrowser } from "../src/main/team-api/dependencies";
import { passwordJoin, passwordSignIn } from "./password-fixtures";

const OUT = resolve(import.meta.dirname, "../.openbot-build/attachment-access-e2e");
const HOST_VERSION = "0.0.0-e2e";
const OWNER = { username: "owner-user", password: "owner-password-123" };
const READER = { username: "reader-user", password: "reader-password-123" };
const OUTSIDER = { username: "outsider-user", password: "outsider-password-123" };
const STEP_DEADLINE_MS = 60_000;
const PROTOCOL = TEAM_PROTOCOL_V10;
const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const NAME = "private-plan-7c1e.png";
const CHANNEL_MESSAGES = 5_000;
const WORKFLOW_STEPS = 20_000;

plugin({
  name: "attachment-access-electron-boundary",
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
    "Desktop, web and phone screens: this check covers the host and its Team API.",
    "The picture resize of the desktop app: a stand-in returns the source file and counts its calls.",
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

const root = await mkdtemp(join(tmpdir(), "openbot-attachment-access-"));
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

const captured: string[] = [];
for (const level of ["log", "info", "warn", "error", "debug"] as const)
  console[level] = (...parts: unknown[]) => {
    captured.push(parts.map((part) => (typeof part === "string" ? part : Bun.inspect(part))).join(" "));
  };

const previewed: string[] = [];

async function startHost() {
  mkdirSync(userData, { recursive: true });
  const database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
  const team = new TeamStore(join(userData, "openbot-team-server-v2.json"));
  const access = new AgentAccessStore(join(userData, AGENT_ACCESS_FILE));
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(store.initialize());
  await runCauseEffect(mailbox.initialize());
  await runCauseEffect(team.initialize());
  assert.equal(await runCauseEffect(access.load()), true, "The roles file did not load.");
  if (!team.getIdentity()) await runCauseEffect(team.configure("E2E Host", OWNER.username, OWNER.password));
  const agents = new AgentService({ store, mailbox, browser: agentBrowser, sidebarLayout: sidebar });
  const runs = new WorkflowRunStore({ database });
  const workflowStore = new WorkflowStore({ database, nextDueAt: workflowScheduleDueAt(() => "UTC") });
  const workflows = await Effect.runPromise(
    createWorkflows({
      store: workflowStore,
      runs,
      github: new WorkflowGitHubStore({ database }),
      githubApp: () => null,
      delivery: () => null,
      turnAnswer: () => "",
      sendHandoff: unused,
      stopDelivery: () => Effect.void,
      generateText: () => Effect.fail({ message: "No model step runs in this check." }),
      keepPicture: (draftId, types) =>
        mailbox.keepDraft(draftId, types).pipe(Effect.map((kept) => (typeof kept === "string" ? kept : kept.id))),
      notify: () => {},
      connectionOn: () => false,
      post: unused,
      changed: () => {},
      rearm: () => {},
      timezone: () => "UTC",
    }),
  );
  const server = new TeamApiServer({
    store: team,
    agents,
    agentTasks: agents,
    mailbox,
    browser: teamBrowser,
    sidebarLayout: sidebar,
    appVersion: HOST_VERSION,
    hiddenAgents: agents,
    agentAccess: access,
    channels: agents.channels,
    workflows: { ...workflows, rotateWorkflowSecret: unused },
    attachmentPreviews: {
      file: (attachmentId, source) =>
        Effect.sync(() => {
          previewed.push(attachmentId);
          return source;
        }),
    },
  });
  const port = await Effect.runPromise(server.start());
  return { database, agents, mailbox, runs, workflowStore, workflows, server, team, port };
}

let host: Awaited<ReturnType<typeof startHost>> | null = null;

async function stopHost(): Promise<void> {
  if (!host) return;
  const stopping = host;
  host = null;
  await Effect.runPromise(stopping.server.stop()).catch(() => undefined);
  await Effect.runPromise(stopping.workflows.close()).catch(() => undefined);
  await runCauseEffect(stopping.agents.stop()).catch(() => undefined);
  stopping.database.close();
}

function current() {
  assert.ok(host, "The host is not running.");
  return host;
}

async function call(method: string, path: string, token: string, body?: object | Buffer) {
  const bytes = body instanceof Buffer;
  const response = await fetch(`http://127.0.0.1:${current().port}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      [TEAM_PROTOCOL_VERSION_HEADER]: String(PROTOCOL),
      [TEAM_APP_VERSION_HEADER]: HOST_VERSION,
      ...teamCapabilityHeaders(PROTOCOL, teamCapabilitiesForProtocol(PROTOCOL)),
      ...(body ? { "Content-Type": bytes ? "application/octet-stream" : "application/json" } : {}),
    },
    body: body === undefined ? null : bytes ? new Uint8Array(body) : JSON.stringify(body),
  });
  const headers = Object.fromEntries(response.headers);
  delete headers.date;
  return { status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) };
}

async function login(credentials: { username: string; password: string }): Promise<string> {
  const response = await passwordSignIn(current().team, credentials);
  assert.equal(response.status, 200, `Sign-in returned ${response.status}.`);
  return z.object({ sessionToken: z.string() }).parse(response.body).sessionToken;
}

async function joinTeam(credentials: typeof READER) {
  const invite = await runCauseEffect(current().team.createInvite("member"));
  const joined = await passwordJoin(current().team, { inviteToken: invite.token, ...credentials });
  assert.equal(joined.status, 201);
  const member = current()
    .team.listMembers()
    .find((candidate) => candidate.username === credentials.username);
  assert.ok(member);
  return { token: await login(credentials), id: member.id };
}

async function setAccess(token: string, change: AgentAccessChange) {
  const response = await call("POST", AGENT_ACCESS_ROUTES.set, token, change);
  assert.equal(response.status, 200, `Saving the roles returned ${response.status}.`);
}

const filePaths = (id: string) => [
  TEAM_API_ROUTES.attachment(id),
  attachmentRangePath(id, { start: 4, length: 8 }),
  TEAM_API_ROUTES.attachmentPreview(id),
];

async function reads(token: string, id: string, label: string) {
  const [whole, range, preview] = await Promise.all(filePaths(id).map((path) => call("GET", path, token)));
  assert.ok(whole && range && preview);
  assert.deepEqual([whole.status, range.status, preview.status], [200, 200, 200], label);
  assert.deepEqual(whole.body, PICTURE, label);
  assert.deepEqual(range.body, PICTURE.subarray(4, 12), label);
  assert.deepEqual(preview.body, PICTURE, label);
}

async function refuses(token: string, id: string, label: string) {
  const before = previewed.length;
  const answers = await Promise.all(filePaths(id).map((path) => call("GET", path, token)));
  const unknown = await Promise.all(filePaths("no-such-file").map((path) => call("GET", path, token)));
  assert.deepEqual(answers, unknown, label);
  for (const answer of answers) {
    assert.equal(answer.status, 404, label);
    assert.ok(answer.body.toString("utf8").includes(sourceText("error.team.attachmentNotFound")), label);
  }
  assert.equal(previewed.length, before, `${label}: a preview was read.`);
}

const uploadSchema = z.object({ id: z.string() });
async function upload(token: string): Promise<string> {
  const path = `${TEAM_API_ROUTES.attachments}?name=${NAME}&mime=image%2Fpng`;
  const response = await call("POST", path, token, PICTURE);
  assert.equal(response.status, 201, response.body.toString("utf8"));
  const body = JSON.parse(response.body.toString("utf8"));
  assert.ok(!("uploadedByMemberId" in body), "The upload answer names the uploader.");
  return uploadSchema.parse(body).id;
}

const generate = async (
  owner: { ownerAgentId?: string; ownerThreadId?: string } = {},
  file = { bytes: PICTURE, name: NAME, mimeType: "image/png" },
) => (await runCauseEffect(current().mailbox.storeGeneratedAttachment({ ...file, ...owner }))).id;

const SHEET_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const OFFICE_LINKS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_LINKS = "http://schemas.openxmlformats.org/package/2006/relationships";
const linkList = (type: string, target: string) =>
  strToU8(
    `<Relationships xmlns="${PACKAGE_LINKS}"><Relationship Id="rId1" Type="${OFFICE_LINKS}/${type}" Target="${target}"/></Relationships>`,
  );
const CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const workbook = () =>
  Buffer.from(
    zipSync({
      "[Content_Types].xml": strToU8(
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${CONTENT_TYPE}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CONTENT_TYPE}.worksheet+xml"/></Types>`,
      ),
      "_rels/.rels": linkList("officeDocument", "xl/workbook.xml"),
      "xl/workbook.xml": strToU8(
        `<workbook xmlns="${SHEET_MAIN}" xmlns:r="${OFFICE_LINKS}"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      "xl/_rels/workbook.xml.rels": linkList("worksheet", "worksheets/sheet1.xml"),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet xmlns="${SHEET_MAIN}"><sheetData><row r="1"><c r="A1"><v>4200</v></c></row></sheetData></worksheet>`,
      ),
    }),
  );

const storedPath = (id: string) => {
  const path = current().mailbox.listStoredFiles([id])[0]?.path;
  assert.ok(path);
  return path;
};

const sharedPath = (path: string) => `Shared/${relative(current().agents.sharedRoot, path).replaceAll("\\", "/")}`;

const getShared = (token: string, path: string) =>
  call("GET", `${TEAM_API_ROUTES.sharedFiles}?${new URLSearchParams({ path })}`, token);

async function opensPath(token: string, path: string, label: string) {
  const answer = await getShared(token, path);
  assert.equal(answer.status, 200, `${label}: ${answer.status}`);
  assert.deepEqual(answer.body, PICTURE, label);
}

async function refusesPath(token: string, path: string, label: string) {
  const [answer, missing] = [await getShared(token, path), await getShared(token, "Shared/no-such-file.png")];
  assert.equal(answer.status, 404, `${label}: ${answer.status}`);
  assert.deepEqual(answer, missing, label);
}

const readCell = (token: string, path: string) =>
  call("POST", SPREADSHEET_CELLS_ROUTES.read, token, {
    file: { kind: "shared", path },
    sheet: "Budget",
    row: 0,
    column: 0,
  });

async function sendTo(agentId: string): Promise<string> {
  const { mailbox } = current();
  const [draft] = await runCauseEffect(
    mailbox.prepareImportedAttachments([], [{ name: NAME, mimeType: "image/png", bytes: PICTURE }]),
  );
  assert.ok(draft);
  const receipt = await runCauseEffect(
    mailbox.enqueue({ sender: { kind: "user" }, recipientAgentIds: [agentId], text: "Look.", draftIds: [draft.id] }),
  );
  const file = mailbox.listStoredFiles().find((item) => item.messageId === receipt.messageId);
  assert.ok(file);
  return file.attachment.id;
}

const node = (id: string, kind: WorkflowNode["kind"], fields: WorkflowNode["fields"], x: number): WorkflowNode => ({
  id,
  kind,
  at: { x, y: 0 },
  fields,
});

const pictureGraph = (agentId: string, fileId: string | null): WorkflowGraph => ({
  nodes: [
    node("agent", "agent", { agentId, text: "Look." }, 0),
    ...(fileId ? [node("picture", "asset", { fileId, file: NAME }, 300)] : []),
  ],
  edges: [],
  strokes: [],
});

const workflow = async (agentId: string, fileId: string | null) =>
  (
    await runCauseEffect(
      current().workflows.create({ title: `Workflow ${agentId}`, graph: pictureGraph(agentId, fileId) }),
    )
  ).summary;

const addOutput = (workflowId: string, output: string) =>
  current().runs.addStep({
    workflowId,
    runId: null,
    nodeId: "image",
    kind: "image",
    requestId: crypto.randomUUID(),
    agentId: null,
    status: "done",
    input: "A plan.",
    output,
  });

const person = { id: "local", name: "Alex" };
async function channel(name: string, agentIds: string[]): Promise<string> {
  const channelId = crypto.randomUUID();
  await runCauseEffect(
    current().agents.channels.command(
      {
        type: "save",
        operationId: crypto.randomUUID(),
        channelId,
        draft: {
          name,
          title: "",
          instructions: "",
          members: agentIds.map((agentId) => ({ agentId })),
          leadAgentId: agentIds[0] ?? null,
        },
      },
      person,
    ),
  );
  return channelId;
}

function post(
  channelId: string,
  author: ChannelMessage["author"],
  files: readonly string[],
  text = "",
  id: string = crypto.randomUUID(),
) {
  const { store } = current().agents.channels;
  const attachments = current()
    .mailbox.listStoredFiles(files)
    .map((file) => file.attachment);
  store.update(store.get(channelId), {
    messages: [
      {
        id,
        channelId,
        sequence: 0,
        author,
        taskId: null,
        superseded: false,
        message: {
          id,
          author: author.kind === "agent" ? "assistant" : "user",
          text,
          status: "completed",
          createdAt: new Date().toISOString(),
          attachments,
        },
      },
    ],
  });
}

const milliseconds = async (run: () => Promise<unknown>) => {
  const start = performance.now();
  await run();
  return Math.round(performance.now() - start);
};

try {
  host = await startHost();
  let owner = await login(OWNER);
  const { reader, outsider, plans, shop, retired } = await step(
    "setup: a reader of one agent and an outsider with a different agent",
    async () => {
      const create = async (name: string) =>
        (
          await runCauseEffect(
            current().agents.createAgentProfile({
              name,
              description: name,
              avatarSeed: name.toLowerCase(),
              avatarHue: null,
            }),
          )
        ).id;
      const plans = await create("Plans");
      const shop = await create("Shop");
      const retired = await create("Retired");
      const reader = await joinTeam(READER);
      const outsider = await joinTeam(OUTSIDER);
      await setAccess(owner, {
        revision: 0,
        everyone: { [plans]: "none", [shop]: "none", [retired]: "none" },
        roles: [
          { id: "readers", name: "Readers", agents: { [plans]: "view" }, memberIds: [reader.id] },
          { id: "shoppers", name: "Shoppers", agents: { [shop]: "manage" }, memberIds: [outsider.id] },
        ],
      });
      return { reader, outsider, plans, shop, retired };
    },
    () => ({ agents: 3, members: 2 }),
  );
  const onlyReader = async (id: string, label: string) => {
    await reads(reader.token, id, `${label}: reader`);
    await refuses(outsider.token, id, `${label}: outsider`);
    await reads(owner, id, `${label}: owner`);
  };
  const onlyOutsider = async (id: string, label: string) => {
    await reads(outsider.token, id, `${label}: outsider`);
    await refuses(reader.token, id, `${label}: reader`);
  };
  const onlyOwner = async (id: string, label: string) => {
    await refuses(reader.token, id, `${label}: reader`);
    await refuses(outsider.token, id, `${label}: outsider`);
    await reads(owner, id, `${label}: owner`);
  };

  const sent = await step("a message file and a generated file follow the access to the agent", async () => {
    const sent = await sendTo(plans);
    await onlyReader(sent, "message");
    await onlyOutsider(await sendTo(shop), "message to the other agent");
    await onlyReader(await generate({ ownerAgentId: plans }), "generated");
    return sent;
  });

  await step("a path to a stored file follows the same access as its ID", async () => {
    const { sharedRoot } = current().agents;
    const generated = storedPath(await generate({ ownerAgentId: plans }));
    const transfer = storedPath(sent);
    writeFileSync(join(sharedRoot, "ordinary.png"), PICTURE);
    symlinkSync(generated, join(sharedRoot, "file-link.png"));
    symlinkSync(join(sharedRoot, "Transfers"), join(sharedRoot, "folder-link"));
    const inTransfers = relative(join(sharedRoot, "Transfers"), generated);
    const ways: [string, string][] = [
      ["generated file", sharedPath(generated)],
      ["message transfer", sharedPath(transfer)],
      ["absolute path", generated],
      ["real path", realpathSync(generated)],
      ["parent folder", `Shared/Transfers/../Transfers/generated/../${inTransfers}`],
      ["line number", `${sharedPath(generated)}:12`],
      ["link to the file", "Shared/file-link.png"],
      ["link to the folder", `Shared/folder-link/${inTransfers}`],
    ];
    for (const [label, path] of ways) {
      await refusesPath(outsider.token, path, `${label}: outsider`);
      await opensPath(reader.token, path, `${label}: reader`);
      await opensPath(owner, path, `${label}: owner`);
    }
    const unknown: [string, string][] = [
      ["generated manifest", join(dirname(generated), ".openbot-transfer.json")],
      ["transfer manifest", join(dirname(transfer), ".openbot-transfer.json")],
    ];
    for (const [label, path] of unknown) {
      await refusesPath(outsider.token, sharedPath(path), `${label}: outsider`);
      await refusesPath(reader.token, sharedPath(path), `${label}: reader`);
      assert.equal((await getShared(owner, sharedPath(path))).status, 200, `${label}: owner`);
    }
    await refusesPath(outsider.token, sharedPath(dirname(generated)), "folder of a stored file");
    await refusesPath(outsider.token, `${sharedPath(generated)}/x`, "path below a stored file");
    for (const token of [outsider.token, reader.token, owner]) {
      await opensPath(token, "Shared/ordinary.png", "ordinary file");
      await opensPath(token, "Shared/Transfers/../ordinary.png", "ordinary file through the storage folder");
    }
    return { ways: ways.length, manifests: unknown.length };
  });

  await step("a spreadsheet read by path follows the access to the file", async () => {
    const book = { bytes: workbook(), name: "budget.xlsx", mimeType: "application/octet-stream" };
    const path = sharedPath(storedPath(await generate({ ownerAgentId: plans }, book)));
    const refused = await readCell(outsider.token, path);
    assert.equal(refused.status, 404);
    assert.deepEqual(refused, await readCell(outsider.token, "Shared/no-such-file.xlsx"));
    for (const token of [reader.token, owner]) {
      const answer = await readCell(token, path);
      assert.equal(answer.status, 200, answer.body.toString("utf8"));
      assert.ok(answer.body.toString("utf8").includes("4200"));
    }
    writeFileSync(join(current().agents.sharedRoot, "ordinary.xlsx"), book.bytes);
    assert.equal((await readCell(outsider.token, "Shared/ordinary.xlsx")).status, 200, "ordinary spreadsheet");
  });

  await step("a workspace path cannot reach a stored file", async () => {
    const generated = storedPath(await generate({ ownerAgentId: plans }));
    const workspace = current()
      .agents.listAgents()
      .find((agent) => agent.id === shop)?.workspacePath;
    assert.ok(workspace);
    const transfers = join(current().agents.sharedRoot, "Transfers");
    symlinkSync(generated, join(workspace, "file-link.png"));
    symlinkSync(transfers, join(workspace, "folder-link"));
    const inFolder = relative(transfers, generated);
    for (const path of [generated, relative(workspace, generated), "file-link.png", `folder-link/${inFolder}`]) {
      const query = new URLSearchParams({ botId: shop, path });
      const answer = await call("GET", `${TEAM_API_ROUTES.workspaceFiles}?${query}`, outsider.token);
      assert.equal(answer.status, 404, `workspace file ${basename(path)}`);
      const cell = await call("POST", SPREADSHEET_CELLS_ROUTES.read, outsider.token, {
        file: { kind: "workspace", agentId: shop, path },
        sheet: "Budget",
        row: 0,
        column: 0,
      });
      assert.equal(cell.status, 404, "workspace spreadsheet");
    }
    const list = (path: string) =>
      call("POST", WORKSPACE_DIRECTORY_ROUTES.list, outsider.token, { agentId: shop, path });
    for (const path of [transfers, relative(workspace, transfers), "folder-link"])
      assert.equal((await list(path)).status, 404, "workspace folder");
    const top = await list(".");
    assert.equal(top.status, 200, top.body.toString("utf8"));
    assert.ok(!top.body.toString("utf8").includes("-link"), "The folder list shows a link to a stored file.");
  });

  const draft = await step("a draft is for the member who uploaded it", async () => {
    const draft = await upload(reader.token);
    await onlyReader(draft, "draft");
    await onlyOutsider(await upload(outsider.token), "draft of the outsider");
    const [local] = await runCauseEffect(
      current().mailbox.prepareImportedAttachments([], [{ name: NAME, mimeType: "image/png", bytes: PICTURE }]),
    );
    assert.ok(local);
    await onlyOwner(local.id, "draft with no uploader");
    return draft;
  });

  await step("only the uploader can discard, send or keep a draft", async () => {
    const drafts = () => current().mailbox.attachmentPlaces(draft).draft;
    const text = "Take this.";
    const operation = { operationId: crypto.randomUUID(), channelId: await channel("drafts", [shop]) };
    const uses: [string, string, object | undefined][] = [
      ["DELETE", TEAM_API_ROUTES.attachment(draft), undefined],
      ["POST", TEAM_API_ROUTES.agent.messages(shop), { text, attachmentDraftIds: [draft], replyToMessageId: null }],
      ["POST", AGENT_THREAD_FILES_ROUTES.start, { agentId: shop, text, attachmentDraftIds: [draft] }],
      [
        "POST",
        CHANNEL_ROUTES.command,
        {
          type: "send",
          ...operation,
          text,
          recipientAgentId: null,
          replyToMessageId: null,
          attachmentDraftIds: [draft],
        },
      ],
      ["POST", SPOKEN_MESSAGE_ROUTES.send, { agentId: shop, text, voiceRecordingDraftId: draft }],
      ["POST", WORKFLOWS_MEDIA_ROUTES.keepPicture, { draftId: draft }],
    ];
    for (const [method, path, body] of uses) {
      const answer = await call(method, path, outsider.token, body);
      const reason = answer.body.toString("utf8");
      assert.equal(answer.status, 404, `${path}: ${answer.status} ${reason}`);
      assert.ok(reason.includes(sourceText("error.team.attachmentNotFound")), `${path}: ${reason}`);
      assert.ok(drafts(), `${path}: the draft is gone.`);
    }
    const own = await upload(outsider.token);
    assert.equal((await call("DELETE", TEAM_API_ROUTES.attachment(own), outsider.token)).status, 204, "own draft");
    assert.equal((await call("DELETE", TEAM_API_ROUTES.attachment(own), outsider.token)).status, 204, "repeated");
    const attached = await upload(outsider.token);
    const sentOwn = await call("POST", CHANNEL_ROUTES.command, outsider.token, {
      type: "send",
      ...operation,
      text,
      recipientAgentId: null,
      replyToMessageId: null,
      attachmentDraftIds: [attached],
    });
    assert.ok(sentOwn.status < 300, `own draft in a message: ${sentOwn.status} ${sentOwn.body.toString("utf8")}`);
    assert.equal(current().mailbox.attachmentPlaces(attached).draft, null, "The own draft was not sent.");
    const cleared = await upload(reader.token);
    assert.equal((await call("DELETE", TEAM_API_ROUTES.attachment(cleared), owner)).status, 204, "owner");
    return { refused: uses.length };
  });

  await step("a member can add only a readable picture to a workflow", async () => {
    const create = (token: string, fileId: string | null) =>
      call("POST", WORKFLOWS_ROUTES.create, token, { title: "Pictures", graph: pictureGraph(shop, fileId) });
    const created = z.object({ summary: z.object({ id: z.string() }), revision: z.number() });
    const saved = z.object({ ok: z.literal(true), revision: z.number() });
    const refused = (answer: Awaited<ReturnType<typeof call>>, label: string) => {
      const reason = answer.body.toString("utf8");
      assert.equal(answer.status, 404, `${label}: ${answer.status} ${reason}`);
      assert.ok(reason.includes(sourceText("error.workflow.pictureMissing")), `${label}: ${reason}`);
    };
    const ownerless = await generate();
    const ofPlans = await generate({ ownerAgentId: plans });
    refused(await create(outsider.token, ownerless), "new workflow, ownerless file");
    refused(await create(outsider.token, ofPlans), "new workflow, file of a hidden agent");
    await refuses(outsider.token, ownerless, "ownerless file after the refusal");

    const first = await create(outsider.token, null);
    assert.equal(first.status, 200, first.body.toString("utf8"));
    const { summary, revision } = created.parse(JSON.parse(first.body.toString("utf8")));
    let baseRevision = revision;
    const save = async (token: string, fileId: string | null, label: string) => {
      const graph = pictureGraph(shop, fileId);
      const answer = await call("POST", WORKFLOWS_ROUTES.saveGraph, token, {
        workflowId: summary.id,
        baseRevision,
        graph,
      });
      assert.equal(answer.status, 200, `${label}: ${answer.status} ${answer.body.toString("utf8")}`);
      baseRevision = saved.parse(JSON.parse(answer.body.toString("utf8"))).revision;
    };
    refused(
      await call("POST", WORKFLOWS_ROUTES.saveGraph, outsider.token, {
        workflowId: summary.id,
        baseRevision,
        graph: pictureGraph(shop, ownerless),
      }),
      "saved workflow",
    );
    await save(owner, ownerless, "the owner adds a picture");
    await save(outsider.token, ownerless, "the picture stays");
    await save(outsider.token, null, "the member removes the picture");
    await save(outsider.token, ownerless, "the member undoes the change");
    await save(outsider.token, null, "the member cuts the picture");
    const pasted = await create(outsider.token, ownerless);
    assert.equal(pasted.status, 200, `paste: ${pasted.body.toString("utf8")}`);
  });

  await step("a shared channel shows a file to a member with no access to the agent", async () => {
    const { mailbox } = current();
    const shared = await channel("shared", [plans, shop]);
    const messageId = crypto.randomUUID();
    const [picked] = await runCauseEffect(
      mailbox.prepareImportedAttachments([], [{ name: NAME, mimeType: "image/png", bytes: PICTURE }]),
    );
    assert.ok(picked);
    const committed = await runCauseEffect(
      mailbox.commitChannelAttachments({ channelId: shared, messageId, text: "", draftIds: [picked.id] }),
    );
    const posted = committed.attachments[0]?.id ?? "";
    await onlyOwner(posted, "channel file before its message is shown");
    post(shared, { kind: "member", ...person }, [posted], "", messageId);
    await reads(reader.token, posted, "channel message: reader");
    await reads(outsider.token, posted, "channel message: outsider");

    const threadId = current().agents.channels.store.context(shared, plans).threadId;
    const made = await generate({ ownerAgentId: plans, ownerThreadId: threadId });
    post(shared, { kind: "agent", id: plans, name: "Plans" }, [made]);
    post(shared, { kind: "member", ...person }, [], `See attachment ${made}`);
    await onlyReader(made, "channel message of a hidden agent");
    post(shared, { kind: "agent", id: shop, name: "Shop" }, [made]);
    await reads(reader.token, made, "two places: through the agent");
    await reads(outsider.token, made, "two places: through the channel");

    const closed = await channel("closed", [plans]);
    const privateThread = current().agents.channels.store.context(closed, plans).threadId;
    const inClosed = await generate({ ownerAgentId: plans, ownerThreadId: privateThread });
    post(closed, { kind: "member", ...person }, [inClosed]);
    await onlyReader(inClosed, "channel that the outsider does not see");

    await runCauseEffect(
      current().agents.channels.command(
        { type: "archive", operationId: crypto.randomUUID(), channelId: shared },
        person,
      ),
    );
    await reads(outsider.token, posted, "archived channel");
    const { store } = current().agents.channels;
    const stored = store.get(shared);
    store.update({ ...stored, members: stored.members.filter(({ agentId }) => agentId !== shop) });
    await refuses(outsider.token, posted, "the agent of the outsider left the channel");
    await refuses(outsider.token, made, "the agent of the outsider left the channel, generated file");
  });

  await step("a channel file of a deleted agent follows the channel", async () => {
    const mixed = await channel("mixed", [retired, shop]);
    const threadId = current().agents.channels.store.context(mixed, retired).threadId;
    const made = await generate({ ownerAgentId: retired, ownerThreadId: threadId });
    post(mixed, { kind: "agent", id: retired, name: "Retired" }, [made]);
    await onlyOwner(made, "file of a hidden agent");
    await runCauseEffect(current().agents.deleteAgent(retired));
    await onlyOutsider(made, "file of a deleted agent");
    await reads(owner, made, "file of a deleted agent: owner");
  });

  const flow = await step("a workflow file follows the workflow", async () => {
    const output = await generate();
    await onlyOwner(output, "file with no known place");
    const { id: workflowId } = await workflow(plans, null);
    addOutput(workflowId, output);
    await onlyReader(output, "workflow output");
    const shopWorkflow = await workflow(shop, output);
    await reads(outsider.token, output, "an output that another workflow uses");
    await runCauseEffect(current().workflows.remove(shopWorkflow.id));
    await refuses(outsider.token, output, "the other workflow is deleted");

    const kept = await call("POST", WORKFLOWS_MEDIA_ROUTES.keepPicture, outsider.token, {
      draftId: await upload(outsider.token),
    });
    assert.equal(kept.status, 200, kept.body.toString("utf8"));
    const { fileId } = z.object({ fileId: z.string() }).parse(JSON.parse(kept.body.toString("utf8")));
    await onlyOutsider(fileId, "a kept picture before the workflow is saved");
    const { id: pictureWorkflow } = await workflow(plans, fileId);
    await onlyReader(fileId, "a kept picture in a workflow");
    const { workflows, workflowStore } = current();
    const detail = await runCauseEffect(workflows.get(pictureWorkflow));
    workflowStore.addRunVersion(pictureWorkflow, detail.revision, detail.graph);
    const saved = await runCauseEffect(
      workflows.saveGraph({
        workflowId: pictureWorkflow,
        baseRevision: detail.revision,
        graph: pictureGraph(shop, null),
      }),
    );
    assert.equal(saved.ok, true);
    await onlyOwner(fileId, "a picture that only an old version with a hidden agent shows");
    const reused = await generate();
    const { id: reusedWorkflow } = await workflow(shop, reused);
    const before = await runCauseEffect(workflows.get(reusedWorkflow));
    workflowStore.addRunVersion(reusedWorkflow, before.revision, before.graph);
    await runCauseEffect(
      workflows.saveGraph({
        workflowId: reusedWorkflow,
        baseRevision: before.revision,
        graph: pictureGraph(shop, null),
      }),
    );
    await onlyOutsider(reused, "a picture in an old version");
    return { output, workflowId };
  });

  await step("an old generated file with no owner follows the chat that shows it", async () => {
    const old = await generate();
    const { database } = current();
    const threadId = "old-thread";
    const at = new Date().toISOString();
    database.connection
      .prepare("INSERT INTO projection_threads VALUES (?, ?, 'Old chat', NULL, ?, ?, 0)")
      .run(threadId, plans, at, at);
    database.connection
      .prepare(
        `INSERT INTO projection_attachments
           (attachment_id, owner_kind, owner_id, name, path, metadata_json, created_at, last_event_sequence)
         VALUES (?, 'thread-message', ?, ?, '', '{}', ?, 0)`,
      )
      .run(`${threadId}:old-message:${old}`, `${threadId}:old-message`, NAME, at);
    await onlyReader(old, "old generated file");
  });

  await step("a restart keeps the uploader of a draft and the workflow of an output", async () => {
    await stopHost();
    host = await startHost();
    owner = await login(OWNER);
    reader.token = await login(READER);
    outsider.token = await login(OUTSIDER);
    await onlyReader(draft, "draft after a restart");
    await onlyReader(sent, "message after a restart");
    await onlyReader(flow.output, "output after a restart");
  });

  await step("a large history does not make a read slow", async () => {
    const { database, runs } = current();
    const busy = await channel("busy", [shop]);
    const { store } = current().agents.channels;
    const threadId = store.context(busy, plans).threadId;
    const first = await generate({ ownerAgentId: plans, ownerThreadId: threadId });
    post(busy, { kind: "member", ...person }, [first]);
    const text = "word ".repeat(300);
    store.update(store.get(busy), {
      messages: Array.from({ length: CHANNEL_MESSAGES }, (_, index) => ({
        id: `busy-${index}`,
        channelId: busy,
        sequence: 0,
        author: { kind: "member" as const, ...person },
        taskId: null,
        superseded: false,
        message: {
          id: `busy-${index}`,
          author: "user" as const,
          text,
          status: "completed" as const,
          createdAt: new Date().toISOString(),
        },
      })),
    });
    const { workflowId } = flow;
    database.connection.exec("BEGIN");
    for (let index = 0; index < WORKFLOW_STEPS; index += 1)
      runs.addStep({
        workflowId,
        runId: null,
        nodeId: `node-${index % 20}`,
        kind: "llm",
        requestId: `bulk-${index}`,
        agentId: null,
        status: "done",
        input: text,
        output: text,
      });
    database.connection.exec("COMMIT");
    const read = (id: string) => milliseconds(() => call("GET", TEAM_API_ROUTES.attachment(id), outsider.token));
    const pathMs = await milliseconds(() => opensPath(outsider.token, sharedPath(storedPath(first)), "oldest path"));
    await reads(outsider.token, first, "oldest file of a busy channel");
    const channelMs = await read(first);
    const searchMs = await milliseconds(async () => runs.filePlaces("no-such-file", "all"));
    const outputMs = await milliseconds(() => call("GET", TEAM_API_ROUTES.attachment(flow.output), reader.token));
    assert.ok(
      Math.max(channelMs, pathMs, searchMs, outputMs) < 1_000,
      `Slow reads: ${channelMs}, ${pathMs}, ${searchMs}, ${outputMs} ms.`,
    );
    return { channelMessages: CHANNEL_MESSAGES, workflowSteps: WORKFLOW_STEPS, channelMs, pathMs, searchMs, outputMs };
  });

  await step("access that ends stops the next read", async () => {
    await reads(reader.token, sent, "before");
    await setAccess(owner, { revision: 1, everyone: { [plans]: "none", [shop]: "none" }, roles: [] });
    await onlyOwner(sent, "message after the access ended");
    await onlyOwner(flow.output, "workflow output after the access ended");
    await reads(reader.token, draft, "own draft after the access ended");
  });

  await step("an admin reads each file", async () => {
    await refuses(reader.token, sent, "as a member");
    await runCauseEffect(current().team.updateMember(reader.id, { role: "admin" }));
    await reads(reader.token, sent, "message as an admin");
    await reads(reader.token, flow.output, "workflow output as an admin");
  });

  await step("the logs have no file name", async () => {
    assert.ok(!captured.join("\n").includes(NAME));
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
