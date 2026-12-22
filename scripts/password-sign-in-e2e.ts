import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import {
  decodeTeamProtocolV1HttpResponse,
  TEAM_APP_VERSION_HEADER,
  TEAM_PROTOCOL_V1,
  TEAM_PROTOCOL_VERSION_HEADER,
} from "@openbot/contracts/team-protocol";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { AgentService } from "../src/backend/agent-service";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { SidebarLayoutStore } from "../src/backend/sidebar-layout-store";
import { HostService } from "../src/main/host-service";
import { LOCAL_SERVER_OWNER_USERNAME, startLocalServerChild } from "../src/main/local-server-child";
import { RemoteServerManager } from "../src/main/remote-server-manager";
import type { TeamApiBrowser } from "../src/main/team-api/dependencies";
import { TeamStore } from "../src/main/team-store";

const OUT = resolve(import.meta.dirname, "../.openbot-build/password-sign-in-e2e");
const APP_VERSION = "0.0.0-e2e";
const SECRET = "e2e-owner-secret-of-a-server-on-this-computer";
const PERSON = { username: "old-member", password: "old-member-password" };
const ACCOUNT = { id: "account-old-member", email: "old-member@example.com", name: "Old Member", avatarUrl: null };
const TICKET = "ticket-old-member";
const REFUSAL = { status: 403, body: { error: sourceText("error.team.signInRequired") } };

const report: { passed: boolean; steps: { name: string; passed: boolean; detail?: unknown; error?: string }[] } = {
  passed: false,
  steps: [],
};

async function step<T>(name: string, run: () => Promise<T>, describe: (value: T) => unknown = (value) => value) {
  process.stdout.write(`- ${name}\n`);
  try {
    const value = await run();
    report.steps.push({ name, passed: true, detail: describe(value) });
    return value;
  } catch (error) {
    report.steps.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    throw error;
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

const root = await mkdtemp(join(tmpdir(), "openbot-password-sign-in-"));
const userData = join(root, "user-data");
const teamFile = join(userData, "openbot-team-server-v2.json");
const database = new OpenBotDatabase(userData);
const agentStore = new AgentStore(userData, join(root, "home"), database);
const mailbox = new MailboxStore(userData, agentStore.sharedRoot, agentStore.database);
const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
const manager = new RemoteServerManager(
  join(root, "desktop", "remote-servers.json"),
  { encrypt: (value) => Buffer.from(value, "utf8"), decrypt: (value) => value.toString("utf8") },
  { createTeamAuthTicket: unused, getEmail: () => "owner@example.com" },
  { appVersion: APP_VERSION },
);
const hosts: HostService[] = [];

function createHost(store: TeamStore, agents: AgentService, passwordOwner: boolean): HostService {
  const host = new HostService({
    appVersion: APP_VERSION,
    store,
    agents,
    agentsReady: () => Effect.void,
    skills: { listInstalledForChatTags: () => Effect.succeed([]) },
    sidebarLayout: sidebar,
    mailbox,
    browser: teamBrowser,
    channels: agents.channels,
    getSignedInUser: () => {
      throw new Error("Signed out.");
    },
    redeemCentralTicket: (ticket) => Effect.succeed(ticket === TICKET ? ACCOUNT : null),
    sendTeamInviteEmail: unused,
    passwordOwner,
  });
  hosts.push(host);
  return host;
}

async function startLocalServer(agents: AgentService) {
  const store = new TeamStore(teamFile);
  await runCauseEffect(store.initialize());
  const host = createHost(store, agents, true);
  await runCauseEffect(
    startLocalServerChild({
      environment: {
        agentRoot: join(root, "agents"),
        serverName: "E2E studio",
        ownerSecret: SECRET,
        runtimeRoot: null,
      },
      teamStore: store,
      host,
      members: { answer: () => true },
      marketplace: { answer: () => true },
      writeReady: () => undefined,
      readCommands: () => undefined,
      setTelemetryOff: () => Effect.succeed(undefined),
      publisher: { publish: () => Effect.void, unpublish: () => Effect.void },
      warn: (message, cause) => process.stderr.write(`${message} ${String(cause)}\n`),
    }),
  );
  const { apiUrl } = host.getStatus();
  const identity = store.getIdentity();
  assert.ok(apiUrl && identity, "The local server did not start.");
  return { store, host, apiUrl, identity };
}

type LocalServer = Awaited<ReturnType<typeof startLocalServer>>;

async function attach({ apiUrl, identity }: LocalServer): Promise<string> {
  const summary = await runCauseEffect(
    manager.attachLocalServer({
      serverId: identity.serverId,
      apiUrl,
      fingerprint: identity.fingerprint,
      publicKey: identity.publicKey,
      username: LOCAL_SERVER_OWNER_USERNAME,
      password: SECRET,
    }),
  );
  assert.equal(summary.state, "online");
  assert.equal(summary.role, "owner");
  return summary.id;
}

function post(
  apiUrl: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolvePost, reject) => {
    const { port } = new URL(apiUrl);
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path,
        headers: {
          Host: `localhost:${port}`,
          "Content-Type": "application/json",
          [TEAM_PROTOCOL_VERSION_HEADER]: String(TEAM_PROTOCOL_V1),
          [TEAM_APP_VERSION_HEADER]: APP_VERSION,
          ...headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const status = response.statusCode ?? 0;
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            resolvePost({ status, body: decodeTeamProtocolV1HttpResponse("POST", path, status, JSON.parse(text)) });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    outgoing.on("error", reject);
    outgoing.end(JSON.stringify(body));
  });
}

function storedMember(username: string) {
  const file = JSON.parse(readFileSync(teamFile, "utf8"));
  assert.ok(isDynamicRecord(file) && Array.isArray(file.hosts) && isDynamicRecord(file.hosts[0]));
  const { members } = file.hosts[0];
  assert.ok(Array.isArray(members));
  const member = members.find((value) => isDynamicRecord(value) && value.username === username);
  assert.ok(isDynamicRecord(member), `${username} is not stored.`);
  return member;
}

let agents: AgentService | undefined;
try {
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(agentStore.initialize());
  await runCauseEffect(mailbox.initialize());
  mkdirSync(join(root, "desktop"), { recursive: true });
  await runCauseEffect(manager.initialize());
  agents = new AgentService({ store: agentStore, mailbox, browser: agentBrowser, sidebarLayout: sidebar });
  const service = agents;

  const first = await step(
    "the desktop app connects to a server on this computer with its owner secret",
    async () => {
      const server = await startLocalServer(service);
      await attach(server);
      return server;
    },
    ({ identity }) => ({ serverId: identity.serverId }),
  );
  const invite = await runCauseEffect(first.store.createInvite("member"));
  const person = await runCauseEffect(first.store.acceptInvite(invite.token, PERSON.username, PERSON.password));
  const savedPerson = storedMember(PERSON.username);
  assert.ok(savedPerson.passwordHash, "The old member has no stored password.");

  const local = await step(
    "the desktop app connects again after the server restarts",
    async () => {
      await runCauseEffect(manager.detachLocalServer(first.identity.serverId, false));
      await runCauseEffect(first.host.stop(false));
      const server = await startLocalServer(service);
      assert.equal(await attach(server), first.identity.serverId);
      return server;
    },
    ({ identity }) => ({ serverId: identity.serverId }),
  );
  const ownerLogin = { username: LOCAL_SERVER_OWNER_USERNAME, password: SECRET };
  const login = (headers?: Record<string, string>, body: unknown = ownerLogin) =>
    post(local.apiUrl, TEAM_API_ROUTES.auth.login, body, headers);

  await step("the owner secret is refused from a web page, a WebRTC peer, a relay and another host name", async () => {
    const { port } = new URL(local.apiUrl);
    const elsewhere = {
      page: { Origin: "https://example.com" },
      localPage: { Origin: `http://localhost:${port}` },
      webRtcPeer: { "X-OpenBot-WebRTC-Session": "e2e-session" },
      relay: { "X-Forwarded-For": "203.0.113.7" },
      hostName: { Host: "studio.example.com" },
    };
    for (const [name, headers] of Object.entries(elsewhere)) {
      assert.deepEqual(await login(headers), REFUSAL, `${name} was not refused.`);
      assert.equal((await login()).status, 200, `The owner secret stopped working after ${name}.`);
    }
    return Object.keys(elsewhere);
  });

  await step(
    "a server that is not a server on this computer's app refuses its owner password, and its development client still connects",
    async () => {
      const store = new TeamStore(join(root, "ordinary-team.json"));
      await runCauseEffect(store.initialize());
      await runCauseEffect(store.configure("Ordinary server", LOCAL_SERVER_OWNER_USERNAME, SECRET));
      const host = createHost(store, service, false);
      const status = await runCauseEffect(host.startLoopbackOnly());
      assert.ok(status.apiUrl);
      assert.deepEqual(await post(status.apiUrl, TEAM_API_ROUTES.auth.login, ownerLogin), REFUSAL);
      const created = await runCauseEffect(host.createDevelopmentConnection());
      const again = await runCauseEffect(host.createDevelopmentConnection());
      assert.equal(store.authenticate(created.sessionToken)?.username, created.username);
      assert.equal(store.authenticate(again.sessionToken)?.username, created.username);
      return { ...REFUSAL, developmentClientRole: again.role };
    },
  );

  await step("a person cannot join, sign in or change a password, and every answer is the same", async () => {
    const open = await runCauseEffect(local.store.createInvite("member"));
    const session = { Authorization: `Bearer ${person.sessionToken}` };
    const answers = [
      await post(local.apiUrl, TEAM_API_ROUTES.join.server, {
        inviteToken: open.token,
        username: "new-member",
        password: PERSON.password,
      }),
      await login({}, PERSON),
      await login({}, { username: PERSON.username, password: "wrong-password" }),
      await login({}, { username: "nobody-here", password: PERSON.password }),
      await post(
        local.apiUrl,
        TEAM_API_ROUTES.auth.password,
        { currentPassword: PERSON.password, newPassword: "next-member-password" },
        session,
      ),
    ];
    for (const answer of answers) assert.deepEqual(answer, REFUSAL);
    assert.deepEqual(storedMember(PERSON.username), savedPerson, "A refusal changed the stored member.");
    assert.equal(local.store.authenticate(person.sessionToken)?.id, person.member.id, "A refusal ended a session.");
    assert.equal(local.store.previewInvite(open.token).role, "member", "A refusal used the invitation.");
    return { refused: answers.length };
  });

  await step("refused sign-ins count for the rate limit", async () => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1)
      statuses.push((await login({}, { username: "guessed-name", password: "guess" })).status);
    assert.deepEqual(statuses, [403, 403, 403, 403, 403, 429]);
    return statuses;
  });

  await step("a member who has only a password joins with an account, as a new member", async () => {
    const account = await runCauseEffect(local.store.createInvite("member", ACCOUNT.email));
    const joined = await post(local.apiUrl, TEAM_API_ROUTES.join.account, {
      inviteToken: account.token,
      accountTicket: TICKET,
    });
    assert.equal(joined.status, 201);
    const signedIn = await post(local.apiUrl, TEAM_API_ROUTES.auth.account, { accountTicket: TICKET });
    assert.equal(signedIn.status, 200);
    assert.ok(isDynamicRecord(joined.body) && isDynamicRecord(joined.body.member));
    assert.ok(isDynamicRecord(signedIn.body) && isDynamicRecord(signedIn.body.member));
    assert.equal(signedIn.body.member.id, joined.body.member.id);
    assert.notEqual(joined.body.member.id, person.member.id);
    assert.deepEqual(storedMember(PERSON.username), savedPerson, "The old member changed.");
    return { keepsOldIdentity: false, oldMemberKept: true, joinStatus: joined.status, signInStatus: signedIn.status };
  });

  report.passed = true;
} finally {
  await runCauseEffect(manager.stop()).catch(() => undefined);
  for (const host of hosts) await runCauseEffect(host.stop(false)).catch(() => undefined);
  if (agents) await runCauseEffect(agents.stop());
  database.close();
  await rm(root, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}
process.stdout.write(`Wrote ${join(OUT, "report.json")}.\n`);
process.exit(0);
