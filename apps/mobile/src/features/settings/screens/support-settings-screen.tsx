import { PRODUCT_IDENTITY } from "@openbot/contracts/product-identity";
import { File, Paths } from "expo-file-system";
import { router } from "expo-router";
import * as Sharing from "expo-sharing";
import { Typography } from "heroui-native";
import { useState, useSyncExternalStore } from "react";
import { Linking } from "react-native";
import { showFailureAlert, showWarningAlert } from "@/features/analytics/failure-reports";
import { SettingsContent, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { supportLog } from "@/features/support/model/support-log";
import { clearSupportLog, supportLogFileText } from "@/features/support/model/support-log-capture";
import { inShareSheetTurn } from "@/shared/lib/share-sheet-turn";
import { showConfirmSheet } from "@/shared/lib/state-feedback";
import { useText } from "@/shared/lib/text";

const ISSUES_URL = PRODUCT_IDENTITY.releasesUrl.replace(/\/releases\/latest$/u, "/issues/new");

export function SupportSettingsScreen() {
  const { t } = useText();
  const entries = useSyncExternalStore(supportLog.subscribe, supportLog.entries);
  const [saving, setSaving] = useState(false);

  function open(url: string) {
    void Linking.openURL(url).catch((error: unknown) =>
      showFailureAlert(error, "other", t("mobile.settings.about.openFailed")),
    );
  }

  async function save() {
    if (!(await Sharing.isAvailableAsync())) {
      showWarningAlert("other", t("mobile.settings.support.sharingUnavailable"));
      return;
    }
    setSaving(true);
    const file = new File(Paths.cache, `goahead-support-log-${new Date().toISOString().replace(/[:.]/gu, "-")}.txt`);
    try {
      file.writeSync(supportLogFileText());
      await inShareSheetTurn(() =>
        Sharing.shareAsync(file.uri, {
          mimeType: "text/plain",
          UTI: "public.plain-text",
          dialogTitle: t("mobile.settings.support.save"),
        }),
      );
    } catch (error) {
      showFailureAlert(error, "other", t("mobile.settings.support.saveFailed"));
    } finally {
      if (file.exists) file.delete();
      setSaving(false);
    }
  }

  function clear() {
    showConfirmSheet(t("mobile.settings.support.clearTitle"), t("mobile.settings.support.clearBody"), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("mobile.settings.support.clear"), style: "destructive", onPress: clearSupportLog },
    ]);
  }

  return (
    <SettingsContent>
      <SettingsSection title={t("mobile.settings.support.help")} footer={t("mobile.settings.support.helpFooter")}>
        <SettingsRow onPress={() => open(ISSUES_URL)}>
          <Typography.Paragraph>{t("mobile.settings.support.issues")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("mobile.settings.support.log")} footer={t("mobile.settings.support.logFooter")}>
        <SettingsRow
          onPress={() => router.push("/settings/support-log")}
          supportingText={t("mobile.settings.support.events", { count: entries.length })}
        >
          <Typography.Paragraph>{t("mobile.settings.support.show")}</Typography.Paragraph>
        </SettingsRow>
        <SettingsRow onPress={() => void save()} disabled={saving} disclosure={false}>
          <Typography.Paragraph>{t("mobile.settings.support.save")}</Typography.Paragraph>
        </SettingsRow>
        <SettingsRow onPress={clear} disabled={entries.length === 0} disclosure={false}>
          <Typography.Paragraph className="text-danger-text">{t("mobile.settings.support.clear")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
    </SettingsContent>
  );
}
