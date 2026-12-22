import type { RoutineCalendar, RoutineCalendarRoutine } from "@openbot/contracts/ipc";
import {
  MISSION_PAGE_LIMIT,
  type MissionRow,
  type MissionSection,
  type MissionSummary,
} from "@openbot/contracts/team-protocol/mission-control-v1";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { clearMission, refreshMission } from "@/features/mission-control/model/mission-refresh";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { serverRowState } from "@/features/workspace/model/server-row-state";
import { useAppForeground } from "@/shared/lib/use-app-foreground";

const UPCOMING_MS = 24 * 60 * 60_000;
const UPCOMING_KEPT = 50;
const BOUNDARY_MARGIN_MS = 1_000;

const MEMORY_ONLY = { retry: false, staleTime: 0, gcTime: 0 } as const;

export interface UpcomingRun {
  id: string;
  routine: RoutineCalendarRoutine;
  at: number;
}

export function missionRowKey(row: MissionRow): string {
  return `${row.kind}:${row.id}`;
}

function useMissionServer(serverId: string) {
  const [apiUrl, userId, sessionScope] = useQueryScope();
  const queryScope = useMemo(() => [apiUrl, userId, sessionScope] as const, [apiUrl, userId, sessionScope]);
  const queryClient = useQueryClient();
  const access = useMobileWorkspaceSelector((workspace) =>
    serverRowState(workspace, serverId, (checks) => checks.canReadMissionControl(serverId)),
  );
  const ready = access === "enabled";
  const selected = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id === serverId);
  const refresh = useCallback(
    () => refreshMission(queryClient, queryScope, serverId),
    [queryClient, queryScope, serverId],
  );

  useEffect(() => {
    if (!ready || !selected) clearMission(queryClient, queryScope, serverId);
  }, [ready, selected, queryClient, queryScope, serverId]);

  const foreground = useAppForeground();
  const wasForeground = useRef(foreground);
  useEffect(() => {
    const returned = foreground && !wasForeground.current;
    wasForeground.current = foreground;
    if (returned) refresh();
  }, [foreground, refresh]);

  return { access, ready, queryScope, refresh };
}

function useRefreshAt(at: number | null, readAt: number, refresh: () => void): void {
  useEffect(() => {
    if (at === null || readAt === 0) return;
    const timer = setTimeout(refresh, Math.max(0, at - Date.now()) + BOUNDARY_MARGIN_MS);
    return () => clearTimeout(timer);
  }, [at, readAt, refresh]);
}

function dayEndOnPhone(summary: MissionSummary | undefined, readAt: number): number | null {
  return summary ? readAt + Date.parse(summary.day.end) - Date.parse(summary.observedAt) : null;
}

function upcomingRuns({ routines, runs }: RoutineCalendar): UpcomingRun[] {
  const active = new Map(routines.filter((routine) => routine.active).map((routine) => [routine.id, routine]));
  const upcoming = new Map<string, UpcomingRun>();
  for (const run of runs) {
    const routine = active.get(run.routineId);
    if (!routine || run.status !== "scheduled") continue;
    const at = Date.parse(run.at);
    const id = `${routine.id}@${at}`;
    upcoming.set(id, { id, routine, at });
  }
  return [...upcoming.values()]
    .sort((left, right) => left.at - right.at || (left.id < right.id ? -1 : 1))
    .slice(0, UPCOMING_KEPT);
}

export function useMission(serverId: string, timeZone: string, shown: boolean) {
  const { access, ready, queryScope, refresh } = useMissionServer(serverId);
  const { loadMissionSummary, loadRoutineCalendar } = useMobileWorkspaceActions();
  const hasCalendar = useMobileWorkspaceSelector((workspace) => workspace.canLoadRoutineCalendar(serverId));
  const activity = useQuery({
    ...MEMORY_ONLY,
    queryKey: [...queryKeys.missionControl(queryScope, serverId, "activity"), "summary", timeZone],
    enabled: shown && ready,
    queryFn: () => loadMissionSummary(serverId, { timeZone }),
  });
  const calendar = useQuery({
    ...MEMORY_ONLY,
    queryKey: [...queryKeys.missionControl(queryScope, serverId, "calendar"), timeZone],
    enabled: shown && ready && hasCalendar,
    queryFn: async () => {
      const from = Date.now();
      const range = { from: new Date(from).toISOString(), to: new Date(from + UPCOMING_MS).toISOString() };
      return upcomingRuns(await loadRoutineCalendar(range, serverId));
    },
  });
  useRefreshAt(dayEndOnPhone(activity.data, activity.dataUpdatedAt), activity.dataUpdatedAt, refresh);
  useRefreshAt(calendar.data?.[0]?.at ?? null, calendar.dataUpdatedAt, refresh);

  return {
    access,
    refresh,
    activity: {
      data: ready ? activity.data : undefined,
      error: ready ? activity.error : null,
      isFetching: activity.isFetching,
      retry: () => void activity.refetch(),
    },
    calendar: hasCalendar
      ? {
          data: ready ? calendar.data : undefined,
          error: ready ? calendar.error : null,
          isFetching: calendar.isFetching,
          retry: () => void calendar.refetch(),
        }
      : null,
  };
}

export function useMissionSection(serverId: string, section: MissionSection, timeZone: string, shown: boolean) {
  const { access, ready, queryScope, refresh } = useMissionServer(serverId);
  const { loadMissionSummary } = useMobileWorkspaceActions();
  const query = useInfiniteQuery({
    ...MEMORY_ONLY,
    queryKey: [...queryKeys.missionControl(queryScope, serverId, "activity"), "section", section, timeZone],
    enabled: shown && ready,
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      loadMissionSummary(serverId, {
        timeZone,
        section,
        limit: MISSION_PAGE_LIMIT,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    getNextPageParam: (page) => page.sections[section]?.nextCursor ?? undefined,
  });
  const summaries = ready ? query.data?.pages : undefined;
  const latest = summaries?.at(-1);
  useRefreshAt(dayEndOnPhone(latest, query.dataUpdatedAt), query.dataUpdatedAt, refresh);
  const rows = useMemo(() => {
    const pages = (summaries ?? []).flatMap((summary) => summary.sections[section] ?? []);
    const start = Math.max(
      0,
      pages.findLastIndex((page) => page.restarted),
    );
    const byKey = new Map(pages.slice(start).flatMap((page) => page.rows.map((row) => [missionRowKey(row), row])));
    return [...byKey.values()];
  }, [summaries, section]);

  return {
    access,
    refresh,
    rows,
    loaded: latest !== undefined,
    page: latest?.sections[section],
    error: ready ? query.error : null,
    isFetching: query.isFetching,
    isFetchingNextPage: query.isFetchingNextPage,
    moreFailed: query.isFetchNextPageError,
    loadMore: () => {
      if (query.hasNextPage && !query.isFetching && !query.isError) void query.fetchNextPage();
    },
    retry: () => void query.refetch(),
  };
}
