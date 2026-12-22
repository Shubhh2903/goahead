import { isMobileConnectDevelopmentHost } from "@openbot/contracts/mobile-connect";
import { PRODUCT_IDENTITY } from "@openbot/contracts/product-identity";

/** The production Signal, as a WebSocket origin. */
const SIGNAL_SOURCE = PRODUCT_IDENTITY.signalOrigin.replace(/^https:/u, "wss:");

const GEMINI_LIVE_ORIGIN = "wss://generativelanguage.googleapis.com";

export function buildContentSecurityPolicy(
  packaged: boolean,
  developmentSignalUrl?: string,
  selfHostedSignalOrigin?: string | null,
): string {
  const selfHostedSignalSource = selfHostedSignalOrigin ? ` ${selfHostedSignalOrigin}` : "";
  const developmentSources = packaged
    ? ""
    : ` http://localhost:* ws://localhost:*${developmentSignalSource(developmentSignalUrl)}`;
  const developmentImageSources = packaged ? "" : " http://127.0.0.1:* http://localhost:*";

  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: openbot-attachment: openbot-remote-attachment: openbot-avatar: openbot-remote-avatar: openbot-server-logo: openbot-remote-server-logo: openbot-backdrop: https:${developmentImageSources}`,
    "font-src 'self' data:",
    "media-src 'self' blob: openbot-attachment: openbot-remote-attachment: openbot-backdrop:",
    `connect-src 'self' openbot-attachment: openbot-remote-attachment: ws://127.0.0.1:* ${SIGNAL_SOURCE} ${GEMINI_LIVE_ORIGIN}${selfHostedSignalSource}${developmentSources}`,
    "object-src 'none'",
    // The remote desktop viewer uses a loopback proxy in packaged apps too.
    `frame-src 'self' openbot-attachment: openbot-remote-attachment: openbot-visual: openbot-remote-visual: ${PRODUCT_IDENTITY.siteOrigin} http://127.0.0.1:* http://localhost:*`,
    "base-uri 'none'",
  ].join("; ");
}

export function readSelfHostedSignalOrigin(
  authApiUrl: string | undefined,
  signalUrl: string | undefined,
): string | null {
  if (!signalUrl) return null;
  if (!authApiUrl) throw new Error("OPENBOT_REMOTE_SIGNAL_URL needs OPENBOT_AUTH_API_URL.");
  const url = new URL(signalUrl);
  if (url.protocol !== "wss:" || url.username !== "" || url.password !== "") {
    throw new Error("OPENBOT_REMOTE_SIGNAL_URL must be a wss: URL without credentials.");
  }
  return url.origin;
}

function developmentSignalSource(value: string | undefined): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (
      url.protocol !== "ws:" ||
      !isMobileConnectDevelopmentHost(url.hostname) ||
      url.username !== "" ||
      url.password !== ""
    ) {
      return "";
    }
    return ` ${url.origin}`;
  } catch {
    return "";
  }
}
