import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export interface DynamicIslandPort {
  agent: Pick<OpenBotDesktopApi["agent"], "acknowledgeFailedTurn" | "onScopedEvent">;
  dynamicIsland: Pick<
    OpenBotDesktopApi["dynamicIsland"],
    | "getPreference"
    | "getPresentation"
    | "onAction"
    | "onGaze"
    | "onGeometry"
    | "onPreference"
    | "onPresentation"
    | "onPublishWake"
    | "performAction"
    | "performHaptic"
    | "publishPresentation"
    | "requestPublishWake"
    | "setInteractive"
    | "setInputRegion"
  >;
  googleConnector: Pick<OpenBotDesktopApi["googleConnector"], "notices" | "onNoticesChanged">;
}

export function dynamicIslandPort(): DynamicIslandPort {
  return window.openbot;
}
