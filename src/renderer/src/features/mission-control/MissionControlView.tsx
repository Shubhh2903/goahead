import type { AgentProfile } from "@openbot/ui/data";
import { DecisionPreviewList } from "@openbot/ui/features/decisions/DecisionPreviewList";
import { MissionControlPage } from "@openbot/ui/features/mission-control/MissionControlPage";
import type { MissionItem, MissionNames } from "@openbot/ui/features/mission-control/mission-view";
import { useText } from "@openbot/ui/text";
import { untrack } from "solid-js";
import type { DecisionOrigin, DecisionReview, SourceTarget } from "../decisions/decision-review";
import type { DecisionsController } from "../decisions/decisions-controller";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { currentTimeZone, type MissionController } from "./mission-controller";

interface MissionControlViewProps {
  mission: MissionController;
  decisions: DecisionsController;
  review: DecisionReview;
  agents: readonly AgentProfile[];
  channelName: (channelId: string) => string | undefined;
  hostName: string;
  onOpen: () => void;
  onOpenDecisions: (trigger: HTMLElement) => void;
  onBack: () => void;
}

function missionTarget(item: MissionItem): SourceTarget {
  switch (item.kind) {
    case "turn":
    case "task":
      return { kind: "thread", agentId: item.agentId, threadId: item.threadId };
    case "workflow":
      return { kind: "workflow", workflowId: item.workflowId, runId: item.id };
    case "routine":
      return { kind: "routine", routineId: item.routineId, at: item.scheduledFor };
    case "upcoming":
      return { kind: "routine", routineId: item.routineId, at: item.at };
  }
}

export function MissionControlView(props: MissionControlViewProps) {
  const { t } = useText();
  const frame = createPageHeaderFrame();
  const origin = (): DecisionOrigin => {
    const open = props.onOpen;
    return { name: t("missionControl.title"), open: () => open() };
  };
  const names: MissionNames = {
    agent: (agentId) => props.agents.find((agent) => agent.id === agentId),
    thread: (agentId, threadId) => props.review.threadName(agentId, threadId),
    channel: (channelId) => props.channelName(channelId),
  };
  return (
    <MissionControlPage
      phase={props.mission.state.phase}
      activity={props.mission.state.activity}
      calendar={props.mission.state.calendar}
      openList={props.mission.state.openList}
      list={props.mission.state.list}
      decisions={
        <DecisionPreviewList
          phase={props.decisions.state.phase}
          rows={props.review.rows()}
          total={props.decisions.total()}
          complete={props.decisions.state.complete}
          stale={props.decisions.state.stale}
          hostName={props.hostName}
          reviewing={props.review.checking()}
          onReview={(key) => void props.review.review(key, untrack(origin))}
          onViewAll={props.onOpenDecisions}
          onRetry={props.decisions.refresh}
        />
      }
      decisionTotal={props.decisions.total()}
      names={names}
      hasAgents={props.agents.length > 0}
      hostName={props.hostName}
      timeZone={currentTimeZone()}
      frame={frame()}
      place={untrack(() => props.mission.place(null))}
      listPlace={props.mission.place(props.mission.state.openList)}
      onPlaceChange={props.mission.setPlace}
      onOpen={(item) => void props.review.openSource(missionTarget(item), untrack(origin))}
      onOpenList={props.mission.openList}
      onLoadMore={props.mission.loadMore}
      onRefresh={() => {
        props.mission.refresh();
        props.decisions.refresh();
      }}
      onRetry={props.mission.retry}
      onBack={props.onBack}
    />
  );
}
