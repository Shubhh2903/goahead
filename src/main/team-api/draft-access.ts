import type { IncomingMessage } from "node:http";
import { canAdministerServer, type TeamMemberSummary } from "@openbot/contracts/ipc";
import { type DynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import type { TeamApiMailbox } from "./dependencies";
import { HttpError } from "./http-error";

type DraftMailbox = Pick<TeamApiMailbox, "attachmentPlaces">;

const requestDrafts = new WeakMap<IncomingMessage, { member: TeamMemberSummary; mailbox: DraftMailbox }>();

export function guardRequestDrafts(request: IncomingMessage, member: TeamMemberSummary, mailbox: DraftMailbox): void {
  requestDrafts.set(request, { member, mailbox });
}

export function requireRequestDrafts(request: IncomingMessage, body: DynamicRecord): void {
  const guard = requestDrafts.get(request);
  if (!guard) return;
  for (const draftId of draftIds(body)) requireOwnDraft(guard.member, guard.mailbox, draftId);
}

export function requireOwnDraft(member: TeamMemberSummary, mailbox: DraftMailbox, draftId: string): void {
  if (canAdministerServer(member.role)) return;
  const { draft } = mailbox.attachmentPlaces(draftId);
  if (draft && draft.uploadedByMemberId !== member.id)
    throw new HttpError(404, sourceText("error.team.attachmentNotFound"));
}

function draftIds(body: DynamicRecord): string[] {
  const { attachmentDraftIds, voiceRecordingDraftId, draftId } = body;
  return [...(Array.isArray(attachmentDraftIds) ? attachmentDraftIds : []), voiceRecordingDraftId, draftId].filter(
    isString,
  );
}
