import type { WorkflowCase, WorkflowCaseAssertion, WorkflowCaseAssertionResult } from "@openbot/contracts/ipc";
import { router, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import {
  CaseOutcome,
  CasesUnavailable,
  CheckCasesSection,
  caseProblemText,
  expectationText,
  failedExpectationText,
} from "@/features/workflows/components/workflow-case-parts";
import { failureReason } from "@/features/workflows/model/failure-reason";
import { useWorkflowCases } from "@/features/workflows/model/use-workflow-cases";
import { useWorkflowCommands } from "@/features/workflows/model/use-workflow-commands";
import { showWorkflowFailure } from "@/features/workflows/model/use-workflow-step-actions";
import { caseStepNames, fieldValueText, shownCaseResult } from "@/features/workflows/model/workflow-cases";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { LargeTitleScrollView } from "@/shared/components/large-title";
import { LoadFailedView } from "@/shared/components/states/state-views";
import { haptics } from "@/shared/lib/haptics";
import { showConfirmSheet } from "@/shared/lib/state-feedback";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

export function WorkflowCaseScreen() {
  const { serverId, workflowId, caseId } = useLocalSearchParams<{
    serverId: string;
    workflowId: string;
    caseId: string;
  }>();
  return (
    <WorkflowCaseDetail
      key={`${serverId}:${workflowId}:${caseId}`}
      serverId={serverId}
      workflowId={workflowId}
      caseId={caseId}
    />
  );
}

function LabeledText({ label, text }: { label: string; text: string }) {
  return (
    <View className="gap-0.5">
      <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
        {label}
      </Typography.Paragraph>
      <Typography.Paragraph style={typeScale.preview}>{text}</Typography.Paragraph>
    </View>
  );
}

function ShowStepRow({ step, onPress }: { step: string; onPress: () => void }) {
  const { t } = useText();
  return (
    <SettingsRow accessibilityLabel={t("mobile.workflow.cases.showStepNamed", { step })} onPress={onPress}>
      <Typography.Paragraph className="text-accent-text">{t("mobile.workflow.cases.showStep")}</Typography.Paragraph>
    </SettingsRow>
  );
}

function ExpectationSection({
  assertion,
  result,
  stepName,
  onShowStep,
}: {
  assertion: WorkflowCaseAssertion;
  result: WorkflowCaseAssertionResult | undefined;
  stepName: (nodeId: string) => string;
  onShowStep: (() => void) | undefined;
}) {
  const { t } = useText();
  const actual = !result
    ? null
    : !result.reached
      ? t("mobile.workflow.cases.actual.skipped")
      : assertion.kind === "text"
        ? result.actual || t("mobile.workflow.cases.emptyText")
        : t("mobile.workflow.cases.actual.reached");
  const expected =
    assertion.kind === "text"
      ? assertion.expected || t("mobile.workflow.cases.emptyText")
      : t(
          assertion.kind === "reached"
            ? "mobile.workflow.cases.actual.reached"
            : "mobile.workflow.cases.actual.skipped",
        );
  return (
    <SettingsSection>
      <SettingsRow disclosure={false}>
        <Typography.Paragraph className="font-medium">{expectationText(assertion, stepName, t)}</Typography.Paragraph>
        {result ? <CaseOutcome outcome={result.passed ? "passed" : "failed"} outdated={false} /> : null}
        {result && !result.passed ? (
          <Typography.Paragraph style={typeScale.preview}>
            {failedExpectationText(assertion, result, stepName, t)}
          </Typography.Paragraph>
        ) : null}
        <LabeledText label={t("mobile.workflow.cases.expected")} text={expected} />
        {actual === null ? null : <LabeledText label={t("mobile.workflow.cases.actual")} text={actual} />}
        {result?.truncated ? (
          <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
            {t("mobile.workflow.cases.truncated")}
          </Typography.Paragraph>
        ) : null}
      </SettingsRow>
      {onShowStep ? <ShowStepRow step={stepName(assertion.nodeId)} onPress={onShowStep} /> : null}
    </SettingsSection>
  );
}

function WorkflowCaseDetail({
  serverId,
  workflowId,
  caseId,
}: {
  serverId: string;
  workflowId: string;
  caseId: string;
}) {
  const { t, errorMessage } = useText();
  const workflowCases = useWorkflowCases(serverId, workflowId);
  const commands = useWorkflowCommands(serverId);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const [removing, setRemoving] = useState(false);
  const shownOnScreen = useRef(true);
  useEffect(() => {
    shownOnScreen.current = true;
    return () => {
      shownOnScreen.current = false;
    };
  }, []);
  const { access, detail, cases, error, evaluation } = workflowCases;
  const workflow = detail.data;
  const entry = cases?.find((item) => item.id === caseId);

  const remove = async (target: WorkflowCase) => {
    setRemoving(true);
    try {
      const result = await workflowCases.remove({ workflowId, caseId: target.id, baseRevision: target.revision });
      if (!shownOnScreen.current) return;
      if (result.kind === "conflict" && result.current) {
        void haptics.notification("warning");
        showConfirmSheet(t("mobile.workflow.cases.conflict.title"), t("mobile.workflow.cases.conflict.removeBody"));
        return;
      }
      router.back();
    } catch (cause) {
      if (shownOnScreen.current) showWorkflowFailure(cause, "mobile.workflow.cases.removeFailed");
    } finally {
      setRemoving(false);
    }
  };
  const confirmRemove = (target: WorkflowCase) =>
    showConfirmSheet(
      t("mobile.workflow.cases.removeTitle", { name: target.name }),
      t("mobile.workflow.cases.removeBody"),
      [
        { text: t("common.cancel"), style: "cancel" },
        { text: t("mobile.workflow.cases.remove"), style: "destructive", onPress: () => void remove(target) },
      ],
    );

  if (access !== "enabled" || error || !workflow || !entry)
    return (
      <LargeTitleScrollView
        title={t("mobile.workflow.cases.one")}
        caption={workflow?.summary.title}
        contentContainerClassName="gap-7 px-4 pt-3"
      >
        {access !== "enabled" ? (
          <CasesUnavailable serverId={serverId} />
        ) : error || (!workflow && detail.isError) ? (
          <LoadFailedView
            title={t("mobile.workflow.cases.loadFailed")}
            message={failureReason({ errorMessage }, error ?? detail.error, t("mobile.workflow.cases.loadFailed"))}
            error={error ?? detail.error}
            retrying={workflowCases.loading || detail.isFetching}
            onRetry={() => {
              workflowCases.reload();
              void detail.refetch();
            }}
          />
        ) : (
          <Typography.Paragraph className="px-1 text-text-secondary" style={typeScale.preview}>
            {t(cases && workflow ? "mobile.workflow.cases.gone" : "mobile.workflow.list.loading")}
          </Typography.Paragraph>
        )}
      </LargeTitleScrollView>
    );

  const stepIds = new Set(workflow.graph.nodes.map((node) => node.id));
  const stepName = caseStepNames(
    workflow.graph,
    agents.filter((agent) => agent.serverId === serverId),
    t,
  );
  const showStep = (nodeId: string) => (stepIds.has(nodeId) ? () => commands.showStep(workflowId, nodeId) : undefined);
  const shown = shownCaseResult(entry, evaluation, workflow.revision);
  const result = shown?.sameCase ? shown.result : null;
  const problem = result?.problem ?? null;
  const showProblemStep = problem?.nodeId ? showStep(problem.nodeId) : undefined;
  const answers = new Map(entry.fixtures.map((fixture) => [fixture.nodeId, fixture]));
  const fields = Object.entries(entry.triggerFields);
  const answerText = (nodeId: string) => {
    const fixture = answers.get(nodeId);
    if (!fixture) return "";
    if (fixture.kind === "condition")
      return t(fixture.branch === "yes" ? "mobile.workflow.cases.yes" : "mobile.workflow.cases.no");
    return fixture.answer || t("mobile.workflow.cases.emptyText");
  };

  return (
    <LargeTitleScrollView
      title={entry.name}
      caption={workflow.summary.title}
      contentContainerClassName="gap-7 px-4 pt-3"
    >
      <SettingsSection title={t("mobile.workflow.cases.result")}>
        <SettingsRow disclosure={false}>
          {shown ? (
            <CaseOutcome outcome={shown.result.outcome} outdated={shown.outdated} />
          ) : (
            <Typography.Paragraph className="text-grouped-secondary">
              {t("mobile.workflow.cases.notChecked")}
            </Typography.Paragraph>
          )}
          {problem ? <Typography.Paragraph>{caseProblemText(problem, stepName, t)}</Typography.Paragraph> : null}
          {shown?.outdated ? (
            <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
              {t("mobile.workflow.cases.outdatedHint")}
            </Typography.Paragraph>
          ) : null}
        </SettingsRow>
        {problem?.nodeId && showProblemStep ? (
          <ShowStepRow step={stepName(problem.nodeId)} onPress={showProblemStep} />
        ) : null}
      </SettingsSection>
      <CheckCasesSection cases={workflowCases} />
      <View className="gap-3">
        <Typography type="body-xs" className="px-4 text-grouped-secondary" accessibilityRole="header">
          {t("mobile.workflow.cases.expectations")}
        </Typography>
        {entry.assertions.map((assertion, index) => (
          <ExpectationSection
            key={`${assertion.nodeId}:${assertion.kind === "text" ? assertion.field : "state"}`}
            assertion={assertion}
            result={result?.assertions[index]}
            stepName={stepName}
            onShowStep={showStep(assertion.nodeId)}
          />
        ))}
      </View>
      {result && result.path.length > 0 ? (
        <SettingsSection title={t("mobile.workflow.cases.path")}>
          {result.path.map((step) => (
            <SettingsRow key={step.nodeId} disclosure={false}>
              <Typography.Paragraph>{stepName(step.nodeId)}</Typography.Paragraph>
              <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                {t(
                  step.state === "skipped"
                    ? "mobile.workflow.cases.pathSkipped"
                    : step.branch === "yes"
                      ? "mobile.workflow.cases.pathYes"
                      : step.branch === "no"
                        ? "mobile.workflow.cases.pathNo"
                        : "mobile.workflow.cases.pathReached",
                )}
              </Typography.Paragraph>
              {step.supplied ? (
                <LabeledText label={t("mobile.workflow.cases.supplied")} text={answerText(step.nodeId)} />
              ) : null}
            </SettingsRow>
          ))}
        </SettingsSection>
      ) : null}
      <SettingsSection title={t("mobile.workflow.cases.sampleData")} footer={t("mobile.workflow.cases.sampleNote")}>
        <SettingsRow disclosure={false}>
          <LabeledText label={t("mobile.workflow.detail.trigger")} text={stepName(entry.triggerNodeId)} />
        </SettingsRow>
        {fields.map(([name, value]) => (
          <SettingsRow key={`field:${name}`} disclosure={false}>
            <LabeledText label={name} text={fieldValueText(value, t)} />
          </SettingsRow>
        ))}
        {entry.fixtures.map((fixture) => (
          <SettingsRow key={`answer:${fixture.nodeId}`} disclosure={false}>
            <LabeledText label={stepName(fixture.nodeId)} text={answerText(fixture.nodeId)} />
          </SettingsRow>
        ))}
      </SettingsSection>
      <SettingsSection>
        <SettingsRow disabled={removing} onPress={() => commands.editCase(workflowId, entry.id)}>
          <Typography.Paragraph>{t("mobile.workflow.cases.edit")}</Typography.Paragraph>
        </SettingsRow>
        <SettingsRow disclosure={false} disabled={removing} onPress={() => confirmRemove(entry)}>
          <Typography.Paragraph className="text-danger-text">{t("mobile.workflow.cases.remove")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
    </LargeTitleScrollView>
  );
}
