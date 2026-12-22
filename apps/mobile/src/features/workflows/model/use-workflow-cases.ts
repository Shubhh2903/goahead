import {
  type RemoveWorkflowCaseInput,
  type SaveWorkflowCaseInput,
  WORKFLOW_CASE_LIMITS,
  type WorkflowCase,
  type WorkflowCaseList,
} from "@openbot/contracts/ipc";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { useWorkflowDetail } from "@/features/workflows/model/use-workflows";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { serverRowState } from "@/features/workspace/model/server-row-state";

const IN_MEMORY_ONLY = { retry: false, staleTime: 0, gcTime: 0 } as const;

export function useWorkflowCases(serverId: string, workflowId: string) {
  const [apiUrl, userId, sessionScope] = useQueryScope();
  const scope = useMemo(() => [apiUrl, userId, sessionScope] as const, [apiUrl, userId, sessionScope]);
  const queryClient = useQueryClient();
  const { loadWorkflowCases, checkWorkflowCases, saveWorkflowCase, removeWorkflowCase } = useMobileWorkspaceActions();
  const access = useMobileWorkspaceSelector((workspace) =>
    serverRowState(workspace, serverId, (checks) => checks.canTestWorkflows(serverId)),
  );
  const ready = access === "enabled";
  const detail = useWorkflowDetail(serverId, workflowId);
  const listKey = queryKeys.workflowCases(scope, serverId, workflowId, "list");
  const list = useQuery({
    ...IN_MEMORY_ONLY,
    queryKey: listKey,
    enabled: ready && Boolean(workflowId),
    queryFn: () => loadWorkflowCases(workflowId, serverId),
  });
  const cases = ready && !list.isError ? list.data?.cases : undefined;
  const revision = detail.data?.revision;
  const evaluation = useQuery({
    ...IN_MEMORY_ONLY,
    queryKey: queryKeys.workflowCases(scope, serverId, workflowId, "check"),
    enabled: false,
    queryFn: () => {
      if (!cases?.length || revision === undefined) throw new Error("The workflow test cases are not loaded.");
      return checkWorkflowCases(
        { workflowId, revision, cases: cases.map((entry) => ({ caseId: entry.id, revision: entry.revision })) },
        serverId,
      );
    },
  });

  useEffect(() => {
    if (!ready) void queryClient.resetQueries({ queryKey: queryKeys.workflowCases(scope, serverId) });
  }, [ready, queryClient, scope, serverId]);

  const refresh = useCallback(
    () =>
      void queryClient.invalidateQueries({
        queryKey: queryKeys.workflowCases(scope, serverId, workflowId, "list"),
        exact: true,
      }),
    [queryClient, scope, serverId, workflowId],
  );
  const change = (update: (current: WorkflowCase[]) => WorkflowCase[]) => {
    queryClient.setQueryData<WorkflowCaseList>(listKey, (current) =>
      current ? { cases: update(current.cases) } : undefined,
    );
    refresh();
  };

  return {
    access,
    detail,
    cases,
    error: ready ? list.error : null,
    loading: list.isFetching,
    reload: () => void list.refetch(),
    refresh,
    full: (cases?.length ?? 0) >= WORKFLOW_CASE_LIMITS.cases,
    evaluation: cases ? evaluation.data : undefined,
    checking: evaluation.isFetching,
    checkError: ready ? evaluation.error : null,
    canCheck: Boolean(cases?.length) && revision !== undefined && !evaluation.isFetching,
    check: async () => {
      const { data } = await evaluation.refetch();
      if (data?.kind === "stale") {
        void list.refetch();
        void detail.refetch();
      }
      return data;
    },
    save: async (input: SaveWorkflowCaseInput) => {
      const result = await saveWorkflowCase(input, serverId);
      if (result.kind === "saved")
        change((current) =>
          current.some((entry) => entry.id === result.case.id)
            ? current.map((entry) => (entry.id === result.case.id ? result.case : entry))
            : [...current, result.case],
        );
      else refresh();
      return result;
    },
    remove: async (input: RemoveWorkflowCaseInput) => {
      const result = await removeWorkflowCase(input, serverId);
      if (result.kind === "removed" || result.current === null)
        change((current) => current.filter((entry) => entry.id !== input.caseId));
      else refresh();
      return result;
    },
  };
}
