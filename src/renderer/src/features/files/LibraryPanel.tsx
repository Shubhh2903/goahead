import { createMemo } from "solid-js";
import { appPort } from "../../app-port";
import { useNavigation } from "../../navigation";
import { useAuth } from "../account/account-context";
import { desktopAgentLevels } from "../conversation/message-delete-access";
import { desktopReportEvidenceCalls } from "../conversation/report-evidence-port";
import { useServers } from "../servers/servers-context";
import { filesPort } from "./files-port";
import { ServerLibrary } from "./ServerLibrary";

export function LibraryPanel(props: { serverId: string }) {
  const { servers } = useServers();
  const navigation = useNavigation();
  const { signedInAccount } = useAuth();
  const evidenceCalls = createMemo(() => desktopReportEvidenceCalls(props.serverId));
  return (
    <ServerLibrary
      serverId={props.serverId}
      server={servers().find((candidate) => candidate.id === props.serverId)}
      calls={filesPort}
      levels={desktopAgentLevels}
      evidenceCalls={evidenceCalls()}
      accountKey={signedInAccount()?.id ?? ""}
      onShowInChat={navigation.selectGlobalSearchMessage}
      onOpenUrl={(url) => void appPort().openUrl(url)}
    />
  );
}
