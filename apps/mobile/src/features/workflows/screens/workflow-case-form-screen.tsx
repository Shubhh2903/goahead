import {
  WORKFLOW_CASE_LIMITS,
  WORKFLOW_CASE_TEXT_FIELDS,
  type WorkflowAnswerField,
  type WorkflowCase,
  type WorkflowCaseSaveResult,
  type WorkflowGraph,
  type WorkflowNode,
  workflowAnswerFieldsOf,
} from "@openbot/contracts/ipc";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useUniwind } from "uniwind";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { CasesUnavailable } from "@/features/workflows/components/workflow-case-parts";
import { failureReason } from "@/features/workflows/model/failure-reason";
import { useWorkflowCases } from "@/features/workflows/model/use-workflow-cases";
import {
  type CaseForm,
  type CaseReach,
  caseForm,
  caseFormDraft,
  caseFormValue,
  caseStepNames,
  caseSteps,
  caseTriggers,
  changeField,
  declaredFields,
  expectedText,
  newCaseForm,
  reachOf,
  sampleText,
  setDeclaredField,
  setExpectedText,
  setReach,
  setSample,
} from "@/features/workflows/model/workflow-cases";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { SaveError } from "@/shared/components/save-error";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { LoadFailedView } from "@/shared/components/states/state-views";
import { haptics } from "@/shared/lib/haptics";
import { showConfirmSheet } from "@/shared/lib/state-feedback";
import { useText } from "@/shared/lib/text";
import { useDiscardGuard } from "@/shared/lib/use-discard-guard";

const TEXT_FIELD_LABEL = {
  title: { check: "mobile.workflow.cases.form.checkTitle", expected: "mobile.workflow.cases.form.expectedTitle" },
  body: { check: "mobile.workflow.cases.form.checkBody", expected: "mobile.workflow.cases.form.expectedBody" },
} as const;

type WorkflowCases = ReturnType<typeof useWorkflowCases>;
type ChangeForm = (update: (form: CaseForm) => CaseForm) => void;

interface OpenedCase {
  entry: WorkflowCase | null;
  graph: WorkflowGraph;
}

export function WorkflowCaseFormScreen() {
  const { serverId, workflowId, caseId } = useLocalSearchParams<{
    serverId: string;
    workflowId: string;
    caseId?: string;
  }>();
  return (
    <WorkflowCaseFormLoader
      key={`${serverId}:${workflowId}:${caseId ?? ""}`}
      serverId={serverId}
      workflowId={workflowId}
      caseId={caseId}
    />
  );
}

function WorkflowCaseFormLoader({
  serverId,
  workflowId,
  caseId,
}: {
  serverId: string;
  workflowId: string;
  caseId: string | undefined;
}) {
  const { t, errorMessage } = useText();
  const workflowCases = useWorkflowCases(serverId, workflowId);
  const { access, detail, cases, error } = workflowCases;
  const [opened, setOpened] = useState<OpenedCase | null>(null);
  const graph = detail.data?.graph;
  const entry = caseId ? cases?.find((item) => item.id === caseId) : null;

  if (access === "hidden" && opened) setOpened(null);
  else if (access === "enabled" && !opened && cases && graph && entry !== undefined) setOpened({ entry, graph });

  if (opened && access !== "hidden")
    return (
      <WorkflowCaseFormFields
        serverId={serverId}
        workflowId={workflowId}
        entry={opened.entry}
        graph={graph ?? opened.graph}
        workflowCases={workflowCases}
      />
    );
  const failure = error ?? (graph ? null : detail.error);
  return (
    <SettingsContent>
      {access !== "enabled" ? (
        <CasesUnavailable serverId={serverId} />
      ) : failure ? (
        <LoadFailedView
          title={t("mobile.workflow.cases.loadFailed")}
          message={failureReason({ errorMessage }, failure, t("mobile.workflow.cases.loadFailed"))}
          error={failure}
          retrying={workflowCases.loading || detail.isFetching}
          onRetry={() => {
            workflowCases.reload();
            void detail.refetch();
          }}
        />
      ) : (
        <SettingsNote>{t(cases && graph ? "mobile.workflow.cases.gone" : "mobile.workflow.list.loading")}</SettingsNote>
      )}
    </SettingsContent>
  );
}

function WorkflowCaseFormFields({
  serverId,
  workflowId,
  entry,
  graph,
  workflowCases,
}: {
  serverId: string;
  workflowId: string;
  entry: WorkflowCase | null;
  graph: WorkflowGraph;
  workflowCases: WorkflowCases;
}) {
  const { t, errorMessage } = useText();
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const [caseId] = useState(() => entry?.id ?? Crypto.randomUUID());
  const [baseRevision, setBaseRevision] = useState(entry?.revision ?? null);
  const [form, setForm] = useState(() => (entry ? caseForm(entry) : newCaseForm(graph)));
  const [savedValue, setSavedValue] = useState(() => caseFormValue(form));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  useEffect(() => {
    if (saved) router.back();
  }, [saved]);

  const changed = caseFormValue(form) !== savedValue;
  const checked = caseFormDraft(form, t);
  const problem = "problem" in checked ? checked.problem : null;
  const online = workflowCases.access === "enabled";
  useDiscardGuard(!saved && changed, { busy: () => saving });

  const change: ChangeForm = (update) => {
    if (!saving) setForm(update);
  };
  const stepName = caseStepNames(
    graph,
    agents.filter((agent) => agent.serverId === serverId),
    t,
  );

  const save = async (base: number | null) => {
    if (!open.current || "problem" in checked) return;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await workflowCases.save({ workflowId, caseId, baseRevision: base, draft: checked.draft });
      if (!open.current) return;
      if (result.kind === "saved") {
        void haptics.notification("success");
        setSaved(true);
      } else askAboutConflict(result);
    } catch (cause) {
      if (!open.current) return;
      void haptics.notification("error");
      setSaveError(cause);
    } finally {
      setSaving(false);
    }
  };

  const askAboutConflict = ({ current }: Extract<WorkflowCaseSaveResult, { kind: "conflict" }>) => {
    if (!current) {
      showConfirmSheet(t("mobile.workflow.cases.conflict.goneTitle"), t("mobile.workflow.cases.conflict.goneBody"), [
        { text: t("mobile.agent.discard.keepEditing"), style: "cancel" },
        { text: t("mobile.workflow.cases.conflict.saveAgain"), onPress: () => void save(null) },
      ]);
      return;
    }
    const theirs = caseForm(current);
    if (caseFormValue(theirs) === caseFormValue(form)) {
      setSaved(true);
      return;
    }
    showConfirmSheet(t("mobile.workflow.cases.conflict.title"), t("mobile.workflow.cases.conflict.body"), [
      { text: t("mobile.agent.discard.keepEditing"), style: "cancel" },
      { text: t("mobile.workflow.conflict.keepMine"), onPress: () => void save(current.revision) },
      {
        text: t("mobile.workflow.conflict.loadSaved"),
        style: "destructive",
        onPress: () => {
          if (!open.current) return;
          setForm(theirs);
          setSavedValue(caseFormValue(theirs));
          setBaseRevision(current.revision);
        },
      },
    ]);
  };

  return (
    <SettingsContent>
      <SheetSaveAction
        dirty={changed}
        canSave={!problem && online}
        pending={saving}
        label={t("mobile.workflow.cases.form.save")}
        onSave={() => void save(baseRevision)}
      />
      <SettingsNote>{t("mobile.workflow.cases.sampleNote")}</SettingsNote>
      <SheetFormField
        label={t("mobile.workflow.cases.form.name")}
        value={form.name}
        maxLength={WORKFLOW_CASE_LIMITS.name}
        autoCapitalize="sentences"
        editable={!saving}
        onChangeText={(name) => change((current) => ({ ...current, name }))}
      />
      <SaveError
        error={saveError ? errorMessage(saveError, t("mobile.workflow.cases.form.saveFailed")) : null}
        cause={saveError ?? undefined}
        className="px-4"
      />
      {!online ? <SettingsNote>{t("mobile.workflow.cases.form.offline")}</SettingsNote> : null}
      {changed && problem ? <SettingsNote>{problem}</SettingsNote> : null}
      <TriggerFields graph={graph} form={form} change={change} stepName={stepName} />
      <SampleAnswers graph={graph} form={form} change={change} stepName={stepName} />
      <Expectations graph={graph} form={form} change={change} stepName={stepName} />
    </SettingsContent>
  );
}

interface FormPartProps {
  graph: WorkflowGraph;
  form: CaseForm;
  change: ChangeForm;
  stepName: (nodeId: string) => string;
}

function RemoveRow({ label, onPress }: { label: string; onPress: () => void }) {
  const { t } = useText();
  return (
    <SettingsRow
      disclosure={false}
      accessibilityLabel={t("mobile.workflow.cases.form.removeNamed", { name: label })}
      onPress={onPress}
    >
      <Typography.Paragraph className="text-danger-text">{t("common.remove")}</Typography.Paragraph>
    </SettingsRow>
  );
}

function TriggerFields({ graph, form, change, stepName }: FormPartProps) {
  const { t } = useText();
  const { theme } = useUniwind();
  const triggers = caseTriggers(graph);
  const known = triggers.some((trigger) => trigger.id === form.triggerNodeId);
  const declared = declaredFields(graph, form.triggerNodeId);
  const names = new Set(declared.map((field) => field.name));
  const own = form.fields.filter((field) => !names.has(field.name) || field.key.startsWith("own:"));
  return (
    <>
      <SettingsSection
        title={t("mobile.workflow.detail.trigger")}
        footer={triggers.length === 0 ? t("mobile.workflow.cases.form.noTrigger") : undefined}
      >
        <SettingsRow
          trailing={
            <SettingsPicker<string>
              value={form.triggerNodeId}
              enabled={triggers.length > 0}
              dark={theme === "dark"}
              label={t("mobile.workflow.detail.trigger")}
              options={[
                ...(known
                  ? []
                  : [
                      {
                        value: form.triggerNodeId,
                        label: form.triggerNodeId
                          ? stepName(form.triggerNodeId)
                          : t("mobile.workflow.cases.form.notSet"),
                      },
                    ]),
                ...triggers.map((trigger) => ({ value: trigger.id, label: stepName(trigger.id) })),
              ]}
              onChange={(triggerNodeId) => change((current) => ({ ...current, triggerNodeId }))}
            />
          }
        >
          <Typography.Paragraph>{t("mobile.workflow.cases.form.startsWith")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
      {declared.map((field) => (
        <DeclaredField key={field.name} field={field} form={form} change={change} />
      ))}
      {own.map((field) => (
        <View key={field.key} className="gap-3">
          <SheetFormField
            label={t("mobile.workflow.cases.form.fieldName")}
            value={field.name}
            maxLength={WORKFLOW_CASE_LIMITS.triggerFieldName}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={(name) => change((current) => changeField(current, field.key, { name }))}
          />
          <SheetFormField
            label={t("mobile.workflow.cases.form.fieldValue", { name: field.name })}
            value={field.text}
            multiline={field.kind === "text" || field.kind === "list"}
            maxLength={WORKFLOW_CASE_LIMITS.sampleBytes}
            autoCapitalize="none"
            onChangeText={(text) => change((current) => changeField(current, field.key, { text }))}
          />
          <SettingsSection>
            <RemoveRow
              label={field.name}
              onPress={() =>
                change((current) => ({
                  ...current,
                  fields: current.fields.filter((item) => item.key !== field.key),
                }))
              }
            />
          </SettingsSection>
        </View>
      ))}
      {declared.length === 0 && form.fields.length < WORKFLOW_CASE_LIMITS.triggerFields ? (
        <SettingsSection footer={t("mobile.workflow.cases.form.fieldsHint")}>
          <SettingsRow
            disclosure={false}
            onPress={() =>
              change((current) => ({
                ...current,
                fields: [
                  ...current.fields,
                  { key: `own:${Crypto.randomUUID()}`, name: "", kind: "text", text: "", saved: null },
                ],
              }))
            }
          >
            <Typography.Paragraph className="text-accent-text">
              {t("mobile.workflow.cases.form.addField")}
            </Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}
    </>
  );
}

function DeclaredField({ field, form, change }: { field: WorkflowAnswerField; form: CaseForm; change: ChangeForm }) {
  const { t } = useText();
  const { theme } = useUniwind();
  const text = form.fields.find((item) => item.name === field.name)?.text ?? "";
  const set = (next: string) => change((current) => setDeclaredField(current, field, next));
  const label = field.optional ? t("mobile.workflow.cases.form.optional", { name: field.name }) : field.name;
  if (field.type === "yes/no" || field.type === "choice") {
    const options =
      field.type === "choice"
        ? field.labels.map((choice) => ({ value: choice, label: choice }))
        : [
            { value: "true", label: t("mobile.workflow.cases.yes") },
            { value: "false", label: t("mobile.workflow.cases.no") },
          ];
    const known = !text || options.some((option) => option.value === text);
    return (
      <SettingsSection>
        <SettingsRow
          trailing={
            <SettingsPicker<string>
              value={text}
              enabled
              dark={theme === "dark"}
              label={label}
              options={[
                { value: "", label: t("mobile.workflow.cases.form.notSet") },
                ...(known ? [] : [{ value: text, label: text }]),
                ...options,
              ]}
              onChange={set}
            />
          }
        >
          <Typography.Paragraph>{label}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
    );
  }
  return (
    <SheetFormField
      label={label}
      hint={field.type === "list" ? t("mobile.workflow.cases.form.listHint") : undefined}
      value={text}
      multiline={field.type === "list" || field.type === "text"}
      maxLength={WORKFLOW_CASE_LIMITS.sampleBytes}
      autoCapitalize="none"
      onChangeText={set}
    />
  );
}

function SampleAnswer({ node, form, change, stepName }: { node: WorkflowNode } & Omit<FormPartProps, "graph">) {
  const { t } = useText();
  const { theme } = useUniwind();
  const value = sampleText(form, node.id);
  const set = (text: string) => change((current) => setSample(current, node, text));
  if (node.kind === "condition")
    return (
      <SettingsSection>
        <SettingsRow
          trailing={
            <SettingsPicker<string>
              value={value}
              enabled
              dark={theme === "dark"}
              label={stepName(node.id)}
              options={[
                { value: "", label: t("mobile.workflow.cases.form.notSet") },
                { value: "yes", label: t("mobile.workflow.cases.yes") },
                { value: "no", label: t("mobile.workflow.cases.no") },
              ]}
              onChange={set}
            />
          }
        >
          <Typography.Paragraph>{stepName(node.id)}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
    );
  const names = workflowAnswerFieldsOf(node).map((field) => field.name);
  return (
    <SheetFormField
      label={stepName(node.id)}
      hint={names.length > 0 ? t("mobile.workflow.cases.form.jsonHint", { names: names.join(", ") }) : undefined}
      value={value}
      multiline
      maxLength={WORKFLOW_CASE_LIMITS.sampleBytes}
      autoCapitalize={names.length > 0 ? "none" : "sentences"}
      autoCorrect={names.length === 0}
      onChangeText={set}
    />
  );
}

function SampleAnswers({ graph, form, change, stepName }: FormPartProps) {
  const { t } = useText();
  const { answers, goneAnswers } = caseSteps(graph, form);
  if (answers.length === 0 && goneAnswers.length === 0) return null;
  const gone = new Set(goneAnswers.map((fixture) => fixture.nodeId));
  return (
    <View className="gap-3">
      <Typography type="body-xs" className="px-4 text-grouped-secondary" accessibilityRole="header">
        {t("mobile.workflow.cases.form.answers")}
      </Typography>
      <SettingsNote>{t("mobile.workflow.cases.form.answersHint")}</SettingsNote>
      {answers
        .filter((node) => !gone.has(node.id))
        .map((node) => (
          <SampleAnswer key={node.id} node={node} form={form} change={change} stepName={stepName} />
        ))}
      {goneAnswers.map((fixture) => (
        <GoneStep
          key={fixture.nodeId}
          name={stepName(fixture.nodeId)}
          onRemove={() =>
            change((current) => ({
              ...current,
              fixtures: current.fixtures.filter((item) => item.nodeId !== fixture.nodeId),
            }))
          }
        />
      ))}
    </View>
  );
}

function GoneStep({ name, onRemove }: { name: string; onRemove: () => void }) {
  const { t } = useText();
  return (
    <SettingsSection>
      <SettingsRow disclosure={false}>
        <Typography.Paragraph>{name}</Typography.Paragraph>
        <Typography.Paragraph type="body-xs" className="text-warning-text">
          {t("mobile.workflow.cases.form.goneStep")}
        </Typography.Paragraph>
      </SettingsRow>
      <RemoveRow label={name} onPress={onRemove} />
    </SettingsSection>
  );
}

function OutputExpectation({ nodeId, form, change, stepName }: { nodeId: string } & Omit<FormPartProps, "graph">) {
  const { t } = useText();
  const { theme } = useUniwind();
  const dark = theme === "dark";
  const reach = reachOf(form, nodeId);
  const texts = WORKFLOW_CASE_TEXT_FIELDS.map((field) => ({ field, expected: expectedText(form, nodeId, field) }));
  return (
    <View className="gap-3">
      <SettingsSection title={stepName(nodeId)}>
        <SettingsRow
          trailing={
            <SettingsPicker<CaseReach>
              value={reach}
              enabled
              dark={dark}
              label={t("mobile.workflow.cases.form.stepIs", { step: stepName(nodeId) })}
              options={[
                { value: "unchecked", label: t("mobile.workflow.cases.form.unchecked") },
                { value: "reached", label: t("mobile.workflow.cases.actual.reached") },
                { value: "skipped", label: t("mobile.workflow.cases.actual.skipped") },
              ]}
              onChange={(next) => change((current) => setReach(current, nodeId, next))}
            />
          }
        >
          <Typography.Paragraph>{t("mobile.workflow.cases.form.step")}</Typography.Paragraph>
        </SettingsRow>
        {texts.map(({ field, expected }) =>
          reach === "skipped" && expected === null ? null : (
            <SettingsRow key={field}>
              <SettingsSwitch
                value={expected !== null}
                disabled={false}
                label={t(TEXT_FIELD_LABEL[field].check)}
                dark={dark}
                onValueChange={(on) => change((current) => setExpectedText(current, nodeId, field, on ? "" : null))}
              />
            </SettingsRow>
          ),
        )}
      </SettingsSection>
      {texts.map(({ field, expected }) =>
        expected === null ? null : (
          <SheetFormField
            key={field}
            label={t(TEXT_FIELD_LABEL[field].expected)}
            hint={t("mobile.workflow.cases.form.exactHint")}
            value={expected}
            multiline
            maxLength={WORKFLOW_CASE_LIMITS.sampleBytes}
            autoCapitalize="sentences"
            onChangeText={(text) => change((current) => setExpectedText(current, nodeId, field, text))}
          />
        ),
      )}
    </View>
  );
}

function Expectations({ graph, form, change, stepName }: FormPartProps) {
  const { t } = useText();
  const { outputs, goneOutputs } = caseSteps(graph, form);
  return (
    <View className="gap-3">
      <Typography type="body-xs" className="px-4 text-grouped-secondary" accessibilityRole="header">
        {t("mobile.workflow.cases.expectations")}
      </Typography>
      <SettingsNote>
        {t(outputs.length > 0 ? "mobile.workflow.cases.form.expectationsHint" : "mobile.workflow.cases.form.noOutput")}
      </SettingsNote>
      {outputs.map((node) => (
        <OutputExpectation key={node.id} nodeId={node.id} form={form} change={change} stepName={stepName} />
      ))}
      {goneOutputs.map((nodeId) => (
        <GoneStep
          key={nodeId}
          name={stepName(nodeId)}
          onRemove={() =>
            change((current) => ({
              ...current,
              assertions: current.assertions.filter((assertion) => assertion.nodeId !== nodeId),
            }))
          }
        />
      ))}
    </View>
  );
}
