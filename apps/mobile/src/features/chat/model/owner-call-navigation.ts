import type { OwnerCallView } from "@openbot/contracts/ipc";
import { router } from "expo-router";
import type { OutsideTarget } from "@/features/workspace/model/outside-target";

type ThreadOpener = (target: OutsideTarget) => void;

let opener: ThreadOpener | null = null;
let shownCall: string | null = null;

export function setOwnerCallThreadOpener(next: ThreadOpener | null): void {
  opener = next;
}

export function openOwnerCallThread(target: OutsideTarget): void {
  opener?.(target);
}

export function ownerCallKey(serverId: string, callId: string): string {
  return `${serverId}\n${callId}`;
}

export function setShownOwnerCall(key: string | null): void {
  shownCall = key;
}

export function shownOwnerCall(): string | null {
  return shownCall;
}

const testCalls = new Map<string, OwnerCallView>();

export function showOwnerCallTest(serverId: string, call: OwnerCallView): void {
  testCalls.set(ownerCallKey(serverId, call.callId), call);
  router.push({ pathname: "/owner-call", params: { serverId, callId: call.callId } });
}

export function ownerCallTest(serverId: string, callId: string): OwnerCallView | null {
  return testCalls.get(ownerCallKey(serverId, callId)) ?? null;
}

export function forgetOwnerCallTest(serverId: string, callId: string): void {
  testCalls.delete(ownerCallKey(serverId, callId));
}
