import type { DecisionKind } from "@openbot/contracts/team-protocol/decision-inbox-v1";
import { Button, Globe2, MessageCircleQuestionMark, ShieldCheck, Workflow } from "@openbot/ui";
import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { useText } from "@openbot/ui/text";
import { Dynamic } from "@solidjs/web";
import { Show } from "solid-js";
import { relativeTime } from "../dashboard/dashboard-time";
import { DECISION_KIND_LABELS, type DecisionRowView } from "./decision-view";

const KIND_ICONS = {
  question: MessageCircleQuestionMark,
  approval: ShieldCheck,
  browser: Globe2,
  workflow: Workflow,
} as const satisfies Record<DecisionKind, typeof Workflow>;

export interface DecisionRowProps {
  row: DecisionRowView;
  now: number;
  busy?: boolean | undefined;
  onReview: () => void;
  onFocus?: (() => void) | undefined;
  buttonRef?: ((button: HTMLButtonElement) => void) | undefined;
}

export function DecisionRow(props: DecisionRowProps) {
  const { t, format } = useText();
  const age = () => {
    const at = props.row.requestedAt;
    return (at === null ? undefined : relativeTime(at, props.now, format.locale)) ?? t("decisions.row.timeUnknown");
  };
  const exactTime = () => {
    const at = props.row.requestedAt;
    return at === null || Number.isNaN(Date.parse(at))
      ? undefined
      : format.date(Date.parse(at), { dateStyle: "medium", timeStyle: "short" });
  };
  return (
    <li class="decisions-item">
      <Button
        variant="ghost"
        type="button"
        class="decisions-row"
        ref={(button: HTMLButtonElement) => props.buttonRef?.(button)}
        aria-busy={props.busy ? "true" : undefined}
        data-cuelume-tap="navigate"
        onFocus={() => props.onFocus?.()}
        onClick={() => props.onReview()}
      >
        <span class="decisions-row-mark" aria-hidden="true">
          <Show when={props.row.agent} fallback={<Dynamic component={KIND_ICONS[props.row.kind]} />}>
            {(agent) => <AgentAvatar agent={agent()} />}
          </Show>
        </span>
        <span class="decisions-row-copy">
          <span class="decisions-row-name" dir="auto" title={props.row.name}>
            {props.row.name}
          </span>
          <span class="decisions-row-place" dir="auto" title={props.row.place}>
            {props.row.place}
          </span>
        </span>
        <span class="decisions-row-kind">
          <Dynamic component={KIND_ICONS[props.row.kind]} aria-hidden="true" />
          {t(DECISION_KIND_LABELS[props.row.kind])}
        </span>
        <span class="decisions-row-age" title={exactTime()}>
          {age()}
        </span>
        <span class="decisions-row-review">{t("decisions.row.review")}</span>
      </Button>
    </li>
  );
}
