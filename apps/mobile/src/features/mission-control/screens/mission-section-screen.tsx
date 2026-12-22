import { isOneOf } from "@openbot/contracts/runtime-values";
import { MISSION_SECTIONS, type MissionSection } from "@openbot/contracts/team-protocol/mission-control-v1";
import { useIsFocused, useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import Animated from "react-native-reanimated";
import { MissionActivityRow, useMissionOwners } from "@/features/mission-control/components/mission-rows";
import { SECTION_EMPTY, SECTION_TITLE, sectionNote } from "@/features/mission-control/model/mission-text";
import { missionRowKey, useMissionSection } from "@/features/mission-control/model/use-mission";
import { useOpenMissionItem } from "@/features/mission-control/model/use-open-mission-item";
import { ServerUnavailableView } from "@/features/servers/components/server-unavailable-view";
import { SettingsNote } from "@/features/settings/components/settings-content";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { LargeTitleScrollView } from "@/shared/components/large-title";
import { LoadFailedView, RetryLine } from "@/shared/components/states/state-views";
import { useText } from "@/shared/lib/text";
import { usePhoneClock } from "@/shared/lib/use-phone-clock";

export function MissionSectionScreen() {
  const { t } = useText();
  const { serverId, section } = useLocalSearchParams<{ serverId: string; section: string }>();
  return isOneOf(MISSION_SECTIONS, section) ? (
    <MissionSectionList key={`${serverId}:${section}`} serverId={serverId} section={section} />
  ) : (
    <LargeTitleScrollView title={t("mobile.server.mission.title")} contentContainerClassName="px-4 pt-3">
      <SettingsNote>{t("mobile.server.mission.sectionUnavailable")}</SettingsNote>
    </LargeTitleScrollView>
  );
}

function MissionSectionList({ serverId, section }: { serverId: string; section: MissionSection }) {
  const { t, errorMessage } = useText();
  const focused = useIsFocused();
  usePhoneClock(focused);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const list = useMissionSection(serverId, section, timeZone, focused);
  const { openRow, openingKey } = useOpenMissionItem(serverId, list.refresh);
  const owners = useMissionOwners(serverId);
  const online = useMobileWorkspaceSelector((workspace) =>
    showsOnline(workspace.servers.find((server) => server.id === serverId)),
  );
  const { rows, page, error, moreFailed, isFetching, retry } = list;
  const refreshFailed = error !== null && !moreFailed;
  const note = page ? sectionNote(section, page.recentOnly, t) : undefined;

  const status =
    list.access !== "enabled" ? (
      <ServerUnavailableView
        serverId={serverId}
        cause={online ? "update" : "offline"}
        message={t(online ? "mobile.server.mission.unsupported" : "mobile.server.mission.offline")}
      />
    ) : !list.loaded ? (
      error ? (
        <LoadFailedView
          title={t("mobile.server.mission.loadFailed")}
          message={errorMessage(error, t("mobile.server.mission.uncheckedBody"))}
          error={error}
          retrying={isFetching}
          onRetry={retry}
        />
      ) : (
        <SettingsNote>{t("mobile.server.mission.loading")}</SettingsNote>
      )
    ) : !page ? (
      <SettingsNote>{t("mobile.server.mission.sectionUnavailable")}</SettingsNote>
    ) : (
      <>
        {note ? <SettingsNote>{note}</SettingsNote> : null}
        {refreshFailed || !page.complete ? (
          <View className="px-4 pb-3">
            <RetryLine
              message={t(refreshFailed ? "mobile.server.mission.refreshFailed" : "mobile.server.mission.partial")}
              retrying={isFetching}
              onRetry={retry}
            />
          </View>
        ) : rows.length === 0 ? (
          <SettingsNote>{t(SECTION_EMPTY[section])}</SettingsNote>
        ) : null}
      </>
    );

  return (
    <LargeTitleScrollView
      title={t(SECTION_TITLE[section])}
      renderScroll={(scrollProps, largeTitle) => (
        <Animated.FlatList
          {...scrollProps}
          data={rows}
          keyExtractor={missionRowKey}
          renderItem={({ item, index }) => (
            <View
              className={`mx-4 overflow-hidden bg-grouped ${index === 0 ? "rounded-t-grouped" : ""} ${index === rows.length - 1 ? "rounded-b-grouped" : ""}`}
            >
              {index > 0 ? <View className="ml-4 h-px bg-grouped-border" /> : null}
              <MissionActivityRow
                row={item}
                owners={owners}
                opening={openingKey === missionRowKey(item)}
                onOpen={openRow}
              />
            </View>
          )}
          onEndReachedThreshold={1}
          onEndReached={list.loadMore}
          ListHeaderComponent={
            <>
              {largeTitle}
              <View className="px-4 pt-3">{status}</View>
            </>
          }
          ListFooterComponent={
            <View className="px-4 pt-3">
              {list.isFetchingNextPage ? (
                <SettingsNote>{t("mobile.server.mission.loadingMore")}</SettingsNote>
              ) : moreFailed ? (
                <View className="px-4">
                  <RetryLine message={t("mobile.server.mission.moreFailed")} retrying={isFetching} onRetry={retry} />
                </View>
              ) : null}
            </View>
          }
        />
      )}
    />
  );
}
