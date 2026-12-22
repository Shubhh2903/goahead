import { existsSync, statfsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { diskSpaceText } from "@openbot/contracts/team-protocol/server-low-disk-v1";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { openBotDatabaseHasSchema, openBotDatabaseNeedsMigration } from "../openbot-database-schema";

const logger = createOpenBotLogger("upgrade-disk-space");

const SQLITE_FULL = 13;
const MAX_CAUSE_DEPTH = 8;
const UPGRADE_RESERVE_BYTES = 256 * 1024 ** 2;
const MEASURED_DATABASE_SHARES = [
  { beforeVersion: 13, share: 3 },
  { beforeVersion: 44, share: 2.2 },
  { beforeVersion: 78, share: 0.15 },
] as const;

export type FreeDiskBytes = (path: string) => number;

export class LowDiskSpaceError extends Error {
  readonly bytesToFree: number;
  readonly upgradeStarted: boolean;

  constructor(bytesToFree: number, upgradeStarted: boolean, options?: ErrorOptions) {
    super(sourceText("error.storage.upgradeDiskSpace", { size: diskSpaceText(bytesToFree) }), options);
    this.bytesToFree = bytesToFree;
    this.upgradeStarted = upgradeStarted;
  }
}

export function lowDiskSpaceFailure(error: unknown): LowDiskSpaceError | null {
  return findCause(error, (cause) => (cause instanceof LowDiskSpaceError ? cause : null));
}

export function assertUpgradeDiskSpace(
  databasePath: string,
  freeDiskBytes: FreeDiskBytes = volumeFreeBytes,
): number | null {
  const fromVersion = existsSync(databasePath) ? versionToUpgrade(databasePath) : null;
  if (fromVersion === null) return null;
  const required = upgradeDiskBytes(databaseBytes(databasePath), fromVersion);
  const free = readFreeBytes(databasePath, freeDiskBytes);
  if (free !== null && free < required) throw new LowDiskSpaceError(required - free, false);
  return required;
}

export function diskFullAsLowDiskSpace(
  error: unknown,
  databasePath: string,
  required: number | null,
  freeDiskBytes: FreeDiskBytes = volumeFreeBytes,
): LowDiskSpaceError | null {
  if (!findCause(error, (cause) => (isDiskFull(cause) ? true : null))) return null;
  const needed = required ?? UPGRADE_RESERVE_BYTES;
  const missing = needed - (readFreeBytes(databasePath, freeDiskBytes) ?? 0);
  return new LowDiskSpaceError(missing > 0 ? missing : needed, true, { cause: error });
}

export function upgradeDiskBytes(databaseSize: number, fromVersion: number): number {
  const share = MEASURED_DATABASE_SHARES.find(({ beforeVersion }) => fromVersion < beforeVersion)?.share ?? 0;
  return UPGRADE_RESERVE_BYTES + Math.ceil(databaseSize * share);
}

function versionToUpgrade(databasePath: string): number | null {
  try {
    const db = openWithoutWrites(databasePath);
    try {
      if (!openBotDatabaseHasSchema(db) || !openBotDatabaseNeedsMigration(db)) return null;
      const hasVersions = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'schema_migrations'").get();
      const version = hasVersions
        ? db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()?.version
        : null;
      return typeof version === "number" ? version : 0;
    } finally {
      db.close();
    }
  } catch (error) {
    logger.warn("Could not read the database version before the upgrade check.", toLogValue(error));
    return null;
  }
}

function openWithoutWrites(databasePath: string): DatabaseSync {
  if (existsSync(`${databasePath}-wal`)) return new DatabaseSync(databasePath, { readOnly: true, timeout: 5000 });
  const location = pathToFileURL(databasePath);
  location.searchParams.set("immutable", "1");
  return new DatabaseSync(location, { readOnly: true });
}

function databaseBytes(databasePath: string): number {
  return ["", "-wal"].reduce(
    (total, suffix) => total + (statSync(`${databasePath}${suffix}`, { throwIfNoEntry: false })?.size ?? 0),
    0,
  );
}

function readFreeBytes(databasePath: string, freeDiskBytes: FreeDiskBytes): number | null {
  try {
    const free = freeDiskBytes(dirname(databasePath));
    return Number.isFinite(free) && free >= 0 ? free : null;
  } catch (error) {
    logger.warn("Could not read the free disk space before the upgrade.", toLogValue(error));
    return null;
  }
}

function volumeFreeBytes(path: string): number {
  const volume = statfsSync(path);
  return volume.bavail * volume.bsize;
}

function isDiskFull(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("errcode" in error && typeof error.errcode === "number") return (error.errcode & 0xff) === SQLITE_FULL;
  return "code" in error && error.code === "ENOSPC";
}

function findCause<T>(error: unknown, match: (cause: unknown) => T | null): T | null {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && typeof current === "object" && current !== null; depth += 1) {
    const found = match(current);
    if (found !== null) return found;
    current = "cause" in current ? current.cause : undefined;
  }
  return null;
}
