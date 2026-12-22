import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import type { DecisionList } from "@/features/decisions/model/decision-list";
import { clearDecisions, refreshDecisions } from "@/features/decisions/model/decision-refresh";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { type ServerRowState, serverRowState } from "@/features/workspace/model/server-row-state";
import { useAppForeground } from "@/shared/lib/use-app-foreground";

export interface DecisionsState {
  access: ServerRowState;
  data: DecisionList | undefined;
  readAt: number;
  error: Error | null;
  isFetching: boolean;
  reload: () => Promise<DecisionList | undefined>;
}

export function useDecisions(serverId: string, shown = true): DecisionsState {
  const scope = useQueryScope();
  const [apiUrl, userId, sessionScope] = scope;
  const queryScope = useMemo(() => [apiUrl, userId, sessionScope] as const, [apiUrl, userId, sessionScope]);
  const queryClient = useQueryClient();
  const { loadDecisions } = useMobileWorkspaceActions();
  const access = useMobileWorkspaceSelector((workspace) =>
    serverRowState(workspace, serverId, (checks) => checks.canListDecisions(serverId)),
  );
  const ready = access === "enabled";
  const query = useQuery({
    queryKey: queryKeys.decisions(queryScope, serverId),
    enabled: shown && ready,
    retry: false,
    staleTime: 0,
    queryFn: () => loadDecisions(serverId),
  });

  useEffect(() => {
    if (!ready) clearDecisions(queryClient, queryScope, serverId);
  }, [ready, queryClient, queryScope, serverId]);

  const foreground = useAppForeground();
  const wasForeground = useRef(foreground);
  useEffect(() => {
    const returned = foreground && !wasForeground.current;
    wasForeground.current = foreground;
    if (returned) refreshDecisions(queryClient, queryScope, serverId);
  }, [foreground, queryClient, queryScope, serverId]);

  return {
    access,
    data: ready ? query.data : undefined,
    readAt: query.dataUpdatedAt,
    error: ready ? query.error : null,
    isFetching: query.isFetching,
    reload: () => query.refetch({ throwOnError: true }).then((result) => result.data),
  };
}
