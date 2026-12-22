import { Typography } from "heroui-native";
import type { EvidenceRead } from "@/features/evidence/model/use-report-evidence";
import { ServerUnavailableView } from "@/features/servers/components/server-unavailable-view";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { LoadFailedView } from "@/shared/components/states/state-views";
import { useText } from "@/shared/lib/text";

export function EvidenceReadState({
  serverId,
  read,
  loading,
  failed,
}: {
  serverId: string;
  read: EvidenceRead<unknown>;
  loading: string;
  failed: string;
}) {
  const { t, errorMessage } = useText();
  const online = useMobileWorkspaceSelector((workspace) =>
    showsOnline(workspace.servers.find((server) => server.id === serverId)),
  );
  if (read.serverSwitched)
    return (
      <Typography.Paragraph align="center" className="text-text-secondary">
        {t("mobile.chat.evidence.gone")}
      </Typography.Paragraph>
    );
  if (read.access !== "enabled")
    return (
      <ServerUnavailableView
        serverId={serverId}
        cause={online ? "update" : "offline"}
        message={t(online ? "mobile.chat.evidence.unsupported" : "mobile.chat.evidence.offline")}
      />
    );
  if (read.error)
    return (
      <LoadFailedView
        title={failed}
        message={errorMessage(read.error, t("mobile.chat.evidence.loadFailedBody"))}
        error={read.error}
        retrying={read.isFetching}
        onRetry={() => void read.reload().catch(() => undefined)}
      />
    );
  return (
    <Typography.Paragraph align="center" className="text-text-secondary">
      {loading}
    </Typography.Paragraph>
  );
}
