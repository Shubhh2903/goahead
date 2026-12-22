import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { ReportEvidenceList, ReportEvidencePassage } from "@openbot/contracts/team-protocol/report-evidence-v1";
import { useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Button, Typography } from "heroui-native";
import { useRef, useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import {
  type CorrectionRequest,
  correctionDraft,
  correctionTarget,
  createCorrectionSender,
} from "@/features/evidence/model/correction-request";
import { SettingsContent, SettingsNote } from "@/features/settings/components/settings-content";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceReader,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { SaveError } from "@/shared/components/save-error";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { haptics } from "@/shared/lib/haptics";
import { useSaveFailure } from "@/shared/lib/save-failure";
import { useText } from "@/shared/lib/text";

export function ReportCorrectionScreen() {
  const text = useText();
  const { serverId, attachmentId, claimId, name } = useLocalSearchParams<{
    serverId: string;
    attachmentId: string;
    claimId: string;
    name: string;
  }>();
  const queryClient = useQueryClient();
  const scope = useQueryScope();
  const readWorkspace = useMobileWorkspaceReader();
  const [request] = useState((): CorrectionRequest | null => {
    const evidence = queryClient.getQueryData<ReportEvidenceList>(
      queryKeys.reportClaims(scope, serverId, attachmentId),
    );
    const passage = queryClient.getQueryData<ReportEvidencePassage>(
      queryKeys.reportPassage(scope, serverId, attachmentId, claimId),
    );
    const claim = evidence?.claims.find((item) => item.id === claimId);
    const target = correctionTarget(evidence, readWorkspace(), serverId);
    return claim && passage && target ? { target, text: correctionDraft(name, claim.text, passage.kind, text) } : null;
  });
  return (
    <SettingsContent>
      {request ? (
        <CorrectionForm serverId={serverId} request={request} />
      ) : (
        <Typography.Paragraph align="center" className="text-text-secondary">
          {text.t("mobile.chat.evidence.gone")}
        </Typography.Paragraph>
      )}
    </SettingsContent>
  );
}

function CorrectionForm({ serverId, request }: { serverId: string; request: CorrectionRequest }) {
  const { t, errorMessage } = useText();
  const actions = useMobileWorkspaceActions();
  const [deliver] = useState(() => createCorrectionSender(serverId, request.target, actions));
  const [draft, setDraft] = useState(request.text);
  const [stage, setStage] = useState<"editing" | "sending" | "sent">("editing");
  const inFlight = useRef(false);
  const { failure, fail, clear } = useSaveFailure();
  const sending = stage === "sending";
  usePreventRemove(sending, () => undefined);

  const send = async () => {
    const message = draft.trim();
    if (!message || inFlight.current) return;
    inFlight.current = true;
    clear();
    setStage("sending");
    try {
      await deliver(message);
      setStage("sent");
      void haptics.notification("success");
      AccessibilityInfo.announceForAccessibility(t("mobile.chat.evidence.sent"));
    } catch (error) {
      setStage("editing");
      fail(error, errorMessage(error, t("mobile.chat.evidence.sendFailed")));
    } finally {
      inFlight.current = false;
    }
  };

  if (stage === "sent")
    return (
      <>
        <Typography.Paragraph align="center">{t("mobile.chat.evidence.sent")}</Typography.Paragraph>
        <Button variant="secondary" onPress={() => router.back()}>
          <Button.Label>{t("common.close")}</Button.Label>
        </Button>
      </>
    );
  return (
    <>
      <View className="gap-2">
        <SheetFormField
          label={t("mobile.chat.evidence.message")}
          appearance="soft"
          multiline
          tall
          editable={!sending}
          maxLength={INPUT_LIMITS.messageText}
          value={draft}
          onChangeText={setDraft}
        />
        <SettingsNote>
          {t(
            request.target.taskId === null
              ? "mobile.chat.evidence.recipientChat"
              : "mobile.chat.evidence.recipientThread",
          )}
        </SettingsNote>
      </View>
      <SaveError failure={failure} className="px-4" />
      <View className="gap-3">
        <Button isDisabled={sending || !draft.trim()} onPress={() => void send()}>
          <Button.Label>{t(sending ? "mobile.chat.evidence.sending" : "mobile.chat.evidence.send")}</Button.Label>
        </Button>
        <Button variant="secondary" isDisabled={sending} onPress={() => router.back()}>
          <Button.Label>{t("common.cancel")}</Button.Label>
        </Button>
      </View>
    </>
  );
}
