/**
 * Payout failure reason mapping validation (#1157).
 *
 * Maps raw contract, RPC, and execution failure reasons to stable
 * `PayoutFailureCode` values. The mapping is validated before use so malformed
 * mappings fail closed with typed issues instead of silently resolving to a
 * wrong code.
 *
 * Reason keys are normalized to uppercase snake case (for example
 * `"Insufficient balance"`, `"insufficient-balance"`, and
 * `"INSUFFICIENT_BALANCE"` all normalize to `INSUFFICIENT_BALANCE`).
 *
 * Error messages and issues never echo raw reason text, mapped values, or
 * payout data, so validation output can be logged safely.
 */

import { ZkPayrollError } from "../core/errors";
import type { PayoutFailureCode } from "./PaymentExecutorClient";

/** All supported payout failure codes. */
export const PAYOUT_FAILURE_CODES: readonly PayoutFailureCode[] = [
  "TRANSIENT_FAILED",
  "INSUFFICIENT_BALANCE",
  "INSUFFICIENT_ALLOWANCE",
  "UNAUTHORIZED",
  "INVALID_RECIPIENT",
  "INVALID_AMOUNT",
  "PRECISION_LOSS",
  "CONTRACT_REJECTED",
  "NETWORK_ERROR",
  "TIMEOUT",
  "UNKNOWN",
] as const;

const PAYOUT_FAILURE_CODE_SET: ReadonlySet<string> = new Set(PAYOUT_FAILURE_CODES);

/** Whether a payout failure code is retryable by default. */
export const PAYOUT_FAILURE_RETRYABLE: Readonly<Record<PayoutFailureCode, boolean>> = {
  TRANSIENT_FAILED: false,
  INSUFFICIENT_BALANCE: true,
  INSUFFICIENT_ALLOWANCE: true,
  UNAUTHORIZED: false,
  INVALID_RECIPIENT: false,
  INVALID_AMOUNT: false,
  PRECISION_LOSS: false,
  CONTRACT_REJECTED: false,
  NETWORK_ERROR: true,
  TIMEOUT: true,
  UNKNOWN: false,
};

/** A reason-to-code mapping. Keys are normalized before lookup. */
export type PayoutFailureReasonMap = Readonly<Record<string, PayoutFailureCode>>;

/** Default mapping from normalized failure reasons to payout failure codes. */
export const DEFAULT_PAYOUT_FAILURE_REASON_MAP: PayoutFailureReasonMap = {
  INSUFFICIENT_BALANCE: "INSUFFICIENT_BALANCE",
  INSUFFICIENT_FUNDS: "INSUFFICIENT_BALANCE",
  BALANCE_TOO_LOW: "INSUFFICIENT_BALANCE",
  INSUFFICIENT_ALLOWANCE: "INSUFFICIENT_ALLOWANCE",
  ALLOWANCE_TOO_LOW: "INSUFFICIENT_ALLOWANCE",
  UNAUTHORIZED: "UNAUTHORIZED",
  NOT_AUTHORIZED: "UNAUTHORIZED",
  AUTH_FAILED: "UNAUTHORIZED",
  INVALID_RECIPIENT: "INVALID_RECIPIENT",
  INVALID_DESTINATION: "INVALID_RECIPIENT",
  INVALID_AMOUNT: "INVALID_AMOUNT",
  NEGATIVE_AMOUNT: "INVALID_AMOUNT",
  ZERO_AMOUNT: "INVALID_AMOUNT",
  PRECISION_LOSS: "PRECISION_LOSS",
  DECIMAL_PRECISION_LOSS: "PRECISION_LOSS",
  CONTRACT_REJECTED: "CONTRACT_REJECTED",
  CONTRACT_ERROR: "CONTRACT_REJECTED",
  NETWORK_ERROR: "NETWORK_ERROR",
  RPC_ERROR: "NETWORK_ERROR",
  CONNECTION_ERROR: "NETWORK_ERROR",
  TIMEOUT: "TIMEOUT",
  TIMED_OUT: "TIMEOUT",
  TRANSACTION_TIMEOUT: "TIMEOUT",
  TRANSIENT_FAILED: "TRANSIENT_FAILED",
  UNKNOWN: "UNKNOWN",
};

/** Stable issue codes emitted by payout failure reason mapping validation. */
export type PayoutFailureReasonMappingIssueCode =
  | "INVALID_MAPPING"
  | "EMPTY_MAPPING"
  | "INVALID_REASON_KEY"
  | "INVALID_FAILURE_CODE"
  | "DUPLICATE_REASON_KEY";

/** A single mapping validation issue with no echoed key or value. */
export interface PayoutFailureReasonMappingIssue {
  readonly code: PayoutFailureReasonMappingIssueCode;
  readonly message: string;
  /** Index of the invalid mapping entry. */
  readonly index: number;
}

/** Result of resolving a raw failure reason to a canonical code. */
export interface PayoutFailureReasonResolution {
  readonly code: PayoutFailureCode;
  /** True when the normalized reason matched an entry in the mapping. */
  readonly matched: boolean;
}

const MAPPING_INVALID_REMEDIATION =
  "Provide a non-empty payout failure reason mapping whose keys are non-empty reason strings " +
  "and whose values are supported payout failure codes, with no duplicate normalized keys.";

/** Error thrown when a payout failure reason mapping is invalid. */
export class PayoutFailureReasonMappingError extends ZkPayrollError {
  public readonly issues: readonly PayoutFailureReasonMappingIssue[];
  public readonly remediation: string;

  constructor(issues: readonly PayoutFailureReasonMappingIssue[]) {
    super("Payout failure reason mapping is invalid.", "ERR_PAYOUT_FAILURE_REASON_MAPPING_INVALID", {
      remediation: MAPPING_INVALID_REMEDIATION,
    });
    this.name = "PayoutFailureReasonMappingError";
    this.remediation = MAPPING_INVALID_REMEDIATION;
    this.issues = issues;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFailureCode(value: unknown): value is PayoutFailureCode {
  return typeof value === "string" && PAYOUT_FAILURE_CODE_SET.has(value);
}

/**
 * Normalizes a raw failure reason into an uppercase snake-case lookup key.
 * Returns `null` when the reason is not a non-empty string.
 *
 * The original text is never included in errors or returned to callers.
 */
export function normalizePayoutFailureReasonKey(reason: unknown): string | null {
  if (typeof reason !== "string") return null;
  const trimmed = reason.trim();
  if (trimmed.length === 0) return null;
  const normalized = trimmed
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
  return normalized.length > 0 ? normalized : null;
}

/**
 * Collects all validation issues for a payout failure reason mapping.
 * Never throws, including for non-object input.
 */
export function validatePayoutFailureReasonMapping(
  mapping: unknown
): readonly PayoutFailureReasonMappingIssue[] {
  if (!isRecord(mapping)) {
    return [
      {
        code: "INVALID_MAPPING",
        message: "Payout failure reason mapping must be an object.",
        index: 0,
      },
    ];
  }

  const entries = Object.entries(mapping);
  if (entries.length === 0) {
    return [
      {
        code: "EMPTY_MAPPING",
        message: "Payout failure reason mapping must contain at least one entry.",
        index: 0,
      },
    ];
  }

  const issues: PayoutFailureReasonMappingIssue[] = [];
  const seenKeys = new Set<string>();

  entries.forEach(([key, value], index) => {
    const normalizedKey = normalizePayoutFailureReasonKey(key);
    if (normalizedKey === null) {
      issues.push({
        code: "INVALID_REASON_KEY",
        message: "Payout failure reason key must be a non-empty string.",
        index,
      });
    } else if (seenKeys.has(normalizedKey)) {
      issues.push({
        code: "DUPLICATE_REASON_KEY",
        message: "Payout failure reason mapping contains a duplicate normalized key.",
        index,
      });
    } else {
      seenKeys.add(normalizedKey);
    }

    if (!isFailureCode(value)) {
      issues.push({
        code: "INVALID_FAILURE_CODE",
        message: "Payout failure reason mapping value must be a supported payout failure code.",
        index,
      });
    }
  });

  return issues;
}

/**
 * Asserts that a payout failure reason mapping is valid.
 *
 * @throws {PayoutFailureReasonMappingError} when any issue is found.
 */
export function assertPayoutFailureReasonMapping(
  mapping: unknown
): asserts mapping is PayoutFailureReasonMap {
  const issues = validatePayoutFailureReasonMapping(mapping);
  if (issues.length > 0) {
    throw new PayoutFailureReasonMappingError(issues);
  }
}

/**
 * Resolves a raw failure reason to a canonical payout failure code.
 *
 * Returns `matched: false` and code `"UNKNOWN"` when the reason is missing,
 * blank, or not present in the mapping. Custom mappings are validated first.
 */
export function resolvePayoutFailureReason(
  reason: unknown,
  mapping: PayoutFailureReasonMap = DEFAULT_PAYOUT_FAILURE_REASON_MAP
): PayoutFailureReasonResolution {
  assertPayoutFailureReasonMapping(mapping);
  const normalizedKey = normalizePayoutFailureReasonKey(reason);
  if (normalizedKey === null) {
    return { code: "UNKNOWN", matched: false };
  }

  const normalizedMapping = new Map<string, PayoutFailureCode>();
  for (const [key, code] of Object.entries(mapping)) {
    const mapKey = normalizePayoutFailureReasonKey(key);
    if (mapKey !== null) {
      normalizedMapping.set(mapKey, code);
    }
  }

  const code = normalizedMapping.get(normalizedKey);
  if (code === undefined) {
    return { code: "UNKNOWN", matched: false };
  }
  return { code, matched: true };
}

/**
 * Resolves a raw failure reason to a canonical payout failure code, returning
 * `"UNKNOWN"` when it cannot be mapped.
 */
export function resolvePayoutFailureCode(
  reason: unknown,
  mapping: PayoutFailureReasonMap = DEFAULT_PAYOUT_FAILURE_REASON_MAP
): PayoutFailureCode {
  return resolvePayoutFailureReason(reason, mapping).code;
}

/** Returns whether a payout failure code is retryable by default. */
export function isPayoutFailureCodeRetryable(code: PayoutFailureCode): boolean {
  return PAYOUT_FAILURE_RETRYABLE[code] === true;
}
