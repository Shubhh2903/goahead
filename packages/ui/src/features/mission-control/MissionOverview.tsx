import type { MissionSection } from "@openbot/contracts/team-protocol/mission-control-v1";
import { Button, Spinner } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { createUniqueId, For, Match, Show, Switch } from "solid-js";
import { MissionFailure, MissionList, type MissionListContext, MissionProblem } from "./MissionList";
import {
  MISSION_LIST_LABELS,
  type MissionActivityView,
  type MissionCalendarView,
  type MissionItem,
  type MissionListId,
  type MissionPart,
  upcomingItem,
} from "./mission-view";

export const MISSION_PREVIEW_ROWS = 5;

const RESULT_SECTIONS = ["workflowResults", "routineResults", "taskResults"] as const satisfies MissionSection[];

export interface MissionOverviewProps {
  activity: MissionActivityView;
  calendar: MissionCalendarView;
  decisions: JSX.Element;
  hasAgents: boolean;
  context: MissionListContext;
  onViewAll: (list: MissionListId) => void;
  onRetry: (part: MissionPart) => void;
}

const page = (activity: MissionActivityView, section: MissionSection) => activity.summary?.sections[section];

export function MissionOverview(props: MissionOverviewProps) {
  const { t } = useText();
  const rowsOf = (section: MissionSection): readonly MissionItem[] => page(props.activity, section)?.rows ?? [];
  const hasMore = (section: MissionSection) => (page(props.activity, section)?.nextCursor ?? null) !== null;
  const complete = (...sections: MissionSection[]) =>
    sections.every((section) => page(props.activity, section)?.complete !== false);
  const recentOnly = (section: MissionSection) => page(props.activity, section)?.recentOnly === true;
  const emptyText = (sections: MissionSection[], text: string) =>
    complete(...sections) ? text : t("missionControl.empty.partial");
  const activeEmpty = () => t(props.hasAgents ? "missionControl.empty.active" : "missionControl.empty.noAgents");
  const noResults = () => RESULT_SECTIONS.every((section) => rowsOf(section).length === 0);
  const retryActivity = () => props.onRetry("activity");

  const group = (section: MissionSection, showTitle: boolean, headingId: string) => (
    <Show when={rowsOf(section).length > 0}>
      <MissionGroup
        list={section}
        items={rowsOf(section)}
        title={showTitle}
        headingId={headingId}
        hasMore={hasMore(section)}
        recentOnly={recentOnly(section)}
        context={props.context}
        onViewAll={props.onViewAll}
      />
    </Show>
  );

  return (
    <div class="mission-overview">
      <div class="mission-wide">{props.decisions}</div>
      <Switch>
        <Match when={props.activity.phase === "loading"}>
          <div class="mission-wide">
            <Spinner label={t("common.loading")} />
          </div>
        </Match>
        <Match when={props.activity.phase === "failed"}>
          <div class="mission-wide">
            <MissionFailure text={t("missionControl.failed.activity")} onRetry={retryActivity} />
          </div>
        </Match>
        <Match when={props.activity.phase === "ready"}>
          <Show when={props.activity.stale}>
            <div class="mission-wide">
              <MissionProblem stale onRetry={retryActivity} />
            </div>
          </Show>
          <MissionCard title={t("missionControl.section.active")}>
            {(headingId) => (
              <>
                <Show when={!complete("active", "queue")}>
                  <MissionProblem stale={false} onRetry={retryActivity} />
                </Show>
                <Show when={rowsOf("active").length === 0}>
                  <p class="mission-text">{emptyText(["active"], activeEmpty())}</p>
                </Show>
                {group("active", false, headingId)}
                {group("queue", true, headingId)}
              </>
            )}
          </MissionCard>
          <MissionCard title={t("missionControl.section.problems")}>
            {(headingId) => (
              <>
                <Show when={!complete("problems")}>
                  <MissionProblem stale={false} onRetry={retryActivity} />
                </Show>
                <Show when={rowsOf("problems").length === 0}>
                  <p class="mission-text">{emptyText(["problems"], t("missionControl.empty.problems"))}</p>
                </Show>
                {group("problems", false, headingId)}
              </>
            )}
          </MissionCard>
          <MissionCard title={t("missionControl.section.results")}>
            {(headingId) => (
              <>
                <Show when={!complete(...RESULT_SECTIONS)}>
                  <MissionProblem stale={false} onRetry={retryActivity} />
                </Show>
                <Show when={noResults()}>
                  <p class="mission-text">{emptyText([...RESULT_SECTIONS], t("missionControl.empty.results"))}</p>
                </Show>
                <For each={RESULT_SECTIONS}>{(section) => group(section, true, headingId)}</For>
              </>
            )}
          </MissionCard>
        </Match>
      </Switch>
      <MissionCard title={t("missionControl.section.upcoming")} note={t("missionControl.section.upcomingNote")}>
        {(headingId) => (
          <Switch>
            <Match when={props.calendar.phase === "loading"}>
              <Spinner label={t("common.loading")} />
            </Match>
            <Match when={props.calendar.phase === "failed"}>
              <MissionFailure text={t("missionControl.failed.calendar")} onRetry={() => props.onRetry("calendar")} />
            </Match>
            <Match when={props.calendar.phase === "ready"}>
              <Show when={props.calendar.stale}>
                <MissionProblem stale onRetry={() => props.onRetry("calendar")} />
              </Show>
              <Show
                when={props.calendar.upcoming.length > 0}
                fallback={<p class="mission-text">{t("missionControl.empty.upcoming")}</p>}
              >
                <MissionGroup
                  list="upcoming"
                  items={props.calendar.upcoming.slice(0, MISSION_PREVIEW_ROWS).map(upcomingItem)}
                  title={false}
                  headingId={headingId}
                  hasMore={props.calendar.upcoming.length > MISSION_PREVIEW_ROWS}
                  recentOnly={false}
                  context={props.context}
                  onViewAll={props.onViewAll}
                />
              </Show>
            </Match>
          </Switch>
        )}
      </MissionCard>
    </div>
  );
}

function MissionCard(props: { title: string; note?: string; children: (headingId: string) => JSX.Element }) {
  const headingId = createUniqueId();
  return (
    <section class="mission-card" aria-labelledby={headingId}>
      <h3 id={headingId} class="mission-card-title">
        {props.title}
      </h3>
      <Show when={props.note}>
        <p class="mission-note">{props.note}</p>
      </Show>
      {props.children(headingId)}
    </section>
  );
}

function MissionGroup(props: {
  list: MissionListId;
  items: readonly MissionItem[];
  title: boolean;
  headingId: string;
  hasMore: boolean;
  recentOnly: boolean;
  context: MissionListContext;
  onViewAll: (list: MissionListId) => void;
}) {
  const { t } = useText();
  const ownId = createUniqueId();
  const label = () => t(MISSION_LIST_LABELS[props.list]);
  const allKey = () => `all:${props.list}`;
  return (
    <div class="mission-group">
      <Show when={props.title}>
        <h4 id={ownId} class="mission-group-title">
          {label()}
        </h4>
      </Show>
      <Show when={props.recentOnly}>
        <p class="mission-note">{t("missionControl.recentOnly")}</p>
      </Show>
      <MissionList
        list={props.list}
        items={props.items}
        labelledBy={props.title ? ownId : props.headingId}
        context={props.context}
      />
      <Show when={props.hasMore}>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          class="mission-more"
          aria-label={t("missionControl.viewAllOf", { section: label() })}
          ref={(button: HTMLButtonElement) => props.context.rows.button(allKey(), button)}
          onFocus={() => props.context.rows.focus(allKey())}
          onClick={() => props.onViewAll(props.list)}
        >
          {t("missionControl.viewAll")}
        </Button>
      </Show>
    </div>
  );
}
