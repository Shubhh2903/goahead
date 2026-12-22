import { calendarDayOf } from "@openbot/team-client/routine-calendar-dates";
import { Button, CalendarDays, MessageCircle, Workflow } from "@openbot/ui";
import type { AgentProfile } from "@openbot/ui/data";
import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { useText } from "@openbot/ui/text";
import { Dynamic } from "@solidjs/web";
import { Show } from "solid-js";
import type { MissionRowHandles } from "./mission-rows";
import {
  MISSION_HOLD_LABELS,
  MISSION_OPEN_LABELS,
  MISSION_STATE_LABELS,
  type MissionItem,
  type MissionNames,
  missionItemState,
  missionItemTime,
} from "./mission-view";

const KIND_ICONS = {
  turn: MessageCircle,
  task: MessageCircle,
  workflow: Workflow,
  routine: CalendarDays,
  upcoming: CalendarDays,
} as const satisfies Record<MissionItem["kind"], typeof Workflow>;

export interface MissionItemRowProps {
  itemKey: string;
  item: MissionItem;
  names: MissionNames;
  now: number;
  timeZone: string;
  rows: MissionRowHandles;
  onOpen: () => void;
}

function missionItemAgentId(item: MissionItem): string | undefined {
  if (item.kind === "turn" || item.kind === "task") return item.agentId;
  if (item.kind === "workflow") return undefined;
  return item.owner.kind === "agent" ? item.owner.agentId : undefined;
}

export function MissionItemRow(props: MissionItemRowProps) {
  const { t, format } = useText();
  const agent = (): AgentProfile | undefined => {
    const agentId = missionItemAgentId(props.item);
    return agentId === undefined ? undefined : props.names.agent(agentId);
  };
  const agentName = () => agent()?.name ?? t("missionControl.row.agent");
  const name = () => {
    const item = props.item;
    if (item.kind === "turn") return agentName();
    if (item.title.trim()) return item.title;
    return t(item.kind === "workflow" ? "missionControl.row.workflowName" : "decisions.place.thread");
  };
  const place = () => {
    const item = props.item;
    switch (item.kind) {
      case "turn":
        return props.names.thread(item.agentId, item.threadId);
      case "task": {
        const task = t("missionControl.row.task", { name: agentName() });
        return item.hold ? `${task} · ${t(MISSION_HOLD_LABELS[item.hold])}` : task;
      }
      case "workflow":
        return t("missionControl.row.workflow", { number: item.number });
      default: {
        const { owner } = item;
        const channel =
          owner.kind === "channel"
            ? (props.names.channel(owner.channelId) ?? t("missionControl.row.channel"))
            : undefined;
        return t("missionControl.row.routine", { name: channel ?? agentName() });
      }
    }
  };
  const time = () => {
    const shown = missionItemTime(props.item);
    const at = shown && Date.parse(shown.at);
    if (!shown || at === null || Number.isNaN(at)) return "";
    const { timeZone } = props;
    const today = calendarDayOf(new Date(at), timeZone) === calendarDayOf(new Date(props.now), timeZone);
    const day = today ? {} : ({ month: "short", day: "numeric" } as const);
    return t(shown.label, { time: format.date(at, { ...day, hour: "numeric", minute: "2-digit", timeZone }) });
  };
  return (
    <li class="mission-item">
      <Button
        variant="ghost"
        type="button"
        class="mission-row"
        ref={(button: HTMLButtonElement) => props.rows.button(props.itemKey, button)}
        data-cuelume-tap="navigate"
        onFocus={() => props.rows.focus(props.itemKey)}
        onPointerEnter={() => props.rows.hover(props.itemKey)}
        onPointerLeave={() => props.rows.hover(null)}
        onClick={() => props.onOpen()}
      >
        <span class="mission-row-mark" aria-hidden="true">
          <Show when={agent()} fallback={<Dynamic component={KIND_ICONS[props.item.kind]} />}>
            {(profile) => <AgentAvatar agent={profile()} />}
          </Show>
        </span>
        <span class="mission-row-copy">
          <span class="mission-row-name" dir="auto" title={name()}>
            {name()}
          </span>
          <span class="mission-row-place" dir="auto" title={place()}>
            {place()}
          </span>
        </span>
        <span class="mission-row-status">
          <span class="mission-row-state" data-state={missionItemState(props.item)}>
            {t(MISSION_STATE_LABELS[missionItemState(props.item)])}
          </span>
          <span class="mission-row-time">{time()}</span>
        </span>
        <span class="mission-row-open">{t(MISSION_OPEN_LABELS[props.item.kind])}</span>
      </Button>
    </li>
  );
}
