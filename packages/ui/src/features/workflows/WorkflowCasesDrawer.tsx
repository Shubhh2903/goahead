import {
  WORKFLOW_CASE_LIMITS,
  type WorkflowCase,
  type WorkflowCaseAssertion,
  type WorkflowCaseAssertionResult,
  type WorkflowCaseResult,
  type WorkflowGraph,
} from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import {
  Alert,
  AlertActions,
  AlertContent,
  AlertTitle,
  Badge,
  Button,
  ChevronDown,
  ChevronRight,
  ConfirmDialog,
  IconButton,
  ListChecks,
  Pencil,
  Plus,
  Spinner,
  Trash2,
  X,
} from "@openbot/ui";
import { createEffect, createMemo, createSignal, createUniqueId, For, onSettled, Show, untrack } from "solid-js";
import { useText } from "../../text";
import { WorkflowCaseFormPanel } from "./WorkflowCaseForm";
import { branchName } from "./workflow-board";
import {
  caseCheckOutdated,
  caseFieldText,
  caseProblemText,
  caseStatus,
  caseStepName,
  caseTriggers,
  isCaseOutput,
  type WorkflowCaseCheck,
  type WorkflowCaseNotice,
  type WorkflowCaseStatus,
  type WorkflowCasesView,
} from "./workflow-cases";

const OUTCOME_TEXT = {
  passed: "workflow.cases.outcome.passed",
  failed: "workflow.cases.outcome.failed",
  incomplete: "workflow.cases.outcome.incomplete",
  none: "workflow.cases.outcome.none",
} as const satisfies Record<WorkflowCaseStatus["outcome"], AppTextKey>;
const OUTCOME_BADGE = {
  passed: "success-light",
  failed: "destructive-light",
  incomplete: "warning-light",
  none: "secondary",
} as const;
const NOTICE_TEXT = {
  unsaved: "workflow.cases.notice.unsaved",
  graph: "workflow.cases.notice.graph",
  case: "workflow.cases.notice.case",
} as const satisfies Record<WorkflowCaseNotice, AppTextKey>;

export type LeaveWorkflowCases = (leave: () => void) => void;

export function WorkflowCasesDrawer(props: {
  view: WorkflowCasesView;
  graph: WorkflowGraph;
  revision: number;
  title: string;
  onShowStep: (nodeId: string) => void;
  onClose: () => void;
  onLeaveGuard: (guard: LeaveWorkflowCases | undefined) => void;
}) {
  const { t, format } = useText();
  const id = createUniqueId();
  const [editing, setEditing] = createSignal<{ entry: WorkflowCase | undefined }>();
  const [removing, setRemoving] = createSignal<WorkflowCase>();
  const [removeError, setRemoveError] = createSignal<string>();
  const [leaving, setLeaving] = createSignal<{ leave: () => void }>();
  const [toggled, setToggled] = createSignal<Readonly<Record<string, boolean>>>({});
  let dirty = false;
  let drawer: HTMLElement | undefined;
  let heading: HTMLHeadingElement | undefined;

  const list = () => props.view.list ?? [];
  const full = () => list().length >= WORKFLOW_CASE_LIMITS.cases;
  const blocked = createMemo((): AppTextKey | undefined => {
    if (caseTriggers(props.graph).length === 0) return "workflow.cases.needsTrigger";
    return props.graph.nodes.some(isCaseOutput) ? undefined : "workflow.cases.needsOutput";
  });
  const outdated = createMemo(() => {
    const check = props.view.check;
    return check !== undefined && caseCheckOutdated(check, list(), props.revision, props.title);
  });
  const summary = createMemo(() => {
    if (props.view.checking) return t("workflow.cases.checking");
    const check = props.view.check;
    if (!check) return undefined;
    const count = (outcome: WorkflowCaseResult["outcome"]) =>
      format.number(check.results.filter((result) => result.outcome === outcome).length);
    return t("workflow.cases.summary", {
      revision: format.number(check.revision),
      passed: count("passed"),
      failed: count("failed"),
      incomplete: count("incomplete"),
    });
  });
  const notice = () => {
    const found = props.view.notice;
    if (props.view.checkError) return props.view.checkError;
    if (found) return t(NOTICE_TEXT[found]);
    return outdated() ? t("workflow.cases.outdated") : undefined;
  };

  const guard: LeaveWorkflowCases = (leave) => {
    if (dirty) setLeaving({ leave });
    else leave();
  };
  const openForm = (entry: WorkflowCase | undefined) => {
    dirty = false;
    setEditing({ entry });
  };
  const closeForm = (focusId: string | undefined) => {
    dirty = false;
    setEditing(undefined);
    requestAnimationFrame(() => {
      const row = focusId && drawer?.querySelector<HTMLElement>(`[data-case-edit="${CSS.escape(focusId)}"]`);
      (row || heading)?.focus();
    });
  };
  const cancelForm = () => guard(() => closeForm(untrack(editing)?.entry?.id));

  const remove = async (entry: WorkflowCase) => {
    setRemoveError(undefined);
    const result = await props.view.onRemove({ caseId: entry.id, baseRevision: entry.revision });
    if (result.kind === "failed") {
      setRemoveError(result.message);
      return;
    }
    if (result.kind === "conflict" && result.current) {
      setRemoving(result.current);
      setRemoveError(t("workflow.cases.remove.changed"));
      return;
    }
    setRemoving(undefined);
    requestAnimationFrame(() => heading?.focus());
  };

  onSettled(() => {
    untrack(() => props.onLeaveGuard)(guard);
    requestAnimationFrame(() => heading?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target;
      if (target !== document.body && !(target instanceof Node && drawer?.contains(target))) return;
      if (document.querySelector("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]")) return;
      event.preventDefault();
      if (untrack(editing)) cancelForm();
      else props.onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      props.onLeaveGuard(undefined);
    };
  });

  createEffect(
    () => props.view.check,
    (check, previous) => {
      if (check !== previous) setToggled({});
    },
  );

  return (
    <aside
      ref={(element) => {
        drawer = element;
      }}
      class="wfn-runs-drawer wfn-cases-drawer"
      aria-labelledby={`${id}-title`}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <header class="wfn-runs-head wfn-runs-head-bordered">
        <h2
          ref={(element) => {
            heading = element;
          }}
          id={`${id}-title`}
          class="wfn-runs-title wfn-cases-title"
          tabindex={-1}
        >
          {t("workflow.cases.title")}
        </h2>
        <IconButton
          label={t("workflow.cases.close")}
          variant="ghost"
          size="icon-sm"
          onClick={() => guard(() => props.onClose())}
        >
          <X aria-hidden="true" />
        </IconButton>
      </header>

      <Show
        when={editing()}
        keyed
        fallback={
          <>
            <div class="wfn-cases-bar">
              <p class="wfn-cases-note">{t("workflow.cases.about")}</p>
              <p class="wfn-cases-note">{t("workflow.cases.sampleNote")}</p>
              <div class="wfn-cases-actions">
                <span class="wfn-cases-count">
                  {t("workflow.cases.count", {
                    count: format.number(list().length),
                    limit: format.number(WORKFLOW_CASE_LIMITS.cases),
                  })}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={props.view.list === undefined || full() || blocked() !== undefined}
                  onClick={() => openForm(undefined)}
                >
                  <Plus aria-hidden="true" />
                  {t("workflow.cases.add")}
                </Button>
                <Button
                  size="sm"
                  loading={props.view.checking}
                  disabled={list().length === 0}
                  onClick={() => props.view.onCheck()}
                >
                  {t("workflow.cases.check")}
                </Button>
              </div>
              <div class="wfn-cases-summary" role="status">
                <Show when={summary()}>
                  <p>{summary()}</p>
                </Show>
                <Show when={!props.view.checking && notice()}>
                  <p class="wfn-cases-outdated">{notice()}</p>
                </Show>
              </div>
            </div>
            <div class="wfn-runs-scroll">
              <Show when={props.view.error}>
                <Alert tone="danger" report={false} role="alert">
                  <AlertContent>
                    <AlertTitle>{props.view.error}</AlertTitle>
                  </AlertContent>
                  <AlertActions>
                    <Button variant="secondary" size="sm" onClick={() => props.view.onReload()}>
                      {t("common.retry")}
                    </Button>
                  </AlertActions>
                </Alert>
              </Show>
              <Show when={props.view.list === undefined && !props.view.error}>
                <Spinner label={t("common.loading")} />
              </Show>
              <Show when={props.view.list !== undefined && list().length === 0}>
                <div class="wfn-runs-empty-state">
                  <ListChecks class="wfn-runs-empty-icon" aria-hidden="true" />
                  <p class="wfn-runs-empty-title">{t("workflow.cases.empty")}</p>
                </div>
              </Show>
              <Show when={props.view.list !== undefined && blocked()} keyed>
                {(reason) => <p class="wfn-cases-note">{t(reason)}</p>}
              </Show>
              <ul class="wfn-cases-list" aria-label={t("workflow.cases.title")}>
                <For each={list()} keyed={(entry) => entry.id}>
                  {(entry) => (
                    <CaseRow
                      entry={entry()}
                      check={props.view.check}
                      status={caseStatus(props.view.check, entry(), props.revision, props.title)}
                      graph={props.graph}
                      open={toggled()[entry().id]}
                      onToggle={(open) => setToggled((current) => ({ ...current, [entry().id]: open }))}
                      onEdit={() => openForm(entry())}
                      onRemove={() => {
                        setRemoveError(undefined);
                        setRemoving(entry());
                      }}
                      onShowStep={props.onShowStep}
                    />
                  )}
                </For>
              </ul>
            </div>
          </>
        }
      >
        {(open) => (
          <WorkflowCaseFormPanel
            view={props.view}
            graph={props.graph}
            entry={open.entry}
            onDirty={(next) => {
              dirty = next;
            }}
            onCancel={cancelForm}
            onSaved={() => closeForm(open.entry?.id)}
          />
        )}
      </Show>

      <ConfirmDialog
        open={removing() !== undefined}
        initialFocus="cancel"
        title={t("workflow.cases.remove.title", { name: removing()?.name ?? "" })}
        confirmLabel={t("common.remove")}
        error={removeError()}
        onCancel={() => setRemoving(undefined)}
        onConfirm={() => {
          const entry = removing();
          return entry ? remove(entry) : undefined;
        }}
      />
      <ConfirmDialog
        open={leaving() !== undefined}
        initialFocus="cancel"
        title={t("workflow.cases.discard.title")}
        confirmLabel={t("workflow.cases.discard.confirm")}
        cancelLabel={t("workflow.cases.discard.keep")}
        onCancel={() => setLeaving(undefined)}
        onConfirm={() => {
          const leave = leaving()?.leave;
          dirty = false;
          setLeaving(undefined);
          leave?.();
        }}
      />
    </aside>
  );
}

function CaseRow(props: {
  entry: WorkflowCase;
  check: WorkflowCaseCheck | undefined;
  status: WorkflowCaseStatus;
  graph: WorkflowGraph;
  open: boolean | undefined;
  onToggle: (open: boolean) => void;
  onEdit: () => void;
  onRemove: () => void;
  onShowStep: (nodeId: string) => void;
}) {
  const { t } = useText();
  const id = createUniqueId();
  const checked = createMemo(() => {
    const check = props.check;
    const result = check?.results.find((candidate) => candidate.caseId === props.entry.id);
    const entry = check?.cases.find((candidate) => candidate.id === props.entry.id);
    return check && result && entry ? { check, result, entry } : undefined;
  });
  const open = () => props.open ?? (props.status.outcome === "failed" || props.status.outcome === "incomplete");
  const badge = () => (props.status.outdated ? "secondary" : OUTCOME_BADGE[props.status.outcome]);
  const statusText = () => {
    const outcome = t(OUTCOME_TEXT[props.status.outcome]);
    return props.status.outdated ? t("workflow.cases.outcome.outdated", { outcome }) : outcome;
  };
  return (
    <li class="wfn-cases-item">
      <div class="wfn-cases-item-head">
        <span class="wfn-cases-name">{props.entry.name}</span>
        <Badge variant={badge()}>{statusText()}</Badge>
      </div>
      <div class="wfn-cases-item-actions">
        <Show when={checked()}>
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={open() ? "true" : "false"}
            aria-controls={id}
            aria-label={t("workflow.cases.detailsOf", { name: props.entry.name })}
            onClick={() => props.onToggle(!open())}
          >
            <Show when={open()} fallback={<ChevronRight aria-hidden="true" />}>
              <ChevronDown aria-hidden="true" />
            </Show>
            {t("workflow.cases.details")}
          </Button>
        </Show>
        <span class="wfn-cases-spacer" />
        <IconButton
          label={t("workflow.cases.edit", { name: props.entry.name })}
          data-case-edit={props.entry.id}
          variant="ghost"
          size="icon-xs"
          onClick={() => props.onEdit()}
        >
          <Pencil aria-hidden="true" />
        </IconButton>
        <IconButton
          label={t("workflow.cases.remove.label", { name: props.entry.name })}
          variant="ghost"
          size="icon-xs"
          onClick={() => props.onRemove()}
        >
          <Trash2 aria-hidden="true" />
        </IconButton>
      </div>
      <div id={id} class="wfn-cases-details" hidden={!open() || checked() === undefined}>
        <Show when={open() ? checked() : undefined} keyed>
          {(found) => <CaseDetails {...found} graph={props.graph} onShowStep={props.onShowStep} />}
        </Show>
      </div>
    </li>
  );
}

function CaseDetails(props: {
  check: WorkflowCaseCheck;
  entry: WorkflowCase;
  result: WorkflowCaseResult;
  graph: WorkflowGraph;
  onShowStep: (nodeId: string) => void;
}) {
  const { t, format } = useText();
  const stepName = (nodeId: string) => caseStepName(t, props.check.graph, nodeId);
  const answers = () =>
    props.result.path.flatMap((step) => {
      const fixture = step.supplied && props.entry.fixtures.find((candidate) => candidate.nodeId === step.nodeId);
      return fixture
        ? [
            {
              nodeId: step.nodeId,
              text: fixture.kind === "condition" ? branchName(t, fixture.branch) : fixture.answer,
            },
          ]
        : [];
    });
  const pathText = () =>
    props.result.path
      .map((step) => {
        const name = stepName(step.nodeId);
        if (step.state === "skipped") return t("workflow.cases.path.skipped", { step: name });
        return step.branch ? t("workflow.cases.path.branch", { step: name, branch: branchName(t, step.branch) }) : name;
      })
      .join(" → ");
  const expectedText = (assertion: WorkflowCaseAssertion) => {
    if (assertion.kind === "text") return assertion.expected || t("workflow.cases.result.emptyText");
    return t(assertion.kind === "reached" ? "workflow.cases.expect.reached" : "workflow.cases.expect.skipped");
  };
  const actualText = (assertion: WorkflowCaseAssertion, result: WorkflowCaseAssertionResult) => {
    if (assertion.kind === "text" && result.reached) return result.actual || t("workflow.cases.result.emptyText");
    return t(result.reached ? "workflow.cases.expect.reached" : "workflow.cases.expect.skipped");
  };
  const checkedText = (assertion: WorkflowCaseAssertion) => {
    if (assertion.kind !== "text") return t("workflow.cases.expect.state");
    return t(assertion.field === "title" ? "workflow.cases.expect.title" : "workflow.cases.expect.body");
  };
  const rows = () =>
    props.result.assertions.flatMap((result, index) => {
      const assertion = props.entry.assertions[index];
      return assertion ? [{ assertion, result }] : [];
    });
  const showStep = (nodeId: string) => (
    <Show when={props.graph.nodes.some((node) => node.id === nodeId)}>
      <Button
        variant="ghost"
        size="xs"
        aria-label={t("workflow.cases.showStepNamed", { step: stepName(nodeId) })}
        onClick={() => props.onShowStep(nodeId)}
      >
        {t("workflow.cases.showStep")}
      </Button>
    </Show>
  );
  return (
    <>
      <p class="wfn-cases-note">
        {t("workflow.cases.result.revision", { revision: format.number(props.check.revision) })}
      </p>
      <Show when={props.result.problem} keyed>
        {(problem) => (
          <div class="wfn-cases-result" data-state="incomplete">
            <p>{caseProblemText(t, problem)}</p>
            <Show when={problem.nodeId} keyed>
              {(nodeId) => (
                <div class="wfn-cases-result-head">
                  <span class="wfn-cases-name">{stepName(nodeId)}</span>
                  {showStep(nodeId)}
                </div>
              )}
            </Show>
          </div>
        )}
      </Show>
      <For each={rows()}>
        {({ assertion, result }) => (
          <div class="wfn-cases-result" data-state={result.passed ? "passed" : "failed"}>
            <div class="wfn-cases-result-head">
              <span class="wfn-cases-name">{stepName(assertion.nodeId)}</span>
              {showStep(assertion.nodeId)}
            </div>
            <p class="wfn-cases-note">
              {t("workflow.cases.result.line", {
                check: checkedText(assertion),
                outcome: t(result.passed ? "workflow.cases.outcome.passed" : "workflow.cases.outcome.failed"),
              })}
            </p>
            <dl class="wfn-cases-facts">
              <dt>{t("workflow.cases.result.expected")}</dt>
              <dd>{expectedText(assertion)}</dd>
              <dt>{t("workflow.cases.result.actual")}</dt>
              <dd>{actualText(assertion, result)}</dd>
            </dl>
            <Show when={result.truncated}>
              <p class="wfn-cases-note">{t("workflow.cases.result.truncated")}</p>
            </Show>
          </div>
        )}
      </For>
      <Show when={props.result.path.length > 0}>
        <h4 class="wfn-cases-heading">{t("workflow.cases.path.title")}</h4>
        <p class="wfn-cases-path">{pathText()}</p>
      </Show>
      <Show when={Object.keys(props.entry.triggerFields).length > 0 || answers().length > 0}>
        <h4 class="wfn-cases-heading">{t("workflow.cases.result.supplied")}</h4>
        <dl class="wfn-cases-facts">
          <For each={Object.entries(props.entry.triggerFields)}>
            {([name, value]) => (
              <>
                <dt>{name}</dt>
                <dd>{caseFieldText(value)}</dd>
              </>
            )}
          </For>
          <For each={answers()}>
            {(answer) => (
              <>
                <dt>{stepName(answer.nodeId)}</dt>
                <dd>{answer.text}</dd>
              </>
            )}
          </For>
        </dl>
      </Show>
    </>
  );
}
