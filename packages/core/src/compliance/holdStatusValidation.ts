/**
 * Compliance Hold Status Validation & Fail-Closed Handling (#1145, #1146, #1147)
 *
 * Provides typed validation, lifecycle transition verification, and fail-closed
 * evaluation for {@link ComplianceHold} status records across employer, period,
 * batch, and employee scopes.
 *
 * Privacy contract:
 * - Validation issues and error messages are drawn from a static message map
 *   and never echo employee identifiers, employer/actor addresses, hold notes,
 *   release reasons, salary amounts, or proof payloads.
 * - Any forbidden sensitive field present on a hold status payload is rejected
 *   with `SENSITIVE_DATA_NOT_ALLOWED`.
 *
 * @module
 */

import { ZkPayrollError } from "../core/errors";
import { parseHoldStatus } from "./HoldStatusParser";
import { isPayrollActionBlocked } from "./PayrollBlockChecker";
import type {
  ComplianceHold,
  HoldCheckResult,
  HoldReasonCode,
  HoldScope,
  HoldState,
  PayrollActionScope,
} from "./types";

const VALID_SCOPES: ReadonlySet<HoldScope> = new Set(["employer", "period", "batch", "employee"]);
const VALID_STATES: ReadonlySet<HoldState> = new Set(["active", "released", "unknown"]);
const VALID_REASON_CODES: ReadonlySet<HoldReasonCode> = new Set([
  "KYC_REVIEW_PENDING",
  "SANCTIONS_SCREENING",
  "TAX_WITHHOLDING_DISCREPANCY",
  "REGULATORY_INVESTIGATION",
  "DUPLICATE_PAYMENT_SUSPECTED",
  "MANUAL_REVIEW_REQUESTED",
  "OTHER",
]);

const FORBIDDEN_SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  "salary",
  "salaries",
  "amount",
  "amounts",
  "proof",
  "proofs",
  "secret",
  "secrets",
  "blindingfactor",
  "commitment",
  "commitments",
  "nullifier",
  "nullifiers",
  "preimage",
  "payroll",
  "payrolldata",
]);

// ---------------------------------------------------------------------------
// Error codes and static privacy-safe messages
// ---------------------------------------------------------------------------

export type HoldStatusValidationErrorCode =
  | "HOLD_RECORD_INVALID"
  | "HOLD_LIST_INVALID"
  | "HOLD_ID_REQUIRED"
  | "DUPLICATE_HOLD_ID"
  | "HOLD_TARGET_INVALID"
  | "HOLD_SCOPE_INVALID"
  | "HOLD_TARGET_ID_REQUIRED"
  | "HOLD_STATE_INVALID"
  | "HOLD_STATE_UNKNOWN_DISALLOWED"
  | "HOLD_REASON_CODE_INVALID"
  | "HOLD_PLACED_BY_REQUIRED"
  | "HOLD_PLACED_AT_INVALID"
  | "HOLD_RELEASE_METADATA_REQUIRED"
  | "HOLD_RELEASE_TIMESTAMP_INVALID"
  | "HOLD_ACTIVE_HAS_RELEASE_METADATA"
  | "HOLD_TRANSITION_ID_MISMATCH"
  | "HOLD_TRANSITION_TARGET_MISMATCH"
  | "HOLD_TRANSITION_FROM_RELEASED"
  | "SENSITIVE_DATA_NOT_ALLOWED"
  | "HOLD_STATUS_VALIDATION_FAILED";

/** Privacy-safe messages for every hold status validation error code. */
export const HOLD_STATUS_VALIDATION_MESSAGES: Readonly<
  Record<HoldStatusValidationErrorCode, string>
> = Object.freeze({
  HOLD_RECORD_INVALID: "Compliance hold status record must be a non-null plain object.",
  HOLD_LIST_INVALID: "Compliance hold statuses must be provided as an array.",
  HOLD_ID_REQUIRED: "Compliance hold must include a non-empty holdId.",
  DUPLICATE_HOLD_ID: "Compliance hold identifiers must be unique within the supplied list.",
  HOLD_TARGET_INVALID: "Compliance hold must include a non-null target object.",
  HOLD_SCOPE_INVALID:
    'Compliance hold target.scope must be "employer", "period", "batch", or "employee".',
  HOLD_TARGET_ID_REQUIRED: "Compliance hold target.id must be a non-empty string.",
  HOLD_STATE_INVALID: 'Compliance hold state must be "active", "released", or "unknown".',
  HOLD_STATE_UNKNOWN_DISALLOWED:
    'Compliance hold state "unknown" is not permitted when strict status validation is enabled.',
  HOLD_REASON_CODE_INVALID: "Compliance hold reasonCode must be a recognized HoldReasonCode.",
  HOLD_PLACED_BY_REQUIRED: "Compliance hold placedBy must be a non-empty string.",
  HOLD_PLACED_AT_INVALID: "Compliance hold placedAt must be a finite non-negative timestamp.",
  HOLD_RELEASE_METADATA_REQUIRED:
    'A "released" compliance hold must include both releasedBy and releasedAt.',
  HOLD_RELEASE_TIMESTAMP_INVALID:
    "Compliance hold releasedAt must be a finite timestamp greater than or equal to placedAt.",
  HOLD_ACTIVE_HAS_RELEASE_METADATA:
    'An "active" compliance hold must not carry releasedBy or releasedAt fields.',
  HOLD_TRANSITION_ID_MISMATCH: "Compliance hold transitions must reference the same holdId.",
  HOLD_TRANSITION_TARGET_MISMATCH:
    "Compliance hold transitions must keep target.scope and target.id unchanged.",
  HOLD_TRANSITION_FROM_RELEASED:
    'A "released" compliance hold is terminal; place a new hold with a distinct holdId instead.',
  SENSITIVE_DATA_NOT_ALLOWED:
    "Compliance hold status records must not contain salary, proof, or raw payroll fields.",
  HOLD_STATUS_VALIDATION_FAILED:
    "One or more compliance hold status fields failed validation. Fail closed and inspect the issues.",
});

const FAIL_CLOSED_MALFORMED_EXPLANATION =
  "Payroll action is blocked because one or more compliance hold status records are malformed or indeterminate.";

// ---------------------------------------------------------------------------
// Types & Error Class
// ---------------------------------------------------------------------------

export interface HoldStatusValidationIssue {
  readonly code: HoldStatusValidationErrorCode;
  readonly field: string;
  readonly message: string;
}

export type HoldStatusValidationResult =
  | { readonly isValid: true; readonly issues: readonly [] }
  | { readonly isValid: false; readonly issues: readonly HoldStatusValidationIssue[] };

export interface ValidateHoldStatusOptions {
  /**
   * Whether `state: "unknown"` is accepted as a valid status record.
   * Defaults to `false` so strict validators fail closed on indeterminate holds.
   */
  readonly allowUnknown?: boolean;
}

export interface FailClosedHoldEvaluation extends HoldCheckResult {
  readonly validationIssues: readonly HoldStatusValidationIssue[];
  readonly failedClosed: boolean;
}

export class ComplianceHoldStatusValidationError extends ZkPayrollError {
  public readonly issues: readonly HoldStatusValidationIssue[];

  constructor(
    issues: readonly HoldStatusValidationIssue[],
    code: HoldStatusValidationErrorCode = "HOLD_STATUS_VALIDATION_FAILED"
  ) {
    const primaryCode = issues.length === 1 ? issues[0].code : code;
    const message = HOLD_STATUS_VALIDATION_MESSAGES[primaryCode];
    const frozenIssues = Object.freeze(issues.map((i) => Object.freeze({ ...i })));
    super(message, primaryCode, {
      issueCount: frozenIssues.length,
      fields: frozenIssues.map((i) => i.field),
      codes: frozenIssues.map((i) => i.code),
    });
    this.name = "ComplianceHoldStatusValidationError";
    this.issues = frozenIssues;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeIssue(code: HoldStatusValidationErrorCode, field: string): HoldStatusValidationIssue {
  return Object.freeze({
    code,
    field,
    message: HOLD_STATUS_VALIDATION_MESSAGES[code],
  });
}

function makeResult(issues: HoldStatusValidationIssue[]): HoldStatusValidationResult {
  if (issues.length === 0) {
    return Object.freeze({ isValid: true, issues: Object.freeze([] as const) });
  }
  return Object.freeze({ isValid: false, issues: Object.freeze(issues) });
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function findSensitiveKeys(obj: Record<string, unknown>, prefix = ""): HoldStatusValidationIssue[] {
  const issues: HoldStatusValidationIssue[] = [];
  for (const key of Object.keys(obj)) {
    const normalized = key.toLowerCase().replace(/[_-]/g, "");
    const field = prefix ? `${prefix}.${key}` : key;
    if (FORBIDDEN_SENSITIVE_KEYS.has(normalized)) {
      issues.push(makeIssue("SENSITIVE_DATA_NOT_ALLOWED", field));
      continue;
    }
    const val = obj[key];
    if (val && typeof val === "object" && !Array.isArray(val)) {
      issues.push(...findSensitiveKeys(val as Record<string, unknown>, field));
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Validators & Fail-Closed Evaluator
// ---------------------------------------------------------------------------

/**
 * Validates a {@link ComplianceHold} status object, accumulating every field,
 * lifecycle, and privacy issue in one pass.
 */
export function validateComplianceHoldStatus(
  raw: unknown,
  options: ValidateHoldStatusOptions = {}
): HoldStatusValidationResult {
  const allowUnknown = options.allowUnknown ?? false;

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return makeResult([makeIssue("HOLD_RECORD_INVALID", "hold")]);
  }

  const record = raw as Record<string, unknown>;
  const issues: HoldStatusValidationIssue[] = [];

  issues.push(...findSensitiveKeys(record));

  if (!isNonEmptyString(record.holdId) || record.holdId.trim() === "unknown") {
    issues.push(makeIssue("HOLD_ID_REQUIRED", "holdId"));
  }

  if (typeof record.target !== "object" || record.target === null || Array.isArray(record.target)) {
    issues.push(makeIssue("HOLD_TARGET_INVALID", "target"));
  } else {
    const target = record.target as Record<string, unknown>;
    if (typeof target.scope !== "string" || !VALID_SCOPES.has(target.scope as HoldScope)) {
      issues.push(makeIssue("HOLD_SCOPE_INVALID", "target.scope"));
    }
    if (!isNonEmptyString(target.id) || target.id.trim() === "unknown") {
      issues.push(makeIssue("HOLD_TARGET_ID_REQUIRED", "target.id"));
    }
  }

  const stateValid =
    typeof record.state === "string" && VALID_STATES.has(record.state as HoldState);
  if (!stateValid) {
    issues.push(makeIssue("HOLD_STATE_INVALID", "state"));
  } else if (record.state === "unknown" && !allowUnknown) {
    issues.push(makeIssue("HOLD_STATE_UNKNOWN_DISALLOWED", "state"));
  }

  if (
    typeof record.reasonCode !== "string" ||
    !VALID_REASON_CODES.has(record.reasonCode as HoldReasonCode)
  ) {
    issues.push(makeIssue("HOLD_REASON_CODE_INVALID", "reasonCode"));
  }

  if (!isNonEmptyString(record.placedBy) || record.placedBy.trim() === "unknown") {
    issues.push(makeIssue("HOLD_PLACED_BY_REQUIRED", "placedBy"));
  }

  const hasPlacedAt = isNonNegativeFiniteNumber(record.placedAt);
  if (!hasPlacedAt) {
    issues.push(makeIssue("HOLD_PLACED_AT_INVALID", "placedAt"));
  }

  if (stateValid) {
    const state = record.state as HoldState;
    if (state === "released") {
      const hasReleasedBy = isNonEmptyString(record.releasedBy);
      const hasReleasedAt = isNonNegativeFiniteNumber(record.releasedAt);
      if (!hasReleasedBy || !hasReleasedAt) {
        issues.push(makeIssue("HOLD_RELEASE_METADATA_REQUIRED", "releasedBy"));
      } else if (hasPlacedAt && (record.releasedAt as number) < (record.placedAt as number)) {
        issues.push(makeIssue("HOLD_RELEASE_TIMESTAMP_INVALID", "releasedAt"));
      }
    } else if (state === "active") {
      if (record.releasedBy !== undefined || record.releasedAt !== undefined) {
        issues.push(makeIssue("HOLD_ACTIVE_HAS_RELEASE_METADATA", "releasedAt"));
      }
    }
  }

  return makeResult(issues);
}

/**
 * Validates `raw` and returns a frozen {@link ComplianceHold}, or throws
 * {@link ComplianceHoldStatusValidationError}.
 */
export function assertValidComplianceHoldStatus(
  raw: unknown,
  options: ValidateHoldStatusOptions = {}
): ComplianceHold {
  const result = validateComplianceHoldStatus(raw, options);
  if (!result.isValid) {
    throw new ComplianceHoldStatusValidationError(result.issues);
  }
  const h = raw as ComplianceHold;
  return Object.freeze({
    ...h,
    target: Object.freeze({ ...h.target }),
  });
}

/**
 * Validates an array of compliance hold status records and enforces unique
 * `holdId` values across the set.
 */
export function validateComplianceHoldStatusList(
  rawList: unknown,
  options: ValidateHoldStatusOptions = {}
): HoldStatusValidationResult {
  if (!Array.isArray(rawList)) {
    return makeResult([makeIssue("HOLD_LIST_INVALID", "holds")]);
  }

  const issues: HoldStatusValidationIssue[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    const check = validateComplianceHoldStatus(item, options);
    if (!check.isValid) {
      for (const issue of check.issues) {
        issues.push(makeIssue(issue.code, `holds[${i}].${issue.field}`));
      }
    }
    if (
      item &&
      typeof item === "object" &&
      isNonEmptyString((item as Record<string, unknown>).holdId)
    ) {
      const id = ((item as Record<string, unknown>).holdId as string).trim();
      if (seenIds.has(id)) {
        issues.push(makeIssue("DUPLICATE_HOLD_ID", `holds[${i}].holdId`));
      } else {
        seenIds.add(id);
      }
    }
  }

  return makeResult(issues);
}

/**
 * Validates a lifecycle transition between two snapshots of the same
 * compliance hold. Released holds are terminal; a subsequent hold must be
 * created with a new `holdId`.
 */
export function validateHoldStatusTransition(
  previous: ComplianceHold,
  next: ComplianceHold
): HoldStatusValidationResult {
  const prevCheck = validateComplianceHoldStatus(previous, { allowUnknown: true });
  if (!prevCheck.isValid) {
    return makeResult(prevCheck.issues.map((i) => makeIssue(i.code, `previous.${i.field}`)));
  }
  const nextCheck = validateComplianceHoldStatus(next, { allowUnknown: true });
  if (!nextCheck.isValid) {
    return makeResult(nextCheck.issues.map((i) => makeIssue(i.code, `next.${i.field}`)));
  }

  const issues: HoldStatusValidationIssue[] = [];
  if (previous.holdId.trim() !== next.holdId.trim()) {
    issues.push(makeIssue("HOLD_TRANSITION_ID_MISMATCH", "holdId"));
  }
  if (
    previous.target.scope !== next.target.scope ||
    previous.target.id.trim() !== next.target.id.trim()
  ) {
    issues.push(makeIssue("HOLD_TRANSITION_TARGET_MISMATCH", "target"));
  }
  if (previous.state === "released" && next.state !== "released") {
    issues.push(makeIssue("HOLD_TRANSITION_FROM_RELEASED", "state"));
  }

  return makeResult(issues);
}

/**
 * Parses and validates raw compliance hold payloads and evaluates whether a
 * payroll action is blocked. Fails closed whenever any record is malformed,
 * indeterminate (`state: "unknown"`), or violates validation rules.
 */
export function evaluateComplianceHoldStatusFailClosed(
  target: PayrollActionScope,
  rawHolds: unknown
): FailClosedHoldEvaluation {
  if (!Array.isArray(rawHolds)) {
    const issues = [makeIssue("HOLD_LIST_INVALID", "holds")];
    return Object.freeze({
      blocked: true,
      explanation: FAIL_CLOSED_MALFORMED_EXPLANATION,
      validationIssues: Object.freeze(issues),
      failedClosed: true,
    });
  }

  const parsedHolds: ComplianceHold[] = [];
  const allIssues: HoldStatusValidationIssue[] = [];

  for (let i = 0; i < rawHolds.length; i++) {
    const raw = rawHolds[i];
    const isParsedShape =
      typeof raw === "object" &&
      raw !== null &&
      !Array.isArray(raw) &&
      typeof (raw as Record<string, unknown>).target === "object" &&
      (raw as Record<string, unknown>).target !== null;

    const hold = isParsedShape ? (raw as ComplianceHold) : parseHoldStatus(raw);
    const check = validateComplianceHoldStatus(hold, { allowUnknown: false });
    if (!check.isValid) {
      for (const issue of check.issues) {
        allIssues.push(makeIssue(issue.code, `holds[${i}].${issue.field}`));
      }
    }
    parsedHolds.push(hold);
  }

  const blockCheck = isPayrollActionBlocked(target, parsedHolds);
  if (blockCheck.blocked) {
    return Object.freeze({
      ...blockCheck,
      validationIssues: Object.freeze(allIssues),
      failedClosed: blockCheck.hold?.state === "unknown" || allIssues.length > 0,
    });
  }

  if (allIssues.length > 0) {
    return Object.freeze({
      blocked: true,
      explanation: FAIL_CLOSED_MALFORMED_EXPLANATION,
      validationIssues: Object.freeze(allIssues),
      failedClosed: true,
    });
  }

  return Object.freeze({
    ...blockCheck,
    validationIssues: Object.freeze([] as const),
    failedClosed: false,
  });
}
