import type { IncomingMessage } from "node:http";
import { sourceText } from "@openbot/i18n/source";
import { HttpError } from "./http-error";

const RELAYED_REQUEST_HEADERS = ["origin", "x-openbot-webrtc-session", "x-forwarded-for", "forwarded"];

export function passwordAccessRefused(): HttpError {
  return new HttpError(403, sourceText("error.team.signInRequired"));
}

export function isDirectLoopbackRequest(request: IncomingMessage, port: number): boolean {
  const { host } = request.headers;
  return (
    request.socket.remoteAddress === "127.0.0.1" &&
    (host === `localhost:${port}` || host === `127.0.0.1:${port}`) &&
    RELAYED_REQUEST_HEADERS.every((name) => request.headers[name] === undefined)
  );
}
