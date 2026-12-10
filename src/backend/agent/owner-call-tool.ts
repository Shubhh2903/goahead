import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

/** The id of the single chat question that a `request_owner_call` asks. */
export const OWNER_CALL_QUESTION_ID = "owner-call";

interface OwnerCallQuestionOption {
  label: string;
  description?: string;
}

interface OwnerCallQuestionArguments {
  questions: [
    {
      id: string;
      header: string;
      question: string;
      options?: OwnerCallQuestionOption[];
    },
  ];
}

function questionOptions(value: unknown): OwnerCallQuestionOption[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const options = value.flatMap((option): OwnerCallQuestionOption[] => {
    if (!isDynamicRecord(option) || !isString(option.label) || !option.label) return [];
    return [
      isString(option.description) ? { label: option.label, description: option.description } : { label: option.label },
    ];
  });
  return options.length > 0 ? options : undefined;
}

/**
 * The `ask_user` arguments for a `request_owner_call`: the same question in the agent's chat, which
 * owns the decision. Only the question and its choices pass, so a tool call cannot pick another
 * recipient, thread or approval; the host takes those from the trusted turn.
 */
export function ownerCallQuestionArguments(args: unknown): OwnerCallQuestionArguments | null {
  if (!isDynamicRecord(args) || !isString(args.question) || !args.question.trim()) return null;
  const options = questionOptions(args.options);
  return {
    questions: [
      {
        id: OWNER_CALL_QUESTION_ID,
        header: "Call",
        question: args.question,
        ...(options ? { options } : {}),
      },
    ],
  };
}
