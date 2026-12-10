import { OwnerCallCard, OwnerCallStack } from "@openbot/ui/features/conversation/OwnerCallCard";
import { For } from "solid-js";
import { entryPhase, type OwnerCallEntry, type OwnerCallsStore } from "./stores/owner-calls-store";

export interface OwnerCallTarget {
  serverId: string;
  agentId: string;
  threadId: string;
}

export interface OwnerCallsLayerProps {
  store: OwnerCallsStore;
  serverName: (serverId: string) => string;
  channelName: (target: OwnerCallTarget) => string | null;
  hasApproval: (target: OwnerCallTarget) => boolean;
  onOpenThread: (target: OwnerCallTarget) => void;
}

function target(entry: OwnerCallEntry): OwnerCallTarget {
  return { serverId: entry.serverId, agentId: entry.call.agentId, threadId: entry.call.threadId };
}

export function OwnerCallsLayer(props: OwnerCallsLayerProps) {
  return (
    <OwnerCallStack>
      <For each={props.store.entries()} keyed={(entry) => entry.key}>
        {(entry) => (
          <OwnerCallCard
            call={entry().call}
            phase={entryPhase(entry())}
            serverName={props.serverName(entry().serverId)}
            channelName={entry().call.test ? null : props.channelName(target(entry()))}
            approval={!entry().call.test && props.hasApproval(target(entry()))}
            busy={entry().busy}
            error={entry().error}
            onAnswer={() => void props.store.answer(entry().key)}
            onDecline={() => void props.store.decline(entry().key)}
            onEnd={() => void props.store.end(entry().key)}
            onConfirm={(decision) => void props.store.confirm(entry().key, decision)}
            onDismiss={() => props.store.dismiss(entry().key)}
            onOpenTask={() => props.onOpenThread(target(entry()))}
            onOpenApproval={() => props.onOpenThread(target(entry()))}
            onReplyInChat={() =>
              void props.store.replyInChat(entry().key).then((opened) => {
                if (opened) props.onOpenThread(target(opened));
              })
            }
          />
        )}
      </For>
    </OwnerCallStack>
  );
}
