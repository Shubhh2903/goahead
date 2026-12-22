import type { AgentTask } from "@openbot/contracts/ipc";
import type {
  AttentionDecisionItem,
  DecisionItem,
  WorkflowDecisionItem,
} from "@openbot/contracts/team-protocol/decision-inbox-v1";
import { toast } from "@openbot/ui";
import type { AgentProfile } from "@openbot/ui/data";
import { MAIN_THREAD_ID } from "@openbot/ui/features/conversation/threads/thread-types";
import type { DecisionRowView } from "@openbot/ui/features/decisions/decision-view";
import { currentText, useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, flush, untrack } from "solid-js";
import { createScopeGuard } from "../../scope-lifetime";
import type { AgentTasks } from "../agent-tasks/agent-tasks-state";
import type { WorkflowStepRequest } from "../workflows/workflows-controller";
import { type DecisionsController, decisionKey } from "./decisions-controller";

export const DECISION_LIST_PLACE = "decisions";

export interface DecisionOrigin {
  name: string;
  open: () => void;
}

export interface DecisionThreads {
  tasks: Pick<AgentTasks, "available" | "snapshot" | "findThread">;
  tabs: {
    open: (agentId: string, tabId: string) => void;
    openRoutine: (task: AgentTask, canChat: boolean) => Promise<void>;
  };
}

export interface DecisionNavigation {
  place: () => string;
  agent: (agentId: string) => AgentProfile | undefined;
  threads: () => DecisionThreads | undefined;
  canChat: (agentId: string) => boolean;
  channelName: (threadId: string) => string | undefined;
  findChannel: (threadId: string) => Promise<string | undefined>;
  selectAgent: (agentId: string, tabId?: string) => boolean;
  showsAgent: (agentId: string) => boolean;
  openChannel: (channelId: string) => void;
  openTakeover?: ((agentId: string, requestId: string | number) => void) | undefined;
  openWorkflow: (workflowId: string, step: WorkflowStepRequest) => void;
  openList: () => void;
}

type OpenResult = "opened" | "missing" | "left";

export function createDecisionReview(options: { decisions: DecisionsController; navigation: DecisionNavigation }) {
  const { decisions, navigation } = options;
  const { t } = useText();
  const scopeIsCurrent = createScopeGuard();
  const [active, setActive] = createSignal<{ place: string | null; origin: DecisionOrigin } | null>(null);
  const [checking, setChecking] = createSignal<string | null>(null);
  const place = createMemo(navigation.place);
  let tickets = 0;

  const listOrigin = (): DecisionOrigin => ({
    name: currentText().t("decisions.title"),
    open: navigation.openList,
  });

  createEffect(
    () => ({ shown: place(), review: active() }),
    ({ shown, review }) => {
      if (review?.place != null && review.place !== shown) setActive(null);
      if (review || shown === DECISION_LIST_PLACE) return;
      decisions.setPlace(null);
      decisions.setFilter("all");
    },
  );

  function threadTitle(agentId: string, threadId: string): string {
    const channel = navigation.channelName(threadId);
    if (channel) return channel;
    const task = navigation
      .threads()
      ?.tasks.snapshot(agentId)
      ?.tasks.find((entry) => entry.threadId === threadId);
    return task?.title.trim() || t("decisions.place.thread");
  }

  function attentionRow(item: AttentionDecisionItem): DecisionRowView {
    const agent = navigation.agent(item.agentId);
    return {
      key: decisionKey(item),
      kind: item.kind,
      name: agent?.name ?? t("decisions.row.agent"),
      agent,
      place:
        agent?.threadId === item.threadId ? t("decisions.place.mainChat") : threadTitle(item.agentId, item.threadId),
      requestedAt: item.requestedAt,
    };
  }

  function workflowRow(item: WorkflowDecisionItem): DecisionRowView {
    const step = t(item.runId === null ? "decisions.place.workflowStep" : "decisions.place.workflowRun");
    return {
      key: decisionKey(item),
      kind: item.kind,
      name: item.title,
      place: item.attempt > 1 ? t("decisions.place.attempt", { place: step, attempt: item.attempt }) : step,
      requestedAt: item.requestedAt,
    };
  }

  const rows = createMemo(() =>
    decisions.state.items.map((item) => (item.kind === "workflow" ? workflowRow(item) : attentionRow(item))),
  );

  async function openThread(item: AttentionDecisionItem, isCurrent: () => boolean): Promise<OpenResult> {
    const channelId = await navigation.findChannel(item.threadId);
    if (!isCurrent()) return "left";
    if (channelId) {
      navigation.openChannel(channelId);
      return "opened";
    }
    const threads = untrack(navigation.threads);
    if (!threads?.tasks.available() || !navigation.selectAgent(item.agentId)) return "missing";
    flush();
    const task = await threads.tasks.findThread(item.agentId, (entry) => entry.threadId === item.threadId);
    if (!isCurrent() || !untrack(() => navigation.showsAgent(item.agentId))) return "left";
    if (!task) return "missing";
    if (task.routineId) await threads.tabs.openRoutine(task, navigation.canChat(item.agentId));
    else if (task.state === "closed") return "missing";
    else threads.tabs.open(item.agentId, task.id);
    return isCurrent() ? "opened" : "left";
  }

  async function openAttention(item: AttentionDecisionItem, isCurrent: () => boolean): Promise<OpenResult> {
    const agent = untrack(() => navigation.agent(item.agentId));
    if (!agent) return "missing";
    if (agent.threadId !== item.threadId) return openThread(item, isCurrent);
    if (!navigation.selectAgent(item.agentId, MAIN_THREAD_ID)) return "missing";
    if (item.kind === "browser") navigation.openTakeover?.(item.agentId, item.requestId);
    return "opened";
  }

  function notFound(origin: DecisionOrigin, message: "decisions.review.gone" | "decisions.review.missing"): void {
    setActive(null);
    if (untrack(place) !== DECISION_LIST_PLACE) origin.open();
    decisions.refresh();
    toast.info(currentText().t(message));
  }

  function openWorkflow(item: WorkflowDecisionItem, origin: DecisionOrigin, isCurrent: () => boolean): OpenResult {
    navigation.openWorkflow(item.workflowId, {
      stepId: item.id,
      runId: item.runId,
      missing: () => {
        if (isCurrent()) notFound(origin, "decisions.review.missing");
      },
    });
    return "opened";
  }

  async function open(item: DecisionItem, origin: DecisionOrigin, isCurrent: () => boolean): Promise<void> {
    setActive({ place: null, origin });
    const result =
      item.kind === "workflow" ? openWorkflow(item, origin, isCurrent) : await openAttention(item, isCurrent);
    if (!isCurrent()) return;
    if (result === "missing") {
      notFound(origin, "decisions.review.missing");
      return;
    }
    flush();
    setActive(result === "opened" ? { place: untrack(place), origin } : null);
  }

  async function review(key: string, origin: DecisionOrigin = listOrigin()): Promise<void> {
    const item = decisions.find(key);
    if (!item) return;
    const ticket = ++tickets;
    const from = untrack(place);
    const isCurrent = () => scopeIsCurrent() && ticket === tickets;
    setChecking(key);
    const check = await decisions.check(key);
    if (!isCurrent()) return;
    setChecking(null);
    if (check === "closed" || untrack(place) !== from) return;
    if (check === "gone") toast.info(currentText().t("decisions.review.gone"));
    else await open(item, origin, isCurrent);
  }

  return {
    rows,
    checking,
    review,
    back: (): { name: string; back: () => void } | null => {
      const review = active();
      return review && review.place !== null ? { name: review.origin.name, back: review.origin.open } : null;
    },
  };
}

export type DecisionReview = ReturnType<typeof createDecisionReview>;
