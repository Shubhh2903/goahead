import {
  type HostedServerCatalog,
  type HostedServerList,
  type HostedServerSummary,
  parseHostedServerCatalog,
  parseHostedServerList,
  parseHostedServerSummary,
} from "@openbot/contracts/hosted-servers";
import { PRODUCT_IDENTITY } from "@openbot/contracts/product-identity";
import { type MobileSession, requestMobileAccount } from "@/features/auth/api/mobile-auth";
import { mockHostedServerList } from "@/features/settings/api/server-plan-mock";
import { devMockServerPlan } from "@/shared/lib/dev-feature-overrides";
import { currentText } from "@/shared/lib/text";

export interface HostedServerCalls {
  list(): Promise<HostedServerList>;
  plans(): Promise<HostedServerCatalog>;
  wake(serverId: string): Promise<HostedServerSummary>;
  restart(serverId: string): Promise<HostedServerSummary>;
}

const NO_HOSTED_SERVERS: HostedServerList = { available: false, servers: [], maxServers: null };

export function hostedServerCalls(session: MobileSession): HostedServerCalls {
  const { t } = currentText();
  const serverPath = (serverId: string, action: string) =>
    `/v2/hosting/servers/${encodeURIComponent(serverId)}/${action}`;
  return {
    list: async () => {
      if (!PRODUCT_IDENTITY.cloudServices) return NO_HOSTED_SERVERS;
      const list = await requestMobileAccount(
        session,
        "/v2/hosting/servers/",
        {},
        parseHostedServerList,
        t("mobile.server.hosted.loadFailed"),
      );
      const mockPlan = devMockServerPlan();
      return mockPlan ? mockHostedServerList(mockPlan, list) : list;
    },
    plans: () =>
      requestMobileAccount(
        session,
        "/v2/hosting/plans",
        {},
        parseHostedServerCatalog,
        t("mobile.server.hosted.loadFailed"),
      ),
    wake: (serverId) =>
      requestMobileAccount(
        session,
        serverPath(serverId, "wake"),
        { method: "POST" },
        parseHostedServerSummary,
        t("mobile.server.hosted.wakeFailed"),
      ),
    restart: (serverId) =>
      requestMobileAccount(
        session,
        serverPath(serverId, "restart"),
        { method: "POST" },
        parseHostedServerSummary,
        t("mobile.server.hosted.restartFailed"),
        30_000,
      ),
  };
}
