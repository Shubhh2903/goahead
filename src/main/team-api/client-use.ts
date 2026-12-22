import { ANDROID_LIVE_UPDATE_PUSH_ROUTES } from "@openbot/contracts/team-protocol/android-live-update-push-v1";
import { PASSIVE_TEAM_API_ROUTES } from "@openbot/team-client/sync-write-scope";

const GOAHEAD_PASSIVE_ROUTES: ReadonlySet<string> = new Set([
  ANDROID_LIVE_UPDATE_PUSH_ROUTES.register,
  ANDROID_LIVE_UPDATE_PUSH_ROUTES.remove,
]);

const PASSIVE_PATTERNS: readonly RegExp[] = [
  /^\/v1\/agents\/[^/]+\/conversation\/(?:read|unread)$/u,
  /^\/v1\/direct\/conversations\/[^/]+\/read$/u,
];

export function isClientUse(method: string, pathname: string): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  if (PASSIVE_TEAM_API_ROUTES.has(pathname) || GOAHEAD_PASSIVE_ROUTES.has(pathname)) return false;
  return !PASSIVE_PATTERNS.some((pattern) => pattern.test(pathname));
}
