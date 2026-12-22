import { decisionTotal } from "@/features/decisions/model/decision-list";
import { useDecisions } from "@/features/decisions/model/use-decisions";
import type { ServerRowState } from "@/features/workspace/model/server-row-state";
import { useText } from "@/shared/lib/text";

export function useDrawerDecisions(serverId: string, open: boolean): { access: ServerRowState; value: string | null } {
  const { t, format } = useText();
  const { access, data } = useDecisions(serverId, open);
  if (!data) return { access, value: null };
  const { count, exact } = decisionTotal(data);
  if (count === 0) return { access, value: null };
  const total = format.number(count);
  return { access, value: exact ? total : t("mobile.server.decisions.atLeast", { total }) };
}
