import type { ReportEvidencePassage } from "@openbot/contracts/team-protocol/report-evidence-v1";
import { router, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { AccessibilityInfo, View } from "react-native";
import { EvidenceReadState } from "@/features/evidence/components/evidence-read-state";
import { correctionTarget } from "@/features/evidence/model/correction-request";
import { PASSAGE_STATE, passageMeaning, sourceLines } from "@/features/evidence/model/passage-text";
import { useReportEvidence, useReportPassage } from "@/features/evidence/model/use-report-evidence";
import { SettingsContent, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { useText } from "@/shared/lib/text";
import { CODE_LAYOUT_STYLE, CODE_TEXT_STYLE } from "@/shared/lib/text-direction";

export function ReportPassageScreen() {
  const { t } = useText();
  const params = useLocalSearchParams<{ serverId: string; attachmentId: string; name: string; claimId: string }>();
  const evidence = useReportEvidence(params);
  const passage = useReportPassage(params, params.claimId);
  const claim = evidence.data?.claims.find((item) => item.id === params.claimId);
  const canRequest = useMobileWorkspaceSelector(
    (workspace) => correctionTarget(evidence.data, workspace, params.serverId) !== null,
  );

  const refresh = async () => {
    const [current] = await Promise.all([
      passage.reload().catch(() => undefined),
      evidence.reload().catch(() => undefined),
    ]);
    AccessibilityInfo.announceForAccessibility(
      t(current ? PASSAGE_STATE[current.kind] : "mobile.chat.evidence.readFailed"),
    );
  };

  if (!evidence.data)
    return (
      <SettingsContent>
        <EvidenceReadState
          serverId={params.serverId}
          read={evidence}
          loading={t("mobile.chat.evidence.loading")}
          failed={t("mobile.chat.evidence.loadFailed")}
        />
      </SettingsContent>
    );
  if (!claim)
    return (
      <SettingsContent>
        <Typography.Paragraph align="center" className="text-text-secondary">
          {t("mobile.chat.evidence.gone")}
        </Typography.Paragraph>
      </SettingsContent>
    );
  return (
    <SettingsContent>
      <SettingsSection title={t("mobile.chat.evidence.claim")}>
        <SettingsRow>
          <Typography selectable>{claim.text}</Typography>
        </SettingsRow>
      </SettingsSection>
      {passage.data ? (
        <>
          <PassageDetails passage={passage.data} />
          <SettingsSection>
            <SettingsRow disclosure={false} disabled={passage.isFetching} onPress={() => void refresh()}>
              <Typography>
                {t(passage.isFetching ? "mobile.chat.evidence.reading" : "mobile.chat.evidence.refresh")}
              </Typography>
            </SettingsRow>
            {canRequest ? (
              <SettingsRow
                disabled={passage.isFetching}
                onPress={() => router.push({ pathname: "/report-evidence/correction", params })}
              >
                <Typography>{t("mobile.chat.evidence.request")}</Typography>
              </SettingsRow>
            ) : null}
          </SettingsSection>
        </>
      ) : (
        <EvidenceReadState
          serverId={params.serverId}
          read={passage}
          loading={t("mobile.chat.evidence.reading")}
          failed={t("mobile.chat.evidence.readFailed")}
        />
      )}
    </SettingsContent>
  );
}

function PassageDetails({ passage }: { passage: ReportEvidencePassage }) {
  const text = useText();
  const { t } = text;
  const source = "source" in passage ? passage.source : null;
  const excerpt = "excerpt" in passage ? passage.excerpt : null;
  return (
    <>
      <SettingsSection title={t("mobile.chat.evidence.status")} footer={t(passageMeaning(passage))}>
        <SettingsRow>
          <Typography className="font-semibold">{t(PASSAGE_STATE[passage.kind])}</Typography>
        </SettingsRow>
        {source ? (
          <SettingsRow supportingText={sourceLines(source, text)}>
            <Typography selectable>{source.name}</Typography>
          </SettingsRow>
        ) : null}
      </SettingsSection>
      {excerpt === null ? null : (
        <SettingsSection title={t("mobile.chat.evidence.excerpt")}>
          <View className="px-4 py-3" style={CODE_LAYOUT_STYLE}>
            <Typography.Code selectable className="bg-transparent p-0" style={CODE_TEXT_STYLE}>
              {excerpt}
            </Typography.Code>
          </View>
        </SettingsSection>
      )}
    </>
  );
}
