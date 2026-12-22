import type { WorkflowCase, WorkflowDetail, WorkflowGraph } from "@openbot/contracts/ipc";
import type {
  WorkflowCaseCheck,
  WorkflowCaseNotice,
  WorkflowCasesView,
  WorkflowCaseWrite,
} from "@openbot/ui/features/workflows/workflow-cases";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { WorkflowHost } from "./workflows-port";

const RELOAD_DELAY_MS = 50;

interface CasesState {
  list: readonly WorkflowCase[] | undefined;
  error: string | undefined;
  check: WorkflowCaseCheck | undefined;
  checking: boolean;
  checkError: string | undefined;
  notice: WorkflowCaseNotice | undefined;
}

const EMPTY: CasesState = {
  list: undefined,
  error: undefined,
  check: undefined,
  checking: false,
  checkError: undefined,
  notice: undefined,
};

export function createWorkflowCases(options: {
  host: WorkflowHost;
  workflow: () => WorkflowDetail | undefined;
  savedBase: (workflowId: string) => Promise<{ revision: number; graph: WorkflowGraph } | undefined>;
  reload: (workflowId: string) => void;
}) {
  const { t, errorMessage } = useText();
  const { host } = options;
  const [state, setState] = createSignal<CasesState>(EMPTY);
  const patch = (next: Partial<CasesState>) => setState((current) => ({ ...current, ...next }));
  const access = createMemo(() => (host.casesSupported() ? options.workflow()?.summary.id : undefined));
  const failed = (error: unknown) => errorMessage(error, t("workflow.cases.failed"));
  let session = 0;
  let listRequest = 0;
  let checkRun = 0;
  let wanted = false;
  let shown: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const load = () => {
    clearTimeout(timer);
    timer = undefined;
    const workflowId = shown;
    if (!workflowId || !wanted) return;
    const ticket = session;
    listRequest += 1;
    const request = listRequest;
    const late = () => ticket !== session || request !== listRequest;
    host.workflows.cases(workflowId).then(
      ({ cases }) => {
        if (!late()) patch({ list: cases, error: undefined });
      },
      (error: unknown) => {
        if (late()) return;
        checkRun += 1;
        setState({ ...EMPTY, error: failed(error) });
      },
    );
  };

  createEffect(access, (workflowId) => {
    session += 1;
    shown = workflowId;
    setState(EMPTY);
    load();
  });

  const evaluate = async (workflowId: string, late: () => boolean): Promise<Partial<CasesState>> => {
    const base = await options.savedBase(workflowId);
    if (late()) return {};
    if (!base) return { notice: "unsaved" };
    const cases = untrack(state).list ?? [];
    if (cases.length === 0) return {};
    const title = untrack(options.workflow)?.summary.title ?? "";
    const evaluation = await host.workflows.evaluateCases({
      workflowId,
      revision: base.revision,
      cases: cases.map((entry) => ({ caseId: entry.id, revision: entry.revision })),
    });
    if (late()) return {};
    if (evaluation.kind === "stale") {
      if (evaluation.reason === "graph") options.reload(workflowId);
      load();
      return { notice: evaluation.reason };
    }
    return { check: { revision: evaluation.revision, title, graph: base.graph, cases, results: evaluation.results } };
  };

  const check = async () => {
    const workflowId = shown;
    if (!workflowId || untrack(state).checking) return;
    const ticket = session;
    checkRun += 1;
    const run = checkRun;
    const late = () => ticket !== session || run !== checkRun;
    patch({ checking: true, checkError: undefined, notice: undefined });
    const next = await evaluate(workflowId, late).catch((error: unknown) => ({ checkError: failed(error) }));
    if (!late()) patch({ ...next, checking: false });
  };

  const write = async (
    call: (
      workflowId: string,
    ) => Promise<{ kind: "saved" | "removed" } | { kind: "conflict"; current: WorkflowCase | null }>,
  ): Promise<WorkflowCaseWrite> => {
    const workflowId = shown;
    if (!workflowId) return { kind: "left" };
    const ticket = session;
    try {
      const result = await call(workflowId);
      if (ticket !== session) return { kind: "left" };
      load();
      return result.kind === "conflict" ? { kind: "conflict", current: result.current } : { kind: "done" };
    } catch (error) {
      return ticket === session ? { kind: "failed", message: failed(error) } : { kind: "left" };
    }
  };

  const view: WorkflowCasesView = {
    get list() {
      return state().list;
    },
    get error() {
      return state().error;
    },
    get check() {
      return state().check;
    },
    get checking() {
      return state().checking;
    },
    get checkError() {
      return state().checkError;
    },
    get notice() {
      return state().notice;
    },
    onOpenChange: (open) => {
      if (open === wanted) return;
      wanted = open;
      load();
    },
    onReload: load,
    onCheck: () => void check(),
    onSave: (input) => write((workflowId) => host.workflows.saveCase({ workflowId, ...input })),
    onRemove: (input) => write((workflowId) => host.workflows.removeCase({ workflowId, ...input })),
  };

  return {
    view: () => (access() === undefined ? undefined : view),
    changed: (workflowId: string | null) => {
      if (!wanted || (workflowId !== null && workflowId !== shown)) return;
      timer ??= setTimeout(load, RELOAD_DELAY_MS);
    },
    dispose: () => {
      session += 1;
      wanted = false;
      clearTimeout(timer);
    },
  };
}
