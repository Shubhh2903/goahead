import type { OwnerCallSettings } from "@openbot/contracts/ipc";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useState } from "react";
import { View } from "react-native";
import { useUniwind } from "uniwind";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { showOwnerCallTest } from "@/features/chat/model/owner-call-navigation";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { useMobileWorkspace, useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function phoneTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function ServerCallsScreen() {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const dark = theme === "dark";
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const { canUseOwnerCalls, agents } = useMobileWorkspace();
  const { loadOwnerCallSettings, saveOwnerCallSettings, testOwnerCallRing } = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.ownerCallSettings(queryScope, serverId);
  const available = canUseOwnerCalls(serverId);
  const query = useQuery({
    queryKey,
    enabled: available,
    retry: false,
    staleTime: 0,
    queryFn: () => loadOwnerCallSettings(serverId),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [times, setTimes] = useState<{ start: string; end: string } | null>(null);
  const settings = query.data;
  if (!available || !settings)
    return (
      <SettingsContent>
        <SettingsNote>
          {!available
            ? t("mobile.chat.ownerCall.unsupported")
            : query.isError
              ? errorMessage(query.error, t("mobile.server.settings.calls.loadFailed"))
              : t("mobile.server.settings.callsDescription")}
        </SettingsNote>
      </SettingsContent>
    );

  function save(next: OwnerCallSettings) {
    if (saving) return;
    void haptics.selection();
    setSaving(true);
    setError(null);
    saveOwnerCallSettings(next, serverId)
      .then(async (saved) => {
        await queryClient.cancelQueries({ queryKey, exact: true });
        queryClient.setQueryData(queryKey, saved);
      })
      .catch((cause: unknown) => {
        void haptics.notification("error");
        setError(errorMessage(cause, t("mobile.chat.ownerCall.actionFailed")));
      })
      .finally(() => setSaving(false));
  }

  function testRing() {
    setError(null);
    testOwnerCallRing(serverId)
      .then((call) => showOwnerCallTest(serverId, call))
      .catch((cause: unknown) => setError(errorMessage(cause, t("mobile.chat.ownerCall.actionFailed"))));
  }

  const serverAgents = agents.filter((agent) => agent.serverId === serverId);
  const quiet = settings.quietHours;
  const shownTimes = times ?? (quiet ? { start: quiet.start, end: quiet.end } : null);

  function saveTime(field: "start" | "end", value: string) {
    if (!quiet || !settings) return;
    setTimes((current) => ({ ...(current ?? { start: quiet.start, end: quiet.end }), [field]: value }));
    if (TIME.test(value) && value !== quiet[field]) save({ ...settings, quietHours: { ...quiet, [field]: value } });
  }

  return (
    <SettingsContent>
      <SettingsSection footer={t("mobile.server.settings.calls.allowDescription")}>
        <SettingsRow>
          <SettingsSwitch
            value={settings.enabled}
            disabled={saving}
            label={t("mobile.server.settings.calls.allow")}
            dark={dark}
            onValueChange={(enabled) => save({ ...settings, enabled })}
          />
        </SettingsRow>
      </SettingsSection>
      {settings.enabled ? (
        <>
          <SettingsSection
            title={t("mobile.server.settings.calls.agents")}
            footer={serverAgents.length === 0 ? t("mobile.server.settings.calls.agentsEmpty") : undefined}
          >
            {serverAgents.map((agent) => (
              <SettingsRow key={agent.id}>
                <SettingsSwitch
                  value={settings.agentIds.includes(agent.id)}
                  disabled={saving}
                  label={agent.name}
                  dark={dark}
                  onValueChange={(allowed) =>
                    save({
                      ...settings,
                      agentIds: allowed
                        ? [...settings.agentIds, agent.id]
                        : settings.agentIds.filter((id) => id !== agent.id),
                    })
                  }
                />
              </SettingsRow>
            ))}
          </SettingsSection>
          <SettingsSection footer={t("mobile.server.settings.calls.quietHoursDescription")}>
            <SettingsRow>
              <SettingsSwitch
                value={quiet !== null}
                disabled={saving}
                label={t("mobile.server.settings.calls.quietHours")}
                dark={dark}
                onValueChange={(on) => {
                  setTimes(null);
                  save({
                    ...settings,
                    quietHours: on ? { start: "22:00", end: "07:00", timeZone: phoneTimeZone() } : null,
                  });
                }}
              />
            </SettingsRow>
            {quiet ? (
              <SettingsRow value={quiet.timeZone}>
                <Typography.Paragraph>{t("mobile.server.settings.calls.timeZone")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
          </SettingsSection>
          {quiet && shownTimes ? (
            <View className="gap-2">
              <SheetFormField
                label={t("mobile.server.settings.calls.quietStart")}
                hint={t("mobile.server.settings.calls.timeHint")}
                value={shownTimes.start}
                onChangeText={(value) => saveTime("start", value)}
              />
              <SheetFormField
                label={t("mobile.server.settings.calls.quietEnd")}
                value={shownTimes.end}
                onChangeText={(value) => saveTime("end", value)}
              />
            </View>
          ) : null}
        </>
      ) : null}
      <SettingsSection
        title={t("mobile.server.settings.calls.test")}
        footer={t("mobile.server.settings.calls.testDescription")}
      >
        <View className="px-4 py-3">
          <Button variant="secondary" isDisabled={saving} onPress={testRing}>
            <Button.Label>{t("mobile.server.settings.calls.testAction")}</Button.Label>
          </Button>
        </View>
      </SettingsSection>
      {error ? (
        <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="px-4 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
    </SettingsContent>
  );
}
