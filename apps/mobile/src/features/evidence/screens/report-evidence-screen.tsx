import { router, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { EvidenceReadState } from "@/features/evidence/components/evidence-read-state";
import { useReportEvidence } from "@/features/evidence/model/use-report-evidence";
import { SettingsContent, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { useText } from "@/shared/lib/text";

export function ReportEvidenceScreen() {
  const { t } = useText();
  const params = useLocalSearchParams<{ serverId: string; attachmentId: string; name: string }>();
  const evidence = useReportEvidence(params);
  const claims = evidence.data?.claims;
  return (
    <SettingsContent>
      {!claims ? (
        <EvidenceReadState
          serverId={params.serverId}
          read={evidence}
          loading={t("mobile.chat.evidence.loading")}
          failed={t("mobile.chat.evidence.loadFailed")}
        />
      ) : claims.length === 0 ? (
        <Typography.Paragraph align="center" className="text-text-secondary">
          {t("mobile.chat.evidence.empty")}
        </Typography.Paragraph>
      ) : (
        <>
          <Typography.Paragraph className="px-4 text-grouped-secondary">
            {t("mobile.chat.evidence.intro")}
          </Typography.Paragraph>
          <SettingsSection title={t("mobile.chat.evidence.claimCount", { count: claims.length })}>
            {claims.map((claim) => (
              <SettingsRow
                key={claim.id}
                supportingText={t(
                  claim.hasSource ? "mobile.chat.evidence.withSource" : "mobile.chat.evidence.withoutSource",
                )}
                onPress={() =>
                  router.push({ pathname: "/report-evidence/passage", params: { ...params, claimId: claim.id } })
                }
              >
                <Typography>{claim.text}</Typography>
              </SettingsRow>
            ))}
          </SettingsSection>
        </>
      )}
    </SettingsContent>
  );
}
