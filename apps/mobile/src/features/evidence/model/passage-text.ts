import type { ReportEvidencePassage, ReportEvidenceSource } from "@openbot/contracts/team-protocol/report-evidence-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import type { MobileText } from "@/shared/lib/text";

export const PASSAGE_STATE = {
  "passage-found": "mobile.chat.evidence.state.found",
  "source-changed": "mobile.chat.evidence.state.changed",
  unverified: "mobile.chat.evidence.state.unverified",
  unavailable: "mobile.chat.evidence.state.unavailable",
} as const satisfies Record<ReportEvidencePassage["kind"], MobileTextKey>;

export function passageMeaning(passage: ReportEvidencePassage): MobileTextKey {
  if (passage.kind === "passage-found") return "mobile.chat.evidence.about.found";
  if (passage.kind === "source-changed")
    return passage.excerpt === null ? "mobile.chat.evidence.about.moved" : "mobile.chat.evidence.about.changed";
  return passage.kind === "unverified"
    ? "mobile.chat.evidence.about.unverified"
    : "mobile.chat.evidence.about.unavailable";
}

export function sourceLines({ firstLine, lastLine }: ReportEvidenceSource, { t, format }: MobileText): string {
  return firstLine === lastLine
    ? t("mobile.chat.evidence.line", { line: format.number(firstLine) })
    : t("mobile.chat.evidence.lines", { first: format.number(firstLine), last: format.number(lastLine) });
}
