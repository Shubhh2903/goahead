import { type ChannelMessage, canAdministerServer } from "@openbot/contracts/ipc";
import { SETTING_LINK_MARKERS_CAPABILITY } from "@openbot/contracts/team-protocol/setting-link-markers-v1";
import { sourceText } from "@openbot/i18n/source";
import type { ChannelService } from "../../backend/channel-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { AttachmentPlaces } from "../../backend/mailbox-store";
import type { WorkflowFileSearch } from "../../backend/workflows/workflow-run-store";
import { type ResolvedSharedFile, WorkspacePathRefused } from "../../backend/workspace-paths";
import type { TeamApiAgents, TeamApiMailbox, TeamApiWorkflows } from "./dependencies";
import { HttpError } from "./http-error";
import type { TeamApiRequestContext } from "./request-context";
import { channelVisible, shownChannelMessage } from "./route-channels";
import { rethrowWorkspacePathError } from "./route-workspace-directory";
import { workflowPlaceVisible } from "./workflow-visibility";

export interface AttachmentAccessSources {
  agents: Pick<TeamApiAgents, "listAgents">;
  mailbox: Pick<TeamApiMailbox, "attachmentPlaces" | "attachmentThreadAgentIds">;
  channels: Pick<ChannelService, "store"> | undefined;
  workflows: Pick<TeamApiWorkflows, "filePlaces" | "get" | "versionGraph"> | undefined;
  hiddenAgentIds: ReadonlySet<string>;
}

export interface SharedFileSources extends Omit<AttachmentAccessSources, "agents" | "mailbox"> {
  agents: Pick<TeamApiAgents, "listAgents" | "resolveSharedFile">;
  mailbox: AttachmentAccessSources["mailbox"] & Pick<TeamApiMailbox, "transferAttachmentIds">;
}

type AttachmentViewer = Pick<TeamApiRequestContext, "agentLevel" | "capabilities" | "member" | "protocol">;

export async function readableSharedFile(
  context: AttachmentViewer,
  sources: SharedFileSources,
  path: string,
): Promise<ResolvedSharedFile> {
  const { agents, mailbox } = sources;
  const mayOpen = async (resolvedPath: string) => {
    if (canAdministerServer(context.member.role)) return true;
    const attachmentIds = await runCauseEffect(mailbox.transferAttachmentIds(resolvedPath));
    if (attachmentIds === null) return true;
    for (const id of attachmentIds) if (await mayReadAttachment(context, sources, id)) return true;
    return false;
  };
  const resolve = (options?: { allowDirectory: true }) =>
    runCauseEffect(agents.resolveSharedFile(path, options)).catch((error: unknown) => {
      throw isMissingPath(error) ? sharedFileGone() : error;
    });
  try {
    const file = await resolve();
    if (!(await mayOpen(file.path))) throw sharedFileGone();
    return file;
  } catch (error) {
    if (error instanceof WorkspacePathRefused && error.reason === "not-file") {
      const folder = await resolve({ allowDirectory: true }).catch(rethrowWorkspacePathError);
      if (!(await mayOpen(folder.path))) throw sharedFileGone();
    }
    return rethrowWorkspacePathError(error);
  }
}

function isMissingPath(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

function sharedFileGone(): HttpError {
  return new HttpError(404, sourceText("error.backend.fileGone"));
}

export async function mayReadAttachment(
  context: AttachmentViewer,
  { agents, mailbox, channels, workflows, hiddenAgentIds }: AttachmentAccessSources,
  attachmentId: string,
): Promise<boolean> {
  const { member } = context;
  if (canAdministerServer(member.role)) return true;
  const { draft, messages, generated } = mailbox.attachmentPlaces(attachmentId);
  if (draft) return draft.uploadedByMemberId === member.id;

  const living = new Set(agents.listAgents().map((agent) => agent.id));
  const agentShown = (agentId: string) =>
    living.has(agentId) && !hiddenAgentIds.has(agentId) && context.agentLevel(agentId) !== "none";
  if (messages.some((message) => message.agentIds.some(agentShown))) return true;
  if (generated.some(({ agentId }) => agentId !== null && agentShown(agentId))) return true;

  if (
    channels &&
    channelShowsAttachment(channels, attachmentId, { messages, generated }, hiddenAgentIds, context.capabilities)
  )
    return true;

  const ownerless = generated.filter(({ agentId }) => agentId === null);
  if (ownerless.length === 0) return false;
  const viewer = { admin: false, protocol: context.protocol, hiddenAgentIds };
  const workflowAccess = async (search: WorkflowFileSearch): Promise<"shown" | "hidden" | "none"> => {
    if (!workflows) return "none";
    const places = await runCauseEffect(workflows.filePlaces(attachmentId, search));
    for (const place of places) if (await workflowPlaceVisible(viewer, workflows, agents, place)) return "shown";
    return places.length > 0 ? "hidden" : "none";
  };
  if ((await workflowAccess("known")) === "shown") return true;
  if (mailbox.attachmentThreadAgentIds(attachmentId).some(agentShown)) return true;
  const access = await workflowAccess("all");
  if (access !== "none") return access === "shown";
  return ownerless.some(({ uploadedByMemberId }) => uploadedByMemberId === member.id);
}

function channelShowsAttachment(
  channels: Pick<ChannelService, "store">,
  attachmentId: string,
  { messages, generated }: Pick<AttachmentPlaces, "messages" | "generated">,
  hiddenAgentIds: ReadonlySet<string>,
  capabilities: ReadonlySet<string>,
): boolean {
  const { store } = channels;
  const settingLinks = capabilities.has(SETTING_LINK_MARKERS_CAPABILITY);
  const shows = (item: ChannelMessage | null) =>
    item !== null &&
    shownChannelMessage(item, hiddenAgentIds, settingLinks) &&
    [...(item.message.attachments ?? []), item.message.voiceRecording].some((file) => file?.id === attachmentId);
  const readable = (channelId: string) =>
    store.exists(channelId) && channelVisible(channels, channelId, hiddenAgentIds);

  const channelIds = new Set<string>();
  for (const { channelId, messageId } of messages) {
    if (channelId === null || !readable(channelId)) continue;
    if (shows(store.message(channelId, messageId))) return true;
    channelIds.add(channelId);
  }
  for (const { threadId } of generated) {
    const channelId = threadId === null ? null : store.channelForThread(threadId);
    if (channelId !== null && readable(channelId)) channelIds.add(channelId);
  }
  return [...channelIds].some((channelId) => store.messagesMentioning(channelId, 0, [attachmentId]).some(shows));
}
