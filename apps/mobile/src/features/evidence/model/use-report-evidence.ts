import type { ReportEvidenceList, ReportEvidencePassage } from "@openbot/contracts/team-protocol/report-evidence-v1";
import { type QueryObserverResult, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { type ServerRowState, serverRowState } from "@/features/workspace/model/server-row-state";
import { useAppForeground } from "@/shared/lib/use-app-foreground";

export interface ReportReference {
  serverId: string;
  attachmentId: string;
}

export interface EvidenceRead<Data> {
  access: ServerRowState;
  serverSwitched: boolean;
  data: Data | undefined;
  error: Error | null;
  isFetching: boolean;
  reload: () => Promise<Data | undefined>;
}

const IN_MEMORY_READ = { retry: false, staleTime: 0, gcTime: 0 } as const;

function useEvidenceAccess(serverId: string) {
  const [apiUrl, userId, sessionScope] = useQueryScope();
  const scope = useMemo(() => [apiUrl, userId, sessionScope] as const, [apiUrl, userId, sessionScope]);
  const activeServerId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const [openedOn] = useState(activeServerId);
  const permitted = useMobileWorkspaceSelector((workspace) =>
    serverRowState(workspace, serverId, (checks) => checks.canReviewReports(serverId)),
  );
  const serverSwitched = activeServerId !== openedOn;
  const access: ServerRowState = serverSwitched ? "hidden" : permitted;
  return { scope, access, serverSwitched };
}

function shownRead<Data>(
  { access, serverSwitched }: Pick<EvidenceRead<Data>, "access" | "serverSwitched">,
  query: QueryObserverResult<Data>,
): EvidenceRead<Data> {
  const ready = access === "enabled";
  return {
    access,
    serverSwitched,
    data: ready && !query.error ? query.data : undefined,
    error: ready ? query.error : null,
    isFetching: query.isFetching,
    reload: () => query.refetch({ throwOnError: true }).then((result) => result.data),
  };
}

export function useReportEvidence({ serverId, attachmentId }: ReportReference): EvidenceRead<ReportEvidenceList> {
  const { scope, access, serverSwitched } = useEvidenceAccess(serverId);
  const queryClient = useQueryClient();
  const { loadReportEvidence } = useMobileWorkspaceActions();
  const ready = access === "enabled";
  const query = useQuery({
    ...IN_MEMORY_READ,
    queryKey: queryKeys.reportClaims(scope, serverId, attachmentId),
    enabled: ready,
    queryFn: () => loadReportEvidence({ attachmentId }, serverId),
  });

  useEffect(() => {
    if (!ready) void queryClient.resetQueries({ queryKey: queryKeys.reportEvidence(scope, serverId) });
  }, [ready, queryClient, scope, serverId]);

  const foreground = useAppForeground();
  const wasForeground = useRef(foreground);
  useEffect(() => {
    const returned = foreground && !wasForeground.current;
    wasForeground.current = foreground;
    if (returned)
      void queryClient.invalidateQueries(
        { queryKey: queryKeys.reportEvidence(scope, serverId) },
        { cancelRefetch: false },
      );
  }, [foreground, queryClient, scope, serverId]);

  return shownRead({ access, serverSwitched }, query);
}

export function useReportPassage(
  { serverId, attachmentId }: ReportReference,
  claimId: string,
): EvidenceRead<ReportEvidencePassage> {
  const { scope, access, serverSwitched } = useEvidenceAccess(serverId);
  const { loadReportPassage } = useMobileWorkspaceActions();
  const query = useQuery({
    ...IN_MEMORY_READ,
    queryKey: queryKeys.reportPassage(scope, serverId, attachmentId, claimId),
    enabled: access === "enabled",
    queryFn: () => loadReportPassage({ attachmentId, claimId }, serverId),
  });
  return shownRead({ access, serverSwitched }, query);
}
