import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, extname, join, posix, relative, sep, win32 } from "node:path";
import { type AgentSummary, type ConversationMessage, isLocalOnlyConversationMessage } from "@openbot/contracts/ipc";
import {
  type ListReportEvidenceInput,
  REPORT_EVIDENCE_LIMITS,
  type ReadReportPassageInput,
  type ReportEvidenceClaim,
  type ReportEvidenceList,
  type ReportEvidenceOrigin,
  type ReportEvidencePassage,
} from "@openbot/contracts/team-protocol/report-evidence-v1";
import { Effect, Option, Result, Schema } from "effect";
import type { ReportEvidenceArgument } from "./agent/report-evidence-tool";
import { type AttachmentOperationError, attachmentCall, attachmentFailure, attachmentSync } from "./attachment-effects";
import { reportEvidenceSidecarPath } from "./attachment-files";
import { fsPromisesWithoutAsarArchives } from "./fs-without-asar-archives";
import { isWithin } from "./workspace-paths";

const { lstat, open, realpath } = fsPromisesWithoutAsarArchives;

const REPORT_EXTENSIONS: ReadonlySet<string> = new Set([".md", ".markdown"]);
const SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([".md", ".markdown", ".txt", ".csv"]);
const SIDECAR_BYTES = 256 * 1024;
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

const Position = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const LineNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

const StoredClaim = Schema.Struct({
  id: Schema.String,
  start: Position,
  length: LineNumber,
  source: Schema.NullOr(
    Schema.Struct({
      path: Schema.String,
      sha256: Schema.String,
      firstLine: LineNumber,
      lastLine: LineNumber,
      quoteSha256: Schema.String,
    }),
  ),
});

const Sidecar = Schema.Struct({
  version: Schema.Literal(1),
  attachmentId: Schema.String,
  reportSha256: Schema.String,
  agentId: Schema.String,
  threadId: Schema.String,
  messageId: Schema.String,
  claims: Schema.Array(StoredClaim),
});

type StoredClaim = typeof StoredClaim.Type;
type StoredSource = NonNullable<StoredClaim["source"]>;
type Sidecar = typeof Sidecar.Type;

const decodeSidecar = Schema.decodeUnknownOption(Schema.fromJsonString(Sidecar));

export interface EvidenceWorkspace {
  workspacePath: string;
  privateDataPath: string;
}

export interface ReportEvidenceAccess {
  mayRead(agentId: string): boolean;
  mayChat(agentId: string): boolean;
}

export interface GeneratedReportRecord {
  path: string;
  sha256: string;
  agentId: string;
  threadId: string;
}

export interface ReportThread {
  taskId: string | null;
  open: boolean;
}

export interface ReportEvidenceReaderDependencies {
  report(attachmentId: string): Effect.Effect<GeneratedReportRecord | null, { readonly cause: unknown }>;
  agent(agentId: string): Pick<AgentSummary, "workspacePath"> | null;
  privateDataPath: string;
  thread(agentId: string, threadId: string): ReportThread | null;
  message(agentId: string, threadId: string, messageId: string): ConversationMessage | null;
}

const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

function decodeText(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? null : withLineFeeds(text);
  } catch {
    return null;
  }
}

function withLineFeeds(text: string): string {
  return text.replaceAll("\r\n", "\n");
}

function passageAt(text: string, firstLine: number, lastLine: number): string | null {
  const lines = text.split("\n");
  return lastLine <= lines.length ? lines.slice(firstLine - 1, lastLine).join("\n") : null;
}

const readOpenedFile = Effect.fn("ReportEvidence.readOpenedFile")(function* (path: string, limit: number) {
  return yield* Effect.acquireUseRelease(
    attachmentCall(() => open(path, READ_FLAGS)),
    (handle) =>
      attachmentCall(async () => {
        const opened = await handle.stat({ bigint: true });
        if (!opened.isFile()) throw new Error("The path is not a regular file.");
        const buffer = Buffer.alloc(Math.min(Number(opened.size), limit) + 1);
        const chunks: Buffer[] = [];
        let size = 0;
        for (;;) {
          const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, limit + 1 - size), null);
          if (bytesRead === 0) break;
          chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
          size += bytesRead;
          if (size > limit) break;
        }
        const [now, metadata] = await Promise.all([realpath(path), lstat(path, { bigint: true })]);
        if (now !== path || metadata.dev !== opened.dev || metadata.ino !== opened.ino)
          throw new Error("The file changed while it was being read.");
        return size > limit ? null : Buffer.concat(chunks);
      }),
    (handle) => attachmentCall(() => handle.close()).pipe(Effect.orDie),
  );
});

function requestedSourcePath(inputPath: string): string | null {
  if (posix.isAbsolute(inputPath) || win32.isAbsolute(inputPath) || /[\\:\0]/u.test(inputPath)) return null;
  const segments = inputPath.split("/").filter((segment) => segment !== "" && segment !== ".");
  return segments.length > 0 && segments.every((segment) => !segment.startsWith(".") && segment !== "~")
    ? segments.join("/")
    : null;
}

const resolveSource = Effect.fn("ReportEvidence.resolveSource")(function* (
  workspace: EvidenceWorkspace,
  sourcePath: string,
) {
  const requested = requestedSourcePath(sourcePath);
  if (requested === null) return null;
  const [root, privateRoot] = yield* attachmentCall(() =>
    Promise.all([
      realpath(workspace.workspacePath),
      realpath(workspace.privateDataPath).catch(() => workspace.privateDataPath),
    ]),
  );
  const path = yield* attachmentCall(() => realpath(join(root, ...requested.split("/"))));
  if (!isWithin(root, path)) return null;
  if (isWithin(privateRoot, path) && root !== privateRoot && !isWithin(privateRoot, root)) return null;
  const inside = relative(root, path).split(sep).join("/");
  if (requestedSourcePath(inside) !== inside || !SOURCE_EXTENSIONS.has(extname(inside).toLowerCase())) return null;
  return { path, relativePath: inside, linked: inside !== requested };
});

interface EnrolledSource {
  relativePath: string;
  sha256: string;
  text: string;
}

const enrolSource = Effect.fn("ReportEvidence.enrolSource")(function* (
  workspace: EvidenceWorkspace,
  sourcePath: string,
  label: string,
): Effect.fn.Return<EnrolledSource, AttachmentOperationError> {
  const refuse = (reason: string) => attachmentFailure(new Error(`${label}: ${reason}`));
  const resolved = yield* resolveSource(workspace, sourcePath).pipe(
    Effect.mapError(() => refuse("the source file was not found in your workspace.")),
  );
  if (!resolved)
    return yield* refuse(
      "sourceRelativePath must name a Markdown, text or CSV file in your workspace, relative to the workspace, with forward slashes and no hidden folders.",
    );
  const bytes = yield* readOpenedFile(resolved.path, REPORT_EVIDENCE_LIMITS.fileBytes).pipe(
    Effect.mapError(() => refuse("the source file could not be read.")),
  );
  if (!bytes) return yield* refuse("the source file is larger than 2 MiB.");
  const text = decodeText(bytes);
  if (text === null) return yield* refuse("the source file is not UTF-8 text.");
  return { relativePath: resolved.relativePath, sha256: sha256(bytes), text };
});

export function acceptsReportEvidence(paths: readonly string[]): boolean {
  const [path] = paths;
  return paths.length === 1 && path !== undefined && REPORT_EXTENSIONS.has(extname(path.trim()).toLowerCase());
}

export const writeReportEvidence = Effect.fn("ReportEvidence.write")(function* (input: {
  workspace: EvidenceWorkspace;
  report: { attachmentId: string; path: string; sha256: string };
  origin: { agentId: string; threadId: string; messageId: string };
  evidence: ReportEvidenceArgument;
}): Effect.fn.Return<{ claims: number; unverified: number[] }, AttachmentOperationError> {
  const { workspace, report, origin, evidence } = input;
  const reportPath = yield* attachmentCall(() => realpath(report.path));
  const bytes = yield* readOpenedFile(reportPath, REPORT_EVIDENCE_LIMITS.fileBytes);
  if (!bytes) return yield* attachmentFailure(new Error("A report with evidence can have at most 2 MiB."));
  const reportText = decodeText(bytes);
  if (reportText === null || sha256(bytes) !== report.sha256)
    return yield* attachmentFailure(new Error("A report with evidence must be UTF-8 Markdown."));

  const sources = new Map<string, EnrolledSource>();
  const positions = new Set<string>();
  const claims: StoredClaim[] = [];
  const unverified: number[] = [];
  for (const [index, entry] of evidence.entries()) {
    const label = `Evidence entry ${index + 1}`;
    const refuse = (reason: string) => attachmentFailure(new Error(`${label}: ${reason}`));
    const claimText = withLineFeeds(entry.claimText);
    if (!claimText.trim()) return yield* refuse("claimText is empty.");
    const start = reportText.indexOf(claimText);
    if (start < 0) return yield* refuse("claimText is not in the report. Copy the text exactly as the report has it.");
    if (reportText.includes(claimText, start + 1))
      return yield* refuse("claimText is in the report more than one time. Use a longer passage that is there once.");
    const position = `${start}:${claimText.length}`;
    if (positions.has(position)) return yield* refuse("another entry has the same claim.");
    positions.add(position);
    let stored: StoredSource | null = null;
    if (entry.source) {
      const { sourceRelativePath, firstLine, lastLine, quote } = entry.source;
      if (lastLine < firstLine || lastLine - firstLine >= REPORT_EVIDENCE_LIMITS.sourceLines)
        return yield* refuse(`the source range must have 1 to ${REPORT_EVIDENCE_LIMITS.sourceLines} lines.`);
      const known = sources.get(sourceRelativePath);
      const source = known ?? (yield* enrolSource(workspace, sourceRelativePath, label));
      sources.set(sourceRelativePath, source);
      const quoteText = withLineFeeds(quote);
      if (quoteText.trim() && passageAt(source.text, firstLine, lastLine) === quoteText)
        stored = {
          path: source.relativePath,
          sha256: source.sha256,
          firstLine,
          lastLine,
          quoteSha256: sha256(quoteText),
        };
    }
    if (!stored) unverified.push(index + 1);
    claims.push({ id: randomUUID(), start, length: claimText.length, source: stored });
  }
  const sidecar: Sidecar = {
    version: 1,
    attachmentId: report.attachmentId,
    reportSha256: report.sha256,
    ...origin,
    claims,
  };
  yield* attachmentCall(() =>
    writeFile(reportEvidenceSidecarPath(report.path), `${JSON.stringify(sidecar)}\n`, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    }),
  ).pipe(Effect.uninterruptible);
  return { claims: claims.length, unverified };
});

interface OpenedReport {
  record: GeneratedReportRecord;
  workspacePath: string;
  claims: readonly StoredClaim[];
  text: string;
  origin: ReportEvidenceOrigin;
}

const EMPTY: ReportEvidenceList = { claims: [], origin: null };
const UNAVAILABLE: ReportEvidencePassage = { kind: "unavailable" };

export class ReportEvidenceReader {
  readonly #dependencies: ReportEvidenceReaderDependencies;

  constructor(dependencies: ReportEvidenceReaderDependencies) {
    this.#dependencies = dependencies;
  }

  readonly list = Effect.fn("ReportEvidence.list")(function* (
    this: ReportEvidenceReader,
    { attachmentId }: ListReportEvidenceInput,
    access: ReportEvidenceAccess,
  ): Effect.fn.Return<ReportEvidenceList> {
    const report = yield* this.#open(attachmentId, access);
    if (!report || !access.mayRead(report.record.agentId)) return EMPTY;
    return {
      claims: report.claims.map(
        (claim): ReportEvidenceClaim => ({
          id: claim.id,
          text: report.text.slice(claim.start, claim.start + claim.length),
          hasSource: claim.source !== null,
        }),
      ),
      origin: report.origin,
    };
  }).bind(this);

  readonly passage = Effect.fn("ReportEvidence.passage")(function* (
    this: ReportEvidenceReader,
    { attachmentId, claimId }: ReadReportPassageInput,
    access: ReportEvidenceAccess,
  ): Effect.fn.Return<ReportEvidencePassage> {
    const report = yield* this.#open(attachmentId, access);
    const claim = report?.claims.find((candidate) => candidate.id === claimId);
    if (!report || !claim) return UNAVAILABLE;
    const found = claim.source ? yield* this.#passage(report.workspacePath, claim.source) : null;
    if (!access.mayRead(report.record.agentId)) return UNAVAILABLE;
    return claim.source ? (found ?? UNAVAILABLE) : { kind: "unverified" };
  }).bind(this);

  #open(attachmentId: string, access: ReportEvidenceAccess): Effect.Effect<OpenedReport | null> {
    return this.#openReport(attachmentId, access).pipe(Effect.orElseSucceed(() => null));
  }

  readonly #openReport = Effect.fn("ReportEvidence.openReport")(function* (
    this: ReportEvidenceReader,
    attachmentId: string,
    access: ReportEvidenceAccess,
  ) {
    const dependencies = this.#dependencies;
    const record = yield* dependencies
      .report(attachmentId)
      .pipe(Effect.mapError(({ cause }) => attachmentFailure(cause)));
    if (!record || !access.mayRead(record.agentId)) return null;
    const agent = yield* attachmentSync(() => dependencies.agent(record.agentId));
    const thread = yield* attachmentSync(() => dependencies.thread(record.agentId, record.threadId));
    if (!agent || !thread) return null;
    const path = yield* attachmentCall(() => realpath(record.path));
    const stored = yield* readOpenedFile(reportEvidenceSidecarPath(path), SIDECAR_BYTES);
    const sidecar = stored ? Option.getOrNull(decodeSidecar(stored.toString("utf8"))) : null;
    if (
      !sidecar ||
      sidecar.attachmentId !== attachmentId ||
      sidecar.agentId !== record.agentId ||
      sidecar.threadId !== record.threadId ||
      sidecar.reportSha256 !== record.sha256 ||
      sidecar.claims.length > REPORT_EVIDENCE_LIMITS.claims
    )
      return null;
    const message = yield* attachmentSync(() =>
      dependencies.message(record.agentId, record.threadId, sidecar.messageId),
    );
    if (
      !message ||
      isLocalOnlyConversationMessage(message) ||
      !message.attachments?.some((attachment) => attachment.id === attachmentId)
    )
      return null;
    const bytes = yield* readOpenedFile(path, REPORT_EVIDENCE_LIMITS.fileBytes);
    const text = bytes && sha256(bytes) === sidecar.reportSha256 ? decodeText(bytes) : null;
    if (text === null || !sidecar.claims.every((claim) => validClaim(claim, text))) return null;
    const report: OpenedReport = {
      record,
      workspacePath: agent.workspacePath,
      claims: sidecar.claims,
      text,
      origin: {
        agentId: record.agentId,
        taskId: thread.taskId,
        messageId: sidecar.messageId,
        acceptsMessages: thread.open && access.mayChat(record.agentId),
      },
    };
    return report;
  });

  readonly #passage = Effect.fn("ReportEvidence.readPassage")(function* (
    this: ReportEvidenceReader,
    workspacePath: string,
    stored: StoredSource,
  ): Effect.fn.Return<ReportEvidencePassage | null> {
    const { privateDataPath } = this.#dependencies;
    const read = yield* Effect.result(
      resolveSource({ workspacePath, privateDataPath }, stored.path).pipe(
        Effect.flatMap((resolved) =>
          resolved && !resolved.linked
            ? readOpenedFile(resolved.path, REPORT_EVIDENCE_LIMITS.fileBytes)
            : Effect.fail(attachmentFailure(new Error("The source is not available."))),
        ),
      ),
    );
    if (Result.isFailure(read)) return null;
    const bytes = read.success;
    const source = { name: basename(stored.path), firstLine: stored.firstLine, lastLine: stored.lastLine };
    const text = bytes ? decodeText(bytes) : null;
    const current = text === null ? null : passageAt(text, stored.firstLine, stored.lastLine);
    const excerpt = current !== null && sha256(current) === stored.quoteSha256 ? current : null;
    return bytes && excerpt !== null && sha256(bytes) === stored.sha256
      ? { kind: "passage-found", source, excerpt }
      : { kind: "source-changed", source, excerpt };
  });
}

function validClaim({ start, length, source }: StoredClaim, text: string): boolean {
  return (
    start + length <= text.length &&
    length <= REPORT_EVIDENCE_LIMITS.claimCodePoints * 2 &&
    (source === null ||
      (source.lastLine >= source.firstLine && source.lastLine - source.firstLine < REPORT_EVIDENCE_LIMITS.sourceLines))
  );
}
