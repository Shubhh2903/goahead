import { type AppLanguage, isAppLanguage } from "./app-language";
import { INPUT_LIMITS } from "./input-limits";
import type { AgentModelId, AgentReasoningEffort } from "./ipc-agent-identity";
import type { AgentProviderId } from "./ipc-agent-status";
import { isBoundedString, isIdentifier, isNullableBoundedString } from "./ipc-bounded-values";
import type { ConversationPageAnchor } from "./ipc-conversations";
import { isBoolean, isDynamicRecord, isNumber, isOneOf } from "./runtime-values";
import { TELEGRAM_ROUTE_CHATS_LIMIT } from "./signal-protocol/telegram-route";

export const MESSAGING_PLATFORMS = ["slack", "discord", "telegram", "whatsapp", "whatsapp-agent"] as const;
export type MessagingPlatform = (typeof MESSAGING_PLATFORMS)[number];
export const CONNECTOR_MESSAGING_PLATFORMS = ["slack", "discord", "telegram"] as const;
export type ConnectorMessagingPlatform = (typeof CONNECTOR_MESSAGING_PLATFORMS)[number];

export const MESSAGING_STATUS_KEYS = [
  "working",
  "queued",
  "busy",
  "delegated",
  "stopped",
  "failed",
  "noAnswer",
] as const;
export type MessagingStatusKey = (typeof MESSAGING_STATUS_KEYS)[number];
export type MessagingStatusTexts = Record<MessagingStatusKey, string>;
export const MESSAGING_STATUS_LIMIT = 240;

export interface MessagingStatusInput {
  platform: MessagingPlatform;
  workspaceId: string;
  texts?: Partial<MessagingStatusTexts>;
}

export interface MessagingStatusSettings {
  texts: MessagingStatusTexts;
  defaults: MessagingStatusTexts;
}

export function messagingStatusChanges(
  saved: MessagingStatusTexts,
  draft: MessagingStatusTexts,
): Partial<MessagingStatusTexts> {
  const changes: Partial<MessagingStatusTexts> = {};
  for (const key of MESSAGING_STATUS_KEYS) if (saved[key] !== draft[key]) changes[key] = draft[key];
  return changes;
}

export function isMessagingStatusPatch(value: unknown): value is Partial<MessagingStatusTexts> {
  return (
    isDynamicRecord(value) &&
    Object.entries(value).every(
      ([key, text]) =>
        isOneOf(MESSAGING_STATUS_KEYS, key) && typeof text === "string" && text.length <= MESSAGING_STATUS_LIMIT,
    )
  );
}

export function isMessagingStatusTexts(value: unknown, limit = MESSAGING_STATUS_LIMIT): value is MessagingStatusTexts {
  return (
    isDynamicRecord(value) &&
    Object.keys(value).length === MESSAGING_STATUS_KEYS.length &&
    MESSAGING_STATUS_KEYS.every((key) => typeof value[key] === "string" && value[key].length <= limit)
  );
}

export function decodeMessagingStatusSettings(value: unknown): MessagingStatusSettings {
  if (!isDynamicRecord(value) || !isMessagingStatusTexts(value.texts) || !isMessagingStatusTexts(value.defaults, 1024))
    throw new Error("Invalid messaging status settings.");
  return { texts: value.texts, defaults: value.defaults };
}

export const MESSAGING_CONNECTION_STATES = [
  "connecting",
  "connected",
  "reconnecting",
  "paused",
  "invalid_token",
  "missing_scope",
  "rate_limited",
  "secret_storage_unavailable",
  "error",
  "relay_unavailable",
  "removed",
  "not_linked",
] as const;
export type MessagingConnectionState = (typeof MESSAGING_CONNECTION_STATES)[number];

export const MESSAGING_CREDENTIAL_STATES = ["missing", "saved", "unreadable"] as const;
export type MessagingCredentialState = (typeof MESSAGING_CREDENTIAL_STATES)[number];

export const MESSAGING_LIMITS = {
  name: 256,
  scope: 64,
  scopes: 32,
  connections: 32,
  threads: 200,
  /** The channels the person can pick for the inbox, and how many they may pick. */
  channelOptions: 1_000,
  watchedChannels: 50,
  drafts: 100,
  inboxConversations: 200,
  inboxMessages: 100,
  /** The files one inbox message shows. */
  inboxFiles: 20,
  /** The names, channels and emoji one inbox page looks up. */
  inboxLookups: 500,
  emojiUrl: 1_024,
  /** The longest reply, in characters after trim, that the person can send from the inbox. */
  inboxReply: 4_000,
  /** The most conversations one hide request names: every conversation of one agent. */
  hiddenThreads: 500,
  allowedRoles: 50,
  allowedSenders: 200,
  pendingRequests: 3,
  groups: 500,
  roles: 250,
  roleName: 100,
} as const;

export interface MessagingConnection {
  workspaceId: string;
  platform: MessagingPlatform;
  enabled: boolean;
  state: MessagingConnectionState;
  workspaceName: string;
  botUserId: string | null;
  /** The person who connected the workspace, when the install gave their token: the host can act as them. */
  userId: string | null;
  /** That person's handle, known while the connection is live. */
  userName: string | null;
  missingScopes: string[];
  retryAt: string | null;
  credentials: MessagingCredentialState;
  orchestratorAgentId: string | null;
  /** The channels the person picked for GoAhead's local inbox, besides their direct messages and mentions. */
  watchedChannels: SlackChannelChoice[];
  sendGuards: SlackSendGuards;
}

/** A daily time range in the host computer's time zone, as `HH:MM`. It can cross midnight. */
export interface SlackQuietHours {
  start: string;
  end: string;
}

/** What holds the messages GoAhead sends in a workspace. */
export interface SlackSendGuards {
  /** Nothing is sent while it is set. */
  paused: boolean;
  /** Null when the person set none. In them, sends wait as drafts and approvals wait too. */
  quietHours: SlackQuietHours | null;
  /**
   * The most messages agents send in any hour. Null means no limit; this version always sends null.
   * An earlier version sent a number.
   */
  hourlyLimit: number | null;
  /** How many messages agents sent in the last hour. */
  sentLastHour: number;
}

export interface SetSlackSendGuardsInput {
  workspaceId: string;
  paused?: boolean;
  quietHours?: SlackQuietHours | null;
}

const QUIET_TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;

export function isSlackQuietHours(value: unknown): value is SlackQuietHours {
  return (
    isDynamicRecord(value) &&
    typeof value.start === "string" &&
    typeof value.end === "string" &&
    QUIET_TIME.test(value.start) &&
    QUIET_TIME.test(value.end) &&
    value.start !== value.end
  );
}

function isCount(value: unknown): value is number {
  return isNumber(value) && Number.isInteger(value) && value >= 0;
}

export function isSlackSendGuards(value: unknown): value is SlackSendGuards {
  return (
    isDynamicRecord(value) &&
    isBoolean(value.paused) &&
    (value.quietHours === null || isSlackQuietHours(value.quietHours)) &&
    (value.hourlyLimit === null || isCount(value.hourlyLimit)) &&
    isCount(value.sentLastHour)
  );
}

/** A channel of the person's workspace, by id and name (without the #). */
export interface SlackChannelChoice {
  channelId: string;
  name: string;
}

/** A channel the person is in, which they can pick for the inbox. */
export interface SlackChannelOption extends SlackChannelChoice {
  isPrivate: boolean;
}

export interface SlackChannelList {
  channels: SlackChannelOption[];
}

/** Replaces the picked channels. A channel left out loses the messages GoAhead kept from it. */
export interface SetSlackWatchedChannelsInput {
  workspaceId: string;
  channels: SlackChannelChoice[];
}

export interface MessagingOverview {
  connections: MessagingConnection[];
}

export interface MessagingWorkspaceInput {
  workspaceId: string;
}

export interface SetMessagingEnabledInput {
  workspaceId: string;
  enabled: boolean;
}

export interface AddMessagingOrchestratorInput {
  workspaceId: string;
  provider?: AgentProviderId;
  model?: AgentModelId;
  reasoningEffort?: AgentReasoningEffort;
}

export interface AddMessagingOrchestratorResult {
  agentId: string;
  sectionId: string | null;
}

/**
 * One external conversation, such as a Slack direct message or channel thread, that an agent answers
 * in its own thread. The sidebar lists these under the agent; the user can read them but not write.
 */
export interface MessagingThreadSummary {
  threadId: string;
  agentId: string;
  workspaceId: string;
  platform: MessagingPlatform;
  /** The person's name for a direct message, or the place and the first words for a channel thread. */
  title: string;
  /** The start of the newest message, from either side. Null before the first message. */
  preview: string | null;
  isDirect: boolean;
  /** The newest activity, as an ISO time. The list is newest first. */
  updatedAt: string;
  unreadCount: number;
  /** Messages an agent drafted from this conversation that wait for the person's approval. */
  pendingDrafts: number;
}

/**
 * A message an agent drafted to send in Slack, which waits for the person who connected the
 * workspace. The desktop and the Slack buttons answer the same draft; the first answer counts.
 */
export interface MessagingDraft {
  draftId: string;
  workspaceId: string;
  /** The conversation where the agent was asked, and where the answer is posted. */
  threadId: string;
  agentId: string;
  /** Who gets the message: people's names, or a channel such as #general. */
  recipient: string;
  /** `user`: it goes out as the person; `bot`: as GoAhead. */
  sender: "user" | "bot";
  /** Who asked the agent for the message, when it is known. */
  requestedBy: string | null;
  text: string;
  /** ISO time. */
  createdAt: string;
}

/** Approves a draft, with the person's edited text when given, or denies it. */
export interface AnswerMessagingDraftInput {
  draftId: string;
  decision: "approve" | "deny";
  text?: string;
}

export interface MessagingThreadPageInput {
  threadId: string;
  anchor?: ConversationPageAnchor;
  limit?: number;
}

export interface MarkMessagingThreadReadInput {
  threadId: string;
  throughMessageId: string | null;
}

/** Conversations to hide from the sidebar. Nothing is deleted; a newer message shows one again. */
export interface HideMessagingThreadsInput {
  threadIds: string[];
}

/** A messaging thread got new messages or a new title. The renderer reads the list again. */
export interface MessagingThreadsChanged {
  threadId: string;
}

export function isMessagingThreadSummary(value: unknown): value is MessagingThreadSummary {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.threadId) &&
    isIdentifier(value.agentId) &&
    isIdentifier(value.workspaceId) &&
    isOneOf(MESSAGING_PLATFORMS, value.platform) &&
    isBoundedString(value.title, MESSAGING_LIMITS.name) &&
    isNullableBoundedString(value.preview, MESSAGING_LIMITS.name) &&
    isBoolean(value.isDirect) &&
    isBoundedString(value.updatedAt, 64) &&
    isNumber(value.unreadCount) &&
    Number.isInteger(value.unreadCount) &&
    value.unreadCount >= 0 &&
    isNumber(value.pendingDrafts) &&
    Number.isInteger(value.pendingDrafts) &&
    value.pendingDrafts >= 0
  );
}

export const MESSAGING_INBOX_KINDS = ["direct", "group", "mention", "channel"] as const;
export type MessagingInboxKind = (typeof MESSAGING_INBOX_KINDS)[number];

/**
 * One conversation of the person's local Slack inbox, for the desktop: a direct or group direct
 * message, the messages that mention them in a channel, or a channel they picked.
 */
export interface MessagingInboxConversation {
  conversation: string;
  kind: MessagingInboxKind;
  /** A person's name for a direct message, or a channel such as #general. */
  place: string;
  unreadCount: number;
  latestAt: string;
  /** The newest author other than the person. */
  latestFrom: string;
  preview: string;
}

/** The inbox of one workspace connected as the person. */
export interface MessagingInboxWorkspace {
  workspaceId: string;
  workspaceName: string;
  /** The agent whose sidebar row holds the inbox: the workspace's orchestrator. */
  agentId: string | null;
  conversations: MessagingInboxConversation[];
}

export interface ReadInboxConversationInput {
  workspaceId: string;
  conversation: string;
  limit?: number;
}

export interface MessagingInboxMessage {
  id: string;
  from: string;
  /** Written by the person who connected the workspace. */
  isOwn: boolean;
  text: string;
  sentAt: string;
  /** The thread the message is in, or null at the top of the conversation. */
  thread: string | null;
  /** The files the message shared, when the inbox kept them. */
  files?: MessagingInboxFile[];
}

/**
 * A file that a Slack message shared. Its bytes stay in Slack: `previewUrl` is an
 * `openbot-attachment://slack/…` address that main serves from its own cache, only for an image.
 */
export interface MessagingInboxFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  previewUrl: string | null;
  /** The file's page in Slack, which opens in the browser. */
  permalink: string | null;
}

/** The newest messages of one inbox conversation, oldest first. Reading them marks them read. */
export interface MessagingInboxPage {
  workspaceId: string;
  conversation: string;
  place: string;
  messages: MessagingInboxMessage[];
  /** Display names of the Slack users the messages mention, by user id. An unknown id is left out. */
  people?: Record<string, string>;
  /** Names of the channels the messages link, by channel id, without `#`. */
  channels?: Record<string, string>;
  /** Workspace emoji the messages use: an https image address, or `alias:<name>`. */
  customEmoji?: Record<string, string>;
}

/**
 * A reply that the person types in an inbox conversation. It goes out as the person, with their user
 * token, and needs no approval. Without `threadKey` it goes to the top of the conversation.
 */
export interface SendInboxReplyInput {
  workspaceId: string;
  /** The inbox conversation, as in `ReadInboxConversationInput`. */
  conversation: string;
  threadKey?: string;
  /** 1 to `MESSAGING_LIMITS.inboxReply` characters after trim. */
  text: string;
}

/**
 * An instruction that the person types in an inbox conversation, which starts with `@chief`. It goes
 * to the workspace's Slack Orchestrator, with the conversation as context, and not to Slack.
 */
export interface AskOrchestratorAboutInboxInput {
  workspaceId: string;
  /** The inbox conversation, as in `ReadInboxConversationInput`. */
  conversation: string;
  threadKey?: string;
  /** The text as typed, with its `@chief` prefix. */
  text: string;
}

/** The orchestrator that got the instruction, so the desktop can open its conversation. */
export interface AskOrchestratorAboutInboxResult {
  agentId: string;
}

export interface SlackRoutingWorkspaceInput {
  workspaceId: string;
}

/** The other connected person that the default computer's owner can hand the default to. */
export interface SlackRoutingPerson {
  slackUserId: string;
  displayName: string;
}

/** Which computer answers the people of a workspace who do not use GoAhead. */
export interface SlackRoutingStatus {
  /** This computer answers people without GoAhead. */
  isDefault: boolean;
  /** Other connected people the default can be handed to. Empty unless `isDefault`. */
  people: SlackRoutingPerson[];
}

export interface HandOverSlackDefaultInput {
  workspaceId: string;
  slackUserId: string;
}

/** The inbox of a workspace got a new message. The desktop reads it again. */
export interface MessagingInboxChanged {
  workspaceId: string;
}

function isInboxConversation(value: unknown): value is MessagingInboxConversation {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.conversation) &&
    isOneOf(MESSAGING_INBOX_KINDS, value.kind) &&
    isBoundedString(value.place, MESSAGING_LIMITS.name * 4) &&
    isNumber(value.unreadCount) &&
    Number.isInteger(value.unreadCount) &&
    value.unreadCount >= 0 &&
    isBoundedString(value.latestAt, 64) &&
    isBoundedString(value.latestFrom, MESSAGING_LIMITS.name) &&
    isBoundedString(value.preview, INPUT_LIMITS.messageText)
  );
}

export function isMessagingInbox(value: unknown): value is MessagingInboxWorkspace[] {
  return (
    Array.isArray(value) &&
    value.length <= MESSAGING_LIMITS.connections &&
    value.every(
      (workspace) =>
        isDynamicRecord(workspace) &&
        isIdentifier(workspace.workspaceId) &&
        isBoundedString(workspace.workspaceName, MESSAGING_LIMITS.name) &&
        (workspace.agentId === null || isIdentifier(workspace.agentId)) &&
        Array.isArray(workspace.conversations) &&
        workspace.conversations.length <= MESSAGING_LIMITS.inboxConversations &&
        workspace.conversations.every(isInboxConversation),
    )
  );
}

export function isMessagingInboxPage(value: unknown): value is MessagingInboxPage {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.workspaceId) &&
    isIdentifier(value.conversation) &&
    isBoundedString(value.place, MESSAGING_LIMITS.name * 4) &&
    Array.isArray(value.messages) &&
    value.messages.length <= MESSAGING_LIMITS.inboxMessages &&
    value.messages.every(
      (message) =>
        isDynamicRecord(message) &&
        isIdentifier(message.id) &&
        isBoundedString(message.from, MESSAGING_LIMITS.name * 2) &&
        isBoolean(message.isOwn) &&
        isBoundedString(message.text, INPUT_LIMITS.messageText) &&
        isBoundedString(message.sentAt, 64) &&
        (message.thread === null || isIdentifier(message.thread)) &&
        (message.files === undefined ||
          (Array.isArray(message.files) &&
            message.files.length <= MESSAGING_LIMITS.inboxFiles &&
            message.files.every(isInboxFile))),
    ) &&
    isOptionalNameMap(value.people, MESSAGING_LIMITS.name) &&
    isOptionalNameMap(value.channels, MESSAGING_LIMITS.name) &&
    isOptionalNameMap(value.customEmoji, MESSAGING_LIMITS.emojiUrl, isCustomEmojiValue)
  );
}

/** `previewUrl` names only main's own Slack image scheme, so the renderer loads nothing else from it. */
const INBOX_FILE_PREVIEW = /^openbot-attachment:\/\/slack\/[^/?#]+\/[^/?#]+$/u;

function isInboxFile(value: unknown): boolean {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    isBoundedString(value.name, MESSAGING_LIMITS.name * 2) &&
    isBoundedString(value.mimeType, 255) &&
    isNumber(value.size) &&
    value.size >= 0 &&
    (value.previewUrl === null ||
      (isBoundedString(value.previewUrl, 1_024) && INBOX_FILE_PREVIEW.test(value.previewUrl))) &&
    (value.permalink === null || (isBoundedString(value.permalink, 2_048) && isHttpsUrl(value.permalink)))
  );
}

function isCustomEmojiValue(value: string): boolean {
  return value.startsWith("alias:") || isHttpsUrl(value);
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function isOptionalNameMap(value: unknown, maximum: number, check: (entry: string) => boolean = () => true): boolean {
  if (value === undefined) return true;
  if (!isDynamicRecord(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= MESSAGING_LIMITS.inboxLookups &&
    entries.every(
      ([key, entry]) =>
        key.length > 0 && key.length <= MESSAGING_LIMITS.name && isBoundedString(entry, maximum) && check(entry),
    )
  );
}

export function isMessagingInboxChanged(value: unknown): value is MessagingInboxChanged {
  return isDynamicRecord(value) && isIdentifier(value.workspaceId);
}

export function isMessagingDraft(value: unknown): value is MessagingDraft {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.draftId) &&
    isIdentifier(value.workspaceId) &&
    isIdentifier(value.threadId) &&
    isIdentifier(value.agentId) &&
    isBoundedString(value.recipient, MESSAGING_LIMITS.name * 4) &&
    isOneOf(["user", "bot"] as const, value.sender) &&
    isNullableBoundedString(value.requestedBy, MESSAGING_LIMITS.name) &&
    isBoundedString(value.text, INPUT_LIMITS.messageText) &&
    isBoundedString(value.createdAt, 64)
  );
}

export function isMessagingDrafts(value: unknown): value is MessagingDraft[] {
  return Array.isArray(value) && value.length <= MESSAGING_LIMITS.drafts && value.every(isMessagingDraft);
}

export function isMessagingThreadSummaries(value: unknown): value is MessagingThreadSummary[] {
  return Array.isArray(value) && value.length <= MESSAGING_LIMITS.threads && value.every(isMessagingThreadSummary);
}

export function isMessagingThreadsChanged(value: unknown): value is MessagingThreadsChanged {
  return isDynamicRecord(value) && isIdentifier(value.threadId);
}

export function isSlackChannelChoice(value: unknown): value is SlackChannelChoice {
  return isDynamicRecord(value) && isIdentifier(value.channelId) && isBoundedString(value.name, MESSAGING_LIMITS.name);
}

export function isSlackChannelList(value: unknown): value is SlackChannelList {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.channels) &&
    value.channels.length <= MESSAGING_LIMITS.channelOptions &&
    value.channels.every(
      (channel) => isSlackChannelChoice(channel) && isDynamicRecord(channel) && isBoolean(channel.isPrivate),
    )
  );
}
export interface MessagingRole {
  id: string;
  name: string;
}

export interface DiscordAccess {
  allowedRoles: MessagingRole[];
}

export interface DiscordRoleList {
  roles: MessagingRole[];
}

export interface SetDiscordAccessInput {
  workspaceId: string;
  allowedRoles: MessagingRole[];
}

export interface HostDiscordAccessInput {
  workspaceId: string;
}

export type HostSetDiscordAccessInput = SetDiscordAccessInput;

export type SlackOverview = MessagingOverview;
export type SlackWorkspaceInput = MessagingWorkspaceInput;
export type SetSlackEnabledInput = SetMessagingEnabledInput;
export type AddSlackOrchestratorInput = AddMessagingOrchestratorInput;
export type AddSlackOrchestratorResult = AddMessagingOrchestratorResult;

export type TelegramOverview = MessagingOverview;
export type TelegramChatInput = MessagingWorkspaceInput;
export type SetTelegramEnabledInput = SetMessagingEnabledInput;

export interface ConnectTelegramChatInput {
  place: "group" | "direct";
}

export interface MessagingConnectPage {
  url: string;
  nonce: string | null;
}

export interface HostMessagingPlatformInput {
  platform: ConnectorMessagingPlatform;
}

export interface HostMessagingConnectInput extends HostMessagingPlatformInput {
  place: ConnectTelegramChatInput["place"] | null;
}

export interface HostMessagingWorkspaceInput extends HostMessagingPlatformInput {
  workspaceId: string;
}

export interface HostSetMessagingEnabledInput extends HostMessagingWorkspaceInput {
  enabled: boolean;
}

export interface HostAddMessagingOrchestratorInput extends HostMessagingPlatformInput {
  workspaceId: string | null;
}

const MESSAGING_PAGE_HOSTS: Record<ConnectorMessagingPlatform, string> = {
  slack: "slack.com",
  discord: "discord.com",
  telegram: "t.me",
};

export function messagingPage(platform: ConnectorMessagingPlatform, address: string | null): string | null {
  const url = address === null ? null : URL.parse(address);
  return url?.protocol === "https:" && url.hostname === MESSAGING_PAGE_HOSTS[platform] && url.port === ""
    ? url.toString()
    : null;
}

const NO_SLACK_ACCOUNT: Pick<MessagingConnection, "userId" | "userName" | "watchedChannels" | "sendGuards"> = {
  userId: null,
  userName: null,
  watchedChannels: [],
  sendGuards: { paused: false, quietHours: null, hourlyLimit: null, sentLastHour: 0 },
};

export function decodeHostMessagingOverview(value: unknown): MessagingOverview {
  const connections =
    isDynamicRecord(value) && Array.isArray(value.connections) && value.connections.length <= TELEGRAM_ROUTE_CHATS_LIMIT
      ? value.connections.map((connection: unknown) =>
          isDynamicRecord(connection)
            ? {
                ...NO_SLACK_ACCOUNT,
                ...connection,
                state: isOneOf(MESSAGING_CONNECTION_STATES, connection.state) ? connection.state : "error",
                credentials: isOneOf(MESSAGING_CREDENTIAL_STATES, connection.credentials)
                  ? connection.credentials
                  : "unreadable",
              }
            : connection,
        )
      : null;
  const overview = { connections };
  if (!isTelegramOverview(overview)) throw new Error("Invalid messaging response.");
  return overview;
}

export type AddTelegramOrchestratorInput = Omit<AddMessagingOrchestratorInput, "workspaceId">;

function isScopeList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MESSAGING_LIMITS.scopes &&
    value.every((scope) => isBoundedString(scope, MESSAGING_LIMITS.scope))
  );
}

export function isMessagingConnection(value: unknown): value is MessagingConnection {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.workspaceId) &&
    isOneOf(MESSAGING_PLATFORMS, value.platform) &&
    isBoolean(value.enabled) &&
    isOneOf(MESSAGING_CONNECTION_STATES, value.state) &&
    isBoundedString(value.workspaceName, MESSAGING_LIMITS.name) &&
    isNullableBoundedString(value.botUserId, MESSAGING_LIMITS.name) &&
    isNullableBoundedString(value.userId, MESSAGING_LIMITS.name) &&
    isNullableBoundedString(value.userName, MESSAGING_LIMITS.name) &&
    isScopeList(value.missingScopes) &&
    isNullableBoundedString(value.retryAt, 64) &&
    isOneOf(MESSAGING_CREDENTIAL_STATES, value.credentials) &&
    (value.orchestratorAgentId === null || isIdentifier(value.orchestratorAgentId)) &&
    Array.isArray(value.watchedChannels) &&
    value.watchedChannels.length <= MESSAGING_LIMITS.watchedChannels &&
    value.watchedChannels.every(isSlackChannelChoice) &&
    isSlackSendGuards(value.sendGuards)
  );
}

export function isMessagingOverview(value: unknown): value is MessagingOverview {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.connections) &&
    value.connections.length <= MESSAGING_LIMITS.connections &&
    value.connections.every(isMessagingConnection)
  );
}

export function isAddMessagingOrchestratorResult(value: unknown): value is AddMessagingOrchestratorResult {
  return (
    isDynamicRecord(value) && isIdentifier(value.agentId) && (value.sectionId === null || isIdentifier(value.sectionId))
  );
}

export function isAskOrchestratorAboutInboxResult(value: unknown): value is AskOrchestratorAboutInboxResult {
  return isDynamicRecord(value) && isIdentifier(value.agentId);
}

export function isSlackRoutingStatus(value: unknown): value is SlackRoutingStatus {
  return (
    isDynamicRecord(value) &&
    isBoolean(value.isDefault) &&
    Array.isArray(value.people) &&
    value.people.length <= MESSAGING_LIMITS.connections &&
    value.people.every(
      (person) =>
        isDynamicRecord(person) &&
        isIdentifier(person.slackUserId) &&
        isBoundedString(person.displayName, MESSAGING_LIMITS.name),
    )
  );
}
export function isTelegramOverview(value: unknown): value is TelegramOverview {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.connections) &&
    value.connections.length <= TELEGRAM_ROUTE_CHATS_LIMIT &&
    value.connections.every(isMessagingConnection)
  );
}

const ROLE_ID = /^[0-9]{1,24}$/u;

export function isMessagingRole(value: unknown): value is MessagingRole {
  return (
    isDynamicRecord(value) &&
    typeof value.id === "string" &&
    ROLE_ID.test(value.id) &&
    isBoundedString(value.name, MESSAGING_LIMITS.roleName)
  );
}

function isRoleList(value: unknown, limit: number): value is MessagingRole[] {
  return Array.isArray(value) && value.length <= limit && value.every(isMessagingRole);
}

export function isDiscordAccess(value: unknown): value is DiscordAccess {
  return isDynamicRecord(value) && isRoleList(value.allowedRoles, MESSAGING_LIMITS.allowedRoles);
}

export function isDiscordRoleList(value: unknown): value is DiscordRoleList {
  return isDynamicRecord(value) && isRoleList(value.roles, MESSAGING_LIMITS.roles);
}

export function parseDiscordAllowedRoles(value: unknown): MessagingRole[] | null {
  if (!isRoleList(value, MESSAGING_LIMITS.allowedRoles)) return null;
  const ids = new Set(value.map((role) => role.id));
  return ids.size === value.length ? value.map((role) => ({ id: role.id, name: role.name })) : null;
}

export interface WhatsAppSender {
  id: string;
  kind: "contact" | "group";
  name: string;
  readOnly?: boolean;
  everyMessage?: boolean;
}

export interface WhatsAppPairingRequest {
  code: string;
  senderId: string;
  name: string;
  expiresAt: string;
}

export interface WhatsAppAccount {
  workspaceId: string;
  ownNumber: boolean;
  workingMessage?: boolean;
  statusReactions?: boolean;
  failureNotices?: WhatsAppFailureNotices;
  allowedSenders: WhatsAppSender[];
  pendingRequests: WhatsAppPairingRequest[];
}

export interface WhatsAppOverview extends MessagingOverview {
  accounts: WhatsAppAccount[];
}

export interface StartWhatsAppLinkInput {
  method: "qr" | "code";
  phoneNumber: string | null;
  ownNumber: boolean;
}

export interface WhatsAppLinkState {
  status: "idle" | "waiting" | "linked" | "failed";
  qr: string | null;
  code: string | null;
  workspaceId: string | null;
  error: "timeout" | "refused" | "busy" | "unavailable" | null;
}

export interface WhatsAppGroup {
  id: string;
  name: string;
}

export interface WhatsAppGroupList {
  groups: WhatsAppGroup[];
}

export interface WhatsAppSenderInput {
  workspaceId: string;
  sender: WhatsAppSender;
}

export interface RemoveWhatsAppSenderInput {
  workspaceId: string;
  senderId: string;
}

export interface AnswerWhatsAppRequestInput {
  workspaceId: string;
  code: string;
  approve: boolean;
}

export interface SetWhatsAppOwnNumberInput {
  workspaceId: string;
  ownNumber: boolean;
}

export interface SetWhatsAppWorkingMessageInput {
  workspaceId: string;
  workingMessage: boolean;
}

export interface WhatsAppWorkingMessageList {
  numbers: { workspaceId: string; workingMessage: boolean }[];
}

export interface SetWhatsAppStatusReactionsInput {
  workspaceId: string;
  statusReactions: boolean;
}

export interface WhatsAppStatusReactionsList {
  numbers: { workspaceId: string; statusReactions: boolean }[];
}

export type WhatsAppFailureNotices = {
  privateGroups: boolean;
  language: AppLanguage;
};

export const DEFAULT_WHATSAPP_FAILURE_NOTICES: WhatsAppFailureNotices = {
  privateGroups: false,
  language: "system",
};

export interface SetWhatsAppFailureNoticesInput {
  workspaceId: string;
  failureNotices: Partial<WhatsAppFailureNotices>;
}

export interface WhatsAppFailureNoticesList {
  numbers: { workspaceId: string; failureNotices: WhatsAppFailureNotices }[];
}

export interface SetWhatsAppSenderReadOnlyInput {
  workspaceId: string;
  senderId: string;
  readOnly: boolean;
}

export interface WhatsAppReadOnlyList {
  numbers: { workspaceId: string; readOnly: string[] }[];
}

export interface SetWhatsAppGroupEveryMessageInput {
  workspaceId: string;
  groupId: string;
  everyMessage: boolean;
}

export interface WhatsAppEveryMessageList {
  numbers: { workspaceId: string; everyMessage: string[] }[];
}

export type AddWhatsAppOrchestratorInput = Omit<AddMessagingOrchestratorInput, "workspaceId">;

export type WhatsAppAgentOverview = MessagingOverview;

export const WHATSAPP_AGENT_LIMIT = 5;

export interface ConnectWhatsAppAgentInput {
  token: string;
  agentId: string;
  replaceWorkspaceId: string | null;
}

export interface WhatsAppAgentWorkspaceInput {
  workspaceId: string;
}

export interface ConnectWhatsAppAgentResult {
  workspaceId: string;
}

const WHATSAPP_AGENT_TOKEN = /^[\x21-\x7e]{16,2048}$/u;

export function parseWhatsAppAgentToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = value.trim();
  return WHATSAPP_AGENT_TOKEN.test(token) ? token : null;
}

export function isWhatsAppAgentOverview(value: unknown): value is WhatsAppAgentOverview {
  return (
    isMessagingOverview(value) && value.connections.every((connection) => connection.platform === "whatsapp-agent")
  );
}

export function decodeHostWhatsAppAgentOverview(value: unknown): WhatsAppAgentOverview {
  const overview = decodeHostMessagingOverview(value);
  if (!isWhatsAppAgentOverview(overview)) throw new Error("Invalid WhatsApp response.");
  return overview;
}

export function isConnectWhatsAppAgentResult(value: unknown): value is ConnectWhatsAppAgentResult {
  return isDynamicRecord(value) && isIdentifier(value.workspaceId);
}

const WHATSAPP_NUMBER = /^[0-9]{5,20}$/u;
const WHATSAPP_GROUP = /^[0-9-]{5,64}@g\.us$/u;
const WHATSAPP_CODE = /^[A-Z0-9]{6}$/u;
const PAIRING_CODE = /^[A-Z0-9]{8}$/u;

export function isWhatsAppSender(value: unknown): value is WhatsAppSender {
  return (
    isDynamicRecord(value) &&
    typeof value.id === "string" &&
    (value.kind === "contact"
      ? WHATSAPP_NUMBER.test(value.id)
      : value.kind === "group" && WHATSAPP_GROUP.test(value.id)) &&
    isBoundedString(value.name, MESSAGING_LIMITS.name) &&
    (value.readOnly === undefined || isBoolean(value.readOnly)) &&
    (value.everyMessage === undefined || isBoolean(value.everyMessage))
  );
}

function isWhatsAppPairingRequest(value: unknown): value is WhatsAppPairingRequest {
  return (
    isDynamicRecord(value) &&
    typeof value.code === "string" &&
    WHATSAPP_CODE.test(value.code) &&
    typeof value.senderId === "string" &&
    WHATSAPP_NUMBER.test(value.senderId) &&
    isBoundedString(value.name, MESSAGING_LIMITS.name) &&
    isBoundedString(value.expiresAt, 64)
  );
}

function isWhatsAppAccount(value: unknown): value is WhatsAppAccount {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.workspaceId) &&
    isBoolean(value.ownNumber) &&
    (value.workingMessage === undefined || isBoolean(value.workingMessage)) &&
    (value.statusReactions === undefined || isBoolean(value.statusReactions)) &&
    (value.failureNotices === undefined || isWhatsAppFailureNotices(value.failureNotices)) &&
    Array.isArray(value.allowedSenders) &&
    value.allowedSenders.length <= MESSAGING_LIMITS.allowedSenders &&
    value.allowedSenders.every(isWhatsAppSender) &&
    Array.isArray(value.pendingRequests) &&
    value.pendingRequests.length <= MESSAGING_LIMITS.pendingRequests &&
    value.pendingRequests.every(isWhatsAppPairingRequest)
  );
}

export function isWhatsAppOverview(value: unknown): value is WhatsAppOverview {
  return (
    isMessagingOverview(value) &&
    isDynamicRecord(value) &&
    Array.isArray(value.accounts) &&
    value.accounts.length <= MESSAGING_LIMITS.connections &&
    value.accounts.every(isWhatsAppAccount)
  );
}

export function isWhatsAppLinkState(value: unknown): value is WhatsAppLinkState {
  return (
    isDynamicRecord(value) &&
    isOneOf(["idle", "waiting", "linked", "failed"] as const, value.status) &&
    isNullableBoundedString(value.qr, 1_024) &&
    (value.code === null || (typeof value.code === "string" && PAIRING_CODE.test(value.code))) &&
    (value.workspaceId === null || isIdentifier(value.workspaceId)) &&
    (value.error === null || isOneOf(WHATSAPP_LINK_ERRORS, value.error))
  );
}

const WHATSAPP_LINK_ERRORS = ["timeout", "refused", "busy", "unavailable"] as const;

export function decodeHostWhatsAppOverview(value: unknown): WhatsAppOverview {
  const overview = { ...decodeHostMessagingOverview(value), accounts: isDynamicRecord(value) ? value.accounts : null };
  if (!isWhatsAppOverview(overview)) throw new Error("Invalid WhatsApp response.");
  return overview;
}

export function isWhatsAppWorkingMessageList(value: unknown): value is WhatsAppWorkingMessageList {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.numbers) &&
    value.numbers.length <= MESSAGING_LIMITS.connections &&
    value.numbers.every(
      (entry: unknown) => isDynamicRecord(entry) && isIdentifier(entry.workspaceId) && isBoolean(entry.workingMessage),
    )
  );
}

export function withWhatsAppWorkingMessages(
  overview: WhatsAppOverview,
  settings: WhatsAppWorkingMessageList | null,
): WhatsAppOverview {
  if (!settings) return overview;
  const values = new Map(settings.numbers.map((entry) => [entry.workspaceId, entry.workingMessage]));
  return {
    ...overview,
    accounts: overview.accounts.map((account) => {
      const workingMessage = values.get(account.workspaceId);
      return workingMessage === undefined ? account : { ...account, workingMessage };
    }),
  };
}

export function isWhatsAppStatusReactionsList(value: unknown): value is WhatsAppStatusReactionsList {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.numbers) &&
    value.numbers.length <= MESSAGING_LIMITS.connections &&
    value.numbers.every(
      (entry: unknown) => isDynamicRecord(entry) && isIdentifier(entry.workspaceId) && isBoolean(entry.statusReactions),
    )
  );
}

export function withWhatsAppStatusReactions(
  overview: WhatsAppOverview,
  settings: WhatsAppStatusReactionsList | null,
): WhatsAppOverview {
  if (!settings) return overview;
  const values = new Map(settings.numbers.map((entry) => [entry.workspaceId, entry.statusReactions]));
  return {
    ...overview,
    accounts: overview.accounts.map((account) => {
      const statusReactions = values.get(account.workspaceId);
      return statusReactions === undefined ? account : { ...account, statusReactions };
    }),
  };
}

export function isWhatsAppFailureNoticeUpdate(value: unknown): value is Partial<WhatsAppFailureNotices> {
  return (
    isDynamicRecord(value) &&
    (value.privateGroups !== undefined || value.language !== undefined) &&
    (value.privateGroups === undefined || isBoolean(value.privateGroups)) &&
    (value.language === undefined || isAppLanguage(value.language))
  );
}

function isWhatsAppFailureNotices(value: unknown): value is WhatsAppFailureNotices {
  return isWhatsAppFailureNoticeUpdate(value) && value.privateGroups !== undefined && value.language !== undefined;
}

export function decodeHostWhatsAppFailureNotices(value: unknown): WhatsAppFailureNoticesList {
  if (!isDynamicRecord(value) || !Array.isArray(value.numbers) || value.numbers.length > MESSAGING_LIMITS.connections)
    throw new Error("Invalid WhatsApp failure notices response.");
  return {
    numbers: value.numbers.map((entry: unknown) => {
      if (
        !isDynamicRecord(entry) ||
        !isIdentifier(entry.workspaceId) ||
        !isWhatsAppFailureNotices(entry.failureNotices)
      )
        throw new Error("Invalid WhatsApp failure notices response.");
      return { workspaceId: entry.workspaceId, failureNotices: entry.failureNotices };
    }),
  };
}

export function withWhatsAppSettings(
  overview: WhatsAppOverview,
  workingMessages: WhatsAppWorkingMessageList | null,
  statusReactions: WhatsAppStatusReactionsList | null,
  readOnly: WhatsAppReadOnlyList | null,
  everyMessage: WhatsAppEveryMessageList | null,
  notices: WhatsAppFailureNoticesList | null,
): WhatsAppOverview {
  const working = withWhatsAppWorkingMessages(overview, workingMessages);
  const reactions = withWhatsAppStatusReactions(working, statusReactions);
  const settings = withWhatsAppEveryMessage(withWhatsAppReadOnly(reactions, readOnly), everyMessage);
  if (!notices) return settings;
  const values = new Map(notices.numbers.map((entry) => [entry.workspaceId, entry.failureNotices]));
  return {
    ...settings,
    accounts: settings.accounts.map((account) => {
      const failureNotices = values.get(account.workspaceId);
      return failureNotices ? { ...account, failureNotices } : account;
    }),
  };
}

export function isWhatsAppReadOnlyList(value: unknown): value is WhatsAppReadOnlyList {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.numbers) &&
    value.numbers.length <= MESSAGING_LIMITS.connections &&
    value.numbers.every(
      (entry: unknown) =>
        isDynamicRecord(entry) &&
        isIdentifier(entry.workspaceId) &&
        Array.isArray(entry.readOnly) &&
        entry.readOnly.length <= MESSAGING_LIMITS.allowedSenders &&
        entry.readOnly.every((id: unknown) => isBoundedString(id, 128)),
    )
  );
}

export function withWhatsAppReadOnly(
  overview: WhatsAppOverview,
  settings: WhatsAppReadOnlyList | null,
): WhatsAppOverview {
  if (!settings) return overview;
  const values = new Map(settings.numbers.map((entry) => [entry.workspaceId, new Set(entry.readOnly)]));
  return {
    ...overview,
    accounts: overview.accounts.map((account) => {
      const readOnly = values.get(account.workspaceId);
      return readOnly
        ? {
            ...account,
            allowedSenders: account.allowedSenders.map((sender) => ({ ...sender, readOnly: readOnly.has(sender.id) })),
          }
        : account;
    }),
  };
}

export function isWhatsAppEveryMessageList(value: unknown): value is WhatsAppEveryMessageList {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.numbers) &&
    value.numbers.length <= MESSAGING_LIMITS.connections &&
    value.numbers.every(
      (entry: unknown) =>
        isDynamicRecord(entry) &&
        isIdentifier(entry.workspaceId) &&
        Array.isArray(entry.everyMessage) &&
        entry.everyMessage.length <= MESSAGING_LIMITS.allowedSenders &&
        entry.everyMessage.every((id: unknown) => isBoundedString(id, 128)),
    )
  );
}

export function withWhatsAppEveryMessage(
  overview: WhatsAppOverview,
  settings: WhatsAppEveryMessageList | null,
): WhatsAppOverview {
  if (!settings) return overview;
  const values = new Map(settings.numbers.map((entry) => [entry.workspaceId, new Set(entry.everyMessage)]));
  return {
    ...overview,
    accounts: overview.accounts.map((account) => {
      const everyMessage = values.get(account.workspaceId);
      return everyMessage
        ? {
            ...account,
            allowedSenders: account.allowedSenders.map((sender) =>
              sender.kind === "group" ? { ...sender, everyMessage: everyMessage.has(sender.id) } : sender,
            ),
          }
        : account;
    }),
  };
}

export function decodeHostWhatsAppLinkState(value: unknown): WhatsAppLinkState {
  const state =
    isDynamicRecord(value) && value.error !== null && !isOneOf(WHATSAPP_LINK_ERRORS, value.error)
      ? { ...value, error: "unavailable" }
      : value;
  if (!isWhatsAppLinkState(state)) throw new Error("Invalid WhatsApp response.");
  return state;
}

export function isWhatsAppGroupList(value: unknown): value is WhatsAppGroupList {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.groups) &&
    value.groups.length <= MESSAGING_LIMITS.groups &&
    value.groups.every(
      (group: unknown) =>
        isDynamicRecord(group) &&
        typeof group.id === "string" &&
        WHATSAPP_GROUP.test(group.id) &&
        isBoundedString(group.name, MESSAGING_LIMITS.name),
    )
  );
}

export function parseWhatsAppPhoneNumber(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const digits = value.replace(/[\s()+-]/gu, "");
  return WHATSAPP_NUMBER.test(digits) ? digits : null;
}

export function parseWhatsAppRequestCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return WHATSAPP_CODE.test(code) ? code : null;
}
