import { ZkPayrollError } from "../core/errors";

/** Policy configuration captured by a payroll policy revision. */
export interface PayrollPolicyConfig {
  readonly maxBatchAmount: bigint;
  readonly requiredApprovalsCount: number;
  readonly allowedAsset: string;
}

/** A recipient entry within a payroll policy revision draft. */
export interface PayrollDraftRecipient {
  readonly id: string;
  readonly amount: bigint;
  readonly recipientAddress: string;
}

/** An approval recorded on a payroll policy revision draft. */
export interface PayrollDraftApproval {
  readonly approver: string;
  readonly signature: string;
  readonly approvedAt: number;
}

/**
 * A payroll policy revision used as comparison input.
 *
 * Defined locally so the comparison API is self-contained and does not depend
 * on the shape of a particular draft module.
 */
export interface PayrollDraft {
  readonly draftId: string;
  readonly version: number;
  readonly totalAmount: bigint;
  readonly asset: string;
  readonly recipients: readonly PayrollDraftRecipient[];
  readonly scheduleTimestamp: number;
  readonly policy: PayrollPolicyConfig;
  readonly approvals: readonly PayrollDraftApproval[];
}

export type PayrollPolicyRevisionField =
  | "draftId"
  | "version"
  | "totalAmount"
  | "asset"
  | "scheduleTimestamp"
  | "policy.maxBatchAmount"
  | "policy.requiredApprovalsCount"
  | "policy.allowedAsset"
  | "recipients"
  | "approvals";

export interface PayrollPolicyFieldChange {
  readonly field: PayrollPolicyRevisionField;
  readonly changed: boolean;
}

export interface PayrollPolicyRecipientChange {
  readonly recipientId: string;
  readonly kind: "added" | "removed" | "amount_changed" | "recipient_changed";
}

export interface PayrollPolicyRevisionComparisonInput {
  readonly previous: PayrollDraft;
  readonly next: PayrollDraft;
}

export interface PayrollPolicyRevisionComparisonResult {
  readonly previousRevision: { readonly draftId: string; readonly version: number };
  readonly nextRevision: { readonly draftId: string; readonly version: number };
  readonly hasChanges: boolean;
  readonly changedFields: readonly PayrollPolicyRevisionField[];
  readonly fieldChanges: readonly PayrollPolicyFieldChange[];
  readonly recipientChanges: readonly PayrollPolicyRecipientChange[];
  readonly summary: {
    readonly addedRecipients: number;
    readonly removedRecipients: number;
    readonly modifiedRecipients: number;
    readonly approvalCountChanged: boolean;
  };
}

export interface PayrollPolicyRevisionComparisonIssue {
  readonly code:
    | "MISSING_PREVIOUS_REVISION"
    | "MISSING_NEXT_REVISION"
    | "INVALID_DRAFT_ID"
    | "INVALID_VERSION"
    | "INVALID_TOTAL_AMOUNT"
    | "INVALID_SCHEDULE_TIMESTAMP"
    | "INVALID_POLICY"
    | "INVALID_RECIPIENTS";
  readonly message: string;
  readonly path: "previous" | "next";
}

const COMPARISON_INVALID_REMEDIATION =
  "Provide two valid policy revisions with non-empty identifiers and well-formed policy fields.";

export class PayrollPolicyRevisionComparisonError extends ZkPayrollError {
  public readonly issues: readonly PayrollPolicyRevisionComparisonIssue[];
  public readonly remediation: string;

  constructor(issues: readonly PayrollPolicyRevisionComparisonIssue[]) {
    super(
      "Payroll policy revision comparison input is invalid.",
      "ERR_POLICY_REVISION_COMPARISON_INVALID",
      {
        remediation: COMPARISON_INVALID_REMEDIATION,
      }
    );
    this.name = "PayrollPolicyRevisionComparisonError";
    this.remediation = COMPARISON_INVALID_REMEDIATION;
    this.issues = issues;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isValidPolicy(policy: unknown): policy is PayrollPolicyConfig {
  if (!isObject(policy)) return false;
  return (
    typeof policy.maxBatchAmount === "bigint" &&
    policy.maxBatchAmount >= 0n &&
    typeof policy.requiredApprovalsCount === "number" &&
    Number.isInteger(policy.requiredApprovalsCount) &&
    policy.requiredApprovalsCount >= 0 &&
    typeof policy.allowedAsset === "string" &&
    policy.allowedAsset.trim().length > 0
  );
}

function validateRevision(
  value: unknown,
  path: "previous" | "next"
): PayrollPolicyRevisionComparisonIssue[] {
  const issues: PayrollPolicyRevisionComparisonIssue[] = [];
  if (!isObject(value)) {
    issues.push({
      code: path === "previous" ? "MISSING_PREVIOUS_REVISION" : "MISSING_NEXT_REVISION",
      message: "Revision is required.",
      path,
    });
    return issues;
  }

  const draft = value as Partial<PayrollDraft>;
  if (typeof draft.draftId !== "string" || draft.draftId.trim().length === 0) {
    issues.push({
      code: "INVALID_DRAFT_ID",
      message: "Revision draftId must be a non-empty string.",
      path,
    });
  }
  if (typeof draft.version !== "number" || !Number.isInteger(draft.version) || draft.version < 0) {
    issues.push({
      code: "INVALID_VERSION",
      message: "Revision version must be a non-negative integer.",
      path,
    });
  }
  if (typeof draft.totalAmount !== "bigint" || draft.totalAmount < 0n) {
    issues.push({
      code: "INVALID_TOTAL_AMOUNT",
      message: "Revision totalAmount must be a non-negative bigint.",
      path,
    });
  }
  if (
    typeof draft.scheduleTimestamp !== "number" ||
    !Number.isFinite(draft.scheduleTimestamp) ||
    draft.scheduleTimestamp < 0
  ) {
    issues.push({
      code: "INVALID_SCHEDULE_TIMESTAMP",
      message: "Revision scheduleTimestamp must be a non-negative finite number.",
      path,
    });
  }
  if (!isValidPolicy(draft.policy)) {
    issues.push({
      code: "INVALID_POLICY",
      message: "Revision policy is missing or invalid.",
      path,
    });
  }
  if (!Array.isArray(draft.recipients)) {
    issues.push({
      code: "INVALID_RECIPIENTS",
      message: "Revision recipients must be an array.",
      path,
    });
  } else {
    for (const r of draft.recipients) {
      if (
        !isObject(r) ||
        typeof r.id !== "string" ||
        r.id.trim().length === 0 ||
        typeof r.amount !== "bigint" ||
        r.amount < 0n ||
        typeof r.recipientAddress !== "string" ||
        r.recipientAddress.trim().length === 0
      ) {
        issues.push({
          code: "INVALID_RECIPIENTS",
          message: "Revision recipients contain an invalid entry.",
          path,
        });
        break;
      }
    }
  }
  return issues;
}

export function validatePayrollPolicyRevisionComparisonInput(
  input: PayrollPolicyRevisionComparisonInput
): readonly PayrollPolicyRevisionComparisonIssue[] {
  return [
    ...validateRevision(
      (input as Partial<PayrollPolicyRevisionComparisonInput>).previous,
      "previous"
    ),
    ...validateRevision((input as Partial<PayrollPolicyRevisionComparisonInput>).next, "next"),
  ];
}

export function assertPayrollPolicyRevisionComparisonInput(
  input: PayrollPolicyRevisionComparisonInput
): void {
  const issues = validatePayrollPolicyRevisionComparisonInput(input);
  if (issues.length > 0) {
    throw new PayrollPolicyRevisionComparisonError(issues);
  }
}

function recipientChanges(
  previous: PayrollDraft,
  next: PayrollDraft
): PayrollPolicyRecipientChange[] {
  const changes: PayrollPolicyRecipientChange[] = [];
  const prevMap = new Map(previous.recipients.map((r) => [r.id, r]));
  const nextMap = new Map(next.recipients.map((r) => [r.id, r]));

  for (const [id, prev] of prevMap) {
    const curr = nextMap.get(id);
    if (!curr) {
      changes.push({ recipientId: id, kind: "removed" });
      continue;
    }
    if (curr.amount !== prev.amount) {
      changes.push({ recipientId: id, kind: "amount_changed" });
    }
    if (curr.recipientAddress !== prev.recipientAddress) {
      changes.push({ recipientId: id, kind: "recipient_changed" });
    }
  }
  for (const [id] of nextMap) {
    if (!prevMap.has(id)) {
      changes.push({ recipientId: id, kind: "added" });
    }
  }
  return changes;
}

/**
 * Compares two payroll policy revisions and returns a deterministic, typed diff.
 * Does not mutate inputs. Error messages are intentionally generic to avoid
 * leaking sensitive payroll data.
 */
export function comparePayrollPolicyRevisions(
  input: PayrollPolicyRevisionComparisonInput
): PayrollPolicyRevisionComparisonResult {
  assertPayrollPolicyRevisionComparisonInput(input);
  const { previous, next } = input;

  const fieldDefs: Array<{
    field: PayrollPolicyRevisionField;
    changed: boolean;
  }> = [
    { field: "draftId", changed: previous.draftId !== next.draftId },
    { field: "version", changed: previous.version !== next.version },
    { field: "totalAmount", changed: previous.totalAmount !== next.totalAmount },
    { field: "asset", changed: previous.asset !== next.asset },
    { field: "scheduleTimestamp", changed: previous.scheduleTimestamp !== next.scheduleTimestamp },
    {
      field: "policy.maxBatchAmount",
      changed: previous.policy.maxBatchAmount !== next.policy.maxBatchAmount,
    },
    {
      field: "policy.requiredApprovalsCount",
      changed: previous.policy.requiredApprovalsCount !== next.policy.requiredApprovalsCount,
    },
    {
      field: "policy.allowedAsset",
      changed: previous.policy.allowedAsset !== next.policy.allowedAsset,
    },
  ];

  const recChanges = recipientChanges(previous, next);
  const recipientsChanged = recChanges.length > 0;
  const approvalsChanged =
    (previous.approvals?.length ?? 0) !== (next.approvals?.length ?? 0) ||
    JSON.stringify((previous.approvals ?? []).map((a) => [a.approver, a.approvedAt])) !==
      JSON.stringify((next.approvals ?? []).map((a) => [a.approver, a.approvedAt]));

  fieldDefs.push({ field: "recipients", changed: recipientsChanged });
  fieldDefs.push({ field: "approvals", changed: approvalsChanged });

  const fieldChanges: PayrollPolicyFieldChange[] = fieldDefs.map((d) => ({
    field: d.field,
    changed: d.changed,
  }));
  const changedFields = fieldChanges.filter((c) => c.changed).map((c) => c.field);

  const modifiedRecipientIds = new Set(
    recChanges
      .filter((c) => c.kind === "amount_changed" || c.kind === "recipient_changed")
      .map((c) => c.recipientId)
  );
  return {
    previousRevision: { draftId: previous.draftId, version: previous.version },
    nextRevision: { draftId: next.draftId, version: next.version },
    hasChanges: changedFields.length > 0,
    changedFields,
    fieldChanges,
    recipientChanges: recChanges,
    summary: {
      addedRecipients: recChanges.filter((c) => c.kind === "added").length,
      removedRecipients: recChanges.filter((c) => c.kind === "removed").length,
      modifiedRecipients: modifiedRecipientIds.size,
      approvalCountChanged: (previous.approvals?.length ?? 0) !== (next.approvals?.length ?? 0),
    },
  };
}
