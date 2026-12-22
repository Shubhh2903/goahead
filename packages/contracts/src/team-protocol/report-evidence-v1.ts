import { isDynamicRecord, isString } from "../runtime-values";
import {
  adminRoute,
  boolean,
  count,
  fields,
  identifier,
  list,
  nullable,
  type OptionalRouteCodec,
  string,
  variant,
} from "./admin-wire";

export const REPORT_EVIDENCE_CAPABILITY = "report-evidence-v1";

export const REPORT_EVIDENCE_ROUTES = {
  list: "/v1/report-evidence/list",
  passage: "/v1/report-evidence/passage",
} as const;

export const REPORT_EVIDENCE_LIMITS = {
  claims: 24,
  claimCodePoints: 512,
  quoteCodePoints: 2_048,
  sourceLines: 12,
  fileBytes: 2 * 1024 * 1024,
} as const;

const CLAIM_TEXT_LIMIT = REPORT_EVIDENCE_LIMITS.claimCodePoints * 2;
const EXCERPT_LIMIT = REPORT_EVIDENCE_LIMITS.quoteCodePoints * 2;
const SOURCE_NAME_LIMIT = 1_024;

export interface ReportEvidenceClaim {
  id: string;
  text: string;
  hasSource: boolean;
}

export interface ReportEvidenceOrigin {
  agentId: string;
  taskId: string | null;
  messageId: string;
  acceptsMessages: boolean;
}

export interface ReportEvidenceList {
  claims: ReportEvidenceClaim[];
  origin: ReportEvidenceOrigin | null;
}

export interface ReportEvidenceSource {
  name: string;
  firstLine: number;
  lastLine: number;
}

export type ReportEvidencePassage =
  | { kind: "passage-found"; source: ReportEvidenceSource; excerpt: string }
  | { kind: "source-changed"; source: ReportEvidenceSource; excerpt: string | null }
  | { kind: "unverified" }
  | { kind: "unavailable" };

export interface ListReportEvidenceInput {
  attachmentId: string;
}

export interface ReadReportPassageInput extends ListReportEvidenceInput {
  claimId: string;
}

const listInput = fields({ attachmentId: identifier });
const passageInput = fields({ attachmentId: identifier, claimId: identifier });
const source = fields({ name: string(SOURCE_NAME_LIMIT), firstLine: count, lastLine: count });

const evidenceList = fields({
  claims: list(
    fields({ id: identifier, text: string(CLAIM_TEXT_LIMIT), hasSource: boolean }),
    REPORT_EVIDENCE_LIMITS.claims,
  ),
  origin: nullable(
    fields({ agentId: identifier, taskId: nullable(identifier), messageId: identifier, acceptsMessages: boolean }),
  ),
});

const passage = variant({
  "passage-found": fields({ kind: string(32), source, excerpt: string(EXCERPT_LIMIT) }),
  "source-changed": fields({ kind: string(32), source, excerpt: nullable(string(EXCERPT_LIMIT)) }),
  unverified: fields({ kind: string(32) }),
  unavailable: fields({ kind: string(32) }),
});

export const REPORT_EVIDENCE_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [REPORT_EVIDENCE_ROUTES.list, adminRoute(listInput, evidenceList)],
  [REPORT_EVIDENCE_ROUTES.passage, adminRoute(passageInput, passage)],
]);

export function parseListReportEvidenceInput(value: unknown): ListReportEvidenceInput {
  if (!isDynamicRecord(value)) throw new Error("Invalid report evidence request.");
  return { attachmentId: identifier(value.attachmentId) };
}

export function parseReadReportPassageInput(value: unknown): ReadReportPassageInput {
  if (!isDynamicRecord(value)) throw new Error("Invalid report evidence request.");
  return { attachmentId: identifier(value.attachmentId), claimId: identifier(value.claimId) };
}

function isReportEvidenceList(value: unknown): value is ReportEvidenceList {
  evidenceList(value);
  return isDynamicRecord(value) && Array.isArray(value.claims);
}

function isReportEvidencePassage(value: unknown): value is ReportEvidencePassage {
  passage(value);
  return isDynamicRecord(value) && isString(value.kind);
}

export function decodeReportEvidenceList(value: unknown): ReportEvidenceList {
  if (!isReportEvidenceList(value)) throw new Error("Invalid report evidence.");
  return value;
}

export function decodeReportEvidencePassage(value: unknown): ReportEvidencePassage {
  if (!isReportEvidencePassage(value)) throw new Error("Invalid report passage.");
  return value;
}

export function decodeOptionalReportEvidenceList(value: unknown): ReportEvidenceList | null {
  return value === null ? null : decodeReportEvidenceList(value);
}

export function decodeOptionalReportEvidencePassage(value: unknown): ReportEvidencePassage | null {
  return value === null ? null : decodeReportEvidencePassage(value);
}
