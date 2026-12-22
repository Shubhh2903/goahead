export const NOTIFICATION_SOUNDS = ["openbot", "warm", "mech", "bubble", "press", "default"] as const;
export type NotificationSound = (typeof NOTIFICATION_SOUNDS)[number];

export interface NotificationRelayPush {
  token: string;
  environment: "production" | "development";
  sessionId: string;
  sealed: string;
  sound: NotificationSound | null;
  timestamp: number;
  fallbackBody?: string;
  expiresAt?: number;
}

export interface AndroidNotificationRelayPush {
  token: string;
  sessionId: string;
  sealed: string;
  sound: NotificationSound | null;
  timestamp: number;
  expiresAt?: number;
}

export const NOTIFICATION_SEALED_LIMIT = 3_600;
export const NOTIFICATION_FALLBACK_BODY_LIMIT = 200;
export const NOTIFICATION_LIFETIME_SECONDS = 24 * 60 * 60;

export function notificationExpiryValid(expiresAt: unknown, timestamp: number): expiresAt is number | undefined {
  if (expiresAt === undefined) return true;
  return (
    typeof expiresAt === "number" &&
    Number.isSafeInteger(expiresAt) &&
    expiresAt >= timestamp &&
    expiresAt <= timestamp + NOTIFICATION_LIFETIME_SECONDS
  );
}

export function notificationExpiresAt(push: { timestamp: number; expiresAt?: number }): number {
  return push.expiresAt ?? push.timestamp + NOTIFICATION_LIFETIME_SECONDS;
}
export const NOTIFICATION_TOKEN_PATTERN = /^(?:[0-9a-f]{2}){8,256}$/u;
export const NOTIFICATION_SOUND_FILES: Readonly<Record<Exclude<NotificationSound, "default">, string>> = {
  openbot: "openbot-task.wav",
  warm: "openbot-warm.wav",
  mech: "openbot-mech.wav",
  bubble: "openbot-bubble.wav",
  press: "openbot-press.wav",
};
