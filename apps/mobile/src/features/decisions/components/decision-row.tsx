import type { AgentTasksSnapshot } from "@openbot/contracts/ipc";
import type {
  AttentionDecisionItem,
  DecisionItem,
  DecisionKind,
} from "@openbot/contracts/team-protocol/decision-inbox-v1";
import type { MobileTextKey, MobileTranslate } from "@openbot/i18n/mobile";
import { useQuery } from "@tanstack/react-query";
import { Spinner, Typography } from "heroui-native";
import { useCallback } from "react";
import { Pressable, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { useWaitingChannel } from "@/features/channels/components/use-waiting-channel";
import { ThreadAgentAvatar } from "@/features/servers/components/thread-agent-avatar";
import type { MobileAgentWaitReason } from "@/features/workspace/model/agent-activity";
import { queryKeys } from "@/features/workspace/model/query-keys";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { Waypoints } from "@/shared/ui/icons";

const PICTURE_SIZE = 40;
const MINUTE_MS = 60_000;
const HOUR_MINUTES = 60;
const DAY_HOURS = 24;

const KIND_DETAIL = {
  question: "mobile.server.decisions.detail.question",
  approval: "mobile.server.decisions.detail.approval",
  browser: "mobile.server.decisions.detail.browser",
  workflow: "mobile.server.decisions.detail.workflow",
} as const satisfies Record<DecisionKind, MobileTextKey>;

const WAIT_REASON = {
  question: "question",
  approval: "approval",
  browser: "takeover",
} as const satisfies Record<AttentionDecisionItem["kind"], MobileAgentWaitReason>;

function ageText(requestedAt: string | null, now: number, t: MobileTranslate): string {
  const age = requestedAt === null ? Number.NaN : now - Date.parse(requestedAt);
  if (!Number.isFinite(age)) return t("mobile.server.decisions.age.unknown");
  const minutes = Math.floor(age / MINUTE_MS);
  if (minutes < 1) return t("mobile.server.decisions.age.now");
  if (minutes < HOUR_MINUTES) return t("mobile.server.decisions.age.minutes", { count: minutes });
  const hours = Math.floor(minutes / HOUR_MINUTES);
  if (hours < DAY_HOURS) return t("mobile.server.decisions.age.hours", { count: hours });
  return t("mobile.server.decisions.age.days", { count: Math.floor(hours / DAY_HOURS) });
}

interface DecisionRowProps {
  item: DecisionItem;
  serverId: string;
  hostNow: number;
  opening: boolean;
  disabled: boolean;
  onOpen: (item: DecisionItem) => void;
}

export function DecisionRow({ agent, ...row }: DecisionRowProps & { agent: MobileAgent | undefined }) {
  return row.item.kind === "workflow" ? (
    <DecisionRowContent {...row} title={row.item.title} place={null} picture={<WorkflowPicture />} />
  ) : (
    <AgentDecisionRow {...row} item={row.item} agent={agent} />
  );
}

function AgentDecisionRow({
  item,
  agent,
  ...row
}: Omit<DecisionRowProps, "item"> & { item: AttentionDecisionItem; agent: MobileAgent | undefined }) {
  const { t } = useText();
  const queryScope = useQueryScope();
  const { serverId } = row;
  const { agentId, threadId, turnId } = item;
  const channel = useWaitingChannel({ phase: "waiting", turnId, threadId, detail: null }, serverId);
  const threadTitle = useQuery({
    queryKey: queryKeys.agentTasks(queryScope, serverId, agentId),
    enabled: false,
    select: useCallback(
      (snapshot: AgentTasksSnapshot) => snapshot.tasks.find((task) => task.threadId === threadId)?.title ?? null,
      [threadId],
    ),
  }).data;
  return (
    <DecisionRowContent
      {...row}
      item={item}
      title={agent?.name ?? t("mobile.server.decisions.unknownAgent")}
      place={
        channel
          ? t("mobile.server.decisions.place.channel", { name: channel.name })
          : threadTitle
            ? t("mobile.server.decisions.place.thread", { title: threadTitle })
            : null
      }
      picture={
        agent ? (
          <ThreadAgentAvatar agent={agent} size={PICTURE_SIZE} wait={WAIT_REASON[item.kind]} />
        ) : (
          <View className="rounded-full bg-control" style={{ width: PICTURE_SIZE, height: PICTURE_SIZE }} />
        )
      }
    />
  );
}

function WorkflowPicture() {
  const [warning, warningSoft] = useCSSVariable(["--openbot-warning", "--openbot-warning-soft"]);
  return (
    <View
      className="items-center justify-center rounded-full"
      style={{ width: PICTURE_SIZE, height: PICTURE_SIZE, backgroundColor: String(warningSoft) }}
    >
      <Waypoints color={String(warning)} size={20} />
    </View>
  );
}

function DecisionRowContent({
  item,
  title,
  place,
  picture,
  hostNow,
  opening,
  disabled,
  onOpen,
}: DecisionRowProps & { title: string; place: string | null; picture: React.ReactNode }) {
  const { t } = useText();
  const detail = t(KIND_DETAIL[item.kind]);
  const age = ageText(item.requestedAt, hostNow, t);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, detail, place, age].filter(Boolean).join(", ")}
      accessibilityHint={t("mobile.server.decisions.openHint")}
      accessibilityState={{ busy: opening, disabled }}
      disabled={disabled}
      className="min-h-17 flex-row items-center gap-3 px-5 py-3"
      style={({ pressed }) => ({ opacity: pressed ? 0.58 : 1 })}
      onPress={() => onOpen(item)}
    >
      {picture}
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-3">
          <Typography.Paragraph className="min-w-0 flex-1 font-semibold" numberOfLines={1} style={typeScale.rowTitle}>
            {title}
          </Typography.Paragraph>
          {opening ? (
            <Spinner size="sm" />
          ) : (
            <Typography.Paragraph className="tabular-nums text-muted" numberOfLines={1} style={typeScale.caption}>
              {age}
            </Typography.Paragraph>
          )}
        </View>
        <Typography.Paragraph className="text-warning-text" numberOfLines={1} style={typeScale.caption}>
          {detail}
        </Typography.Paragraph>
        {place ? (
          <Typography.Paragraph className="text-muted" numberOfLines={1} style={typeScale.caption}>
            {place}
          </Typography.Paragraph>
        ) : null}
      </View>
    </Pressable>
  );
}
