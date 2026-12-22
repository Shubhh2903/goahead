import type { OwnerCallRefusal, OwnerCallView } from "@openbot/contracts/ipc";

export type OwnerCallNotice = "answered-in-chat" | "access-ended" | "test-answered" | "cleared";

export type OwnerCallPhase =
  | "ringing"
  | "live"
  | "elsewhere"
  | "declined"
  | "missed"
  | "ended"
  | "cleared"
  | "answered-in-chat"
  | "access-ended"
  | "sending"
  | "delivered"
  | "unresolved"
  | "test-answered";

export function ownerCallRingExpired(call: OwnerCallView, now: number): boolean {
  return call.state === "ringing" && Date.parse(call.expiresAt) <= now;
}

export function ownerCallPhase(
  call: OwnerCallView,
  notice: OwnerCallNotice | null,
  now: number = Date.now(),
): OwnerCallPhase {
  if (notice === "access-ended" || notice === "test-answered") return notice;
  switch (call.state) {
    case "ringing":
      if (!ownerCallRingExpired(call, now)) return "ringing";
      return call.test ? "ended" : "missed";
    case "claimed":
      return call.claimedHere ? "live" : "elsewhere";
    case "declined":
      return "declined";
    case "missed":
      return "missed";
    case "ended":
      return notice ?? "ended";
    case "confirmed":
      return "sending";
    case "delivered":
      return "delivered";
    case "unresolved":
      return "unresolved";
  }
}

export function ownerCallRefusalNotice(reason: OwnerCallRefusal): "answered-in-chat" | "access-ended" | null {
  if (reason === "question-closed") return "answered-in-chat";
  if (reason === "not-owner") return "access-ended";
  return null;
}

export function ownerCallPhaseHidesSoon(phase: OwnerCallPhase): boolean {
  return phase === "elsewhere" || phase === "declined" || phase === "cleared";
}
