import { DecisionInbox } from "@openbot/ui/features/decisions/DecisionInbox";
import { untrack } from "solid-js";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { useDecisionReview } from "./decision-review-context";
import { useDecisions } from "./decisions-context";

export function DecisionsPage(props: { hostName: string; onBack: () => void }) {
  const decisions = useDecisions();
  const review = useDecisionReview();
  const frame = createPageHeaderFrame();
  return (
    <DecisionInbox
      phase={decisions.state.phase}
      rows={review.rows()}
      counts={decisions.state.counts}
      filter={decisions.state.filter}
      complete={decisions.state.complete}
      stale={decisions.state.stale}
      restarted={decisions.state.restarted}
      hasMore={decisions.state.hasMore}
      loadingMore={decisions.state.loadingMore}
      hostName={props.hostName}
      reviewing={review.checking()}
      place={untrack(decisions.place)}
      frame={frame()}
      onFilterChange={decisions.setFilter}
      onLoadMore={decisions.loadMore}
      onRetry={decisions.refresh}
      onReview={(key) => void review.review(key)}
      onPlaceChange={decisions.setPlace}
      onBack={props.onBack}
    />
  );
}
