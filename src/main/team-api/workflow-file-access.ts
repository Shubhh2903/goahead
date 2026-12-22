import { canAdministerServer, type WorkflowGraph } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { type AttachmentAccessSources, mayReadAttachment } from "./attachment-access";
import { HttpError } from "./http-error";
import type { TeamApiRequestContext } from "./request-context";
import { workflowPlaceVisible } from "./workflow-visibility";

const REMOVED_FILE_LIMIT = 1_000;

type WorkflowSource = NonNullable<AttachmentAccessSources["workflows"]>;

const removedFiles = new WeakMap<WorkflowSource, Map<string, Set<string>>>();

function graphFileIds(graph: WorkflowGraph): Set<string> {
  return new Set(
    graph.nodes.flatMap(({ kind, fields }) =>
      kind === "asset" && typeof fields.fileId === "string" && fields.fileId ? [fields.fileId] : [],
    ),
  );
}

export async function requireReadableFiles(
  context: TeamApiRequestContext,
  sources: AttachmentAccessSources & { workflows: WorkflowSource },
  before: WorkflowGraph | null,
  after: WorkflowGraph,
): Promise<void> {
  if (canAdministerServer(context.member.role)) return;
  const kept = before ? graphFileIds(before) : new Set<string>();
  for (const fileId of graphFileIds(after)) {
    if (kept.has(fileId) || (await mayReadAttachment(context, sources, fileId))) continue;
    if (!(await removedFromVisibleWorkflow(context, sources, fileId)))
      throw new HttpError(404, sourceText("error.workflow.pictureMissing"));
  }
}

export function rememberRemovedFiles(
  workflows: WorkflowSource,
  workflowId: string,
  before: WorkflowGraph,
  after: WorkflowGraph,
): void {
  const kept = graphFileIds(after);
  const files = removedFiles.get(workflows) ?? new Map<string, Set<string>>();
  removedFiles.set(workflows, files);
  for (const fileId of graphFileIds(before)) {
    if (kept.has(fileId)) continue;
    const workflowIds = files.get(fileId) ?? new Set<string>();
    files.delete(fileId);
    files.set(fileId, workflowIds.add(workflowId));
  }
  for (const fileId of files.keys()) {
    if (files.size <= REMOVED_FILE_LIMIT) break;
    files.delete(fileId);
  }
}

async function removedFromVisibleWorkflow(
  context: TeamApiRequestContext,
  { agents, workflows, hiddenAgentIds }: AttachmentAccessSources & { workflows: WorkflowSource },
  fileId: string,
): Promise<boolean> {
  const viewer = { admin: false, protocol: context.protocol, hiddenAgentIds };
  for (const workflowId of removedFiles.get(workflows)?.get(fileId) ?? [])
    if (await workflowPlaceVisible(viewer, workflows, agents, { workflowId, versionId: null })) return true;
  return false;
}
