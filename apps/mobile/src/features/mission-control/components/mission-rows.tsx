import type { MissionRoutineOwner, MissionRow } from "@openbot/contracts/team-protocol/mission-control-v1";
import { Spinner, Typography } from "heroui-native";
import { useMemo } from "react";
import { View } from "react-native";
import { useCSSVariable } from "uniwind";
import { useChannels } from "@/features/channels/components/use-channels";
import { rowDetail, rowHold } from "@/features/mission-control/model/mission-text";
import type { UpcomingRun } from "@/features/mission-control/model/use-mission";
import { ThreadAgentAvatar } from "@/features/servers/components/thread-agent-avatar";
import { SettingsRow } from "@/features/settings/components/settings-content";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { sameAgentsApartFromMessage } from "@/features/workspace/model/directory-agents";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";
import { useText } from "@/shared/lib/text";
import { Hash, type OpenBotIcon, Waypoints } from "@/shared/ui/icons";

const PICTURE_SIZE = 26;

export interface MissionOwners {
  agent: (agentId: string) => MobileAgent | undefined;
  channelName: (channelId: string) => string | undefined;
}

export function useMissionOwners(serverId: string): MissionOwners {
  const agents = useMobileWorkspaceSelector((workspace) => workspace.agents, sameAgentsApartFromMessage);
  const { channels } = useChannels(serverId);
  return useMemo(() => {
    const agentById = new Map(agents.filter((agent) => agent.serverId === serverId).map((agent) => [agent.id, agent]));
    const channelNames = new Map(channels.map((channel) => [channel.id, channel.name]));
    return { agent: (id) => agentById.get(id), channelName: (id) => channelNames.get(id) };
  }, [agents, channels, serverId]);
}

function rowOwner(row: MissionRow): MissionRoutineOwner | null {
  if (row.kind === "workflow") return null;
  return row.kind === "routine" ? row.owner : { kind: "agent", agentId: row.agentId };
}

function useOwnerName(owners: MissionOwners): (owner: MissionRoutineOwner) => string {
  const { t } = useText();
  return (owner) =>
    owner.kind === "agent"
      ? (owners.agent(owner.agentId)?.name ?? t("mobile.server.mission.unknownAgent"))
      : t("mobile.server.decisions.place.channel", {
          name: owners.channelName(owner.channelId) ?? t("mobile.server.mission.unknownChannel"),
        });
}

export function MissionActivityRow({
  row,
  owners,
  opening,
  onOpen,
}: {
  row: MissionRow;
  owners: MissionOwners;
  opening: boolean;
  onOpen: (row: MissionRow) => void;
}) {
  const { t, format } = useText();
  const nameOf = useOwnerName(owners);
  const owner = rowOwner(row);
  const ownerName = owner ? nameOf(owner) : null;
  const title = row.kind === "turn" ? ownerName : row.title.trim() || t("mobile.server.mission.untitled");
  const detail = rowDetail(row, row.kind === "turn" ? null : ownerName, t, format);
  return (
    <SettingsRow
      leading={<OwnerPicture owner={owner} owners={owners} />}
      trailing={opening ? <Spinner size="sm" /> : undefined}
      supportingText={detail}
      description={rowHold(row, t)}
      onPress={() => onOpen(row)}
    >
      <Typography.Paragraph numberOfLines={1}>{title}</Typography.Paragraph>
    </SettingsRow>
  );
}

export function UpcomingRow({
  run,
  when,
  owners,
  opening,
  onOpen,
}: {
  run: UpcomingRun;
  when: string;
  owners: MissionOwners;
  opening: boolean;
  onOpen: (run: UpcomingRun) => void;
}) {
  const nameOf = useOwnerName(owners);
  const { name, owner } = run.routine;
  return (
    <SettingsRow
      leading={<OwnerPicture owner={owner} owners={owners} />}
      trailing={opening ? <Spinner size="sm" /> : undefined}
      supportingText={`${when} · ${nameOf(owner)}`}
      onPress={() => onOpen(run)}
    >
      <Typography.Paragraph numberOfLines={1}>{name}</Typography.Paragraph>
    </SettingsRow>
  );
}

function OwnerPicture({ owner, owners }: { owner: MissionRoutineOwner | null; owners: MissionOwners }) {
  if (owner?.kind === "channel") return <IconPicture icon={Hash} />;
  if (!owner) return <IconPicture icon={Waypoints} />;
  const agent = owners.agent(owner.agentId);
  return agent ? (
    <ThreadAgentAvatar agent={agent} size={PICTURE_SIZE} />
  ) : (
    <View className="rounded-full bg-control" style={{ width: PICTURE_SIZE, height: PICTURE_SIZE }} />
  );
}

function IconPicture({ icon: Icon }: { icon: OpenBotIcon }) {
  const color = String(useCSSVariable("--openbot-text-grouped-secondary"));
  return (
    <View className="items-center justify-center" style={{ width: PICTURE_SIZE, height: PICTURE_SIZE }}>
      <Icon color={color} size={20} />
    </View>
  );
}
