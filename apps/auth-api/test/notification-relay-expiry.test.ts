import { Effect } from "effect";
import { exportPKCS8, generateKeyPair } from "jose";
import { describe, expect, it, vi } from "vitest";
import { FcmRelaySender, readAndroidNotificationRelayPush } from "../src/server/android-notification-relay";
import { ApnsRelaySender, readNotificationRelayPush } from "../src/server/live-activity-relay";

const timestamp = 1_790_000_000;
const iosBody = {
  token: "ab".repeat(32),
  environment: "production",
  sessionId: "phone-session",
  sealed: "c2VhbGVk",
  sound: null,
  timestamp,
};
const androidBody = {
  token: `${"d".repeat(22)}:APA91b${"x".repeat(120)}`,
  sessionId: "phone-session",
  sealed: "c2VhbGVk",
  sound: null,
  timestamp,
};

async function apns() {
  const { privateKey } = await generateKeyPair("ES256", { extractable: true });
  const fetch = vi.fn(async (_input: string, _init: RequestInit) => new Response(null, { status: 200 }));
  const sender = new ApnsRelaySender(
    { privateKey: await exportPKCS8(privateKey), keyId: "KEY1234567", teamId: "TEAM123456", topic: "app.goahead" },
    fetch,
    () => timestamp * 1_000,
  );
  return { sender, fetch };
}

async function fcm() {
  const { privateKey } = await generateKeyPair("RS256", { extractable: true });
  const fetch = vi.fn(async (input: string, _init: RequestInit) =>
    input.startsWith("https://oauth2.googleapis.com/")
      ? Response.json({ access_token: "access-1", expires_in: 3600 })
      : Response.json({ name: "projects/goahead-app/messages/1" }),
  );
  const sender = new FcmRelaySender(
    {
      projectId: "goahead-app",
      clientEmail: "relay@goahead-app.iam.gserviceaccount.com",
      privateKeyId: "key-1",
      privateKey: await exportPKCS8(privateKey),
    },
    fetch,
    () => timestamp * 1_000,
  );
  return { sender, fetch };
}

describe("notification relay expiry", () => {
  it("gives Apple the push's own expiry, and a day when the push has none", async () => {
    const { sender, fetch } = await apns();
    const short = readNotificationRelayPush({ ...iosBody, expiresAt: timestamp + 60 });
    const plain = readNotificationRelayPush(iosBody);
    if (!short || !plain) throw new Error("The push was not read.");
    await Effect.runPromise(sender.sendNotification(short));
    await Effect.runPromise(sender.sendNotification(plain));
    const headers = fetch.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-expiration"));
    expect(headers).toEqual([String(timestamp + 60), String(timestamp + 24 * 60 * 60)]);
  });

  it("gives Firebase the time left until the push's expiry, and a day when the push has none", async () => {
    const { sender, fetch } = await fcm();
    const short = readAndroidNotificationRelayPush({ ...androidBody, expiresAt: timestamp + 60 });
    const plain = readAndroidNotificationRelayPush(androidBody);
    if (!short || !plain) throw new Error("The push was not read.");
    await Effect.runPromise(sender.sendNotification(short));
    await Effect.runPromise(sender.sendNotification(plain));
    const ttls = fetch.mock.calls
      .filter(([input]) => input.startsWith("https://fcm.googleapis.com/"))
      .map(([, init]) => JSON.parse(String(init.body)).message.android.ttl);
    expect(ttls).toEqual(["60s", "86400s"]);
  });

  it("refuses an expiry that is before the push or later than a day after it", () => {
    for (const expiresAt of [timestamp - 1, timestamp + 24 * 60 * 60 + 1, "soon", 1.5]) {
      expect(readNotificationRelayPush({ ...iosBody, expiresAt })).toBeNull();
      expect(readAndroidNotificationRelayPush({ ...androidBody, expiresAt })).toBeNull();
    }
  });
});
