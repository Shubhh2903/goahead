import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TeamMemberSummary } from "@openbot/contracts/ipc";
import {
  expandTeamCapabilitiesV10,
  teamCapabilitiesForProtocol,
  teamCapabilityHeaders,
} from "@openbot/contracts/team-protocol/current";
import {
  decodeServerLowDisk,
  diskSpaceText,
  SERVER_LOW_DISK_CAPABILITY,
  SERVER_LOW_DISK_ROUTES,
} from "@openbot/contracts/team-protocol/server-low-disk-v1";
import {
  decodeServerSafeModeReason,
  SERVER_SAFE_MODE_CAPABILITY,
  SERVER_SAFE_MODE_ROUTES,
} from "@openbot/contracts/team-protocol/server-safe-mode-v1";
import { TEAM_APP_VERSION_HEADER, TEAM_PROTOCOL_VERSION_HEADER } from "@openbot/contracts/team-protocol/v1";
import { decodeTeamProtocolSupportV10, TEAM_PROTOCOL_V10 } from "@openbot/contracts/team-protocol/v10";
import { translateFor } from "@openbot/i18n";
import { sourceText } from "@openbot/i18n/source";
import { gc, plugin } from "bun";
import { Effect, Exit } from "effect";
import {
  type LowDiskSpaceError,
  lowDiskSpaceFailure,
  upgradeDiskBytes,
} from "../src/backend/database/upgrade-disk-space";
import { runCauseEffect } from "../src/backend/effect-boundary";
import {
  buildDatabaseAtVersion,
  HARNESS_APPLIED_AT,
  latestAppliedVersion,
  openHarnessDatabase,
  query,
  readNormalizedDeclarations,
  readTableRows,
  seedEveryTable,
} from "../src/backend/migration-harness";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { LATEST_SCHEMA_VERSION, migrateOpenBotDatabase } from "../src/backend/openbot-database-schema";

const OUT = resolve(import.meta.dirname, "../.openbot-build/upgrade-low-disk-e2e");
const FROM_VERSION = 74;
const PLENTY = 1024 ** 4;
const VERSION = "9.9.9";

interface NavigateEvent {
  url: string;
  isMainFrame: boolean;
  frame: FakeWindow;
  preventDefault: () => void;
}

class FakeWindow {
  static page = "";
  static navigate: ((url: string) => void) | null = null;
  readonly webContents = {
    mainFrame: this,
    on: (event: string, listener: (event: NavigateEvent) => void) => {
      if (event === "will-navigate")
        FakeWindow.navigate = (url) =>
          listener({ url, isMainFrame: true, frame: this, preventDefault: () => undefined });
    },
    once: () => undefined,
    setWindowOpenHandler: () => undefined,
  };
  setMenuBarVisibility() {}
  once() {}
  on() {}
  hide() {}
  isDestroyed() {
    return false;
  }
  destroy() {}
  async loadURL(url: string) {
    FakeWindow.page = decodeURIComponent(url.slice(url.indexOf(",") + 1));
  }
}

plugin({
  name: "upgrade-low-disk-electron-boundary",
  setup(build) {
    build.module("electron", () => ({
      loader: "object",
      exports: {
        app: { getPath: () => tmpdir(), getVersion: () => VERSION, isPackaged: false, on: () => undefined },
        BrowserWindow: FakeWindow,
        dialog: {},
        ipcMain: { handle: () => undefined, removeHandler: () => undefined, on: () => undefined },
        MessageChannelMain: class {},
        nativeTheme: { shouldUseDarkColors: false },
        net: {},
        safeStorage: { isEncryptionAvailable: () => false },
        session: {
          fromPartition: () => ({
            setPermissionRequestHandler: () => undefined,
            setPermissionCheckHandler: () => undefined,
            webRequest: { onBeforeRequest: () => undefined },
          }),
        },
        shell: {},
        webContents: { getAllWebContents: () => [] },
      },
    }));
  },
});

const { openStartRecoveryWindow } = await import("../src/main/start-recovery-window");
const { startHaltReason, takeStartHalt, writeStartHalt } = await import("../src/main/server-start-halt");
const { handleServerSafeModeRequest } = await import("../src/main/team-api/server-safe-mode-api");
const { RemoteServerClient } = await import("../src/main/remote-server-client");

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const MEMBER_TOKEN = "member-session-token-for-this-check";
const MEMBER: TeamMemberSummary = {
  id: "member",
  username: "member",
  email: null,
  name: null,
  role: "member",
  disabled: false,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const steps: Step[] = [];

async function step(name: string, run: () => unknown): Promise<void> {
  try {
    steps.push({ name, passed: true, detail: await run() });
  } catch (error) {
    steps.push({ name, passed: false, error: error instanceof Error ? (error.stack ?? error.message) : String(error) });
  }
  const last = steps.at(-1);
  process.stderr.write(`${last?.passed ? "ok" : "FAILED"}: ${name}${last?.error ? `\n${last.error}` : ""}\n`);
}

const root = mkdtempSync(join(tmpdir(), "goahead-upgrade-low-disk-"));
const base = join(root, "base");
mkdirSync(base);

function profile(name: string): string {
  const folder = join(root, name);
  cpSync(base, folder, { recursive: true });
  return folder;
}

function files(folder: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder)
      .sort()
      .map((name) => [
        name,
        createHash("sha256")
          .update(readFileSync(join(folder, name)))
          .digest("hex"),
      ]),
  );
}

async function start(folder: string, freeDiskBytes: () => number): Promise<LowDiskSpaceError | null> {
  const database = new OpenBotDatabase(folder, undefined, freeDiskBytes);
  try {
    await runCauseEffect(database.initialize());
    return null;
  } catch (error) {
    const lowDisk = lowDiskSpaceFailure(error);
    if (!lowDisk) throw error;
    return lowDisk;
  } finally {
    database.close();
    gc(true);
  }
}

function read<T>(folder: string, work: (db: DatabaseSync) => T): T {
  const db = openHarnessDatabase(join(folder, "openbot.db"));
  try {
    return work(db);
  } finally {
    db.close();
    gc(true);
  }
}

function content(db: DatabaseSync): string {
  const rows = [...readTableRows(db)].filter(([table]) => table !== "schema_migrations");
  return JSON.stringify([readNormalizedDeclarations(db), rows], (_key, value) =>
    typeof value === "bigint" ? String(value) : value,
  );
}

function versionAndHealth(folder: string): number {
  return read(folder, (db) => {
    assert.deepEqual(Object.values(query(db, "PRAGMA integrity_check")[0] ?? {}), ["ok"]);
    assert.equal(query(db, "PRAGMA foreign_key_check").length, 0);
    return latestAppliedVersion(db);
  });
}

async function withFullDisk<T>(pages: number, work: () => Promise<T>): Promise<T> {
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    exec.call(this, sql);
    if (sql === "PRAGMA journal_mode = WAL") exec.call(this, `PRAGMA max_page_count = ${pages}`);
  };
  try {
    return await work();
  } finally {
    DatabaseSync.prototype.exec = exec;
  }
}

let refusal: LowDiskSpaceError | null = null;
let interruption: LowDiskSpaceError | null = null;

try {
  const db = openHarnessDatabase(join(base, "openbot.db"));
  buildDatabaseAtVersion(db, FROM_VERSION);
  seedEveryTable(db);
  db.close();
  gc(true);
  const before = files(base);
  assert.deepEqual(Object.keys(before), ["openbot.db"]);

  const refused = profile("refused");
  await step("too little space: the start stops, and no file of the profile changes", async () => {
    refusal = await start(refused, () => 1024);
    assert.ok(refusal, "The upgrade started.");
    assert.equal(refusal.upgradeStarted, false);
    assert.equal(
      refusal.bytesToFree,
      upgradeDiskBytes(readFileSync(join(base, "openbot.db")).length, FROM_VERSION) - 1024,
    );
    assert.deepEqual(files(refused), before);
    return { bytesToFree: refusal.bytesToFree, message: refusal.message };
  });

  await step("a retry after space is free upgrades the same database", async () => {
    assert.equal(await start(refused, () => PLENTY), null);
    assert.equal(versionAndHealth(refused), LATEST_SCHEMA_VERSION);
  });

  await step("after a crash, a refusal keeps the database and its write-ahead log", async () => {
    const crashed = profile("crashed");
    const live = openHarnessDatabase(join(crashed, "openbot.db"));
    live.exec("CREATE TABLE only_in_wal (value TEXT); DROP TABLE only_in_wal");
    const copy = join(root, "crashed-copy");
    mkdirSync(copy);
    for (const name of ["openbot.db", "openbot.db-wal"]) copyFileSync(join(crashed, name), join(copy, name));
    live.close();
    gc(true);
    const kept = files(copy);
    assert.ok(await start(copy, () => 0), "The upgrade started.");
    const after = files(copy);
    for (const name of Object.keys(kept)) assert.equal(after[name], kept[name], `${name} changed.`);
    assert.equal(await start(copy, () => PLENTY), null);
    assert.equal(versionAndHealth(copy), LATEST_SCHEMA_VERSION);
  });

  await step("a free-space reading that fails does not stop the upgrade", async () => {
    const unreadable = profile("unreadable");
    const failed = await start(unreadable, () => {
      throw new Error("statfs failed");
    });
    assert.equal(failed, null);
    assert.equal(versionAndHealth(unreadable), LATEST_SCHEMA_VERSION);
  });

  await step("a current database and a new database need no check", async () => {
    let reads = 0;
    const noSpace = () => {
      reads += 1;
      return 0;
    };
    assert.equal(await start(refused, noSpace), null);
    assert.equal(await start(join(root, "new"), noSpace), null);
    assert.equal(reads, 0);
  });

  await step("a disk that fills during the upgrade rolls back the open step, and a retry finishes", async () => {
    const full = profile("full");
    const pages = Number(Object.values(read(full, (open) => query(open, "PRAGMA page_count"))[0] ?? {})[0]);
    interruption = await withFullDisk(pages + 12, () => start(full, () => PLENTY));
    assert.ok(interruption, "The upgrade did not stop.");
    assert.equal(interruption.upgradeStarted, true);
    assert.ok(interruption.bytesToFree > 0);
    const reached = versionAndHealth(full);
    assert.ok(reached >= FROM_VERSION && reached < LATEST_SCHEMA_VERSION, `The upgrade reached ${reached}.`);
    const reference = profile("reference");
    read(reference, (open) =>
      migrateOpenBotDatabase(open, { appliedAt: HARNESS_APPLIED_AT, throughVersion: reached, closedCleanly: true }),
    );
    assert.equal(read(full, content), read(reference, content), "A part of the failed step stayed.");
    assert.equal(await start(full, () => PLENTY), null);
    assert.equal(versionAndHealth(full), LATEST_SCHEMA_VERSION);
    return { stoppedAfterVersion: reached, bytesToFree: interruption.bytesToFree };
  });

  await step("desktop: the recovery window names the space, offers no download and can try again", async () => {
    const translate = translateFor("en");
    for (const lowDisk of [refusal, interruption]) {
      assert.ok(lowDisk);
      const recovery = openStartRecoveryWindow({
        summary: {
          appVersion: VERSION,
          consecutiveFailures: 0,
          lastFailure: null,
          lastGoodVersion: null,
          lastGoodSchemaVersion: null,
          loopVersion: null,
          damagedDatabase: false,
          previousOutcome: "finished",
        },
        previousRelease: null,
        lowDisk,
        locale: "en",
        translate,
        iconPath: "",
        showWithoutFocus: true,
        stopsRenderer: false,
      });
      const page = FakeWindow.page;
      for (const text of [
        translate("startup.lowDiskTitle"),
        translate("startup.lowDiskBody", { version: VERSION, size: diskSpaceText(lowDisk.bytesToFree) }),
        translate(lowDisk.upgradeStarted ? "startup.lowDiskUpgradeStopped" : "startup.lowDiskUnchanged"),
        translate("startup.recoveryRetry"),
      ])
        assert.ok(page.includes(text), `The window does not show: ${text}`);
      assert.ok(!page.includes(translate("startup.recoveryLatestVersion")), "The window offers a download.");
      FakeWindow.navigate?.("https://openbot.invalid/recovery/retry");
      assert.equal(await recovery.choice, "retry");
      recovery.close();
    }
  });

  await step("server: the halt record keeps the reason, and a signed-in client reads the space to free", async () => {
    assert.ok(refusal);
    assert.equal(startHaltReason(new Error("start", { cause: refusal })), "low_disk");
    const halted = { reason: "low_disk" as const, appVersion: VERSION, haltedAt: 1, bytesToFree: refusal.bytesToFree };
    writeStartHalt(root, halted);
    assert.deepEqual(takeStartHalt(root), { version: 1, ...halted });

    const reason = { reason: "start_failed" as const, appVersion: VERSION, haltedAt: 1 };
    let bytesToFree: number | null = refusal.bytesToFree;
    const server = createServer((request, response) =>
      handleServerSafeModeRequest(request, response, {
        reason,
        bytesToFree,
        authenticate: (token) => (token === MEMBER_TOKEN ? MEMBER : null),
      }),
    );
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const address = server.address();
      assert.ok(address !== null && typeof address === "object");
      const apiUrl = `http://127.0.0.1:${address.port}`;
      const get = async (path: string, token?: string) => {
        const response = await fetch(`${apiUrl}${path}`, {
          headers: {
            [TEAM_PROTOCOL_VERSION_HEADER]: String(TEAM_PROTOCOL_V10),
            [TEAM_APP_VERSION_HEADER]: VERSION,
            ...teamCapabilityHeaders(TEAM_PROTOCOL_V10, teamCapabilitiesForProtocol(TEAM_PROTOCOL_V10)),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        });
        return { status: response.status, body: await response.json() };
      };
      const capabilities = async () =>
        expandTeamCapabilitiesV10(decodeTeamProtocolSupportV10((await get("/v1/compatibility")).body)).sort();
      assert.deepEqual(await capabilities(), [SERVER_LOW_DISK_CAPABILITY, SERVER_SAFE_MODE_CAPABILITY].sort());
      assert.equal((await get(SERVER_LOW_DISK_ROUTES.lowDisk)).status, 401);
      const lowDisk = decodeServerLowDisk((await get(SERVER_LOW_DISK_ROUTES.lowDisk, MEMBER_TOKEN)).body);
      assert.deepEqual(lowDisk, { appVersion: VERSION, haltedAt: 1, bytesToFree });
      const released = await get(SERVER_SAFE_MODE_ROUTES.reason, MEMBER_TOKEN);
      assert.deepEqual(decodeServerSafeModeReason(released.body), reason);

      const client = new RemoteServerClient({
        appVersion: VERSION,
        servers: {
          require: () => {
            throw new Error("No stored server is read by this check.");
          },
          token: () => MEMBER_TOKEN,
        },
        connections: {
          compatibilityFor: () => null,
          issueFor: () => null,
          setCompatibility: () => undefined,
          clearStaleIssue: () => undefined,
          reportError: () => undefined,
        },
        transport: null,
      });
      const exit = await Effect.runPromiseExit(
        client.ensureCompatibility(
          {
            id: "low-disk-server",
            name: "E2E Host",
            apiUrl,
            fingerprint: "",
            username: "member",
            encryptedToken: "",
            remoteDesktopAvailable: false,
            role: "member",
          },
          true,
        ),
      );
      assert.ok(Exit.isFailure(exit));
      const text = sourceText("error.team.serverSafeModeLowDisk", {
        version: VERSION,
        size: diskSpaceText(refusal.bytesToFree),
      });
      const failure = exit.cause.reasons.find((entry) => entry._tag === "Fail");
      const cause = failure?._tag === "Fail" ? failure.error.cause : null;
      assert.ok(cause instanceof Error);
      assert.equal(cause.message, text);

      bytesToFree = null;
      assert.deepEqual(await capabilities(), [SERVER_SAFE_MODE_CAPABILITY]);
      assert.equal((await get(SERVER_LOW_DISK_ROUTES.lowDisk, MEMBER_TOKEN)).status, 503);
      return { text };
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}

const passed = steps.length === 8 && steps.every((entry) => entry.passed);
mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, "report.json"),
  `${JSON.stringify({ passed, fromVersion: FROM_VERSION, toVersion: LATEST_SCHEMA_VERSION, steps }, null, 2)}\n`,
);
process.exit(passed ? 0 : 1);
