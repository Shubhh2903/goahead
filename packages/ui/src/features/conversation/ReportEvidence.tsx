import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { ReportEvidencePassage } from "@openbot/contracts/team-protocol/report-evidence-v1";
import type { AppTextKey } from "@openbot/i18n";
import { Badge, Button, ChevronRight, RefreshCw, Textarea } from "@openbot/ui";
import { createUniqueId, For, Show, untrack } from "solid-js";
import { useText } from "../../text";
import { PASSAGE_TITLES, type ReportEvidenceReview } from "./report-evidence-review";

const PASSAGE_BADGES = {
  "passage-found": "info-light",
  "source-changed": "warning-light",
  unverified: "secondary",
  unavailable: "secondary",
} as const satisfies Record<ReportEvidencePassage["kind"], string>;

function passageBody(passage: ReportEvidencePassage): AppTextKey {
  switch (passage.kind) {
    case "passage-found":
      return "preview.evidence.found.body";
    case "source-changed":
      return passage.excerpt === null ? "preview.evidence.changed.bodyMoved" : "preview.evidence.changed.bodySame";
    case "unverified":
      return "preview.evidence.unverified.body";
    case "unavailable":
      return "preview.evidence.unavailable.body";
  }
}

export function ReportEvidence(props: { review: ReportEvidenceReview }) {
  const { t } = useText();
  const listId = createUniqueId();
  const claimButtons = new Map<string, HTMLElement>();
  const count = () => props.review.claims().length;
  const expanded = () => (props.review.open() ? "true" : "false");
  const standaloneDraft = () => (count() === 0 ? props.review.draft() : undefined);
  let draftRequested = false;
  const requestCorrection = () => {
    draftRequested = true;
    props.review.requestCorrection();
  };
  const focusRequestedDraft = (field: HTMLTextAreaElement) => {
    if (!draftRequested) return;
    draftRequested = false;
    requestAnimationFrame(() => field.focus({ preventScroll: true }));
  };
  const returnFocus = (claimId: string | undefined) => {
    requestAnimationFrame(() => {
      if (claimId) claimButtons.get(claimId)?.focus({ preventScroll: true });
    });
  };
  return (
    <Show when={count() > 0 || standaloneDraft() !== undefined}>
      <section class="report-evidence" aria-label={t("preview.evidence.label")}>
        <Show when={count() > 0}>
          <Button
            variant="outline"
            size="sm"
            class="report-evidence-toggle"
            aria-expanded={expanded()}
            aria-controls={props.review.open() ? listId : undefined}
            onClick={() => props.review.toggle()}
          >
            <ChevronRight class="report-evidence-chevron" aria-hidden="true" />
            {t("preview.evidence.review", { count: count() })}
          </Button>
        </Show>
        <Show when={props.review.open() && count() > 0}>
          <ul class="report-evidence-claims" id={listId} aria-label={t("preview.evidence.claims")}>
            <For each={props.review.claims()} keyed={(claim) => claim.id}>
              {(claim) => {
                const detailsId = createUniqueId();
                const claimId = untrack(() => claim().id);
                const selected = () => props.review.selectedClaimId() === claimId;
                return (
                  <li class="report-evidence-claim">
                    <Button
                      variant="ghost"
                      class="report-evidence-claim-button"
                      ref={(element: HTMLElement) => {
                        claimButtons.set(claimId, element);
                      }}
                      aria-expanded={selected() ? "true" : "false"}
                      aria-controls={selected() ? detailsId : undefined}
                      onClick={() => props.review.select(claimId)}
                    >
                      <ChevronRight class="report-evidence-chevron" aria-hidden="true" />
                      <span class="report-evidence-claim-text" dir="auto">
                        {claim().text}
                      </span>
                    </Button>
                    <Show when={selected()}>
                      <div class="report-evidence-details" id={detailsId}>
                        <EvidencePassage review={props.review} onRequestCorrection={requestCorrection} />
                        <CorrectionForm review={props.review} onField={focusRequestedDraft} onClosed={returnFocus} />
                      </div>
                    </Show>
                  </li>
                );
              }}
            </For>
          </ul>
        </Show>
        <Show when={standaloneDraft() !== undefined}>
          <CorrectionForm review={props.review} onField={focusRequestedDraft} onClosed={returnFocus} />
        </Show>
      </section>
    </Show>
  );
}

function EvidencePassage(props: { review: ReportEvidenceReview; onRequestCorrection: () => void }) {
  const { t, format } = useText();
  const view = () => props.review.passage();
  const passage = () => {
    const current = view();
    return current?.status === "ready" ? current.passage : null;
  };
  const source = () => {
    const current = passage();
    return current && "source" in current ? current.source : null;
  };
  const excerpt = () => {
    const current = passage();
    return current && "excerpt" in current ? current.excerpt : null;
  };
  const loading = () => view()?.status === "loading";
  const badge = () => PASSAGE_BADGES[passage()?.kind ?? "unavailable"];
  const title = () => t(PASSAGE_TITLES[passage()?.kind ?? "unavailable"]);
  const body = () => {
    const current = passage();
    return current ? t(passageBody(current)) : "";
  };
  const lines = () => {
    const current = source();
    if (!current) return "";
    const first = format.number(current.firstLine);
    return current.firstLine === current.lastLine
      ? t("preview.evidence.line", { line: first })
      : t("preview.evidence.lines", { first, last: format.number(current.lastLine) });
  };
  return (
    <>
      <div class="report-evidence-status" role="status">
        <Show when={loading()}>
          <p>{t("preview.evidence.checking")}</p>
        </Show>
        <Show when={view()?.status === "failed"}>
          <p>{t("preview.evidence.checkFailed")}</p>
        </Show>
        <Show when={passage() !== null}>
          <Badge variant={badge()}>{title()}</Badge>
          <p>{body()}</p>
        </Show>
      </div>
      <Show when={source() !== null}>
        <figure class="report-evidence-source">
          <figcaption>
            <bdi class="report-evidence-source-name">{source()?.name}</bdi>
            <span>{lines()}</span>
          </figcaption>
          <Show when={excerpt() !== null}>
            <pre class="report-evidence-excerpt" dir="auto">
              {excerpt()}
            </pre>
          </Show>
        </figure>
      </Show>
      <div class="report-evidence-actions">
        <Button variant="ghost" size="sm" loading={loading()} onClick={() => props.review.refresh()}>
          <Show when={!loading()}>
            <RefreshCw aria-hidden="true" />
          </Show>
          {t("preview.evidence.checkAgain")}
        </Button>
        <Show when={props.review.canRequestCorrection()}>
          <Button variant="outline" size="sm" onClick={() => props.onRequestCorrection()}>
            {t("preview.evidence.correction.request")}
          </Button>
        </Show>
      </div>
      <div role="status">
        <Show when={props.review.sent()}>
          <p>{t("preview.evidence.correction.sent")}</p>
        </Show>
      </div>
    </>
  );
}

interface CorrectionFormProps {
  review: ReportEvidenceReview;
  onField: (field: HTMLTextAreaElement) => void;
  onClosed: (claimId: string | undefined) => void;
}

function CorrectionForm(props: CorrectionFormProps) {
  return (
    <Show when={props.review.draft() !== undefined}>
      <CorrectionFields review={props.review} onField={props.onField} onClosed={props.onClosed} />
    </Show>
  );
}

function CorrectionFields(props: CorrectionFormProps) {
  const { t } = useText();
  const fieldId = createUniqueId();
  const noteId = createUniqueId();
  const draft = () => props.review.draft();
  const sending = () => draft()?.status === "sending";
  const note = () => {
    const current = draft();
    if (current?.status === "failed") return t("preview.evidence.correction.failed", { reason: current.error ?? "" });
    return current?.status === "refused" ? t("preview.evidence.correction.refused") : null;
  };
  const describedBy = () => (note() === null ? undefined : noteId);
  const empty = () => !draft()?.text.trim();
  const cancel = () => {
    const claimId = draft()?.claimId;
    props.review.cancelDraft();
    props.onClosed(claimId);
  };
  const send = async () => {
    const claimId = draft()?.claimId;
    if (await props.review.sendDraft()) props.onClosed(claimId);
  };
  return (
    <div class="report-evidence-correction">
      <label for={fieldId}>{t("preview.evidence.correction.label")}</label>
      <Textarea
        id={fieldId}
        class="report-evidence-draft"
        ref={(element: HTMLTextAreaElement) => props.onField(element)}
        rows={7}
        maxlength={INPUT_LIMITS.messageText}
        value={draft()?.text ?? ""}
        readonly={sending()}
        aria-describedby={describedBy()}
        onValueChange={(value) => props.review.editDraft(value)}
      />
      <div role="alert" id={noteId}>
        <Show when={note() !== null}>
          <p>{note()}</p>
        </Show>
      </div>
      <div class="report-evidence-actions">
        <Button variant="ghost" size="sm" disabled={sending()} onClick={cancel}>
          {t("common.cancel")}
        </Button>
        <Button
          size="sm"
          disabled={empty()}
          loading={sending()}
          loadingLabel={t("preview.evidence.correction.sending")}
          onClick={() => void send()}
        >
          {t("preview.evidence.correction.send")}
        </Button>
      </div>
    </div>
  );
}
