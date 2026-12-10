import {
  OwnerCallCard,
  type OwnerCallContext,
  OwnerCallStack,
  type OwnerCallVoiceView,
} from "@openbot/ui/features/conversation/OwnerCallCard";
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
  context: (target: OwnerCallTarget) => OwnerCallContext | null;
  onOpenThread: (target: OwnerCallTarget) => void;
}

const NO_CONTEXT: OwnerCallContext = { channelName: null, approval: false };

function target(entry: OwnerCallEntry): OwnerCallTarget {
  return { serverId: entry.serverId, agentId: entry.call.agentId, threadId: entry.call.threadId };
}

export function OwnerCallsLayer(props: OwnerCallsLayerProps) {
  function voiceView(entry: OwnerCallEntry): OwnerCallVoiceView | null {
    const voice = props.store.voice(entry.key);
    if (!voice) return null;
    return {
      step: voice.step(),
      muted: voice.muted(),
      error: voice.error(),
      captions: voice.captions(),
      proposal: entry.proposal,
      onToggleMute: () => voice.toggleMute(),
    };
  }

  return (
    <OwnerCallStack>
      <For each={props.store.entries()} keyed={(entry) => entry.key}>
        {(entry) => (
          <OwnerCallCard
            call={entry().call}
            phase={entryPhase(entry())}
            serverName={props.serverName(entry().serverId)}
            context={entry().call.test ? NO_CONTEXT : props.context(target(entry()))}
            busy={entry().busy}
            error={entry().error}
            voice={voiceView(entry())}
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
