import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { REPORT_EVIDENCE_LIMITS } from "@openbot/contracts/team-protocol/report-evidence-v1";
import { z } from "zod";

const literalText = (codePoints: number) =>
  z
    .string()
    .min(1)
    .max(codePoints * 2)
    .refine((text) => [...text].length <= codePoints, `must have ${codePoints} characters or fewer`);

const lineNumber = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

export const reportEvidenceArgument = z
  .array(
    z.object({
      claimText: literalText(REPORT_EVIDENCE_LIMITS.claimCodePoints),
      source: z
        .object({
          sourceRelativePath: z.string().min(1).max(INPUT_LIMITS.path),
          firstLine: lineNumber,
          lastLine: lineNumber,
          quote: literalText(REPORT_EVIDENCE_LIMITS.quoteCodePoints),
        })
        .nullish(),
    }),
  )
  .min(1)
  .max(REPORT_EVIDENCE_LIMITS.claims);

export type ReportEvidenceArgument = z.infer<typeof reportEvidenceArgument>;
