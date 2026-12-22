import {
  DECISION_KINDS,
  type DecisionItem,
  type DecisionKind,
} from "@openbot/contracts/team-protocol/decision-inbox-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { useIsFocused, useLocalSearchParams } from "expo-router";
import { Chip, Separator, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { ScrollView } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { DecisionRow } from "@/features/decisions/components/decision-row";
import { type DecisionList, decisionKey, decisionTotal } from "@/features/decisions/model/decision-list";
import { useDecisions } from "@/features/decisions/model/use-decisions";
import { useOpenDecision } from "@/features/decisions/model/use-open-decision";
import { useAppDrawer } from "@/features/servers/components/app-drawer-shell";
import { ServerUnavailableView } from "@/features/servers/components/server-unavailable-view";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { sameAgentsApartFromMessage } from "@/features/workspace/model/directory-agents";
import { showsOnline } from "@/features/workspace/model/server-status";
import { LargeTitleScrollView } from "@/shared/components/large-title";
import { LoadFailedView, RetryLine } from "@/shared/components/states/state-views";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

type DecisionFilter = DecisionKind | "all";

const FILTERS: readonly DecisionFilter[] = ["all", ...DECISION_KINDS];
const CLOCK_MS = 30_000;

const FILTER_LABEL = {
  all: "mobile.server.decisions.filter.all",
  question: "mobile.server.decisions.filter.question",
  approval: "mobile.server.decisions.filter.approval",
  browser: "mobile.server.decisions.filter.browser",
  workflow: "mobile.server.decisions.filter.workflow",
} as const satisfies Record<DecisionFilter, MobileTextKey>;

function usePhoneClock(running: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

export function ServerDecisionsScreen() {
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  return <ServerDecisions key={serverId} serverId={serverId} />;
}

function ServerDecisions({ serverId }: { serverId: string }) {
  const { t, errorMessage } = useText();
  const focused = useIsFocused();
  const [filter, setFilter] = useState<DecisionFilter>("all");
  const decisions = useDecisions(serverId, focused);
  const { open, openingKey } = useOpenDecision(serverId, decisions.reload);
  const online = useMobileWorkspaceSelector((workspace) =>
    showsOnline(workspace.servers.find((server) => server.id === serverId)),
  );
  const agents = useMobileWorkspaceSelector((workspace) => workspace.agents, sameAgentsApartFromMessage);
  const agentById = useMemo(
    () => new Map(agents.filter((agent) => agent.serverId === serverId).map((agent) => [agent.id, agent])),
    [agents, serverId],
  );
  const now = usePhoneClock(focused);
  const { data, error, isFetching } = decisions;
  const retry = () => void decisions.reload().catch(() => undefined);
  const items = (data?.items ?? []).filter((item) => filter === "all" || item.kind === filter);
  const hostNow = data ? Date.parse(data.observedAt) + Math.max(0, now - decisions.readAt) : now;
  const missing = data !== undefined && (filter === "all" ? !data.complete : data.counts[filter] === null);

  const renderItem = ({ item, index }: { item: DecisionItem; index: number }) => (
    <>
      {index > 0 ? <Separator className="mx-5 bg-grouped-border" /> : null}
      <DecisionRow
        item={item}
        agent={item.kind === "workflow" ? undefined : agentById.get(item.agentId)}
        serverId={serverId}
        hostNow={hostNow}
        opening={openingKey === decisionKey(item)}
        disabled={openingKey !== null}
        onOpen={(chosen) => void open(chosen)}
      />
    </>
  );

  return (
    <LargeTitleScrollView
      title={t("mobile.server.decisions.title")}
      renderScroll={(scrollProps, largeTitle) => (
        <Animated.FlatList
          {...scrollProps}
          data={items}
          keyExtractor={decisionKey}
          renderItem={renderItem}
          ListHeaderComponent={
            <>
              {largeTitle}
              {decisions.access !== "enabled" ? (
                <ServerUnavailableView
                  serverId={serverId}
                  cause={online ? "update" : "offline"}
                  message={t(online ? "mobile.server.decisions.unsupported" : "mobile.server.decisions.offline")}
                />
              ) : data ? (
                <>
                  <Note text={t("mobile.server.decisions.hint")} />
                  <DecisionFilters data={data} value={filter} onChange={setFilter} />
                  {error ? (
                    <View className="px-5 py-2">
                      <RetryLine
                        message={t("mobile.server.decisions.refreshFailed")}
                        retrying={isFetching}
                        onRetry={retry}
                      />
                    </View>
                  ) : missing ? (
                    <View className="px-5 py-2">
                      <RetryLine message={t("mobile.server.decisions.partial")} retrying={isFetching} onRetry={retry} />
                    </View>
                  ) : null}
                  {data.truncated ? <Note text={t("mobile.server.decisions.truncated")} /> : null}
                  {items.length === 0 && !missing && !error && !data.truncated ? (
                    <Note
                      text={t(
                        filter === "all" ? "mobile.server.decisions.empty" : "mobile.server.decisions.emptyFilter",
                      )}
                    />
                  ) : null}
                </>
              ) : error ? (
                <LoadFailedView
                  title={t("mobile.server.decisions.loadFailed")}
                  message={errorMessage(error, t("mobile.server.decisions.uncheckedBody"))}
                  error={error}
                  retrying={isFetching}
                  onRetry={retry}
                />
              ) : (
                <Note text={t("mobile.server.decisions.loading")} />
              )}
            </>
          }
        />
      )}
    />
  );
}

function DecisionFilters({
  data,
  value,
  onChange,
}: {
  data: DecisionList;
  value: DecisionFilter;
  onChange: (filter: DecisionFilter) => void;
}) {
  const { openingGesture } = useAppDrawer();
  const { t, format } = useText();
  const [foreground, background] = useThemeColor(["foreground", "background"]);
  const total = decisionTotal(data);
  const countOf = (filter: DecisionFilter) =>
    filter === "all" ? (total.exact ? total.count : null) : data.counts[filter];
  return (
    <ScrollView
      horizontal
      block={openingGesture}
      showsHorizontalScrollIndicator={false}
      accessibilityLabel={t("mobile.server.decisions.filter.label")}
      contentContainerStyle={{ gap: 8, paddingHorizontal: 20, paddingVertical: 8 }}
    >
      {FILTERS.map((filter) => {
        const active = filter === value;
        const count = countOf(filter);
        const labelStyle = active ? { color: String(background) } : undefined;
        return (
          <Chip
            key={filter}
            size="md"
            variant="secondary"
            color="default"
            style={active ? { backgroundColor: String(foreground) } : undefined}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => {
              if (active) return;
              void haptics.selection();
              onChange(filter);
            }}
          >
            <Chip.Label style={labelStyle}>{t(FILTER_LABEL[filter])}</Chip.Label>
            {count === null ? null : (
              <Chip.Label className="opacity-60" style={labelStyle}>
                {format.number(count)}
              </Chip.Label>
            )}
          </Chip>
        );
      })}
    </ScrollView>
  );
}

function Note({ text }: { text: string }) {
  return (
    <Typography.Paragraph className="px-5 py-2 text-muted" style={typeScale.preview}>
      {text}
    </Typography.Paragraph>
  );
}
