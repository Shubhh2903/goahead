import {
  isWorkflowCaseDraft,
  knownWorkflowCaseDraft,
  type RemoveWorkflowCaseInput,
  type SaveWorkflowCaseInput,
  WORKFLOW_CASE_LIMITS,
  type WorkflowCase,
  type WorkflowCaseDraft,
  type WorkflowCaseFixture,
  type WorkflowCaseRemoveResult,
  type WorkflowCaseSaveResult,
  workflowCaseFits,
} from "@openbot/contracts/ipc";
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { isSecretName, redactSecrets } from "@openbot/logging";
import { databaseRow, databaseRows, requiredNumberColumn, requiredStringColumn } from "../database/database-rows";
import type { OpenBotDatabase } from "../openbot-database";
import { workflowTransaction } from "./workflow-transaction";

const COLUMNS = "workflow_id, case_id, revision, payload_json, updated_at";

export type WorkflowCaseWrite = WorkflowCaseSaveResult | { kind: "refused"; reason: "limit" | "size" };

export class WorkflowCaseStore {
  readonly #database: OpenBotDatabase;

  constructor(options: { database: OpenBotDatabase }) {
    this.#database = options.database;
  }

  list(workflowId: string): WorkflowCase[] {
    return databaseRows(
      this.#database.connection
        .prepare(`SELECT ${COLUMNS} FROM workflow_cases WHERE workflow_id = ? ORDER BY created_at ASC, case_id ASC`)
        .all(workflowId),
    ).map(toCase);
  }

  get(workflowId: string, caseId: string): WorkflowCase | null {
    const row = databaseRow(
      this.#database.connection
        .prepare(`SELECT ${COLUMNS} FROM workflow_cases WHERE workflow_id = ? AND case_id = ?`)
        .get(workflowId, caseId),
    );
    return row ? toCase(row) : null;
  }

  save(input: SaveWorkflowCaseInput, now: Date): WorkflowCaseWrite {
    const { workflowId, caseId, baseRevision } = input;
    const draft = redactedDraft(input.draft);
    if (!isWorkflowCaseDraft(draft) || !workflowCaseFits(draft)) return { kind: "refused", reason: "size" };
    const payload = JSON.stringify(draft);
    const at = now.toISOString();
    return workflowTransaction(this.#database, (): WorkflowCaseWrite => {
      const current = this.get(workflowId, caseId);
      if ((current?.revision ?? null) !== baseRevision) return { kind: "conflict", current };
      const db = this.#database.connection;
      if (current) {
        db.prepare(
          `UPDATE workflow_cases SET revision = revision + 1, payload_json = ?, updated_at = ?
           WHERE workflow_id = ? AND case_id = ?`,
        ).run(payload, at, workflowId, caseId);
      } else {
        if (this.#count(workflowId) >= WORKFLOW_CASE_LIMITS.cases) return { kind: "refused", reason: "limit" };
        db.prepare(
          `INSERT INTO workflow_cases (workflow_id, case_id, revision, payload_json, created_at, updated_at)
           VALUES (?, ?, 1, ?, ?, ?)`,
        ).run(workflowId, caseId, payload, at, at);
      }
      return { kind: "saved", case: caseOf(draft, workflowId, caseId, (current?.revision ?? 0) + 1, at) };
    });
  }

  remove(input: RemoveWorkflowCaseInput): WorkflowCaseRemoveResult {
    return workflowTransaction(this.#database, (): WorkflowCaseRemoveResult => {
      const current = this.get(input.workflowId, input.caseId);
      if (current?.revision !== input.baseRevision) return { kind: "conflict", current };
      this.#database.connection
        .prepare("DELETE FROM workflow_cases WHERE workflow_id = ? AND case_id = ?")
        .run(input.workflowId, input.caseId);
      return { kind: "removed" };
    });
  }

  #count(workflowId: string): number {
    const row = databaseRow(
      this.#database.connection
        .prepare("SELECT COUNT(*) AS total FROM workflow_cases WHERE workflow_id = ?")
        .get(workflowId),
    );
    return row ? requiredNumberColumn(row, "total") : 0;
  }
}

function caseOf(
  draft: WorkflowCaseDraft,
  workflowId: string,
  id: string,
  revision: number,
  updatedAt: string,
): WorkflowCase {
  return { ...draft, workflowId, id, revision, updatedAt };
}

function toCase(row: DynamicRecord): WorkflowCase {
  const draft = JSON.parse(requiredStringColumn(row, "payload_json"));
  if (!isWorkflowCaseDraft(draft)) throw new Error("A stored workflow case is not valid.");
  return caseOf(
    knownWorkflowCaseDraft(draft),
    requiredStringColumn(row, "workflow_id"),
    requiredStringColumn(row, "case_id"),
    requiredNumberColumn(row, "revision"),
    requiredStringColumn(row, "updated_at"),
  );
}

function redactedDraft(input: WorkflowCaseDraft): WorkflowCaseDraft {
  const draft = knownWorkflowCaseDraft(input);
  return {
    ...draft,
    name: redactSecrets(draft.name),
    triggerFields: Object.fromEntries(
      Object.entries(draft.triggerFields).map(([name, value]) => {
        if (typeof value === "string") return [name, isSecretName(name) ? "[redacted]" : redactSecrets(value)];
        return [name, typeof value === "object" ? value.map(redactSecrets) : value];
      }),
    ),
    fixtures: draft.fixtures.map(
      (fixture): WorkflowCaseFixture =>
        fixture.kind === "condition" ? fixture : { ...fixture, answer: redactSecrets(fixture.answer) },
    ),
    assertions: draft.assertions.map((assertion) =>
      assertion.kind === "text" ? { ...assertion, expected: redactSecrets(assertion.expected) } : assertion,
    ),
  };
}
