import {
  canAdministerServer,
  type WorkflowCaseAssertion,
  type WorkflowCaseAssertionResult,
  type WorkflowCaseEvaluation,
  type WorkflowCaseOutcome,
  type WorkflowCaseProblem,
} from "@openbot/contracts/ipc";
import type { MobileTranslate } from "@openbot/i18n/mobile";
import { Typography } from "heroui-native";
import { AccessibilityInfo, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { ServerUnavailableView } from "@/features/servers/components/server-unavailable-view";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import type { useWorkflowCases } from "@/features/workflows/model/use-workflow-cases";
import { CASE_OUTCOME_LABEL, CASE_PROBLEM_LABEL, evaluationOutdated } from "@/features/workflows/model/workflow-cases";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { RetryLine } from "@/shared/components/states/state-views";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { CircleAlert, CircleCheck, CircleX, Clock, type OpenBotIcon } from "@/shared/ui/icons";

type WorkflowCases = ReturnType<typeof useWorkflowCases>;

interface OutcomeStyle {
  icon: OpenBotIcon;
  tone: string;
  color: string;
}

const OUTCOME_STYLE = {
  passed: { icon: CircleCheck, tone: "text-success-text", color: "--openbot-success-text" },
  failed: { icon: CircleX, tone: "text-danger-text", color: "--openbot-danger-text" },
  incomplete: { icon: CircleAlert, tone: "text-warning-text", color: "--openbot-warning-text" },
} as const satisfies Record<WorkflowCaseOutcome, OutcomeStyle>;

const OUTDATED_STYLE: OutcomeStyle = {
  icon: Clock,
  tone: "text-grouped-secondary",
  color: "--openbot-text-grouped-secondary",
};

const STEP_IS_GONE: ReadonlySet<WorkflowCaseProblem["reason"]> = new Set(["trigger-missing", "step-missing"]);

export function CaseOutcome({ outcome, outdated }: { outcome: WorkflowCaseOutcome; outdated: boolean }) {
  const { t } = useText();
  const { icon: Icon, tone, color } = outdated ? OUTDATED_STYLE : OUTCOME_STYLE[outcome];
  const iconColor = String(useCSSVariable(color));
  const label = t(CASE_OUTCOME_LABEL[outcome]);
  return (
    <View className="flex-row items-center gap-1.5">
      <Icon color={iconColor} size={16} />
      <Typography.Paragraph className={`shrink font-medium ${tone}`} style={typeScale.preview}>
        {outdated ? t("mobile.workflow.cases.outdated", { outcome: label }) : label}
      </Typography.Paragraph>
    </View>
  );
}

export function caseProblemText(
  problem: WorkflowCaseProblem,
  stepName: (nodeId: string) => string,
  t: MobileTranslate,
): string {
  return [
    t(CASE_PROBLEM_LABEL[problem.reason]),
    ...(problem.nodeId && !STEP_IS_GONE.has(problem.reason)
      ? [t("mobile.workflow.cases.problem.step", { step: stepName(problem.nodeId) })]
      : []),
    ...(problem.names ? [t("mobile.workflow.cases.problem.names", { names: problem.names })] : []),
  ].join(" ");
}

export function expectationText(
  assertion: WorkflowCaseAssertion,
  stepName: (nodeId: string) => string,
  t: MobileTranslate,
): string {
  const step = stepName(assertion.nodeId);
  if (assertion.kind !== "text")
    return t(
      assertion.kind === "reached" ? "mobile.workflow.cases.expect.reached" : "mobile.workflow.cases.expect.skipped",
      { step },
    );
  return t(assertion.field === "title" ? "mobile.workflow.cases.expect.title" : "mobile.workflow.cases.expect.body", {
    step,
  });
}

export function failedExpectationText(
  assertion: WorkflowCaseAssertion,
  result: WorkflowCaseAssertionResult,
  stepName: (nodeId: string) => string,
  t: MobileTranslate,
): string {
  const step = stepName(assertion.nodeId);
  if (!result.reached) return t("mobile.workflow.cases.reason.notReached", { step });
  if (assertion.kind !== "text") return t("mobile.workflow.cases.reason.reached", { step });
  return t(assertion.field === "title" ? "mobile.workflow.cases.reason.title" : "mobile.workflow.cases.reason.body", {
    step,
  });
}

export function caseSummary(evaluation: WorkflowCaseEvaluation, { t, format }: ReturnType<typeof useText>): string {
  if (evaluation.kind === "stale")
    return t(evaluation.reason === "graph" ? "mobile.workflow.cases.staleGraph" : "mobile.workflow.cases.staleCase");
  const count = (outcome: WorkflowCaseOutcome) =>
    format.number(evaluation.results.filter((result) => result.outcome === outcome).length);
  return t("mobile.workflow.cases.summary", {
    passed: count("passed"),
    failed: count("failed"),
    incomplete: count("incomplete"),
  });
}

export function CheckCasesSection({ cases }: { cases: WorkflowCases }) {
  const text = useText();
  const { t, errorMessage } = text;
  const { evaluation, checking, checkError } = cases;
  const outdated = evaluationOutdated(cases.cases ?? [], evaluation, cases.detail.data?.revision);
  const check = async () => {
    const result = await cases.check();
    if (result) AccessibilityInfo.announceForAccessibility(caseSummary(result, text));
  };
  return (
    <SettingsSection footer={t("mobile.workflow.cases.passNote")}>
      <SettingsRow disclosure={false} disabled={!cases.canCheck} onPress={() => void check()}>
        <Typography.Paragraph className="text-accent-text">
          {t(checking ? "mobile.workflow.cases.checking" : "mobile.workflow.cases.check")}
        </Typography.Paragraph>
      </SettingsRow>
      {checkError && !checking ? (
        <SettingsRow disclosure={false}>
          <RetryLine message={errorMessage(checkError, t("mobile.workflow.cases.checkFailed"))} />
        </SettingsRow>
      ) : evaluation && !checking ? (
        <SettingsRow disclosure={false}>
          <Typography.Paragraph>{caseSummary(evaluation, text)}</Typography.Paragraph>
          {outdated ? (
            <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
              {t("mobile.workflow.cases.outdatedHint")}
            </Typography.Paragraph>
          ) : null}
        </SettingsRow>
      ) : null}
    </SettingsSection>
  );
}

export function CasesUnavailable({ serverId }: { serverId: string }) {
  const { t } = useText();
  const server = useMobileWorkspaceSelector((workspace) => workspace.servers.find((item) => item.id === serverId));
  if (!showsOnline(server))
    return <ServerUnavailableView serverId={serverId} cause="offline" message={t("mobile.workflow.cases.offline")} />;
  return canAdministerServer(server?.role) ? (
    <ServerUnavailableView serverId={serverId} cause="update" message={t("mobile.workflow.cases.unsupported")} />
  ) : (
    <ServerUnavailableView serverId={serverId} cause="permission" message={t("mobile.workflow.cases.adminOnly")} />
  );
}
