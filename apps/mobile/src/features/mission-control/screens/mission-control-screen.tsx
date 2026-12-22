import { MISSION_SECTION_PREVIEW, MISSION_SECTIONS } from "@openbot/contracts/team-protocol/mission-control-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { addCalendarDays, calendarDayOf } from "@openbot/team-client/routine-calendar-dates";
import { type Href, router, useIsFocused, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { View } from "react-native";
import { DecisionRow } from "@/features/decisions/components/decision-row";
import { decisionKey, decisionTotal } from "@/features/decisions/model/decision-list";
import { useDecisions } from "@/features/decisions/model/use-decisions";
import { useOpenDecision } from "@/features/decisions/model/use-open-decision";
import {
  MissionActivityRow,
  type MissionOwners,
  UpcomingRow,
  useMissionOwners,
} from "@/features/mission-control/components/mission-rows";
import { SECTION_EMPTY, SECTION_TITLE, sectionNote } from "@/features/mission-control/model/mission-text";
import { missionRowKey, useMission } from "@/features/mission-control/model/use-mission";
import { useOpenMissionItem } from "@/features/mission-control/model/use-open-mission-item";
import { ServerUnavailableView } from "@/features/servers/components/server-unavailable-view";
import { DRAWER_PAGES } from "@/features/servers/model/drawer-navigation";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { LargeTitleScrollView } from "@/shared/components/large-title";
import { RetryLine } from "@/shared/components/states/state-views";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { useText } from "@/shared/lib/text";
import { usePhoneClock } from "@/shared/lib/use-phone-clock";

type Mission = ReturnType<typeof useMission>;
type Opener = ReturnType<typeof useOpenMissionItem>;

export function MissionControlScreen() {
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  return <MissionControl key={serverId} serverId={serverId} />;
}

function MissionControl({ serverId }: { serverId: string }) {
  const { t } = useText();
  const focused = useIsFocused();
  const now = usePhoneClock(focused);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const mission = useMission(serverId, timeZone, focused);
  const opener = useOpenMissionItem(serverId, mission.refresh);
  const owners = useMissionOwners(serverId);
  const online = useMobileWorkspaceSelector((workspace) =>
    showsOnline(workspace.servers.find((server) => server.id === serverId)),
  );
  return (
    <LargeTitleScrollView title={t("mobile.server.mission.title")} contentContainerClassName="gap-7 px-4 pt-3">
      {mission.access !== "enabled" ? (
        <ServerUnavailableView
          serverId={serverId}
          cause={online ? "update" : "offline"}
          message={t(online ? "mobile.server.mission.unsupported" : "mobile.server.mission.offline")}
        />
      ) : (
        <>
          <MissionCounts activity={mission.activity} />
          <NeedsYou serverId={serverId} focused={focused} now={now} owners={owners} />
          <Activity serverId={serverId} activity={mission.activity} owners={owners} opener={opener} />
          {mission.calendar ? (
            <Upcoming
              serverId={serverId}
              calendar={mission.calendar}
              owners={owners}
              opener={opener}
              now={now}
              timeZone={timeZone}
            />
          ) : null}
          <SettingsNote>{t("mobile.server.routines.timeZone", { zone: timeZone.replaceAll("_", " ") })}</SettingsNote>
        </>
      )}
    </LargeTitleScrollView>
  );
}

function MissionCounts({ activity }: { activity: Mission["activity"] }) {
  const { t, format } = useText();
  const { data } = activity;
  if (!data) return null;
  const { activeAgents, queuedTasks } = data.counts;
  return (
    <SettingsNote>
      {[
        activeAgents === null
          ? t("mobile.server.mission.activeAgentsUnknown")
          : t("mobile.server.mission.activeAgents", { count: activeAgents }),
        queuedTasks === null
          ? t("mobile.server.mission.queuedTasksUnknown")
          : t("mobile.server.mission.queuedTasks", { count: queuedTasks }),
        t("mobile.server.mission.readAt", { time: formatUpdatedAt(data.observedAt, format) }),
      ].join(" · ")}
    </SettingsNote>
  );
}

function NeedsYou({
  serverId,
  focused,
  now,
  owners,
}: {
  serverId: string;
  focused: boolean;
  now: number;
  owners: MissionOwners;
}) {
  const { t, format } = useText();
  const { access, data, readAt, error, isFetching, reload } = useDecisions(serverId, focused);
  const { open, openingKey } = useOpenDecision(serverId, reload);
  if (access !== "enabled") return null;
  const retry = () => void reload().catch(() => undefined);
  const title = t("mobile.server.decisions.title");
  if (!data)
    return (
      <SettingsSection title={title}>
        {error ? (
          <RetryRow message="mobile.server.decisions.loadFailed" retrying={isFetching} onRetry={retry} />
        ) : (
          <TextRow text="mobile.server.decisions.loading" />
        )}
      </SettingsSection>
    );
  const { count, exact } = decisionTotal(data);
  const total = format.number(count);
  const hostNow = Date.parse(data.observedAt) + Math.max(0, now - readAt);
  return (
    <SettingsSection title={title}>
      {error ? (
        <RetryRow message="mobile.server.decisions.refreshFailed" retrying={isFetching} onRetry={retry} />
      ) : !data.complete ? (
        <RetryRow message="mobile.server.decisions.partial" retrying={isFetching} onRetry={retry} />
      ) : null}
      {data.items.slice(0, MISSION_SECTION_PREVIEW).map((item) => (
        <DecisionRow
          key={decisionKey(item)}
          item={item}
          agent={item.kind === "workflow" ? undefined : owners.agent(item.agentId)}
          serverId={serverId}
          hostNow={hostNow}
          opening={openingKey === decisionKey(item)}
          disabled={openingKey !== null}
          onOpen={(chosen) => void open(chosen)}
        />
      ))}
      {data.items.length === 0 && data.complete && !data.truncated && !error ? (
        <TextRow text="mobile.server.decisions.empty" />
      ) : null}
      {data.items.length > MISSION_SECTION_PREVIEW || data.truncated ? (
        <ViewAllRow
          section={title}
          value={exact ? total : t("mobile.server.decisions.atLeast", { total })}
          href={{ pathname: DRAWER_PAGES.decisions, params: { serverId } }}
        />
      ) : null}
    </SettingsSection>
  );
}

function Activity({
  serverId,
  activity,
  owners,
  opener,
}: {
  serverId: string;
  activity: Mission["activity"];
  owners: MissionOwners;
  opener: Opener;
}) {
  const { t } = useText();
  const { data, error, isFetching, retry } = activity;
  if (!data)
    return (
      <SettingsSection title={t("mobile.server.mission.activity")}>
        {error ? (
          <RetryRow message="mobile.server.mission.loadFailed" retrying={isFetching} onRetry={retry} />
        ) : (
          <TextRow text="mobile.server.mission.loading" />
        )}
      </SettingsSection>
    );
  return (
    <>
      {error ? (
        <View className="px-4">
          <RetryLine message={t("mobile.server.mission.refreshFailed")} retrying={isFetching} onRetry={retry} />
        </View>
      ) : null}
      {MISSION_SECTIONS.map((section) => {
        const page = data.sections[section];
        if (!page) return null;
        const title = t(SECTION_TITLE[section]);
        return (
          <SettingsSection key={section} title={title} footer={sectionNote(section, page.recentOnly, t)}>
            {page.complete ? null : (
              <RetryRow message="mobile.server.mission.partial" retrying={isFetching} onRetry={retry} />
            )}
            {page.rows.map((row) => (
              <MissionActivityRow
                key={missionRowKey(row)}
                row={row}
                owners={owners}
                opening={opener.openingKey === missionRowKey(row)}
                onOpen={opener.openRow}
              />
            ))}
            {page.rows.length === 0 && page.complete ? <TextRow text={SECTION_EMPTY[section]} /> : null}
            {page.nextCursor === null ? null : (
              <ViewAllRow
                section={title}
                href={{ pathname: "/server-mission-control/section", params: { serverId, section } }}
              />
            )}
          </SettingsSection>
        );
      })}
    </>
  );
}

function Upcoming({
  serverId,
  calendar,
  owners,
  opener,
  now,
  timeZone,
}: {
  serverId: string;
  calendar: NonNullable<Mission["calendar"]>;
  owners: MissionOwners;
  opener: Opener;
  now: number;
  timeZone: string;
}) {
  const { t, format } = useText();
  const { data, error, isFetching, retry } = calendar;
  const title = t("mobile.server.mission.section.upcoming");
  const today = calendarDayOf(new Date(now), timeZone);
  const next = data?.filter((run) => run.at >= now) ?? [];
  const whenText = (at: number) => {
    const time = format.date(new Date(at), { hour: "numeric", minute: "2-digit", timeZone });
    const day = calendarDayOf(new Date(at), timeZone);
    if (day === today) return t("mobile.server.routines.todayAt", { time });
    if (day === addCalendarDays(today, 1)) return t("mobile.server.routines.tomorrowAt", { time });
    return format.date(new Date(at), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone });
  };
  return (
    <SettingsSection title={title} footer={t("mobile.server.mission.note.upcoming")}>
      {error ? (
        <RetryRow
          message={data ? "mobile.server.mission.refreshFailed" : "mobile.server.routines.loadFailed"}
          retrying={isFetching}
          onRetry={retry}
        />
      ) : !data ? (
        <TextRow text="mobile.server.routines.loading" />
      ) : next.length === 0 ? (
        <TextRow text="mobile.server.mission.empty.upcoming" />
      ) : null}
      {next.slice(0, MISSION_SECTION_PREVIEW).map((run) => (
        <UpcomingRow
          key={run.id}
          run={run}
          when={whenText(run.at)}
          owners={owners}
          opening={opener.openingKey === run.id}
          onOpen={opener.openUpcoming}
        />
      ))}
      {next.length > MISSION_SECTION_PREVIEW ? (
        <ViewAllRow section={title} href={{ pathname: DRAWER_PAGES.routines, params: { serverId } }} />
      ) : null}
    </SettingsSection>
  );
}

function TextRow({ text }: { text: MobileTextKey }) {
  const { t } = useText();
  return (
    <SettingsRow>
      <Typography.Paragraph className="text-grouped-secondary">{t(text)}</Typography.Paragraph>
    </SettingsRow>
  );
}

function RetryRow({ message, retrying, onRetry }: { message: MobileTextKey; retrying: boolean; onRetry: () => void }) {
  const { t } = useText();
  return (
    <View className="px-4 py-2">
      <RetryLine message={t(message)} retrying={retrying} onRetry={onRetry} />
    </View>
  );
}

function ViewAllRow({ section, value, href }: { section: string; value?: string; href: Href }) {
  const { t } = useText();
  return (
    <SettingsRow
      value={value}
      accessibilityLabel={[t("mobile.server.mission.viewAllOf", { section }), value].filter(Boolean).join(", ")}
      onPress={() => router.push(href)}
    >
      <Typography.Paragraph className="text-accent-text">{t("mobile.server.mission.viewAll")}</Typography.Paragraph>
    </SettingsRow>
  );
}
