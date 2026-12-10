import type { ServerSummary } from "@openbot/contracts/ipc";
import { OWNER_CALLS_CAPABILITY } from "@openbot/contracts/team-protocol/owner-calls-v1";
import { createEffect, createMemo, onCleanup, Show } from "solid-js";
import { useNavigation } from "../../navigation";
import { useTurns } from "../../turns";
import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import { serverSupportsCapability } from "../servers/server-capabilities";
import { useServerSelection } from "../servers/server-selection";
import { useServerSwitch } from "../servers/server-switch";
import { useServers } from "../servers/servers-context";
import { OwnerCallsLayer, type OwnerCallTarget } from "./OwnerCallsLayer";
import { onOwnerCallTestRing } from "./owner-call-test-rings";
import { desktopOwnerCallsPort } from "./owner-calls-port";
import { createOwnerCallsStore } from "./stores/owner-calls-store";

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

function OwnerCallsForServers(props: { port: NonNullable<ReturnType<typeof desktopOwnerCallsPort>> }) {
  const { servers, activeServerId } = useServers();
  const { selectAgent } = useNavigation();
  const { selectServer } = useServerSelection();
  const { setPendingAgentSelection } = useServerSwitch();
  const { agentList } = useAgents();
  const channels = useChannels();
  const { approvalOfThread } = useTurns();
  const store = createOwnerCallsStore(props.port);
  onCleanup(store.dispose);
  onCleanup(onOwnerCallTestRing((serverId, call) => store.addTest(serverId, call)));

  const ownedServers = createMemo(() => joinedIds(servers().filter(ownsServerCalls)));
  const onlineServers = createMemo(() => joinedIds(servers().filter(takesServerCalls)));
  let owned = new Set<string>();
  createEffect(ownedServers, (joined) => {
    const next = idSet(joined);
    for (const serverId of owned) if (!next.has(serverId)) store.forgetServer(serverId);
    owned = next;
  });
  let online = new Set<string>();
  createEffect(onlineServers, (joined) => {
    const next = idSet(joined);
    for (const serverId of next) if (!online.has(serverId)) void store.refresh(serverId).catch(() => undefined);
    online = next;
  });

  const onActiveServer = (target: OwnerCallTarget) => target.serverId === activeServerId();

  function openThread(target: OwnerCallTarget): void {
    if (!onActiveServer(target)) {
      void selectServer(target.serverId).then((selected) => {
        if (selected) setPendingAgentSelection(target.agentId);
      });
      return;
    }
    const agent = agentList().find((candidate) => candidate.id === target.agentId);
    const mainThread = !target.threadId || agent?.threadId === target.threadId;
    selectAgent(target.agentId, mainThread ? undefined : target.threadId);
  }

  return (
    <OwnerCallsLayer
      store={store}
      serverName={(serverId) => servers().find((server) => server.id === serverId)?.name ?? ""}
      channelName={(target) =>
        onActiveServer(target)
          ? (channels.state.channels.find((channel) =>
              channel.threads?.some(
                (thread) => thread.agentId === target.agentId && thread.threadId === target.threadId,
              ),
            )?.name ?? null)
          : null
      }
      hasApproval={(target) =>
        onActiveServer(target) && approvalOfThread(target.agentId, target.threadId) !== undefined
      }
      onOpenThread={openThread}
    />
  );
}
