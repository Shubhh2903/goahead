import { createSimpleContext } from "../../simple-context";
import { useDecisions } from "../decisions/decisions-context";
import { useServers } from "../servers/servers-context";
import { useWindowPage } from "../window/window-page-context";
import { serverHasMissionControl } from "./mission-access";
import { createMissionController } from "./mission-controller";
import { desktopMissionPort } from "./mission-port";

const MissionControl = createSimpleContext({
  name: "Mission Control",
  init: () => {
    const decisions = useDecisions();
    const windowPage = useWindowPage();
    const { activeServer } = useServers();
    return createMissionController({
      port: desktopMissionPort,
      scope: () => (serverHasMissionControl(activeServer()) ? decisions.scope() : null),
      shown: () => windowPage.page() === "mission-control",
      unavailable: () => (decisions.scope() ? "unsupported" : decisions.unavailable()),
    });
  },
});

export const MissionControlProvider = MissionControl.provider;
export const useMissionControl = MissionControl.use;
