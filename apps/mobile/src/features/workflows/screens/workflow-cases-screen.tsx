import type { WorkflowCase } from "@openbot/contracts/ipc";
import { useIsFocused, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useEffect, useRef } from "react";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import {
  CaseOutcome,
  CasesUnavailable,
  CheckCasesSection,
  caseProblemText,
  failedExpectationText,
} from "@/features/workflows/components/workflow-case-parts";
import { failureReason } from "@/features/workflows/model/failure-reason";
import { useWorkflowCases } from "@/features/workflows/model/use-workflow-cases";
import { useWorkflowCommands } from "@/features/workflows/model/use-workflow-commands";
import { caseStepNames, type ShownCaseResult, shownCaseResult } from "@/features/workflows/model/workflow-cases";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { LargeTitleScrollView } from "@/shared/components/large-title";
import { LoadFailedView } from "@/shared/components/states/state-views";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

export function WorkflowCasesScreen() {
  const { serverId, workflowId } = useLocalSearchParams<{ serverId: string; workflowId: string }>();
  return <WorkflowCases key={`${serverId}:${workflowId}`} serverId={serverId} workflowId={workflowId} />;
}

function WorkflowCases({ serverId, workflowId }: { serverId: string; workflowId: string }) {
  const { t, errorMessage } = useText();
  const workflowCases = useWorkflowCases(serverId, workflowId);
  const commands = useWorkflowCommands(serverId);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const { access, detail, cases, error, evaluation, reload, refresh } = workflowCases;
  const workflow = detail.data;

  const focused = useIsFocused();
  const wasFocused = useRef(focused);
  useEffect(() => {
    const returned = focused && !wasFocused.current;
    wasFocused.current = focused;
    if (returned) refresh();
  }, [focused, refresh]);

  const stepName = workflow
    ? caseStepNames(
        workflow.graph,
        agents.filter((agent) => agent.serverId === serverId),
        t,
      )
    : () => "";
  const shownOf = (entry: WorkflowCase) => shownCaseResult(entry, evaluation, workflow?.revision);
  const reasonOf = (entry: WorkflowCase, { result, sameCase }: ShownCaseResult): string | null => {
    if (!sameCase) return null;
    if (result.problem) return caseProblemText(result.problem, stepName, t);
    const failed = result.assertions.findIndex((assertion) => !assertion.passed);
    const assertion = entry.assertions[failed];
    const actual = result.assertions[failed];
    return assertion && actual ? failedExpectationText(assertion, actual, stepName, t) : null;
  };

  return (
    <LargeTitleScrollView
      title={t("mobile.workflow.cases.title")}
      caption={workflow?.summary.title}
      contentContainerClassName="gap-7 px-4 pt-3"
    >
      {access !== "enabled" ? (
        <CasesUnavailable serverId={serverId} />
      ) : error ? (
        <LoadFailedView
          title={t("mobile.workflow.cases.loadFailed")}
          message={failureReason({ errorMessage }, error, t("mobile.workflow.cases.loadFailed"))}
          error={error}
          retrying={workflowCases.loading}
          onRetry={reload}
        />
      ) : !workflow && detail.isError ? (
        <LoadFailedView
          title={t("mobile.workflow.detail.loadFailed")}
          message={failureReason({ errorMessage }, detail.error, t("mobile.workflow.detail.loadFailed"))}
          error={detail.error}
          retrying={detail.isFetching}
          onRetry={() => void detail.refetch()}
        />
      ) : !cases || !workflow ? (
        <Typography.Paragraph className="px-1 text-text-secondary" style={typeScale.preview}>
          {t("mobile.workflow.list.loading")}
        </Typography.Paragraph>
      ) : (
        <>
          <CheckCasesSection cases={workflowCases} />
          <SettingsSection
            footer={t(workflowCases.full ? "mobile.workflow.cases.full" : "mobile.workflow.cases.sampleNote")}
          >
            {cases.length === 0 ? (
              <SettingsRow disclosure={false}>
                <Typography.Paragraph className="text-text-secondary">
                  {t("mobile.workflow.cases.empty")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}
            {cases.map((entry) => {
              const shown = shownOf(entry);
              const reason = shown ? reasonOf(entry, shown) : null;
              return (
                <SettingsRow key={entry.id} onPress={() => commands.openCase(workflowId, entry.id)}>
                  <Typography.Paragraph className="font-medium">{entry.name}</Typography.Paragraph>
                  {shown ? (
                    <CaseOutcome outcome={shown.result.outcome} outdated={shown.outdated} />
                  ) : (
                    <Typography.Paragraph className="text-grouped-secondary" style={typeScale.preview}>
                      {t("mobile.workflow.cases.notChecked")}
                    </Typography.Paragraph>
                  )}
                  {reason ? (
                    <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                      {reason}
                    </Typography.Paragraph>
                  ) : null}
                </SettingsRow>
              );
            })}
            <SettingsRow disclosure={false} disabled={workflowCases.full} onPress={() => commands.addCase(workflowId)}>
              <Typography.Paragraph className="text-accent-text">{t("mobile.workflow.cases.add")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </>
      )}
    </LargeTitleScrollView>
  );
}
