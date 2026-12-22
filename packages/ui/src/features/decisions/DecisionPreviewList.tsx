import { Button, Spinner } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createUniqueId, For, Match, Show, Switch } from "solid-js";
import { createClock } from "../dashboard/dashboard-time";
import { DecisionProblem } from "./DecisionProblem";
import { DecisionRow } from "./DecisionRow";
import type { DecisionRowView, DecisionsPhase, DecisionTotal } from "./decision-view";

const PREVIEW_ROWS = 3;

export interface DecisionPreviewListProps {
  phase: DecisionsPhase;
  rows: readonly DecisionRowView[];
  total: DecisionTotal;
  complete: boolean;
  stale: boolean;
  hostName: string;
  limit?: number | undefined;
  reviewing?: string | null | undefined;
  onReview: (key: string) => void;
  onViewAll: (trigger: HTMLElement) => void;
  onRetry: () => void;
}

export function DecisionPreviewList(props: DecisionPreviewListProps) {
  const { t, format } = useText();
  const now = createClock();
  const headingId = createUniqueId();
  const shown = () => props.rows.slice(0, props.limit ?? PREVIEW_ROWS);
  const exactCount = () => (props.phase === "ready" && props.total.exact ? props.total.count : 0);
  return (
    <section class="decisions-preview" aria-labelledby={headingId}>
      <div class="decisions-preview-header">
        <h3 id={headingId} class="decisions-preview-title">
          {t("decisions.title")}
          <Show when={exactCount() > 0}>
            <span class="decisions-preview-count">{format.number(exactCount())}</span>
          </Show>
        </h3>
        <Show when={props.phase === "ready"}>
          <Button variant="ghost" size="sm" type="button" onClick={(event) => props.onViewAll(event.currentTarget)}>
            {t("decisions.viewAll")}
          </Button>
        </Show>
      </div>
      <Switch>
        <Match when={props.phase === "loading"}>
          <Spinner label={t("common.loading")} />
        </Match>
        <Match when={props.phase === "offline"}>
          <p class="decisions-preview-text">{t("decisions.offline.title", { name: props.hostName })}</p>
        </Match>
        <Match when={props.phase === "unsupported"}>
          <p class="decisions-preview-text">{t("decisions.unsupported.title", { name: props.hostName })}</p>
        </Match>
        <Match when={props.phase === "failed"}>
          <p class="decisions-preview-text">{t("decisions.failed.title")}</p>
          <Button variant="secondary" size="sm" type="button" onClick={() => props.onRetry()}>
            {t("common.retry")}
          </Button>
        </Match>
        <Match when={props.phase === "ready"}>
          <Show when={!props.complete || props.stale}>
            <DecisionProblem stale={props.stale} onRetry={props.onRetry} />
          </Show>
          <Show
            when={shown().length > 0}
            fallback={
              <p class="decisions-preview-text">
                {t(props.complete && !props.stale ? "decisions.empty.title" : "decisions.empty.partial")}
              </p>
            }
          >
            <ul class="decisions-list" aria-labelledby={headingId}>
              <For each={shown()} keyed={(row) => row.key}>
                {(row) => (
                  <DecisionRow
                    row={row()}
                    now={now()}
                    busy={props.reviewing === row().key}
                    onReview={() => props.onReview(row().key)}
                  />
                )}
              </For>
            </ul>
          </Show>
        </Match>
      </Switch>
    </section>
  );
}
