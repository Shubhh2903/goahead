import type { FilePreview } from "@openbot/contracts/ipc";
import type { ReportEvidenceList, ReportEvidencePassage } from "@openbot/contracts/team-protocol/report-evidence-v1";
import {
  createReportEvidenceReview,
  type ReportEvidenceCalls,
} from "@openbot/ui/features/conversation/report-evidence-review";
import { createEffect, createSignal, untrack } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import FilePreviewPanel from "../src/features/conversation/FilePreviewPanel";
import {
  mockReportEvidenceList,
  mockReportPassage,
  STORY_EVIDENCE_REPORT,
  STORY_EVIDENCE_REPORT_TEXT,
} from "../src/preview/mock-report-evidence";
import { STORY_AGENTS } from "./fixtures";

const AGENT_ID = STORY_AGENTS[0]?.id ?? "agent";
const PANEL_DEFAULT = 480;
const PANEL_MAX = 900;

const REPORT_BYTES = new TextEncoder().encode(STORY_EVIDENCE_REPORT_TEXT);
const REPORT_PREVIEW: FilePreview = {
  name: STORY_EVIDENCE_REPORT.name,
  size: REPORT_BYTES.length,
  mimeType: "text/markdown",
  previewKind: "markdown",
  bytes: REPORT_BYTES,
};

const EVIDENCE = mockReportEvidenceList(STORY_EVIDENCE_REPORT.id, AGENT_ID);
const READ_ONLY: ReportEvidenceList = {
  claims: EVIDENCE.claims,
  origin: EVIDENCE.origin ? { ...EVIDENCE.origin, acceptsMessages: false } : null,
};
const SAME_LINES: ReportEvidencePassage = {
  kind: "source-changed",
  source: { name: "weekly-summary.csv", firstLine: 12, lastLine: 13 },
  excerpt: "2026-12-14,met,18\n2026-12-14,total,24",
};
const INERT_TEXT: ReportEvidencePassage = {
  kind: "passage-found",
  source: { name: "notes.md", firstLine: 4, lastLine: 5 },
  excerpt: "**18** of 24 <b>projects</b>\n[Open the plan](https://example.com)",
};

function storyCalls(overrides: Partial<ReportEvidenceCalls> = {}): ReportEvidenceCalls {
  return {
    list: async () => EVIDENCE,
    passage: async (attachmentId, claimId) => mockReportPassage({ attachmentId, claimId }),
    sendCorrection: fn(async () => undefined),
    onAccessChanged: () => () => undefined,
    ...overrides,
  };
}

function ReportEvidenceStage(props: {
  calls: ReportEvidenceCalls;
  claimId?: string | undefined;
  correction?: "draft" | "send" | undefined;
}) {
  const [width, setWidth] = createSignal(PANEL_DEFAULT);
  const review = createReportEvidenceReview({
    scope: () => "story",
    report: () => STORY_EVIDENCE_REPORT,
    calls: () => props.calls,
  });
  let selected = false;
  let requested = false;
  let sent = false;
  createEffect(
    () => ({
      loaded: review.claims().length > 0,
      requestable: review.canRequestCorrection(),
      draft: review.draft() !== undefined,
      claimId: untrack(() => props.claimId),
      correction: untrack(() => props.correction),
    }),
    ({ loaded, requestable, draft, claimId, correction }) => {
      if (loaded && claimId && !selected) {
        selected = true;
        review.toggle();
        review.select(claimId);
      }
      if (requestable && correction && !requested) {
        requested = true;
        review.requestCorrection();
      }
      if (draft && correction === "send" && !sent) {
        sent = true;
        void review.sendDraft();
      }
    },
  );
  return (
    <div class="conversation-panel" style={`height: 100vh; --browser-panel-width: ${width()}px`}>
      <FilePreviewPanel
        preview={REPORT_PREVIEW}
        agents={STORY_AGENTS}
        maxWidth={() => PANEL_MAX}
        onWidthChange={setWidth}
        onOpenLink={fn()}
        onOpenSharedFile={fn()}
        onOpenExternally={fn()}
        onClose={fn()}
        evidence={review}
      />
    </div>
  );
}

const meta = {
  title: "Conversation/ReportEvidence",
  component: ReportEvidenceStage,
  args: { calls: storyCalls() },
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta<typeof ReportEvidenceStage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};

export const PassageFound: Story = { args: { claimId: "claim-deadline" } };

export const PassageIsInertText: Story = {
  args: { claimId: "claim-deadline", calls: storyCalls({ passage: async () => INERT_TEXT }) },
};

export const SourceChanged: Story = { args: { claimId: "claim-queue" } };

export const SourceChangedSameLines: Story = {
  args: { claimId: "claim-deadline", calls: storyCalls({ passage: async () => SAME_LINES }) },
};

export const Unverified: Story = { args: { claimId: "claim-forecast" } };

export const Unavailable: Story = { args: { claimId: "claim-customers" } };

export const Checking: Story = {
  args: { claimId: "claim-deadline", calls: storyCalls({ passage: () => new Promise(() => undefined) }) },
};

export const CheckFailed: Story = {
  args: {
    claimId: "claim-deadline",
    calls: storyCalls({ passage: () => Promise.reject(new Error("The server is offline.")) }),
  },
};

export const ReadOnlyMember: Story = {
  args: { claimId: "claim-deadline", calls: storyCalls({ list: async () => READ_ONLY }) },
};

export const CorrectionDraft: Story = { args: { claimId: "claim-queue", correction: "draft" } };

export const CorrectionFailed: Story = {
  args: {
    claimId: "claim-queue",
    correction: "send",
    calls: storyCalls({ sendCorrection: () => Promise.reject(new Error("The server is offline.")) }),
  },
};

export const CorrectionRefused: Story = {
  args: { claimId: "claim-queue", correction: "send" },
  render: (args) => {
    let reads = 0;
    const calls = storyCalls({ list: async () => (reads++ === 0 ? EVIDENCE : READ_ONLY) });
    return <ReportEvidenceStage {...args} calls={calls} />;
  },
};

export const OriginalChatDeleted: Story = {
  args: { claimId: "claim-queue", correction: "send" },
  render: (args) => {
    let reads = 0;
    const calls = storyCalls({ list: async () => (reads++ === 0 ? EVIDENCE : { claims: [], origin: null }) });
    return <ReportEvidenceStage {...args} calls={calls} />;
  },
};

export const CorrectionSent: Story = { args: { claimId: "claim-queue", correction: "send" } };

export const NoEvidence: Story = { args: { calls: storyCalls({ list: async () => ({ claims: [], origin: null }) }) } };

export const OlderHost: Story = { args: { calls: storyCalls({ list: async () => null }) } };
