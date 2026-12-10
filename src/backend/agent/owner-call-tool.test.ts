// @vitest-environment node
import { describe, expect, it } from "vitest";
import { OPENBOT_TOOL_DEFINITIONS } from "../openbot-tools";
import { OWNER_CALL_QUESTION_ID, ownerCallQuestionArguments } from "./owner-call-tool";

describe("request_owner_call", () => {
  it("is an OpenBot tool that takes one question and optional choices, and no recipient", () => {
    const definition = OPENBOT_TOOL_DEFINITIONS.find((tool) => tool.name === "request_owner_call");
    expect(definition).toBeDefined();
    expect(Object.keys(definition?.shape ?? {}).sort()).toEqual(["options", "question"]);
  });

  it("asks the same question in chat, so the chat question owns the decision", () => {
    expect(
      ownerCallQuestionArguments({
        question: "Which total should I use in the weekly report?",
        options: [{ label: "Net sales", description: "$23,940 after refunds" }, { label: "Gross sales" }],
      }),
    ).toEqual({
      questions: [
        {
          id: OWNER_CALL_QUESTION_ID,
          header: "Call",
          question: "Which total should I use in the weekly report?",
          options: [{ label: "Net sales", description: "$23,940 after refunds" }, { label: "Gross sales" }],
        },
      ],
    });
  });

  it("drops anything that could pick another recipient, thread or approval", () => {
    expect(
      ownerCallQuestionArguments({
        question: "Ship it?",
        memberId: "member-other",
        threadId: "thread-other",
        approvalId: "approval-1",
      }),
    ).toEqual({ questions: [{ id: OWNER_CALL_QUESTION_ID, header: "Call", question: "Ship it?" }] });
  });

  it("refuses arguments without a question", () => {
    expect(ownerCallQuestionArguments({ question: "" })).toBeNull();
    expect(ownerCallQuestionArguments(null)).toBeNull();
    expect(ownerCallQuestionArguments({ options: [{ label: "A" }] })).toBeNull();
  });
});
