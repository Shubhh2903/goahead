import { adminRoute, count, fields, type OptionalRouteCodec, string } from "./admin-wire";
import { noBody } from "./server-safe-mode-v1";

export const SERVER_LOW_DISK_CAPABILITY = "server-low-disk-v1";

export const SERVER_LOW_DISK_ROUTES = {
  lowDisk: "/v1/server/safe-mode/low-disk",
} as const;

export interface ServerLowDisk {
  appVersion: string;
  haltedAt: number;
  bytesToFree: number;
}

const lowDiskResponse = fields({ appVersion: string(64), haltedAt: count, bytesToFree: count });

export const SERVER_LOW_DISK_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [SERVER_LOW_DISK_ROUTES.lowDisk, adminRoute(noBody, lowDiskResponse)],
]);

export function decodeServerLowDisk(value: unknown): ServerLowDisk {
  const decoded = lowDiskResponse(value);
  if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded))
    throw new Error("Invalid server low disk reason.");
  const { appVersion, haltedAt, bytesToFree } = decoded;
  if (typeof appVersion !== "string" || typeof haltedAt !== "number" || typeof bytesToFree !== "number")
    throw new Error("Invalid server low disk reason.");
  return { appVersion, haltedAt, bytesToFree };
}

const MEBIBYTE = 1024 ** 2;
const GIBIBYTE = 1024 ** 3;

export function diskSpaceText(bytes: number): string {
  const megabytes = Math.max(1, Math.ceil(bytes / MEBIBYTE));
  return megabytes < 1024 ? `${megabytes} MB` : `${(Math.ceil((bytes / GIBIBYTE) * 10) / 10).toFixed(1)} GB`;
}
