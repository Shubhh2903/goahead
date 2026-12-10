import type { OwnerCallView } from "@openbot/contracts/ipc";
import { OwnerCallCard } from "@openbot/ui/features/conversation/OwnerCallCard";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

const call: OwnerCallView = {
  callId: "owner-call-story",
  agentId: "mira",
  agentName: "Mira",
  threadId: "mira-weekly-sales",
  taskTitle: "Weekly sales report",
  question: "Which total should I use in the weekly report: gross sales of $24,680 or net sales of $23,940?",
  state: "ringing",
  expiresAt: "2026-12-10T12:01:00.000Z",
  claimedHere: false,
  decision: null,
  test: false,
};

const meta = {
  title: "Conversation/OwnerCallCard",
  component: OwnerCallCard,
  args: {
    call,
    phase: "ringing",
    serverName: "Studio Mac mini",
    context: { channelName: null, approval: false },
    busy: false,
    error: null,
    onAnswer: () => undefined,
    onReplyInChat: () => undefined,
    onDecline: () => undefined,
    onEnd: () => undefined,
    onConfirm: () => undefined,
    onOpenTask: () => undefined,
    onOpenApproval: () => undefined,
    onDismiss: () => undefined,
  },
  decorators: [
    (Story) => (
      <main class="foundation-story">
        <Story />
      </main>
    ),
  ],
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta<typeof OwnerCallCard>;
export default meta;
type Story = StoryObj<typeof meta>;

const live = { ...call, state: "claimed" as const, claimedHere: true };

export const Ringing: Story = {};
export const Live: Story = { args: { call: live, phase: "live" } };
export const LiveInSharedChannel: Story = {
  args: { call: live, phase: "live", context: { channelName: "sales", approval: false } },
};
export const LiveWithApproval: Story = {
  args: { call: live, phase: "live", context: { channelName: null, approval: true } },
};
export const LiveOnAnotherServer: Story = { args: { call: live, phase: "live", context: null } };
export const Delivered: Story = {
  args: { call: { ...live, state: "delivered", decision: "Use net sales, $23,940" }, phase: "delivered" },
};
export const Unresolved: Story = {
  args: { call: { ...live, state: "unresolved", decision: "Use net sales, $23,940" }, phase: "unresolved" },
};
export const Missed: Story = { args: { call: { ...call, state: "missed" }, phase: "missed" } };
export const AnsweredElsewhere: Story = { args: { call: { ...call, state: "claimed" }, phase: "elsewhere" } };
export const AccessEnded: Story = { args: { call: { ...live, state: "ended" }, phase: "access-ended" } };
export const TestRing: Story = {
  args: { call: { ...call, agentId: "owner-call-test", agentName: "", taskTitle: null, question: "", test: true } },
};
