import { Button, IconButton, RefreshCw, Spinner } from "@openbot/ui";
import type { DecisionTotal } from "@openbot/ui/features/decisions/decision-view";
import { PageHeader, type PageHeaderFrame } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId, Match, Show, Switch, untrack } from "solid-js";
import { createClock } from "../dashboard/dashboard-time";
import { MissionFailure, MissionList, type MissionListContext, MissionProblem } from "./MissionList";
import { MISSION_PREVIEW_ROWS, MissionOverview } from "./MissionOverview";
import { createMissionRows } from "./mission-rows";
import {
  MISSION_LIST_LABELS,
  type MissionActivityView,
  type MissionCalendarView,
  type MissionItem,
  type MissionListId,
  type MissionListView,
  type MissionNames,
  type MissionPart,
  type MissionPhase,
  type MissionPlace,
  missionItemKey,
  missionPart,
  upcomingItem,
} from "./mission-view";

const UPCOMING_PAGE = 25;

export interface MissionControlPageProps {
  phase: MissionPhase;
  activity: MissionActivityView;
  calendar: MissionCalendarView;
  openList: MissionListId | null;
  list: MissionListView | null;
  decisions: JSX.Element;
  decisionTotal: DecisionTotal;
  names: MissionNames;
  hasAgents: boolean;
  hostName: string;
  timeZone: string;
  frame?: PageHeaderFrame | undefined;
  place?: MissionPlace | null | undefined;
  listPlace?: MissionPlace | null | undefined;
  onPlaceChange: (place: MissionPlace, list: MissionListId | null) => void;
  onOpen: (item: MissionItem) => void;
  onOpenList: (list: MissionListId | null) => void;
  onLoadMore: () => void;
  onRefresh: () => void;
  onRetry: (part: MissionPart) => void;
  onBack?: (() => void) | undefined;
}

export function MissionControlPage(props: MissionControlPageProps) {
  const now = createClock();
  const timeZone = () => props.activity.summary?.timeZone ?? props.timeZone;
  return (
    <div class="mission-page">
      <Show
        when={props.openList !== null && props.phase === "ready"}
        fallback={<MissionHome {...props} now={now()} zone={timeZone()} />}
      >
        <Show when={props.openList} keyed>
          {(list) => <MissionAll {...props} id={list} now={now()} zone={timeZone()} />}
        </Show>
      </Show>
    </div>
  );
}

type ViewProps = MissionControlPageProps & { now: number; zone: string };

function MissionHome(props: ViewProps) {
  const { t } = useText();
  const keys = createMemo(() => {
    const sections = props.activity.phase === "ready" ? props.activity.summary?.sections : undefined;
    const upcoming = props.calendar.phase === "ready" ? props.calendar.upcoming : [];
    return [
      ...(["active", "queue", "problems", "workflowResults", "routineResults", "taskResults"] as const).flatMap(
        (section) => (sections?.[section]?.rows ?? []).map((row) => missionItemKey(section, row)),
      ),
      ...upcoming.slice(0, MISSION_PREVIEW_ROWS).map((routine) => missionItemKey("upcoming", upcomingItem(routine))),
    ];
  });
  const rows = createMissionRows({
    keys,
    layout: () => [props.activity.phase, props.activity.stale, props.calendar.phase, props.decisionTotal.count],
    place: () => props.place,
    onPlaceChange: (place) => props.onPlaceChange(place, null),
  });
  const context = missionListContext(props, rows.handles);
  const notice = () => {
    if (props.phase === "offline") return t("missionControl.offline", { name: props.hostName });
    return props.phase === "unsupported" ? t("missionControl.unsupported", { name: props.hostName }) : undefined;
  };
  return (
    <>
      <PageHeader title={t("missionControl.title")} hostName={props.hostName} onBack={props.onBack} frame={props.frame}>
        <Show when={props.phase === "ready"}>
          <IconButton
            variant="ghost"
            size="icon-sm"
            label={t("missionControl.refresh")}
            onClick={() => props.onRefresh()}
          >
            <RefreshCw />
          </IconButton>
        </Show>
      </PageHeader>
      <div class="mission-scroll" ref={rows.scroller} tabindex={-1} onScroll={rows.onScroll}>
        <Switch
          fallback={
            <div class="mission-notice">
              <h3 class="mission-notice-title">{notice()}</h3>
            </div>
          }
        >
          <Match when={props.phase === "loading"}>
            <div class="mission-notice">
              <Spinner size="lg" label={t("common.loading")} />
            </div>
          </Match>
          <Match when={props.phase === "ready"}>
            <div class="mission-column">
              <MissionCounts activity={props.activity} decisions={props.decisionTotal} zone={props.zone} />
              <MissionOverview
                activity={props.activity}
                calendar={props.calendar}
                decisions={props.decisions}
                hasAgents={props.hasAgents}
                context={context}
                onViewAll={props.onOpenList}
                onRetry={props.onRetry}
              />
            </div>
          </Match>
        </Switch>
      </div>
    </>
  );
}

function missionListContext(props: ViewProps, rows: MissionListContext["rows"]): MissionListContext {
  return {
    rows,
    onOpen: (item) => props.onOpen(item),
    get names() {
      return props.names;
    },
    get now() {
      return props.now;
    },
    get timeZone() {
      return props.zone;
    },
  };
}

function MissionCounts(props: { activity: MissionActivityView; decisions: DecisionTotal; zone: string }) {
  const { t, format } = useText();
  const counts = () => props.activity.summary?.counts;
  const decisions = () => {
    const { count, exact } = props.decisions;
    if (exact) return t("missionControl.counts.decisions", { count });
    return t(count > 0 ? "missionControl.counts.someDecisions" : "missionControl.counts.decisionsUnknown");
  };
  const agents = () => {
    const count = counts()?.activeAgents ?? null;
    return count === null ? t("missionControl.counts.agentsUnknown") : t("missionControl.counts.agents", { count });
  };
  const queued = () => {
    const count = counts()?.queuedTasks ?? null;
    return count === null ? t("missionControl.counts.queuedUnknown") : t("missionControl.counts.queued", { count });
  };
  const day = (observedAt: string) =>
    t("missionControl.today", {
      date: format.date(Date.parse(observedAt), {
        weekday: "long",
        month: "long",
        day: "numeric",
        timeZone: props.zone,
      }),
    });
  const readAt = (observedAt: string) =>
    t("missionControl.readAt", {
      time: format.date(Date.parse(observedAt), { hour: "numeric", minute: "2-digit", timeZone: props.zone }),
    });
  const observedAt = () => props.activity.summary?.observedAt;
  return (
    <div class="mission-summary">
      <ul class="mission-counts" aria-label={t("missionControl.counts.label")}>
        <li>{decisions()}</li>
        <Show when={props.activity.phase === "ready"}>
          <li>{agents()}</li>
          <li>{queued()}</li>
        </Show>
      </ul>
      <p class="mission-note">
        <Show when={observedAt()}>
          {(at) => (
            <>
              <span>{day(at())}</span>
              <span>{readAt(at())}</span>
            </>
          )}
        </Show>
        <span>{t("missionControl.timeZone", { zone: props.zone.replaceAll("_", " ") })}</span>
      </p>
    </div>
  );
}

function MissionAll(props: ViewProps & { id: MissionListId }) {
  const { t } = useText();
  const id = untrack(() => props.id);
  const headingId = createUniqueId();
  const [upcomingLimit, setUpcomingLimit] = createSignal(UPCOMING_PAGE);
  const calendarList = id === "upcoming";
  const phase = () => (calendarList ? props.calendar.phase : (props.list?.phase ?? "loading"));
  const stale = () => (calendarList ? props.calendar.stale : props.list?.stale === true);
  const complete = () => calendarList || props.list?.page?.complete !== false;
  const loadingMore = () => !calendarList && props.list?.loadingMore === true;
  const items = createMemo((): readonly MissionItem[] =>
    calendarList ? props.calendar.upcoming.slice(0, upcomingLimit()).map(upcomingItem) : (props.list?.page?.rows ?? []),
  );
  const hasMore = () =>
    calendarList ? props.calendar.upcoming.length > upcomingLimit() : (props.list?.page?.nextCursor ?? null) !== null;
  const rows = createMissionRows({
    keys: createMemo(() => (phase() === "ready" ? items().map((item) => missionItemKey(id, item)) : [])),
    layout: () => [phase(), stale()],
    place: () => props.listPlace,
    onPlaceChange: (place) => props.onPlaceChange(place, id),
  });
  const context = missionListContext(props, rows.handles);
  const close = () => props.onOpenList(null);
  const retry = () => props.onRetry(missionPart(id));
  return (
    <>
      <PageHeader
        title={t(MISSION_LIST_LABELS[id])}
        headingId={headingId}
        path={[{ title: t("missionControl.title"), onSelect: close }]}
        pathLabel={t("missionControl.title")}
        onBack={close}
        frame={props.frame}
      />
      <div class="mission-scroll" ref={rows.scroller} tabindex={-1} onScroll={rows.onScroll}>
        <div class="mission-column">
          <Show when={calendarList}>
            <p class="mission-note">{t("missionControl.section.upcomingNote")}</p>
          </Show>
          <Show when={!calendarList && props.list?.page?.recentOnly === true}>
            <p class="mission-note">{t("missionControl.recentOnly")}</p>
          </Show>
          <Switch>
            <Match when={phase() === "loading"}>
              <div class="mission-notice">
                <Spinner size="lg" label={t("common.loading")} />
              </div>
            </Match>
            <Match when={phase() === "failed"}>
              <MissionFailure
                text={t(calendarList ? "missionControl.failed.calendar" : "missionControl.failed.activity")}
                onRetry={retry}
              />
            </Match>
            <Match when={phase() === "ready"}>
              <Show when={stale() || !complete()}>
                <MissionProblem stale={stale()} onRetry={retry} />
              </Show>
              <Show
                when={items().length > 0}
                fallback={
                  <p class="mission-text">
                    {t(complete() ? "missionControl.empty.list" : "missionControl.empty.partial")}
                  </p>
                }
              >
                <MissionList list={id} items={items()} labelledBy={headingId} context={context} />
              </Show>
              <Show when={hasMore()}>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  class="mission-more"
                  disabled={loadingMore()}
                  onClick={() =>
                    calendarList ? setUpcomingLimit((limit) => limit + UPCOMING_PAGE) : props.onLoadMore()
                  }
                >
                  {t(loadingMore() ? "common.loading" : "missionControl.more")}
                </Button>
              </Show>
            </Match>
          </Switch>
        </div>
      </div>
    </>
  );
}
