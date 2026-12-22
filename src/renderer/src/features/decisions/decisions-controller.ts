import {
  DECISION_PAGE_DEFAULT,
  DECISION_PAGE_LIMIT,
  type DecisionItem,
  type DecisionPage,
} from "@openbot/contracts/team-protocol/decision-inbox-v1";
import {
  type DecisionCounts,
  type DecisionFilter,
  type DecisionListPlace,
  type DecisionsPhase,
  decisionTotal,
} from "@openbot/ui/features/decisions/decision-view";
import { createEffect, createMemo, createStore, untrack } from "solid-js";
import type { DecisionsPort } from "./decisions-port";

const REFRESH_DELAY_MS = 250;
const REFRESH_READS = 20;

export interface DecisionsScope {
  serverId: string;
  identity: string;
}

export type DecisionCheck = "waiting" | "gone" | "unknown" | "closed";

interface DecisionsState {
  phase: DecisionsPhase;
  filter: DecisionFilter;
  counts: DecisionCounts | null;
  items: readonly DecisionItem[];
  hasMore: boolean;
  loadingMore: boolean;
  complete: boolean;
  stale: boolean;
  restarted: boolean;
}

interface Reader {
  schedule(): void;
  refresh(): Promise<boolean>;
  loadMore(): void;
  items(): readonly DecisionItem[];
  close(): void;
}

export const decisionKey = (item: DecisionItem) => `${item.kind}:${item.id}`;

function withoutRepeats(items: readonly DecisionItem[]): DecisionItem[] {
  return [...new Map(items.map((item) => [decisionKey(item), item])).values()];
}

const emptyState = (phase: DecisionsPhase, filter: DecisionFilter): DecisionsState => ({
  phase,
  filter,
  counts: null,
  items: [],
  hasMore: false,
  loadingMore: false,
  complete: true,
  stale: false,
  restarted: false,
});

export function createDecisionsController(options: {
  port: () => DecisionsPort;
  scope: () => DecisionsScope | null;
  unavailable: () => Exclude<DecisionsPhase, "ready" | "failed">;
}) {
  const [state, setState] = createStore<DecisionsState>(
    emptyState(
      untrack(() => (options.scope() ? "loading" : options.unavailable())),
      "all",
    ),
  );
  const change = (next: Partial<DecisionsState>) =>
    setState((draft) => {
      Object.assign(draft, next);
    });
  let place: DecisionListPlace | null = null;
  let filter: DecisionFilter = "all";
  let reader: Reader | null = null;

  function openReader(serverId: string): Reader {
    const port = untrack(options.port);
    const kind = filter === "all" ? undefined : filter;
    let closed = false;
    let items: readonly DecisionItem[] = [];
    let counts: DecisionCounts | null = null;
    let cursor: string | null = null;
    let running = false;
    let dirty = false;
    let more = false;
    let loaded = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waiting: ((read: boolean) => void)[] = [];

    const list = (after: string | null, limit: number) =>
      port.list({ limit, ...(kind ? { kind } : {}), ...(after === null ? {} : { cursor: after }) }, serverId);

    const show = (page: DecisionPage, next: readonly DecisionItem[], restarted: boolean) => {
      items = withoutRepeats(next);
      counts = page.counts;
      cursor = page.nextCursor;
      loaded = true;
      change({
        phase: "ready",
        counts,
        items,
        hasMore: cursor !== null,
        loadingMore: false,
        complete: page.complete,
        stale: false,
        restarted,
      });
    };

    const showUnsupported = () => {
      items = [];
      counts = null;
      cursor = null;
      loaded = false;
      change(emptyState("unsupported", filter));
    };

    const readAll = async (): Promise<boolean> => {
      const target = Math.max(DECISION_PAGE_DEFAULT, items.length);
      let found: DecisionItem[] = [];
      let after: string | null = null;
      for (let reads = 0; reads < REFRESH_READS; reads += 1) {
        const limit = Math.min(DECISION_PAGE_LIMIT, Math.max(DECISION_PAGE_DEFAULT, target - found.length));
        const page: DecisionPage | null = await list(after, limit);
        if (closed) return false;
        if (page === null) {
          showUnsupported();
          return true;
        }
        found = page.restarted ? page.items : [...found, ...page.items];
        after = page.nextCursor;
        if (after !== null && found.length < target && reads + 1 < REFRESH_READS) continue;
        show(page, found, false);
        return true;
      }
      return false;
    };

    const readMore = async () => {
      if (cursor === null) {
        change({ loadingMore: false });
        return;
      }
      const page = await list(cursor, DECISION_PAGE_DEFAULT);
      if (closed) return;
      if (page === null) showUnsupported();
      else show(page, page.restarted ? page.items : [...items, ...page.items], page.restarted);
    };

    const failed = () => {
      if (closed) return;
      change(loaded ? { stale: true, loadingMore: false } : { phase: "failed", loadingMore: false });
    };

    const run = async () => {
      if (running) return;
      running = true;
      while (!closed && (dirty || more)) {
        if (dirty) {
          dirty = false;
          const answers = waiting;
          waiting = [];
          let read = false;
          try {
            read = await readAll();
          } catch {
            failed();
          }
          for (const answer of answers) answer(read);
        } else {
          more = false;
          await readMore().catch(failed);
        }
      }
      running = false;
    };

    const refresh = () => {
      clearTimeout(timer);
      timer = undefined;
      if (closed) return Promise.resolve(false);
      dirty = true;
      const read = new Promise<boolean>((resolve) => waiting.push(resolve));
      void run();
      return read;
    };

    return {
      refresh,
      items: () => items,
      schedule() {
        if (closed || timer !== undefined) return;
        timer = setTimeout(() => void refresh(), REFRESH_DELAY_MS);
      },
      loadMore() {
        if (closed || cursor === null) return;
        more = true;
        change({ loadingMore: true });
        void run();
      },
      close() {
        closed = true;
        clearTimeout(timer);
        for (const answer of waiting) answer(false);
        waiting = [];
      },
    };
  }

  function restart(serverId: string): void {
    reader?.close();
    reader = openReader(serverId);
    void reader.refresh();
  }

  const scopeKey = createMemo(() => {
    const scope = options.scope();
    return scope ? JSON.stringify([scope.serverId, scope.identity]) : null;
  });
  const unavailable = createMemo(() => (scopeKey() === null ? options.unavailable() : null));

  createEffect(scopeKey, (key) => {
    const scope = key === null ? null : untrack(options.scope);
    place = null;
    filter = "all";
    if (!scope) return;
    const { serverId } = scope;
    change(emptyState("loading", filter));
    const stop = untrack(options.port).onChange(serverId, (kind) => {
      if (kind === "access") {
        change(emptyState("loading", filter));
        restart(serverId);
      } else reader?.schedule();
    });
    const onFocus = () => reader?.schedule();
    window.addEventListener("focus", onFocus);
    restart(serverId);
    return () => {
      stop();
      window.removeEventListener("focus", onFocus);
      reader?.close();
      reader = null;
    };
  });

  createEffect(unavailable, (phase) => {
    if (phase) change(emptyState(phase, "all"));
  });

  return {
    state,
    scope: options.scope,
    unavailable: options.unavailable,
    total: () => decisionTotal(state.counts),
    refresh: () => void reader?.refresh(),
    loadMore: () => reader?.loadMore(),
    setFilter(next: DecisionFilter): void {
      const scope = untrack(options.scope);
      if (!scope || next === filter) return;
      filter = next;
      place = null;
      change({ filter, items: [], hasMore: false, loadingMore: true, stale: false, restarted: false });
      restart(scope.serverId);
    },
    find: (key: string): DecisionItem | undefined => reader?.items().find((item) => decisionKey(item) === key),
    async check(key: string): Promise<DecisionCheck> {
      const asked = reader;
      if (!asked) return "closed";
      const read = await asked.refresh();
      if (asked !== reader) return "closed";
      if (asked.items().some((item) => decisionKey(item) === key)) return "waiting";
      return read && !untrack(() => state.hasMore) && untrack(() => state.complete) ? "gone" : "unknown";
    },
    place: () => place,
    setPlace(next: DecisionListPlace | null): void {
      place = next;
    },
  };
}

export type DecisionsController = ReturnType<typeof createDecisionsController>;
