import type { OwnerCallView } from "@openbot/contracts/ipc";

type TestRingListener = (serverId: string, call: OwnerCallView) => void;

const listeners = new Set<TestRingListener>();

export function ringOwnerCallTest(serverId: string, call: OwnerCallView): void {
  for (const listener of listeners) listener(serverId, call);
}

export function onOwnerCallTestRing(listener: TestRingListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
