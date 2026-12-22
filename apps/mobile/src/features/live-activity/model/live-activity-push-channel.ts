import {
  ANDROID_LIVE_UPDATE_PUSH_CAPABILITY,
  ANDROID_LIVE_UPDATE_PUSH_ROUTES,
} from "@openbot/contracts/team-protocol/android-live-update-push-v1";
import {
  ANDROID_LIVE_ACTIVITY_PUSH_CAPABILITY,
  ANDROID_LIVE_ACTIVITY_PUSH_ROUTES,
} from "@openbot/contracts/team-protocol/live-activity-push-android-v1";
import {
  LIVE_ACTIVITY_PUSH_CAPABILITY,
  LIVE_ACTIVITY_PUSH_ROUTES,
} from "@openbot/contracts/team-protocol/live-activity-push-v1";

export type LiveActivityPushChannel = "ios" | "android" | "android-live-update";

const CHANNELS = {
  ios: { capability: LIVE_ACTIVITY_PUSH_CAPABILITY, routes: LIVE_ACTIVITY_PUSH_ROUTES },
  android: { capability: ANDROID_LIVE_ACTIVITY_PUSH_CAPABILITY, routes: ANDROID_LIVE_ACTIVITY_PUSH_ROUTES },
  "android-live-update": { capability: ANDROID_LIVE_UPDATE_PUSH_CAPABILITY, routes: ANDROID_LIVE_UPDATE_PUSH_ROUTES },
} as const;

const PLATFORM_CHANNELS = {
  ios: ["ios"],
  android: ["android", "android-live-update"],
} as const;

export function liveActivityPushChannel(
  platform: keyof typeof PLATFORM_CHANNELS,
  supports: (capability: string) => boolean,
): LiveActivityPushChannel | null {
  return PLATFORM_CHANNELS[platform].find((channel) => supports(CHANNELS[channel].capability)) ?? null;
}

export function liveActivityPushRoutes(
  platform: keyof typeof PLATFORM_CHANNELS,
  channel: LiveActivityPushChannel | null,
) {
  return CHANNELS[channel ?? PLATFORM_CHANNELS[platform][0]].routes;
}
