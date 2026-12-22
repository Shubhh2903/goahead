import {
  knownWorkflowCaseDraft,
  WORKFLOW_CASE_LIMITS,
  type WorkflowAnswerField,
  type WorkflowBranch,
  type WorkflowCase,
  type WorkflowCaseAssertion,
  type WorkflowCaseFixture,
  type WorkflowCaseTextField,
  type WorkflowGraph,
} from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import {
  Alert,
  AlertActions,
  AlertContent,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  Field,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@openbot/ui";
import { createEffect, createMemo, createSignal, createStore, createUniqueId, For, Show, untrack } from "solid-js";
import { useText } from "../../text";
import { branchName } from "./workflow-board";
import {
  caseAnswerSteps,
  caseAssertionsOf,
  caseDraft,
  caseDraftBytes,
  caseForm,
  caseFormField,
  caseFormProblem,
  caseScope,
  caseStepName,
  caseTriggerFields,
  caseTriggers,
  isCaseOutput,
  readCaseField,
  sampleTooLong,
  type WorkflowCaseAnswerNode,
  type WorkflowCaseFormProblem,
  type WorkflowCasesView,
} from "./workflow-cases";

const NOT_SET = "none";
const BRANCH_CHOICES = [NOT_SET, "yes", "no"];
const STATE_CHOICES = [NOT_SET, "reached", "skipped"];
const TEXT_FIELDS: readonly WorkflowCaseTextField[] = ["title", "body"];
const EXPECT_TEXT = {
  title: "workflow.cases.expect.title",
  body: "workflow.cases.expect.body",
} as const satisfies Record<WorkflowCaseTextField, AppTextKey>;
const STATE_TEXT = {
  none: "workflow.cases.expect.none",
  reached: "workflow.cases.expect.reached",
  skipped: "workflow.cases.expect.skipped",
} as const;
const PROBLEM_TEXT = {
  name: "workflow.cases.form.nameMissing",
  trigger: "workflow.cases.form.triggerMissing",
  field: "workflow.cases.form.fieldInvalid",
  sample: "workflow.cases.form.sampleInvalid",
  expectation: "workflow.cases.form.expectationMissing",
  counts: "workflow.cases.form.tooMany",
  size: "workflow.cases.form.tooLarge",
} as const satisfies Record<WorkflowCaseFormProblem, AppTextKey>;

const branchOf = (value: string): WorkflowBranch | undefined => (value === "yes" || value === "no" ? value : undefined);
const stateOf = (value: string) => (value === "reached" || value === "skipped" ? value : undefined);
const stateText = (value: string) => STATE_TEXT[stateOf(value) ?? "none"];

function ChoiceField(props: {
  label: string;
  options: string[];
  value: string;
  optionLabel: (value: string) => string;
  onPick: (value: string) => void;
}) {
  const labelId = createUniqueId();
  const picked = () => (props.options.includes(props.value) ? props.value : null);
  return (
    <div class="ui-field">
      <span id={labelId} class="ui-label">
        {props.label}
      </span>
      <Select<string>
        options={props.options}
        optionTextValue={(option) => props.optionLabel(option)}
        value={picked()}
        onChange={(value) => {
          if (value !== null && value !== props.value) props.onPick(value);
        }}
        itemComponent={(item) => <SelectItem item={item.item}>{props.optionLabel(item.item.rawValue)}</SelectItem>}
      >
        <SelectTrigger class="wfn-cases-select" aria-label={props.label}>
          <SelectValue<string>>{() => (picked() === null ? "" : props.optionLabel(props.value))}</SelectValue>
        </SelectTrigger>
        <SelectContent />
      </Select>
    </div>
  );
}

export function WorkflowCaseFormPanel(props: {
  view: WorkflowCasesView;
  graph: WorkflowGraph;
  entry: WorkflowCase | undefined;
  onDirty: (dirty: boolean) => void;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { t, format } = useText();
  const id = createUniqueId();
  const opened = untrack(() => props.entry);
  const caseId = opened?.id ?? crypto.randomUUID();
  const [form, setForm] = createStore(untrack(() => caseForm(props.graph, opened)));
  const [base, setBase] = createSignal<number | null>(opened?.revision ?? null);
  const [tried, setTried] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [failure, setFailure] = createSignal<string>();
  const [conflict, setConflict] = createSignal<{ current: WorkflowCase | null }>();
  let element: HTMLFormElement | undefined;

  const triggers = createMemo(() => caseTriggers(props.graph).map((node) => node.id), {
    equals: (left, right) => left.join("\n") === right.join("\n"),
  });
  const fields = createMemo(() => caseTriggerFields(props.graph, form.triggerNodeId));
  const answers = createMemo(() => caseAnswerSteps(props.graph, form.triggerNodeId));
  const outputs = createMemo(() => {
    const scope = new Set(caseScope(props.graph, form.triggerNodeId).map((node) => node.id));
    const used = new Set(form.assertions.map((assertion) => assertion.nodeId));
    return props.graph.nodes.filter((node) => isCaseOutput(node) && (scope.has(node.id) || used.has(node.id)));
  });
  const extraFields = createMemo(() => {
    const names = new Set(fields().map((field) => field.name));
    return Object.keys(form.savedFields).filter((name) => !names.has(name));
  });
  const extraFixtures = createMemo(() =>
    form.fixtures.filter(
      (fixture) => !answers().some((step) => step.id === fixture.nodeId && step.kind === fixture.kind),
    ),
  );
  const extraAssertions = createMemo(() =>
    form.assertions.filter((assertion) => !outputs().some((node) => node.id === assertion.nodeId)),
  );
  const problem = createMemo(() => caseFormProblem(form, props.graph, fields()));
  const bytes = createMemo(() => caseDraftBytes(caseDraft(form, fields())));
  const stepName = (nodeId: string) => caseStepName(t, props.graph, nodeId);
  const sampleError = (text: string) =>
    sampleTooLong(text)
      ? t("workflow.cases.form.sampleTooLong", { limit: format.number(WORKFLOW_CASE_LIMITS.sampleBytes) })
      : undefined;

  const nameError = () => {
    if (tried() && problem() === "name") return t("workflow.cases.form.nameMissing");
    return undefined;
  };
  const message = () => {
    const found = problem();
    return failure() ?? (tried() && found ? t(PROBLEM_TEXT[found]) : undefined);
  };
  const answerHint = (step: WorkflowCaseAnswerNode) => {
    if (step.fields.length === 0) return undefined;
    return t("workflow.cases.form.answerFields", { names: step.fields.map((field) => field.name).join(", ") });
  };

  const change = (apply: (draft: typeof form) => void) => {
    setForm((draft) => {
      apply(draft);
    });
    setFailure(undefined);
    props.onDirty(true);
  };
  const setFixture = (nodeId: string, next: WorkflowCaseFixture | undefined) =>
    change((draft) => {
      const index = draft.fixtures.findIndex((fixture) => fixture.nodeId === nodeId);
      if (index < 0) {
        if (next) draft.fixtures.push(next);
      } else if (next) draft.fixtures[index] = next;
      else draft.fixtures.splice(index, 1);
    });
  const sameCheck = (left: WorkflowCaseAssertion, right: WorkflowCaseAssertion) =>
    left.nodeId === right.nodeId &&
    (left.kind === "text" ? right.kind === "text" && left.field === right.field : right.kind !== "text");
  const setAssertion = (key: WorkflowCaseAssertion, next: WorkflowCaseAssertion | undefined) =>
    change((draft) => {
      const index = draft.assertions.findIndex((assertion) => sameCheck(assertion, key));
      if (index < 0) {
        if (next) draft.assertions.push(next);
      } else if (next) draft.assertions[index] = next;
      else draft.assertions.splice(index, 1);
    });
  const setState = (nodeId: string, value: string) => {
    const kind = stateOf(value);
    change((draft) => {
      const kept = draft.assertions.filter(
        (assertion) => assertion.nodeId !== nodeId || (assertion.kind === "text" && kind !== "skipped"),
      );
      draft.assertions = kind ? [...kept, { kind, nodeId }] : kept;
    });
  };
  const setText = (nodeId: string, field: WorkflowCaseTextField, expected: string | undefined) =>
    setAssertion(
      { kind: "text", nodeId, field, expected: "" },
      expected === undefined ? undefined : { kind: "text", nodeId, field, expected },
    );
  const setField = (name: string, text: string) =>
    change((draft) => {
      draft.fields[name] = text;
    });
  const answerText = (step: WorkflowCaseAnswerNode) => {
    const fixture = form.fixtures.find((candidate) => candidate.nodeId === step.id && candidate.kind === step.kind);
    return fixture === undefined ? "" : fixture.kind === "condition" ? fixture.branch : fixture.answer;
  };

  const save = async () => {
    if (saving()) return;
    setTried(true);
    setFailure(undefined);
    if (problem()) {
      requestAnimationFrame(() => element?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
      return;
    }
    const draft = knownWorkflowCaseDraft(caseDraft(form, fields()));
    setSaving(true);
    const result = await props.view.onSave({ caseId, baseRevision: base(), draft });
    setSaving(false);
    if (result.kind === "done") props.onSaved();
    else if (result.kind === "conflict") setConflict({ current: result.current });
    else if (result.kind === "failed") setFailure(result.message);
  };
  const useOther = (current: WorkflowCase) => {
    const next = caseForm(props.graph, current);
    setForm((draft) => {
      Object.assign(draft, next);
    });
    setBase(current.revision);
    setConflict(undefined);
    setTried(false);
    props.onDirty(false);
  };
  const keepMine = (current: WorkflowCase | null) => {
    setBase(current?.revision ?? null);
    setConflict(undefined);
  };
  const assertionText = (assertion: WorkflowCaseAssertion) =>
    assertion.kind === "text"
      ? t("workflow.cases.expect.equals", { field: t(EXPECT_TEXT[assertion.field]), text: assertion.expected })
      : t(stateText(assertion.kind));

  createEffect(conflict, (found) => {
    if (found) element?.querySelector<HTMLElement>("[data-case-conflict]")?.focus();
  });

  const triggerField = (field: WorkflowAnswerField) => {
    const value = () => caseFormField(form, field.name);
    const label = field.optional ? t("workflow.cases.form.optional", { name: field.name }) : field.name;
    const error = () =>
      sampleError(value()) ??
      (readCaseField(field, value()).valid ? undefined : t("workflow.cases.form.numberInvalid"));
    if (field.type === "choice" || field.type === "yes/no") {
      const options = [NOT_SET, ...(field.type === "choice" ? field.labels : ["yes", "no"])];
      return (
        <ChoiceField
          label={label}
          options={options}
          value={value() || NOT_SET}
          optionLabel={(option) =>
            option === NOT_SET
              ? t("workflow.cases.form.noValue")
              : field.type === "choice"
                ? option
                : branchName(t, option)
          }
          onPick={(option) => setField(field.name, option === NOT_SET ? "" : option)}
        />
      );
    }
    if (field.type === "list")
      return (
        <Field label={label} description={t("workflow.cases.form.listHint")} error={error()}>
          <Textarea rows={3} value={value()} onValueChange={(text) => setField(field.name, text)} />
        </Field>
      );
    const inputMode = field.type === "text" ? "text" : "decimal";
    return (
      <Field label={label} error={error()}>
        <Input value={value()} inputmode={inputMode} onValueChange={(text) => setField(field.name, text)} />
      </Field>
    );
  };

  return (
    <form
      ref={(form) => {
        element = form;
      }}
      class="wfn-cases-form"
      novalidate
      aria-labelledby={`${id}-title`}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div class="wfn-runs-scroll">
        <h3 id={`${id}-title`} class="sr-only">
          {t(opened ? "workflow.cases.form.edit" : "workflow.cases.form.add")}
        </h3>
        <Show when={conflict()} keyed>
          {(found) => (
            <Alert tone="warning" report={false} role="alert" tabindex={-1} data-case-conflict="">
              <AlertContent>
                <AlertTitle>
                  {t(found.current ? "workflow.cases.conflict.title" : "workflow.cases.conflict.removedTitle")}
                </AlertTitle>
                <Show
                  when={found.current}
                  keyed
                  fallback={<AlertDescription>{t("workflow.cases.conflict.removedBody")}</AlertDescription>}
                >
                  {(current) => <OtherVersion entry={current} graph={props.graph} assertionText={assertionText} />}
                </Show>
              </AlertContent>
              <AlertActions>
                <Show when={found.current} keyed>
                  {(current) => (
                    <Button type="button" size="sm" variant="secondary" onClick={() => useOther(current)}>
                      {t("workflow.cases.conflict.useOther")}
                    </Button>
                  )}
                </Show>
                <Button type="button" size="sm" variant="ghost" onClick={() => keepMine(found.current)}>
                  {t("workflow.cases.conflict.keepMine")}
                </Button>
              </AlertActions>
            </Alert>
          )}
        </Show>
        <p class="wfn-cases-note">{t("workflow.cases.sampleNote")}</p>
        <Field label={t("workflow.cases.form.name")} required error={nameError()}>
          <Input
            ref={(input) => {
              requestAnimationFrame(() => input.focus());
            }}
            value={form.name}
            maxlength={WORKFLOW_CASE_LIMITS.name}
            onValueChange={(name) =>
              change((draft) => {
                draft.name = name;
              })
            }
          />
        </Field>

        <section class="wfn-cases-group" aria-labelledby={`${id}-trigger`}>
          <h4 id={`${id}-trigger`} class="wfn-cases-heading">
            {t("workflow.cases.form.trigger")}
          </h4>
          <ChoiceField
            label={t("workflow.cases.form.startFrom")}
            options={triggers()}
            value={form.triggerNodeId}
            optionLabel={stepName}
            onPick={(nodeId) =>
              change((draft) => {
                draft.triggerNodeId = nodeId;
                draft.fields = {};
                draft.savedFields = {};
              })
            }
          />
          <Show when={fields().length === 0}>
            <p class="wfn-cases-note">{t("workflow.cases.form.noFields")}</p>
          </Show>
          <For each={fields()} keyed={(field) => JSON.stringify(field)}>
            {(field) => triggerField(untrack(field))}
          </For>
          <For each={extraFields()}>
            {(name) => (
              <UnusedRow
                text={t("workflow.cases.form.unusedField", { name })}
                onRemove={() =>
                  change((draft) => {
                    delete draft.savedFields[name];
                  })
                }
              />
            )}
          </For>
        </section>

        <section class="wfn-cases-group" aria-labelledby={`${id}-answers`}>
          <h4 id={`${id}-answers`} class="wfn-cases-heading">
            {t("workflow.cases.form.answers")}
          </h4>
          <Show when={answers().length === 0 && extraFixtures().length === 0}>
            <p class="wfn-cases-note">{t("workflow.cases.form.noAnswers")}</p>
          </Show>
          <For each={answers()} keyed={(step) => `${step.kind}:${step.id}`}>
            {(step) => (
              <Show
                when={step().kind === "condition"}
                fallback={
                  <Field
                    label={stepName(step().id)}
                    description={answerHint(step())}
                    error={sampleError(answerText(step()))}
                  >
                    <Textarea
                      rows={3}
                      value={answerText(step())}
                      onValueChange={(answer) => {
                        const { id: nodeId, kind } = step();
                        if (kind !== "condition") setFixture(nodeId, answer ? { kind, nodeId, answer } : undefined);
                      }}
                    />
                  </Field>
                }
              >
                <ChoiceField
                  label={stepName(step().id)}
                  options={BRANCH_CHOICES}
                  value={answerText(step()) || NOT_SET}
                  optionLabel={(option) =>
                    option === NOT_SET ? t("workflow.cases.form.noValue") : branchName(t, option)
                  }
                  onPick={(option) => {
                    const branch = branchOf(option);
                    const nodeId = step().id;
                    setFixture(nodeId, branch ? { kind: "condition", nodeId, branch } : undefined);
                  }}
                />
              </Show>
            )}
          </For>
          <For each={extraFixtures()} keyed={(fixture) => fixture.nodeId}>
            {(fixture) => (
              <UnusedRow
                text={t("workflow.cases.form.unusedAnswer", { step: stepName(fixture().nodeId) })}
                onRemove={() => setFixture(fixture().nodeId, undefined)}
              />
            )}
          </For>
        </section>

        <section class="wfn-cases-group" aria-labelledby={`${id}-expect`}>
          <h4 id={`${id}-expect`} class="wfn-cases-heading">
            {t("workflow.cases.form.expectations")}
          </h4>
          <Show when={outputs().length === 0}>
            <p class="wfn-cases-note">{t("workflow.cases.form.noOutputs")}</p>
          </Show>
          <For each={outputs()} keyed={(node) => node.id}>
            {(node) => {
              const expected = createMemo(() => caseAssertionsOf(form.assertions, node().id));
              return (
                <fieldset class="wfn-cases-output">
                  <legend class="sr-only">{stepName(node().id)}</legend>
                  <ChoiceField
                    label={stepName(node().id)}
                    options={STATE_CHOICES}
                    value={expected().state}
                    optionLabel={(option) => t(stateText(option))}
                    onPick={(value) => setState(node().id, value)}
                  />
                  <For each={TEXT_FIELDS}>
                    {(field) => (
                      <Show when={expected().state !== "skipped" || expected()[field] !== undefined}>
                        <ExpectedText
                          label={t("workflow.cases.expect.is", { field: t(EXPECT_TEXT[field]) })}
                          multiline={field === "body"}
                          value={expected()[field]}
                          error={sampleError(expected()[field] ?? "")}
                          onChange={(text) => setText(node().id, field, text)}
                        />
                      </Show>
                    )}
                  </For>
                </fieldset>
              );
            }}
          </For>
          <For each={extraAssertions()}>
            {(assertion) => (
              <UnusedRow
                text={t("workflow.cases.form.unusedExpectation", {
                  step: stepName(assertion.nodeId),
                  expectation: assertionText(assertion),
                })}
                onRemove={() => setAssertion({ ...assertion }, undefined)}
              />
            )}
          </For>
        </section>
      </div>

      <footer class="wfn-cases-foot">
        <p class="wfn-cases-note">
          {t("workflow.cases.form.limits", {
            answers: format.number(form.fixtures.length),
            answerLimit: format.number(WORKFLOW_CASE_LIMITS.fixtures),
            expectations: format.number(form.assertions.length),
            expectationLimit: format.number(WORKFLOW_CASE_LIMITS.assertions),
            size: format.number(bytes()),
            sizeLimit: format.number(WORKFLOW_CASE_LIMITS.caseBytes),
            textLimit: format.number(WORKFLOW_CASE_LIMITS.sampleBytes),
          })}
        </p>
        <div role="alert">
          <Show when={message()}>
            <p class="ui-field-error">{message()}</p>
          </Show>
        </div>
        <div class="wfn-cases-actions">
          <Button type="button" variant="ghost" size="sm" onClick={() => props.onCancel()}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" size="sm" loading={saving()} disabled={conflict() !== undefined}>
            {t("workflow.cases.form.save")}
          </Button>
        </div>
      </footer>
    </form>
  );
}

function UnusedRow(props: { text: string; onRemove: () => void }) {
  const { t } = useText();
  return (
    <div class="wfn-cases-unused">
      <span>{props.text}</span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        aria-label={t("workflow.cases.form.removeUnused", { name: props.text })}
        onClick={() => props.onRemove()}
      >
        {t("common.remove")}
      </Button>
    </div>
  );
}

function ExpectedText(props: {
  label: string;
  multiline: boolean;
  value: string | undefined;
  error: string | undefined;
  onChange: (text: string | undefined) => void;
}) {
  const id = createUniqueId();
  const on = createMemo(() => props.value !== undefined);
  return (
    <div class="wfn-cases-expected">
      <label class="wfn-cases-toggle" for={id}>
        <Checkbox
          id={id}
          checked={on()}
          onChange={(event) => props.onChange(event.currentTarget.checked ? "" : undefined)}
        />
        <span>{props.label}</span>
      </label>
      <Show when={on()}>
        <Show
          when={props.multiline}
          fallback={
            <Input
              size="sm"
              aria-label={props.label}
              invalid={props.error !== undefined}
              value={props.value ?? ""}
              onValueChange={(text) => props.onChange(text)}
            />
          }
        >
          <Textarea
            rows={3}
            aria-label={props.label}
            invalid={props.error !== undefined}
            value={props.value ?? ""}
            onValueChange={(text) => props.onChange(text)}
          />
        </Show>
        <Show when={props.error}>
          <p class="ui-field-error" role="alert">
            {props.error}
          </p>
        </Show>
      </Show>
    </div>
  );
}

function OtherVersion(props: {
  entry: WorkflowCase;
  graph: WorkflowGraph;
  assertionText: (assertion: WorkflowCaseAssertion) => string;
}) {
  const { t } = useText();
  const stepName = (nodeId: string) => caseStepName(t, props.graph, nodeId);
  return (
    <dl class="wfn-cases-facts">
      <dt>{t("workflow.cases.form.name")}</dt>
      <dd>{props.entry.name}</dd>
      <dt>{t("workflow.cases.form.startFrom")}</dt>
      <dd>{stepName(props.entry.triggerNodeId)}</dd>
      <For each={Object.entries(props.entry.triggerFields)}>
        {([name, value]) => (
          <>
            <dt>{name}</dt>
            <dd>{Array.isArray(value) ? value.join(", ") : String(value)}</dd>
          </>
        )}
      </For>
      <For each={props.entry.fixtures}>
        {(fixture) => (
          <>
            <dt>{stepName(fixture.nodeId)}</dt>
            <dd>{fixture.kind === "condition" ? branchName(t, fixture.branch) : fixture.answer}</dd>
          </>
        )}
      </For>
      <For each={props.entry.assertions}>
        {(assertion) => (
          <>
            <dt>{stepName(assertion.nodeId)}</dt>
            <dd>{props.assertionText(assertion)}</dd>
          </>
        )}
      </For>
    </dl>
  );
}
