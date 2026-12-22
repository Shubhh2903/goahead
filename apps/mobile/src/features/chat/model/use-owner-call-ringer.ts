import type { OwnerCallView } from "@openbot/contracts/ipc";
import { router } from "expo-router";
import { useEffect, useRef } from "react";
import { whenUnlocked } from "@/features/app-lock/model/app-lock";
import { ownerCallKey, shownOwnerCall } from "@/features/chat/model/owner-call-navigation";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { subscribeOwnerCallChanges } from "@/features/workspace/model/owner-call-events";
import { useAppForeground } from "@/shared/lib/use-app-foreground";

function ringing(call: OwnerCallView): boolean {
  return call.state === "ringing" && !call.test && Date.parse(call.expiresAt) > Date.now();
}

function present(serverId: string, call: OwnerCallView): void {
  if (shownOwnerCall() !== null) return;
  whenUnlocked(() => {
    if (shownOwnerCall() !== null) return;
    router.push({ pathname: "/owner-call", params: { serverId, callId: call.callId } });
  });
}

export function useOwnerCallRinger(): void {
  const { loadOwnerCalls } = useMobileWorkspaceActions();
  const ownerServers = useMobileWorkspaceSelector((workspace) =>
    workspace.servers
      .filter((server) => workspace.canUseOwnerCalls(server.id))
      .map((server) => server.id)
      .join("\n"),
  );
  const foreground = useAppForeground();
  const seen = useRef(new Set<string>());

  useEffect(
    () =>
      subscribeOwnerCallChanges((serverId, change) => {
        if (change.kind !== "ring" || change.silent || !ringing(change.call)) return;
        seen.current.add(ownerCallKey(serverId, change.call.callId));
        present(serverId, change.call);
      }),
    [],
  );

  useEffect(() => {
    if (!foreground || !ownerServers) return;
    let active = true;
    for (const serverId of ownerServers.split("\n")) {
      loadOwnerCalls(serverId)
        .then((calls) => {
          if (!active) return;
          const next = calls.find(
            (call) =>
              (ringing(call) || call.state === "unresolved") && !seen.current.has(ownerCallKey(serverId, call.callId)),
          );
          if (!next) return;
          seen.current.add(ownerCallKey(serverId, next.callId));
          present(serverId, next);
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [foreground, ownerServers, loadOwnerCalls]);
}
