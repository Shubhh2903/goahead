import type {
  ReportEvidenceClaim,
  ReportEvidenceList,
  ReportEvidenceOrigin,
  ReportEvidencePassage,
} from "@openbot/contracts/team-protocol/report-evidence-v1";
import type { AppTextKey } from "@openbot/i18n";
import { createEffect, createMemo, createStore, untrack } from "solid-js";
import { useText } from "../../text";

export interface ReportCorrection {
  agentId: string;
  taskId: string | null;
  text: string;
  clientMessageId: string;
}

export interface ReportEvidenceCalls {
  list(attachmentId: string): Promise<ReportEvidenceList | null>;
  passage(attachmentId: string, claimId: string): Promise<ReportEvidencePassage | null>;
  sendCorrection(correction: ReportCorrection): Promise<void>;
  onAccessChanged(listener: () => void): () => void;
}

export interface ReportEvidenceSubject {
  id: string;
  name: string;
}

export type ReportPassageView =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; passage: ReportEvidencePassage };

export interface CorrectionDraft {
  reportId: string;
  claimId: string;
  target: Pick<ReportEvidenceOrigin, "agentId" | "taskId" | "messageId">;
  text: string;
  status: "editing" | "sending" | "failed" | "refused";
  error: string | null;
}

interface ReviewState {
  reportId: string | null;
  claims: readonly ReportEvidenceClaim[];
  acceptsMessages: boolean;
  open: boolean;
  claimId: string | null;
  passage: ReportPassageView | null;
  drafts: Record<string, CorrectionDraft>;
  sentClaimId: string | null;
}

export interface ReportEvidenceReview {
  claims(): readonly ReportEvidenceClaim[];
  open(): boolean;
  selectedClaimId(): string | null;
  passage(): ReportPassageView | null;
  draft(): CorrectionDraft | undefined;
  canRequestCorrection(): boolean;
  sent(): boolean;
  toggle(): void;
  select(claimId: string): void;
  refresh(): void;
  requestCorrection(): void;
  editDraft(text: string): void;
  cancelDraft(): void;
  sendDraft(): Promise<boolean>;
}

export const PASSAGE_TITLES = {
  "passage-found": "preview.evidence.found.title",
  "source-changed": "preview.evidence.changed.title",
  unverified: "preview.evidence.unverified.title",
  unavailable: "preview.evidence.unavailable.title",
} as const satisfies Record<ReportEvidencePassage["kind"], AppTextKey>;

const UNAVAILABLE: ReportEvidencePassage = { kind: "unavailable" };

const emptyReview = (): ReviewState => ({
  reportId: null,
  claims: [],
  acceptsMessages: false,
  open: false,
  claimId: null,
  passage: null,
  drafts: {},
  sentClaimId: null,
});

const draftKey = (reportId: string, claimId: string) => JSON.stringify([reportId, claimId]);

function acceptsDraft(origin: ReportEvidenceOrigin | null, draft: Pick<CorrectionDraft, "target">): boolean {
  return (
    origin?.acceptsMessages === true &&
    origin.agentId === draft.target.agentId &&
    origin.taskId === draft.target.taskId &&
    origin.messageId === draft.target.messageId
  );
}

export function createReportEvidenceReview(options: {
  scope: () => string;
  connection?: () => string | undefined;
  report: () => ReportEvidenceSubject | null;
  calls: () => ReportEvidenceCalls | undefined;
}): ReportEvidenceReview {
  const { t, errorMessage } = useText();
  const [state, setState] = createStore<ReviewState>(emptyReview());
  const messages = new Map<string, { id: string; text: string }>();
  const sending = new Set<string>();
  let scopeRun = 0;
  let listRun = 0;
  let passageRun = 0;
  let origin: ReportEvidenceOrigin | null = null;
  let shownScope: string | undefined;
  let shownReportId: string | null = null;

  function clear(): void {
    scopeRun += 1;
    messages.clear();
    sending.clear();
    clearReport(null);
    setState((current) => {
      current.drafts = {};
    });
  }

  function clearReport(reportId: string | null): void {
    listRun += 1;
    passageRun += 1;
    origin = null;
    shownReportId = reportId;
    setState((current) => {
      Object.assign(current, { ...emptyReview(), reportId, drafts: current.drafts });
    });
  }

  function applyList(reportId: string, list: ReportEvidenceList | null, calls: ReportEvidenceCalls): void {
    const claims = list?.claims ?? [];
    origin = claims.length > 0 ? (list?.origin ?? null) : null;
    const drafts = Object.values(untrack(() => state.drafts)).filter((draft) => draft.reportId === reportId);
    const selected = untrack(() => state.claimId) ?? drafts[0]?.claimId ?? null;
    const claimId = claims.some((claim) => claim.id === selected) ? selected : null;
    setState((current) => {
      current.claims = claims;
      current.acceptsMessages = origin?.acceptsMessages === true;
      current.claimId = claimId;
      if (drafts.length > 0) current.open = true;
      for (const draft of Object.values(current.drafts)) {
        if (draft.reportId !== reportId || draft.status === "sending") continue;
        if (!acceptsDraft(origin, draft)) draft.status = "refused";
        else if (draft.status === "refused") draft.status = "editing";
      }
    });
    if (claimId) void readPassage(reportId, claimId, calls);
    else {
      passageRun += 1;
      setState((current) => {
        current.passage = null;
      });
    }
  }

  async function readList(reportId: string, calls: ReportEvidenceCalls): Promise<void> {
    const run = ++listRun;
    passageRun += 1;
    setState((current) => {
      if (current.passage) current.passage = { status: "loading" };
    });
    try {
      const list = await calls.list(reportId);
      if (run === listRun) applyList(reportId, list, calls);
    } catch {
      if (run !== listRun) return;
      setState((current) => {
        if (current.passage) current.passage = { status: "failed" };
      });
    }
  }

  async function readPassage(reportId: string, claimId: string, calls: ReportEvidenceCalls): Promise<void> {
    const run = ++passageRun;
    setState((current) => {
      current.passage = { status: "loading" };
    });
    const passage = await calls.passage(reportId, claimId).then(
      (found): ReportPassageView => ({ status: "ready", passage: found ?? UNAVAILABLE }),
      (): ReportPassageView => ({ status: "failed" }),
    );
    if (run !== passageRun) return;
    setState((current) => {
      current.passage = passage;
    });
  }

  const scopeKey = createMemo(() => options.scope());
  const connectionKey = createMemo(() => options.connection?.());
  const currentReportId = createMemo(() => options.report()?.id ?? null);
  const currentCalls = createMemo(() => options.calls());
  createEffect(
    () => ({
      scope: scopeKey(),
      connection: connectionKey(),
      reportId: currentReportId(),
      calls: currentCalls(),
    }),
    ({ scope, reportId, calls }) => {
      if (scope !== shownScope) {
        shownScope = scope;
        clear();
      }
      if (reportId !== shownReportId) clearReport(reportId);
      if (!reportId || !calls) return;
      void readList(reportId, calls);
      const stop = calls.onAccessChanged(() => void readList(reportId, calls));
      return () => {
        listRun += 1;
        passageRun += 1;
        stop();
      };
    },
  );

  const isShown = () => state.reportId !== null && state.reportId === currentReportId();
  const claims = () => (isShown() ? state.claims : []);
  const draft = () => {
    const reportId = state.reportId;
    if (!isShown() || !reportId) return undefined;
    if (state.claimId) return state.drafts[draftKey(reportId, state.claimId)];
    return state.claims.length > 0
      ? undefined
      : Object.values(state.drafts).find((candidate) => candidate.reportId === reportId);
  };

  function changeDraft(key: string, change: (draft: CorrectionDraft) => void): void {
    setState((current) => {
      const target = current.drafts[key];
      if (target) change(target);
    });
  }

  function removeDraft(key: string): void {
    messages.delete(key);
    setState((current) => {
      delete current.drafts[key];
    });
  }

  function messageFor(key: string, text: string): string {
    const earlier = messages.get(key);
    if (earlier?.text === text) return earlier.id;
    const id = crypto.randomUUID();
    messages.set(key, { id, text });
    return id;
  }

  async function sendDraft(): Promise<boolean> {
    const shown = draft();
    const calls = currentCalls();
    const text = shown?.text.trim();
    if (!shown || !calls || !text) return false;
    const { reportId, claimId } = shown;
    const target = { ...shown.target };
    const key = draftKey(reportId, claimId);
    if (sending.has(key)) return false;
    sending.add(key);
    const run = scopeRun;
    const clientMessageId = messageFor(key, text);
    changeDraft(key, (current) => {
      current.status = "sending";
      current.error = null;
    });
    try {
      const list = await calls.list(reportId);
      if (run !== scopeRun) return false;
      if (!acceptsDraft(list?.origin ?? null, { target })) {
        changeDraft(key, (current) => {
          current.status = "refused";
        });
        if (shownReportId === reportId) {
          listRun += 1;
          applyList(reportId, list, calls);
        }
        return false;
      }
      await calls.sendCorrection({ agentId: target.agentId, taskId: target.taskId, text, clientMessageId });
      if (run !== scopeRun) return false;
      removeDraft(key);
      setState((current) => {
        if (current.reportId === reportId) current.sentClaimId = claimId;
      });
      return true;
    } catch (error) {
      if (run !== scopeRun) return false;
      const reason = errorMessage(error, t("preview.evidence.correction.failedReason"));
      changeDraft(key, (current) => {
        current.status = "failed";
        current.error = reason;
      });
      return false;
    } finally {
      if (run === scopeRun) sending.delete(key);
    }
  }

  return {
    claims,
    open: () => isShown() && state.open,
    selectedClaimId: () => (isShown() ? state.claimId : null),
    passage: () => (isShown() ? state.passage : null),
    draft,
    canRequestCorrection: () => isShown() && state.acceptsMessages && state.passage?.status === "ready" && !draft(),
    sent: () => isShown() && state.sentClaimId !== null && state.sentClaimId === state.claimId,
    toggle() {
      setState((current) => {
        current.open = !current.open;
      });
    },
    select(claimId) {
      const calls = currentCalls();
      const reportId = state.reportId;
      if (!calls || !reportId) return;
      const next = state.claimId === claimId ? null : claimId;
      passageRun += 1;
      setState((current) => {
        current.claimId = next;
        current.passage = null;
        current.sentClaimId = null;
      });
      if (next) void readPassage(reportId, next, calls);
    },
    refresh() {
      const calls = currentCalls();
      if (calls && state.reportId) void readList(state.reportId, calls);
    },
    requestCorrection() {
      const report = options.report();
      const { reportId, claimId, passage } = state;
      const claim = state.claims.find((candidate) => candidate.id === claimId);
      if (!report || !reportId || !claim || !origin?.acceptsMessages || passage?.status !== "ready") return;
      const { agentId, taskId, messageId } = origin;
      const text = t("preview.evidence.correction.draft", {
        report: report.name,
        claim: claim.text,
        state: t(PASSAGE_TITLES[passage.passage.kind]),
      });
      const next: CorrectionDraft = {
        reportId,
        claimId: claim.id,
        target: { agentId, taskId, messageId },
        text,
        status: "editing",
        error: null,
      };
      setState((current) => {
        current.drafts[draftKey(reportId, next.claimId)] = next;
        current.sentClaimId = null;
      });
    },
    editDraft(text) {
      const shown = draft();
      if (!shown || shown.status === "sending") return;
      changeDraft(draftKey(shown.reportId, shown.claimId), (current) => {
        current.text = text;
      });
    },
    cancelDraft() {
      const shown = draft();
      if (shown && shown.status !== "sending") removeDraft(draftKey(shown.reportId, shown.claimId));
    },
    sendDraft,
  };
}
