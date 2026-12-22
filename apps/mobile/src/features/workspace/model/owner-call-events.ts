import type { OwnerCallChange } from "@openbot/contracts/ipc";

type OwnerCallListener = (serverId: string, change: OwnerCallChange) => void;

const listeners = new Set<OwnerCallListener>();

export function publishOwnerCallChange(serverId: string, change: OwnerCallChange): void {
  for (const listener of listeners) listener(serverId, change);
}

export function subscribeOwnerCallChanges(listener: OwnerCallListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
