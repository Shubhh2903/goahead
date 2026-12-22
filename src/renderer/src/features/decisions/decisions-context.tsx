import { DECISION_INBOX_CAPABILITY } from "@openbot/contracts/team-protocol/decision-inbox-v1";
import { createSignal } from "solid-js";
import { usePlatform } from "../../platform";
import { createSimpleContext } from "../../simple-context";
import { useAuth } from "../account/account-context";
import { serverSupportsCapability } from "../servers/server-capabilities";
import { useServers } from "../servers/servers-context";
import { createDecisionsController } from "./decisions-controller";
import { desktopDecisionsPort } from "./decisions-port";

type ReviewBack = () => { name: string; back: () => void } | null;

const Decisions = createSimpleContext({
  name: "Decisions",
  init: () => {
    const { secondaryWindow } = usePlatform();
    const { activeServer } = useServers();
    const { signedInAccount } = useAuth();
    const [reviewBack, setReviewBack] = createSignal<ReviewBack | null>(null, { ownedWrite: true });
    const identity = () => {
      const server = activeServer();
      if (!server) return null;
      const account = signedInAccount()?.id ?? null;
      if (server.kind === "local") return account ?? "local";
      return account && `${account}:${server.role ?? ""}`;
    };
    const controller = createDecisionsController({
      port: desktopDecisionsPort,
      scope: () => {
        const server = activeServer();
        const reader = identity();
        if (secondaryWindow || !server || reader === null) return null;
        if (server.kind === "remote" && server.state !== "online") return null;
        return serverSupportsCapability(server, DECISION_INBOX_CAPABILITY)
          ? { serverId: server.id, identity: reader }
          : null;
      },
      unavailable: () => {
        const server = activeServer();
        if (!server) return "loading";
        if (server.kind === "remote" && (server.state !== "online" || identity() === null)) return "offline";
        return server.compatibility?.hostAppVersion ? "unsupported" : "loading";
      },
    });
    return {
      ...controller,
      reviewBack: () => reviewBack()?.() ?? null,
      setReviewBack: (back: ReviewBack | null) => setReviewBack(() => back),
    };
  },
});

export const DecisionsProvider = Decisions.provider;
export const useDecisions = Decisions.use;
