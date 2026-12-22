import { Button, SlidingTabs, Spinner } from "@openbot/ui";
import { PageHeader, type PageHeaderFrame } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { createEffect, For, Match, onSettled, Show, Switch, untrack } from "solid-js";
import { createClock } from "../dashboard/dashboard-time";
import { DecisionProblem } from "./DecisionProblem";
import { DecisionRow } from "./DecisionRow";
import {
  DECISION_FILTER_LABELS,
  DECISION_FILTERS,
  type DecisionCounts,
  type DecisionFilter,
  type DecisionListPlace,
  type DecisionRowView,
  type DecisionsPhase,
  filterCount,
  isDecisionFilter,
} from "./decision-view";

export interface DecisionInboxProps {
  phase: DecisionsPhase;
  rows: readonly DecisionRowView[];
  counts: DecisionCounts | null;
  filter: DecisionFilter;
  complete: boolean;
  stale: boolean;
  restarted: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  hostName: string;
  reviewing?: string | null | undefined;
  place?: DecisionListPlace | null | undefined;
  frame?: PageHeaderFrame | undefined;
  onFilterChange: (filter: DecisionFilter) => void;
  onLoadMore: () => void;
  onRetry: () => void;
  onReview: (key: string) => void;
  onPlaceChange?: ((place: DecisionListPlace | null) => void) | undefined;
  onBack?: (() => void) | undefined;
}

export function DecisionInbox(props: DecisionInboxProps) {
  const { t, format } = useText();
  const now = createClock();
  const buttons = new Map<string, HTMLButtonElement>();
  let scroller: HTMLDivElement | undefined;
  let focused: { key: string; index: number } | null = null;

  const notePlace = () => {
    props.onPlaceChange?.(focused && { ...focused, scroll: scroller?.scrollTop ?? 0 });
  };
  const noteFocus = (key: string) => {
    focused = { key, index: props.rows.findIndex((row) => row.key === key) };
    notePlace();
  };
  const focusRow = (key: string, index: number) => {
    const row = props.rows.find((entry) => entry.key === key) ?? props.rows[Math.min(index, props.rows.length - 1)];
    const button = row && buttons.get(row.key);
    if (button) button.focus({ preventScroll: true });
    else scroller?.focus({ preventScroll: true });
  };

  onSettled(() => {
    const place = untrack(() => props.place);
    if (!place) return;
    if (scroller) scroller.scrollTop = place.scroll;
    untrack(() => focusRow(place.key, place.index));
  });

  createEffect(
    () => props.rows.map((row) => row.key),
    (keys) => {
      for (const key of buttons.keys()) if (!keys.includes(key)) buttons.delete(key);
      const last = focused;
      if (!last || keys.includes(last.key)) return;
      focused = null;
      if (document.activeElement === null || document.activeElement === document.body)
        untrack(() => focusRow(last.key, last.index));
    },
  );

  const filterLabel = (filter: DecisionFilter) => {
    const label = t(DECISION_FILTER_LABELS[filter]);
    const count = filterCount(props.counts, filter);
    return count === null ? label : `${label} ${format.number(count)}`;
  };

  return (
    <div class="decisions-page">
      <PageHeader title={t("decisions.title")} hostName={props.hostName} onBack={props.onBack} frame={props.frame} />
      <div
        class="decisions-scroll"
        ref={(element) => {
          scroller = element;
        }}
        tabindex={-1}
        onScroll={notePlace}
      >
        <div class="decisions-column">
          <Switch>
            <Match when={props.phase === "loading"}>
              <DecisionNotice>
                <Spinner size="lg" label={t("common.loading")} />
              </DecisionNotice>
            </Match>
            <Match when={props.phase === "offline"}>
              <DecisionNotice title={t("decisions.offline.title", { name: props.hostName })} />
            </Match>
            <Match when={props.phase === "unsupported"}>
              <DecisionNotice title={t("decisions.unsupported.title", { name: props.hostName })} />
            </Match>
            <Match when={props.phase === "failed"}>
              <DecisionNotice title={t("decisions.failed.title")}>
                <Button variant="secondary" size="sm" type="button" onClick={() => props.onRetry()}>
                  {t("common.retry")}
                </Button>
              </DecisionNotice>
            </Match>
            <Match when={props.phase === "ready"}>
              <SlidingTabs.Root
                value={props.filter}
                onChange={(value: string) => {
                  if (isDecisionFilter(value)) props.onFilterChange(value);
                }}
              >
                <SlidingTabs.List class="decisions-filter" aria-label={t("decisions.filter.label")}>
                  <For each={DECISION_FILTERS}>
                    {(filter) => <SlidingTabs.Trigger value={filter}>{filterLabel(filter)}</SlidingTabs.Trigger>}
                  </For>
                </SlidingTabs.List>
              </SlidingTabs.Root>
              <Show when={!props.complete || props.stale}>
                <DecisionProblem stale={props.stale} onRetry={props.onRetry} />
              </Show>
              <p class="sr-only" role="status">
                {props.restarted ? t("decisions.restarted") : ""}
              </p>
              <Show
                when={props.rows.length > 0}
                fallback={
                  <Show
                    when={props.loadingMore}
                    fallback={
                      <DecisionNotice
                        title={t(props.complete && !props.stale ? "decisions.empty.title" : "decisions.empty.partial")}
                      />
                    }
                  >
                    <DecisionNotice>
                      <Spinner size="lg" label={t("common.loading")} />
                    </DecisionNotice>
                  </Show>
                }
              >
                <ul class="decisions-list" aria-label={t("decisions.title")}>
                  <For each={props.rows} keyed={(row) => row.key}>
                    {(row) => {
                      const key = untrack(() => row().key);
                      return (
                        <DecisionRow
                          row={row()}
                          now={now()}
                          busy={props.reviewing === key}
                          buttonRef={(button) => {
                            buttons.set(key, button);
                          }}
                          onFocus={() => noteFocus(key)}
                          onReview={() => {
                            noteFocus(key);
                            props.onReview(key);
                          }}
                        />
                      );
                    }}
                  </For>
                </ul>
                <Show when={props.hasMore}>
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    class="decisions-more"
                    disabled={props.loadingMore}
                    onClick={() => props.onLoadMore()}
                  >
                    {t(props.loadingMore ? "common.loading" : "decisions.more")}
                  </Button>
                </Show>
              </Show>
            </Match>
          </Switch>
        </div>
      </div>
    </div>
  );
}

function DecisionNotice(props: { title?: string; children?: JSX.Element }) {
  return (
    <div class="decisions-notice">
      <Show when={props.title}>
        <h3 class="decisions-notice-title">{props.title}</h3>
      </Show>
      {props.children}
    </div>
  );
}
