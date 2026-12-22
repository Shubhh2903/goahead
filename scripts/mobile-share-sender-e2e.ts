import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import {
  decodeTeamProtocolV2AuthFrame,
  decodeTeamProtocolV2RpcFrame,
  encodeTeamProtocolV2Frame,
  TEAM_PROTOCOL_V2_CHANNELS,
  type TeamProtocolV2Json,
  teamProtocolV2AuthenticationTranscript,
} from "@openbot/contracts/team-protocol";
import { encodeTeamCapabilitiesV10 } from "@openbot/contracts/team-protocol/current";
import { SERVER_SAFE_MODE_CAPABILITY } from "@openbot/contracts/team-protocol/server-safe-mode-v1";
import { TEAM_CAPABILITY_BASELINE_CAPABILITY } from "@openbot/contracts/team-protocol/v10";
import { createOpenBotLogger } from "@openbot/logging";
import { TeamWebRtcPayloadDecoder } from "@openbot/team-client/webrtc-framing";
import { type BrowserContext, chromium } from "playwright-core";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, ".openbot-build", "mobile-share-sender-e2e");
const PAGE = join(OUT, "share-sender.html");
const API_URL = "https://api.openbot.test/";
const SESSION_TOKEN = "share-e2e-session-token";
const SESSION_ID = "share-e2e-session";
const PAGE_SIZE_LIMIT = 1_500_000;
const SIGNAL_WAIT_MS = 20_000;

const logger = createOpenBotLogger("mobile-share-sender-e2e");
const checks: { name: string; passed: boolean; detail?: unknown }[] = [];
function check(name: string, passed: boolean, detail?: unknown) {
  checks.push({ name, passed, ...(detail === undefined ? {} : { detail }) });
}

interface BridgeFetch {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

interface HostCase {
  name: string;
  protocol: { minimum: number; maximum: number };
  safeMode?: boolean;
  sent: boolean;
  error?: string;
}

const HOST_CASES: readonly HostCase[] = [
  { name: "an older host in the window (protocols 1-6)", protocol: { minimum: 1, maximum: 6 }, sent: true },
  { name: "a current host (protocols 1-10)", protocol: { minimum: 1, maximum: 10 }, sent: true },
  { name: "a host that dropped protocol 3 (4-10)", protocol: { minimum: 4, maximum: 10 }, sent: true },
  {
    name: "a host that is too new (11-12)",
    protocol: { minimum: 11, maximum: 12 },
    sent: false,
    error: "Update GoAhead on this phone to use this server.",
  },
  {
    name: "a host in safe mode",
    protocol: { minimum: 10, maximum: 10 },
    safeMode: true,
    sent: false,
    error: "The server is in safe mode.",
  },
];

const HOST_PAGE_SCRIPT = `
window.answerOffer = async (offer) => {
  const connection = new RTCPeerConnection();
  window.hostConnection = connection;
  connection.ondatachannel = ({ channel }) => {
    if (channel.label !== ${JSON.stringify(TEAM_PROTOCOL_V2_CHANNELS.rpc)}) return;
    channel.binaryType = "arraybuffer";
    let handled = Promise.resolve();
    channel.onmessage = ({ data }) => {
      handled = handled.then(async () => {
        const text = typeof data === "string" ? data : null;
        const bytes = text === null ? Array.from(new Uint8Array(data)) : null;
        for (const reply of await window.hostReceive(text, bytes)) channel.send(reply);
      });
    };
  };
  await connection.setRemoteDescription({ type: "offer", sdp: offer });
  await connection.setLocalDescription(await connection.createAnswer());
  if (connection.iceGatheringState !== "complete") {
    await new Promise((resolve) => {
      connection.onicegatheringstatechange = () => connection.iceGatheringState === "complete" && resolve();
    });
  }
  return connection.localDescription.sdp;
};
window.addCandidate = (candidate) => window.hostConnection.addIceCandidate(candidate);
`;

function fingerprint(sdp: string): string {
  const value = /^a=fingerprint:sha-256\s+([^\r\n]+)$/imu.exec(sdp)?.[1];
  if (!value) throw new Error("The SDP has no SHA-256 fingerprint.");
  return value.trim().toUpperCase();
}

async function startHost(context: BrowserContext, hostId: string, item: HostCase) {
  const identity = generateKeyPairSync("ed25519");
  const hostNonce = randomBytes(32).toString("base64url");
  const decoder = new TeamWebRtcPayloadDecoder();
  const requests: { method: string; path: string }[] = [];
  let binding = { hostFingerprint: "", clientFingerprint: "" };
  let authenticated = false;

  const answerRequest = (path: string, listsRequested: boolean): { status: number; body: TeamProtocolV2Json } => {
    if (path === TEAM_API_ROUTES.compatibility) {
      const lists = listsRequested && item.protocol.maximum >= 10;
      const served = item.safeMode ? [SERVER_SAFE_MODE_CAPABILITY] : [];
      return {
        status: 200,
        body: {
          appVersion: "0.0.0-e2e",
          protocol: item.protocol,
          ...(lists ? { ...encodeTeamCapabilitiesV10(served) } : { capabilities: [] }),
        },
      };
    }
    if (path === TEAM_API_ROUTES.agent.messages("share-e2e-agent"))
      return { status: 200, body: { messageId: "share-e2e-stored", deliveries: [] } };
    return { status: 404, body: { error: "not_found" } };
  };

  const receive = (data: string): string[] => {
    if (!authenticated) {
      const frame = decodeTeamProtocolV2AuthFrame(data);
      if (frame.type === "auth-init") {
        const transcript = teamProtocolV2AuthenticationTranscript({
          hostId,
          sessionId: SESSION_ID,
          ticket: "share-e2e-ticket",
          clientPublicKey: frame.clientPublicKey,
          clientNonce: frame.clientNonce,
          hostNonce,
          ...binding,
        });
        const signature = sign(null, Buffer.from(transcript), identity.privateKey).toString("base64url");
        return [
          encodeTeamProtocolV2Frame({
            type: "auth-ready",
            version: 2,
            clientNonce: frame.clientNonce,
            hostNonce,
            signature,
          }),
        ];
      }
      if (frame.type !== "auth-complete") return [];
      authenticated = true;
      return [
        encodeTeamProtocolV2Frame({ type: "auth-confirmed", version: 2, clientNonce: frame.clientNonce, hostNonce }),
      ];
    }
    const frame = decodeTeamProtocolV2RpcFrame(data);
    if (frame.type !== "request" || !isDynamicRecord(frame.payload)) return [];
    const { method, path, capabilities } = frame.payload;
    if (!isString(method) || !isString(path)) return [];
    requests.push({ method, path });
    return [
      encodeTeamProtocolV2Frame({
        version: 2,
        type: "response",
        requestId: frame.requestId,
        result: answerRequest(
          path,
          Array.isArray(capabilities) && capabilities.includes(TEAM_CAPABILITY_BASELINE_CAPABILITY),
        ),
      }),
    ];
  };

  const page = await context.newPage();
  await page.exposeFunction("hostReceive", (text: string | null, bytes: number[] | null) => {
    const data = text ?? decoder.push(new Uint8Array(bytes ?? []).buffer);
    return isString(data) ? receive(data) : [];
  });
  await page.addScriptTag({ content: HOST_PAGE_SCRIPT });
  return {
    publicKey: identity.publicKey.export({ format: "pem", type: "spki" }).toString(),
    requests,
    async answer(offer: string): Promise<string> {
      const answer = String(await page.evaluate(`window.answerOffer(${JSON.stringify(offer)})`));
      binding = { hostFingerprint: fingerprint(answer), clientFingerprint: fingerprint(offer) };
      return answer;
    },
    addCandidate: (candidate: unknown) => page.evaluate(`window.addCandidate(${JSON.stringify(candidate)})`),
    close: () => page.close(),
  };
}

function shareRequest(hostId: string) {
  return {
    apiUrl: API_URL,
    sessionToken: SESSION_TOKEN,
    hostId,
    hostPublicKey: "share-e2e-host-key",
    hosted: false,
    agentId: "share-e2e-agent",
    text: "A shared link https://goahead.multicodegenius.com",
    files: [{ name: "photo.png", mimeType: "image/png" }],
    clientMessageId: "share-e2e-message",
    timezone: "Europe/Warsaw",
  };
}

function sendScript(hostId: string): string {
  return `window.openbotShareSend(${JSON.stringify(shareRequest(hostId))})`;
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const build = spawnSync("bun", [join(ROOT, "scripts", "mobile-share-sender.ts"), PAGE], { stdio: "inherit" });
  check("the page builds", build.status === 0, { status: build.status });
  if (build.status !== 0) return;
  const size = statSync(PAGE).size;
  check("the page stays small", size < PAGE_SIZE_LIMIT, { size });

  const frames: string[] = [];
  let host: Awaited<ReturnType<typeof startHost>> | null = null;
  let hostReady: Promise<unknown> = Promise.resolve();
  const signal = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, server) => (server.upgrade(request) ? undefined : new Response("Signal", { status: 426 })),
    websocket: {
      message(socket, message) {
        frames.push(String(message));
        const current = host;
        if (!current) {
          socket.close(1000, "share e2e");
          return;
        }
        const frame = JSON.parse(String(message));
        if (!isDynamicRecord(frame)) return;
        const connectionId = "share-e2e-connection";
        if (frame.type === "hello")
          socket.send(
            JSON.stringify({
              type: "ready",
              version: 1,
              connectionId,
              resumeToken: "share-e2e-resume",
              iceServers: [{ urls: "stun:127.0.0.1:9" }],
            }),
          );
        if (frame.type === "offer" && isString(frame.sdp)) {
          const offer = frame.sdp;
          hostReady = current
            .answer(offer)
            .then((sdp) =>
              socket.send(JSON.stringify({ type: "answer", version: 1, connectionId, channel: "team", sdp })),
            );
        }
        if (frame.type === "ice-candidate") {
          const { candidate, sdpMid, sdpMLineIndex } = frame;
          hostReady = hostReady.then(() => current.addCandidate({ candidate, sdpMid, sdpMLineIndex }));
        }
      },
    },
  });

  const fetches: BridgeFetch[] = [];
  const fileReads: number[] = [];
  const directRequests: string[] = [];
  const pageErrors: string[] = [];
  let ticketAnswer: "refuse" | "signal" = "refuse";

  const browser = await chromium.launch({
    channel: "chrome",
    args: ["--disable-features=WebRtcHideLocalIpsWithMdns"],
  });
  try {
    const page = await browser.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("request", (request) => {
      if (!request.url().startsWith("file:")) directRequests.push(request.url());
    });
    await page.exposeFunction("openbotBridge", (message: unknown) => {
      if (!isDynamicRecord(message)) return null;
      if (message.type === "file") {
        fileReads.push(Number(message.index));
        return "iVBORw0KGgo=";
      }
      if (message.type !== "fetch" || !isString(message.url) || !isString(message.method)) return null;
      const headers = isDynamicRecord(message.headers) ? message.headers : {};
      fetches.push({
        url: message.url,
        method: message.method,
        headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), String(value)])),
        body: isString(message.body) ? message.body : null,
      });
      const path = new URL(message.url).pathname;
      const json = (status: number, body: unknown) => ({
        status,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const expiresAt = Date.now() + 60_000;
      if (path === "/v2/remote/sessions/") return json(200, { sessionId: SESSION_ID, hostId: "host", expiresAt });
      if (path === `/v2/remote/sessions/${SESSION_ID}/ticket`) {
        return ticketAnswer === "refuse"
          ? json(404, { error: "membership_not_found", code: "membership_not_found" })
          : json(200, { ticket: "share-e2e-ticket", expiresAt, signalUrl: `ws://127.0.0.1:${signal.port}/` });
      }
      if (path === `/v2/remote/sessions/${SESSION_ID}/end`) return json(200, {});
      return json(404, { error: "not_found" });
    });
    await page.addInitScript(
      "window.webkit = { messageHandlers: { openbot: { postMessage: (message) => window.openbotBridge(message) } } };",
    );
    await page.goto(pathToFileURL(PAGE).href);
    const offered = await page.evaluate("typeof window.openbotShareSend");
    check("the page offers openbotShareSend under its CSP", offered === "function", { offered, pageErrors });

    const refused = await page.evaluate(sendScript("host-refused"));
    check(
      "a refused ticket fails at connect, and may be given to the app",
      isDynamicRecord(refused) && refused.ok === false && refused.stage === "connect" && refused.unconfirmed === false,
      refused,
    );
    const create = fetches.find((item) => item.url === new URL("/v2/remote/sessions/", API_URL).href);
    const createBody = create?.body ? JSON.parse(create.body) : null;
    check(
      "the session request goes through the bridge with the bearer token and the client key",
      create?.method === "POST" &&
        create.headers.authorization === `Bearer ${SESSION_TOKEN}` &&
        isDynamicRecord(createBody) &&
        createBody.hostId === "host-refused" &&
        isString(createBody.clientPublicKey),
      create,
    );
    check("no file is read before the connection", fileReads.length === 0, fileReads);
    check(
      "the page ends the session it made",
      fetches.some((item) => item.url.endsWith(`/v2/remote/sessions/${SESSION_ID}/end`) && item.method === "POST"),
      fetches.map((item) => `${item.method} ${new URL(item.url).pathname}`),
    );

    ticketAnswer = "signal";
    const pending = page.evaluate(sendScript("host-signal"));
    pending.catch(() => undefined);
    const deadline = Date.now() + SIGNAL_WAIT_MS;
    while (frames.length === 0 && Date.now() < deadline) await Bun.sleep(100);
    check(
      "the page opens the Signal socket and sends the ticket",
      frames.some((frame) => frame.includes("share-e2e-ticket")),
      frames.map((frame) => frame.slice(0, 200)),
    );
    await pending.catch(() => undefined);

    const context = await browser.newContext();
    for (const [index, item] of HOST_CASES.entries()) {
      const hostId = `host-case-${index}`;
      const started = await startHost(context, hostId, item);
      host = started;
      const request = { ...shareRequest(hostId), hostPublicKey: started.publicKey, files: [] };
      const result = await page.evaluate(`window.openbotShareSend(${JSON.stringify(request)})`);
      const posted = started.requests.some(
        (entry) => entry.method === "POST" && entry.path === TEAM_API_ROUTES.agent.messages("share-e2e-agent"),
      );
      check(
        `${item.name}: ${item.sent ? "the share is sent" : "the share is refused before the message"}`,
        isDynamicRecord(result) &&
          result.ok === item.sent &&
          posted === item.sent &&
          (item.sent || (result.stage === "compatibility" && result.error === item.error)),
        { result, requests: started.requests },
      );
      host = null;
      await started.close();
    }

    check("the page makes no request of its own", directRequests.length === 0, directRequests);
    check("the page throws no error", pageErrors.length === 0, pageErrors);
  } finally {
    await browser.close();
    signal.stop(true);
  }
}

try {
  await main();
} catch (error) {
  check("the run finishes", false, error instanceof Error ? error.message : String(error));
}
const passed = checks.every((item) => item.passed);
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ passed, checks }, null, 2)}\n`);
for (const item of checks) logger.info(`${item.passed ? "pass" : "FAIL"} ${item.name}`);
if (!passed) process.exit(1);
