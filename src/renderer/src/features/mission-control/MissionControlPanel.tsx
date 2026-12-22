import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import { useDecisionReview } from "../decisions/decision-review-context";
import { useDecisions } from "../decisions/decisions-context";
import { useWindowPage } from "../window/window-page-context";
import { MissionControlView } from "./MissionControlView";
import { useMissionControl } from "./mission-context";

export function MissionControlPanel(props: { hostName: string; onBack: () => void }) {
  const mission = useMissionControl();
  const decisions = useDecisions();
  const review = useDecisionReview();
  const windowPage = useWindowPage();
  const { agentList } = useAgents();
  const channels = useChannels();
  return (
    <MissionControlView
      mission={mission}
      decisions={decisions}
      review={review}
      agents={agentList()}
      channelName={(channelId) => channels.state.channels.find((channel) => channel.id === channelId)?.name}
      hostName={props.hostName}
      onOpen={() => windowPage.openMissionControl(null)}
      onOpenDecisions={windowPage.openDecisions}
      onBack={props.onBack}
    />
  );
}
