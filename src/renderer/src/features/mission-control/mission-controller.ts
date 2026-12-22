import type { RoutineCalendar } from "@openbot/contracts/ipc";
import {
  MISSION_PAGE_LIMIT,
  type MissionRow,
  type MissionSection,
  type MissionSectionPage,
  type MissionSummary,
} from "@openbot/contracts/team-protocol/mission-control-v1";
import { upcomingRoutines, upcomingRoutinesRange } from "@openbot/team-client/upcoming-routines";
import type {
  MissionActivityView,
  MissionCalendarView,
  MissionListId,
  MissionListView,
  MissionPart,
  MissionPhase,
  MissionPlace,
} from "@openbot/ui/features/mission-control/mission-view";
import { createEffect, createMemo, createStore, untrack } from "solid-js";
import { type CoalescedReader, createCoalescedReader } from "./coalesced-reader";
import type { MissionPort } from "./mission-port";

const REFRESH_PAGES = 20;
const AFTER_MOMENT_MS = 1_000;

export interface MissionScope {
  serverId: string;
  identity: string;
}

interface MissionState {
  phase: MissionPhase;
  activity: MissionActivityView;
  calendar: MissionCalendarView;
  list: MissionListView | null;
  openList: MissionListId | null;
}

interface MissionReaders {
  overview: CoalescedReader;
  calendar: CoalescedReader;
  list: (CoalescedReader & { loadMore: () => void }) | null;
}

export const currentTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const emptyActivity = (): MissionActivityView => ({ phase: "loading", summary: null, stale: false });
const emptyCalendar = (): MissionCalendarView => ({ phase: "loading", upcoming: [], stale: false });
const emptyList = (section: MissionSection): MissionListView => ({
  section,
  phase: "loading",
  page: null,
  loadingMore: false,
  stale: false,
});

function joinPages(before: MissionSectionPage | null, next: MissionSectionPage): MissionSectionPage {
  if (!before || next.restarted) return next;
  const rows = new Map<string, MissionRow>();
  for (const row of [...before.rows, ...next.rows]) rows.set(`${row.kind}:${row.id}`, row);
  return {
    ...next,
    rows: [...rows.values()],
    complete: before.complete && next.complete,
    recentOnly: before.recentOnly || next.recentOnly,
  };
}

export function createMissionController(options: {
  port: () => MissionPort;
  scope: () => MissionScope | null;
  shown: () => boolean;
  unavailable: () => Exclude<MissionPhase, "ready" | "failed">;
}) {
  const [state, setState] = createStore<MissionState>({
    phase: untrack(() => (options.scope() ? "ready" : options.unavailable())),
    activity: emptyActivity(),
    calendar: emptyCalendar(),
    list: null,
    openList: null,
  });
  const change = (next: Partial<MissionState>) =>
    setState((draft) => {
      Object.assign(draft, next);
    });
  let readers: MissionReaders | null = null;
  let openList: MissionListId | null = null;
  let places = new Map<MissionListId | null, MissionPlace>();
  let lastCalendar: RoutineCalendar | null = null;
  let dayTimer: ReturnType<typeof setTimeout> | undefined;
  let scheduleTimer: ReturnType<typeof setTimeout> | undefined;

  const askedDay = () => ({ timeZone: currentTimeZone() });

  function showUnsupported(): void {
    closeReaders();
    change({ phase: "unsupported", activity: emptyActivity(), calendar: emptyCalendar(), list: null });
  }

  function watchDayEnd(summary: MissionSummary): void {
    clearTimeout(dayTimer);
    const left = Date.parse(summary.day.end) - Date.parse(summary.observedAt);
    if (Number.isFinite(left)) dayTimer = setTimeout(scheduleAll, Math.max(0, left) + AFTER_MOMENT_MS);
  }

  function showCalendar(calendar: RoutineCalendar): void {
    lastCalendar = calendar;
    const now = new Date();
    const upcoming = upcomingRoutines(calendar, now);
    change({ calendar: { phase: "ready", upcoming, stale: false } });
    clearTimeout(scheduleTimer);
    const [next] = upcoming;
    if (next)
      scheduleTimer = setTimeout(
        () => {
          const last = lastCalendar;
          if (last) showCalendar(last);
          scheduleAll();
        },
        Date.parse(next.at) - now.getTime() + AFTER_MOMENT_MS,
      );
  }

  function overviewReader(serverId: string, port: MissionPort): CoalescedReader {
    return createCoalescedReader({
      async read(isCurrent) {
        const summary = await port.summary(askedDay(), serverId);
        if (!isCurrent()) return;
        if (summary === null) {
          showUnsupported();
          return;
        }
        change({ activity: { phase: "ready", summary, stale: false } });
        watchDayEnd(summary);
      },
      failed: () =>
        setState((draft) => {
          if (draft.activity.summary) draft.activity.stale = true;
          else draft.activity.phase = "failed";
        }),
    });
  }

  function calendarReader(serverId: string, port: MissionPort): CoalescedReader {
    return createCoalescedReader({
      async read(isCurrent) {
        const calendar = await port.calendar(upcomingRoutinesRange(new Date()), serverId);
        if (isCurrent()) showCalendar(calendar);
      },
      failed: () =>
        setState((draft) => {
          if (draft.calendar.phase === "ready") draft.calendar.stale = true;
          else draft.calendar.phase = "failed";
        }),
    });
  }

  function listReader(serverId: string, port: MissionPort, section: MissionSection) {
    let page: MissionSectionPage | null = null;
    let more = false;
    const readPage = async (cursor: string | null) => {
      const summary = await port.summary(
        { ...askedDay(), section, limit: MISSION_PAGE_LIMIT, ...(cursor === null ? {} : { cursor }) },
        serverId,
      );
      return summary && { summary, page: summary.sections[section] };
    };
    const reader = createCoalescedReader({
      async read(isCurrent) {
        const target = (page?.rows.length ?? 0) + (more ? 1 : 0);
        more = false;
        let found: MissionSectionPage | null = null;
        for (let reads = 0; reads < REFRESH_PAGES; reads += 1) {
          const answer = await readPage(found?.nextCursor ?? null);
          if (!isCurrent()) return;
          if (answer === null) {
            showUnsupported();
            return;
          }
          if (!answer.page) throw new Error("Mission section is missing");
          watchDayEnd(answer.summary);
          found = joinPages(found, answer.page);
          if (found.nextCursor === null || found.rows.length >= target) break;
        }
        page = found;
        change({ list: { section, phase: "ready", page, loadingMore: false, stale: false } });
      },
      failed: () =>
        setState((draft) => {
          if (!draft.list) return;
          draft.list.loadingMore = false;
          if (page) draft.list.stale = true;
          else draft.list.phase = "failed";
        }),
    });
    return {
      ...reader,
      loadMore() {
        if (!page || page.nextCursor === null) return;
        more = true;
        setState((draft) => {
          if (draft.list) draft.list.loadingMore = true;
        });
        reader.refresh();
      },
    };
  }

  function closeReaders(): void {
    readers?.overview.close();
    readers?.calendar.close();
    readers?.list?.close();
    readers = null;
    lastCalendar = null;
    clearTimeout(dayTimer);
    clearTimeout(scheduleTimer);
  }

  const activityReader = () => readers?.list ?? readers?.overview;

  function scheduleAll(): void {
    activityReader()?.schedule();
    readers?.calendar.schedule();
  }

  function openReaders(serverId: string): void {
    closeReaders();
    const port = untrack(options.port);
    const section = openList === "upcoming" ? null : openList;
    change({
      phase: "ready",
      activity: emptyActivity(),
      calendar: emptyCalendar(),
      list: section && emptyList(section),
    });
    readers = {
      overview: overviewReader(serverId, port),
      calendar: calendarReader(serverId, port),
      list: section && listReader(serverId, port, section),
    };
    activityReader()?.refresh();
    readers.calendar.refresh();
  }

  const scopeKey = createMemo(() => {
    const scope = options.scope();
    return scope ? JSON.stringify([scope.serverId, scope.identity]) : null;
  });
  const shownKey = createMemo(() => (options.shown() ? scopeKey() : null));
  const unavailable = createMemo(() => (scopeKey() === null ? options.unavailable() : null));

  createEffect(scopeKey, () => {
    places = new Map();
    openList = null;
    change({ openList });
  });

  createEffect(shownKey, (key) => {
    const scope = key === null ? null : untrack(options.scope);
    if (!scope) return;
    const { serverId } = scope;
    const stop = untrack(options.port).onChange(serverId, (kind) => {
      if (kind === "access") openReaders(serverId);
      else if (kind === "both") scheduleAll();
      else if (kind === "calendar") readers?.calendar.schedule();
      else activityReader()?.schedule();
    });
    window.addEventListener("focus", scheduleAll);
    openReaders(serverId);
    return () => {
      stop();
      window.removeEventListener("focus", scheduleAll);
      closeReaders();
      change({ activity: emptyActivity(), calendar: emptyCalendar(), list: null });
    };
  });

  createEffect(unavailable, (phase) => {
    change({ phase: phase ?? "ready" });
  });

  return {
    state,
    refresh(): void {
      activityReader()?.refresh();
      readers?.calendar.refresh();
    },
    retry: (part: MissionPart): void => {
      if (part === "calendar") readers?.calendar.refresh();
      else activityReader()?.refresh();
    },
    openList(list: MissionListId | null): void {
      const scope = untrack(options.scope);
      if (!scope || !readers || list === openList) return;
      openList = list;
      readers.list?.close();
      readers.list = null;
      if (list !== null) places.delete(list);
      const section = list === "upcoming" ? null : list;
      change({ openList: list, list: section && emptyList(section) });
      if (section) readers.list = listReader(scope.serverId, untrack(options.port), section);
      activityReader()?.refresh();
    },
    loadMore: (): void => readers?.list?.loadMore(),
    place: (list: MissionListId | null): MissionPlace | null => places.get(list) ?? null,
    setPlace(place: MissionPlace, list: MissionListId | null): void {
      places.set(list, place);
    },
  };
}

export type MissionController = ReturnType<typeof createMissionController>;
