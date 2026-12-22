import { Alert, AlertActions, AlertContent, AlertTitle, Button } from "@openbot/ui";
import { useText } from "@openbot/ui/text";

export function DecisionProblem(props: { stale: boolean; onRetry: () => void }) {
  const { t } = useText();
  return (
    <Alert tone="warning" report={false} role="status">
      <AlertContent>
        <AlertTitle>{t(props.stale ? "decisions.stale.title" : "decisions.partial.title")}</AlertTitle>
      </AlertContent>
      <AlertActions>
        <Button variant="secondary" size="sm" type="button" onClick={() => props.onRetry()}>
          {t("common.retry")}
        </Button>
      </AlertActions>
    </Alert>
  );
}
