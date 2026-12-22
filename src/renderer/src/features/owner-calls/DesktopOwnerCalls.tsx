import type { ServerSummary } from "@openbot/contracts/ipc";
import { OWNER_CALLS_CAPABILITY } from "@openbot/contracts/team-protocol/owner-calls-v1";
import type { OwnerCallContext } from "@openbot/ui/features/conversation/OwnerCallCard";
import { createEffect, createMemo, onCleanup, Show } from "solid-js";
import { useTurns } from "../../turns";
import { useChannels } from "../channels/channels-context";
import { serverSupportsCapability } from "../servers/server-capabilities";
import { useServerSelection } from "../servers/server-selection";
import { useServerSwitch } from "../servers/server-switch";
import { useServers } from "../servers/servers-context";
import { OwnerCallsLayer, type OwnerCallTarget } from "./OwnerCallsLayer";
import { openOwnerCallThread } from "./owner-call-opener";
import { onOwnerCallTestRing } from "./owner-call-test-rings";
import { desktopOwnerCallsPort, type OwnerCallsPort } from "./owner-calls-port";
import { createOwnerCallsStore, type OwnerCallsStore } from "./stores/owner-calls-store";

export function ownsServerCalls(server: ServerSummary): boolean {
  return server.kind === "local" || server.role === "owner";
}

export function takesServerCalls(server: ServerSummary): boolean {
  if (server.kind === "local") return true;
  return (
    server.state === "online" && ownsServerCalls(server) && serverSupportsCapability(server, OWNER_CALLS_CAPABILITY)
  );
}

function joinedIds(list: readonly ServerSummary[]): string {
  return list.map((server) => server.id).join("\n");
}

function idSet(joined: string): Set<string> {
  return new Set(joined ? joined.split("\n") : []);
}

export function DesktopOwnerCalls() {
  const port = desktopOwnerCallsPort();
  return <Show when={port}>{(available) => <OwnerCallsForServers port={available()} />}</Show>;
}

let shared: OwnerCallsStore | null = null;

function sharedStore(port: OwnerCallsPort): OwnerCallsStore {
  shared ??= createOwnerCallsStore(port);
  return shared;
}

function OwnerCallsForServers(props: { port: OwnerCallsPort }) {
  const { servers, activeServerId } = useServers();
  const { selectServer } = useServerSelection();
  const { setPendingAgentSelection, setPendingThreadSelection } = useServerSwitch();
  const channels = useChannels();
  const { approvalOfThread } = useTurns();
  const store = sharedStore(props.port);
  onCleanup(onOwnerCallTestRing((serverId, call) => store.addTest(serverId, call)));

  const ownedServers = createMemo(() => joinedIds(servers().filter(ownsServerCalls)));
  const onlineServers = createMemo(() => joinedIds(servers().filter(takesServerCalls)));
  let owned: Set<string> | null = null;
  createEffect(ownedServers, (joined) => {
    const next = idSet(joined);
    for (const serverId of owned ?? []) if (!next.has(serverId)) store.forgetServer(serverId);
    owned = next;
  });
  let online = new Set<string>();
  createEffect(onlineServers, (joined) => {
    const next = idSet(joined);
    for (const serverId of next) if (!online.has(serverId)) void store.refresh(serverId).catch(() => undefined);
    online = next;
  });

  function context(target: OwnerCallTarget): OwnerCallContext | null {
    if (target.serverId !== activeServerId() || !channels.state.listed) return null;
    const channel = channels.state.channels.find((candidate) =>
      candidate.threads?.some((thread) => thread.agentId === target.agentId && thread.threadId === target.threadId),
    );
    return {
      channelName: channel?.name ?? null,
      approval: approvalOfThread(target.agentId, target.threadId) !== undefined,
    };
  }

  function openThread(target: OwnerCallTarget): void {
    void openOwnerCallThread(target, {
      activeServerId,
      selectServer,
      selectThread: setPendingThreadSelection,
      selectAgent: setPendingAgentSelection,
    }).catch(() => undefined);
  }

  return (
    <OwnerCallsLayer
      store={store}
      serverName={(serverId) => servers().find((server) => server.id === serverId)?.name ?? ""}
      context={context}
      onOpenThread={openThread}
    />
  );
}
