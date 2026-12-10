import type { OwnerCallService } from "../backend/agent/owner-call-service";
import type { TeamStore } from "./team-store";

export function watchOwnerForCalls(
  store: Pick<TeamStore, "onOwnerChange">,
  ownerCalls: Pick<OwnerCallService, "ownerChanged">,
): () => void {
  return store.onOwnerChange(() => ownerCalls.ownerChanged());
}
