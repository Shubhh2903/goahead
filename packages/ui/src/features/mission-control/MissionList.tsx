import { Alert, AlertActions, AlertContent, AlertTitle, Button } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createMemo, For, untrack } from "solid-js";
import { MissionItemRow } from "./MissionItemRow";
import type { MissionRowHandles } from "./mission-rows";
import {
  keepHeldPlaces,
  type MissionItem,
  type MissionListId,
  type MissionNames,
  missionItemKey,
} from "./mission-view";

export interface MissionListContext {
  names: MissionNames;
  now: number;
  timeZone: string;
  rows: MissionRowHandles;
  onOpen: (item: MissionItem) => void;
}

export function MissionList(props: {
  list: MissionListId;
  items: readonly MissionItem[];
  labelledBy: string;
  context: MissionListContext;
}) {
  const keyOf = (item: MissionItem) => missionItemKey(props.list, item);
  const shown = createMemo<MissionItem[]>((before) =>
    keepHeldPlaces(before?.map(keyOf) ?? [], props.items, keyOf, props.context.rows.isHeld),
  );
  return (
    <ul class="mission-list" aria-labelledby={props.labelledBy}>
      <For each={shown()} keyed={keyOf}>
        {(item) => (
          <MissionItemRow
            itemKey={untrack(() => keyOf(item()))}
            item={item()}
            names={props.context.names}
            now={props.context.now}
            timeZone={props.context.timeZone}
            rows={props.context.rows}
            onOpen={() => props.context.onOpen(item())}
          />
        )}
      </For>
    </ul>
  );
}

export function MissionProblem(props: { stale: boolean; onRetry: () => void }) {
  const { t } = useText();
  return (
    <Alert tone="warning" report={false} role="status">
      <AlertContent>
        <AlertTitle>{t(props.stale ? "missionControl.stale" : "missionControl.partial")}</AlertTitle>
      </AlertContent>
      <AlertActions>
        <Button variant="secondary" size="sm" type="button" onClick={() => props.onRetry()}>
          {t("common.retry")}
        </Button>
      </AlertActions>
    </Alert>
  );
}

export function MissionFailure(props: { text: string; onRetry: () => void }) {
  const { t } = useText();
  return (
    <div class="mission-failure">
      <p class="mission-text">{props.text}</p>
      <Button variant="secondary" size="sm" type="button" onClick={() => props.onRetry()}>
        {t("common.retry")}
      </Button>
    </div>
  );
}
