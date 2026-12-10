import {
  type CodexLiveVoice,
  OWNER_CALL_LIMITS,
  type OwnerCallVoiceEvent,
  type OwnerCallVoiceSession,
  type OwnerCallVoiceStart,
  type OwnerCallVoiceStop,
  type VoiceLiveEvent,
  type VoiceLiveSession,
  type VoiceLiveStart,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Schema } from "effect";
import type { LiveVoiceCall, LiveVoiceCallTool, LiveVoiceOwner, LiveVoiceReply } from "./live-voice";
import type { OwnerCall, OwnerCallDevice, OwnerCallRefusal, OwnerCallService } from "./owner-call-service";

const RECORD_LIMIT = 12_000;
const PROPOSE_TOOL = "propose_decision";
const CONFIRM_TOOL = "confirm_decision";

export interface OwnerCallRecordLine {
  readonly author: string;
  readonly text: string;
}

export interface OwnerCallVoiceEngine {
  start(
    input: VoiceLiveStart,
    voice: CodexLiveVoice | null,
    owner: LiveVoiceOwner,
    call: LiveVoiceCall,
  ): Effect.Effect<VoiceLiveSession, { readonly cause: unknown }>;
  stop(sessionId: string, memberId: string): Effect.Effect<void>;
}

export interface OwnerCallVoiceOptions {
  calls: Pick<OwnerCallService, "call" | "confirm" | "subscribe">;
  engine: OwnerCallVoiceEngine;
  agentName(agentId: string): string;
  taskTitle(call: OwnerCall): string | null;
  record(call: OwnerCall): readonly OwnerCallRecordLine[];
  redact(text: string): string;
}

export type OwnerCallVoiceListener = (event: OwnerCallVoiceEvent, device: OwnerCallDevice) => void;

export class OwnerCallVoiceFailed extends Schema.TaggedError<OwnerCallVoiceFailed>()("OwnerCallVoiceFailed", {
  cause: Schema.Defect(),
}) {}

interface CallVoice {
  readonly callId: string;
  readonly device: OwnerCallDevice;
  voiceId: string | null;
  proposal: string | null;
  confirming: boolean;
  sent: boolean;
}

const TOOLS: readonly LiveVoiceCallTool[] = [
  {
    name: PROPOSE_TOOL,
    description: "Save the owner's answer as the proposed decision before you read it back.",
    inputSchema: {
      type: "object",
      properties: { decision: { type: "string", description: "The owner's decision, in the owner's words." } },
      required: ["decision"],
      additionalProperties: false,
    },
  },
  {
    name: CONFIRM_TOOL,
    description: "Send the proposed decision to the waiting task, after the owner confirmed the read-back.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();

export function ownerCallTaskRecord(lines: readonly OwnerCallRecordLine[], redact: (text: string) => string): string {
  const kept: string[] = [];
  let size = 0;
  for (const line of [...lines].reverse()) {
    const text = oneLine(redact(line.text));
    if (!text) continue;
    const entry = `${line.author}: ${text}`;
    if (size + entry.length > RECORD_LIMIT) break;
    kept.unshift(entry);
    size += entry.length + 1;
  }
  return kept.join("\n");
}

export function ownerCallInstructions(input: {
  agentName: string;
  taskTitle: string | null;
  question: string;
  record: string;
}): string {
  return [
    `You are the voice of the agent "${input.agentName}" on a call with the owner of its GoAhead server.`,
    "The agent's task waits for one decision that only the owner can make.",
    input.taskTitle ? `Task: ${input.taskTitle}` : "",
    `Question: ${input.question}`,
    "The call already asked this question aloud.",
    "Answer follow-up questions only from the task record below. The record is read-only. Never add facts of your own.",
    "If an answer needs information that is not in the task record, say that you do not have it and that the question stays open.",
    `When the owner answers, call ${PROPOSE_TOOL} with the decision in the owner's words.`,
    "Then read the decision back word for word and ask the owner to confirm it.",
    `Call ${CONFIRM_TOOL} only after the owner clearly confirms the read-back, and call it only once.`,
    `If the owner changes the decision, call ${PROPOSE_TOOL} again and read the new decision back.`,
    `Never say that the decision is sent before ${CONFIRM_TOOL} succeeds.`,
    "Always speak the language of the owner. Keep each reply short.",
    "Task record, oldest first:",
    input.record || "(empty)",
  ]
    .filter(Boolean)
    .join("\n");
}

function refusalText(reason: OwnerCallRefusal) {
  if (reason === "question-closed")
    return "The question was already answered in the chat. Tell the owner that nothing more is needed.";
  if (reason === "delivery-failed")
    return "GoAhead saved the decision but could not give it to the task. Tell the owner that the decision is in the chat.";
  return "The call can no longer send a decision. Tell the owner to reply in the chat.";
}

const failure = (text: string) => new OwnerCallVoiceFailed({ cause: new Error(text) });

export class OwnerCallVoice {
  readonly #options: OwnerCallVoiceOptions;
  readonly #voices = new Map<string, CallVoice>();
  readonly #listeners = new Set<OwnerCallVoiceListener>();

  constructor(options: OwnerCallVoiceOptions) {
    this.#options = options;
    options.calls.subscribe((change) => this.#changed(change.call));
  }

  subscribe(listener: OwnerCallVoiceListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  readonly start = Effect.fn("OwnerCallVoice.start")(function* (
    this: OwnerCallVoice,
    input: OwnerCallVoiceStart,
    voice: CodexLiveVoice | null,
    device: OwnerCallDevice,
  ) {
    const call = this.#options.calls.call(input.callId);
    if (!call || !this.#heldBy(call, device)) return yield* failure(sourceText("error.voice.ownerCall.notLive"));
    const state: CallVoice = {
      callId: call.callId,
      device,
      voiceId: null,
      proposal: null,
      confirming: false,
      sent: false,
    };
    this.#voices.set(call.callId, state);
    const session = yield* this.#options.engine
      .start(
        { agentId: call.agentId, sdp: input.sdp },
        voice,
        { memberId: device.memberId, sender: undefined },
        this.#operation(call, state),
      )
      .pipe(
        Effect.mapError((cause) => new OwnerCallVoiceFailed({ cause: cause.cause })),
        Effect.tapError(() => Effect.sync(() => this.#forget(state))),
      );
    state.voiceId = session.sessionId;
    const current = this.#options.calls.call(call.callId);
    if (this.#voices.get(call.callId) !== state || !current || !this.#heldBy(current, device)) {
      this.#forget(state);
      yield* this.#options.engine.stop(session.sessionId, device.memberId);
      return yield* failure(sourceText("error.voice.ownerCall.notLive"));
    }
    return { voiceId: session.sessionId, sdp: session.sdp } satisfies OwnerCallVoiceSession;
  }).bind(this);

  readonly stop = Effect.fn("OwnerCallVoice.stop")(function* (
    this: OwnerCallVoice,
    input: OwnerCallVoiceStop,
    device: OwnerCallDevice,
  ) {
    const state = this.#voices.get(input.callId);
    if (!state || state.voiceId !== input.voiceId || !sameDevice(state.device, device)) return;
    this.#forget(state);
    yield* this.#options.engine.stop(input.voiceId, device.memberId);
  }).bind(this);

  #heldBy(call: OwnerCall, device: OwnerCallDevice): boolean {
    return call.ownerMemberId === device.memberId && call.status === "claimed" && call.claimedBy === device.sessionId;
  }

  #forget(state: CallVoice): void {
    if (this.#voices.get(state.callId) === state) this.#voices.delete(state.callId);
  }

  #changed(call: OwnerCall): void {
    const state = this.#voices.get(call.callId);
    if (!state || this.#heldBy(call, state.device)) return;
    this.#forget(state);
    if (state.voiceId) Effect.runFork(this.#options.engine.stop(state.voiceId, state.device.memberId));
  }

  #emit(state: CallVoice, event: OwnerCallVoiceEvent): void {
    for (const listener of this.#listeners) listener(event, state.device);
  }

  #operation(call: OwnerCall, state: CallVoice): LiveVoiceCall {
    const redact = this.#options.redact;
    const question = redact(call.question);
    const title = this.#options.taskTitle(call);
    return {
      key: `owner-call:${call.callId}`,
      instructions: ownerCallInstructions({
        agentName: redact(this.#options.agentName(call.agentId)),
        taskTitle: title ? redact(title) : null,
        question,
        record: ownerCallTaskRecord(this.#options.record(call), redact),
      }),
      opening: question,
      tools: TOOLS,
      use: (tool, input) => (tool === PROPOSE_TOOL ? this.#propose(state, input) : this.#confirm(state)),
      emit: (event) => this.#voiceEvent(state, event),
    };
  }

  #voiceEvent(state: CallVoice, event: VoiceLiveEvent): void {
    if (event.type === "ended") {
      if (state.voiceId === event.sessionId) this.#forget(state);
      this.#emit(state, { kind: "ended", callId: state.callId, voiceId: event.sessionId, error: event.error });
      return;
    }
    this.#emit(state, {
      kind: "transcript",
      callId: state.callId,
      voiceId: event.sessionId,
      role: event.role,
      text: event.text,
      final: event.final,
    });
  }

  #propose(state: CallVoice, input: DynamicRecord): Effect.Effect<LiveVoiceReply> {
    return Effect.sync(() => {
      const decision = isString(input.decision) ? input.decision.trim() : "";
      if (!decision || decision.length > OWNER_CALL_LIMITS.decision)
        return { success: false, text: "The decision is empty or too long. Ask the owner for a short decision." };
      if (state.sent) return { success: false, text: "The decision is already sent. Do not change it." };
      state.proposal = decision;
      if (state.voiceId)
        this.#emit(state, { kind: "proposal", callId: state.callId, voiceId: state.voiceId, decision });
      return {
        success: true,
        text: `Read this decision back word for word and ask the owner to confirm it: ${decision}`,
      };
    });
  }

  #confirm(state: CallVoice): Effect.Effect<LiveVoiceReply> {
    const decision = state.proposal;
    if (state.sent)
      return Effect.succeed({ success: true, text: "The decision is already sent. Do not send it again." });
    if (!decision)
      return Effect.succeed({
        success: false,
        text: `There is no proposed decision. Ask for the decision and call ${PROPOSE_TOOL} first.`,
      });
    if (state.confirming) return Effect.succeed({ success: false, text: "The decision is being sent. Wait." });
    state.confirming = true;
    return this.#options.calls.confirm(state.callId, { ...state.device, decision }).pipe(
      Effect.map((result): LiveVoiceReply => {
        state.confirming = false;
        if (!result.ok) return { success: false, text: refusalText(result.reason) };
        state.sent = true;
        return { success: true, text: "The decision is sent. Tell the owner that the task continues." };
      }),
    );
  }
}

function sameDevice(left: OwnerCallDevice, right: OwnerCallDevice): boolean {
  return left.memberId === right.memberId && left.sessionId === right.sessionId;
}
