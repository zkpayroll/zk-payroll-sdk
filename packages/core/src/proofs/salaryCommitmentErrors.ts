import { ZkPayrollError, type ErrorContext } from "../core/errors";
import {
  SalaryCommitmentVersionError,
  SalaryCommitmentVersionErrorCode,
  type SalaryCommitmentVersionErrorCode as SalaryCommitmentVersionErrorCodeType,
} from "./salaryCommitmentVersionState";

/**
 * Stable error codes for salary commitment operations.
 *
 * These codes are safe for logs and UI branching. They never encode salary
 * amounts, employee identifiers, commitment preimages, nullifiers, or raw
 * commitment digests.
 */
export const SalaryCommitmentErrorCode = {
  INVALID_REQUEST: "SALARY_COMMITMENT_INVALID_REQUEST",
  INVALID_COMMITMENT_HASH: "SALARY_COMMITMENT_HASH_INVALID",
  COMMITMENT_NOT_FOUND: "SALARY_COMMITMENT_NOT_FOUND",
  DUPLICATE_COMMITMENT: "DUPLICATE_SALARY_COMMITMENT",
  VERSION_UNSUPPORTED: SalaryCommitmentVersionErrorCode.UNSUPPORTED_VERSION,
  VERSION_MISMATCH: SalaryCommitmentVersionErrorCode.VERSION_MISMATCH,
  VERSION_HEADER_MISSING: SalaryCommitmentVersionErrorCode.VERSION_HEADER_MISSING,
  SNAPSHOT_NOT_FOUND: SalaryCommitmentVersionErrorCode.SNAPSHOT_NOT_FOUND,
  SNAPSHOT_NOT_ACTIVE: SalaryCommitmentVersionErrorCode.SNAPSHOT_NOT_ACTIVE,
  STALE_REVISION: SalaryCommitmentVersionErrorCode.STALE_REVISION,
  STATE_INTEGRITY_COMPROMISED: SalaryCommitmentVersionErrorCode.STATE_INTEGRITY_COMPROMISED,
  CONTRACT_REJECTED: "SALARY_COMMITMENT_CONTRACT_REJECTED",
} as const;

export type SalaryCommitmentErrorCodeType =
  (typeof SalaryCommitmentErrorCode)[keyof typeof SalaryCommitmentErrorCode];

export const SALARY_COMMITMENT_ERROR_MESSAGES: Record<SalaryCommitmentErrorCodeType, string> = {
  [SalaryCommitmentErrorCode.INVALID_REQUEST]:
    "The salary commitment request is invalid. Review the required fields and try again.",
  [SalaryCommitmentErrorCode.INVALID_COMMITMENT_HASH]:
    "The salary commitment hash is invalid. Provide a 32-byte hexadecimal commitment digest.",
  [SalaryCommitmentErrorCode.COMMITMENT_NOT_FOUND]:
    "The requested salary commitment could not be found. Verify the payroll cycle and try again.",
  [SalaryCommitmentErrorCode.DUPLICATE_COMMITMENT]:
    "A duplicate salary commitment was detected. Generate a fresh commitment or remove the duplicate entry before submitting.",
  [SalaryCommitmentErrorCode.VERSION_UNSUPPORTED]:
    "Unsupported salary commitment version. Use a supported V1, V2, or V3 version header before proof witness compilation.",
  [SalaryCommitmentErrorCode.VERSION_MISMATCH]:
    "The salary commitment version does not match the active snapshot. Reload the current snapshot before continuing.",
  [SalaryCommitmentErrorCode.VERSION_HEADER_MISSING]:
    "The salary commitment version header is missing. Read the version from the active commitment snapshot.",
  [SalaryCommitmentErrorCode.SNAPSHOT_NOT_FOUND]:
    "No salary commitment snapshot is active for this scope. Register the snapshot before continuing.",
  [SalaryCommitmentErrorCode.SNAPSHOT_NOT_ACTIVE]:
    "The salary commitment snapshot is no longer active. Reload the current snapshot before continuing.",
  [SalaryCommitmentErrorCode.STALE_REVISION]:
    "The salary commitment snapshot changed concurrently. Reload the snapshot and retry with the current revision.",
  [SalaryCommitmentErrorCode.STATE_INTEGRITY_COMPROMISED]:
    "The salary commitment state could not be verified. Reload the trusted snapshot before continuing.",
  [SalaryCommitmentErrorCode.CONTRACT_REJECTED]:
    "The salary commitment contract call was rejected. Review the request and try again.",
};

const SAFE_CONTEXT_KEYS = new Set([
  "field",
  "operation",
  "expectedVersion",
  "currentVersion",
  "expectedRevision",
  "revision",
  "cycleId",
  "snapshotId",
]);

const SENSITIVE_CONTEXT = /(salary|amount|recipient|employee|address|secret|key|priv|token|nullifier|blinder|digest|hash|preimage|witness)/i;

function sanitizeSalaryCommitmentContext(
  context: ErrorContext = {}
): ErrorContext {
  const safe: ErrorContext = {};
  for (const [key, value] of Object.entries(context)) {
    if (!SAFE_CONTEXT_KEYS.has(key) && SENSITIVE_CONTEXT.test(key)) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      safe[key] = value;
    }
  }
  return safe;
}

/**
 * Typed error for salary commitment operations.
 *
 * Privacy: messages and context are sanitized so salary values, employee
 * identifiers, preimages, nullifiers, and raw digests are never exposed.
 */
export class SalaryCommitmentError extends ZkPayrollError {
  public readonly salaryCommitmentCode: SalaryCommitmentErrorCodeType;
  public readonly retryable: boolean;

  constructor(
    message: string,
    code: SalaryCommitmentErrorCodeType = SalaryCommitmentErrorCode.INVALID_REQUEST,
    context: ErrorContext = {},
    cause?: unknown,
    retryable = false
  ) {
    super(message, code, sanitizeSalaryCommitmentContext(context), cause);
    this.name = "SalaryCommitmentError";
    this.salaryCommitmentCode = code;
    this.retryable = retryable;
  }
}

export function isSalaryCommitmentError(error: unknown): error is SalaryCommitmentError {
  return error instanceof SalaryCommitmentError;
}

export function isSalaryCommitmentVersionError(
  error: unknown
): error is SalaryCommitmentVersionError {
  return error instanceof SalaryCommitmentVersionError;
}

export function getSalaryCommitmentErrorMessage(error: unknown): string {
  if (error instanceof SalaryCommitmentError) {
    return SALARY_COMMITMENT_ERROR_MESSAGES[error.salaryCommitmentCode] ?? error.message;
  }
  if (error instanceof SalaryCommitmentVersionError) {
    const code = error.versionCode as SalaryCommitmentVersionErrorCodeType;
    return SALARY_COMMITMENT_ERROR_MESSAGES[code as SalaryCommitmentErrorCodeType] ?? error.message;
  }
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code in SALARY_COMMITMENT_ERROR_MESSAGES) {
      return SALARY_COMMITMENT_ERROR_MESSAGES[code as SalaryCommitmentErrorCodeType];
    }
  }
  return "A salary commitment error occurred. Review the commitment details and try again.";
}

/**
 * Normalizes unknown salary commitment failures into a typed error.
 * Raw messages are not propagated when they may contain sensitive values.
 */
export function mapSalaryCommitmentError(
  error: unknown,
  context: ErrorContext = {}
): SalaryCommitmentError {
  if (error instanceof SalaryCommitmentError) return error;

  if (error instanceof SalaryCommitmentVersionError) {
    return new SalaryCommitmentError(
      getSalaryCommitmentErrorMessage(error),
      error.versionCode as SalaryCommitmentErrorCodeType,
      { ...error.context, ...context },
      error,
      false
    );
  }

  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code in SALARY_COMMITMENT_ERROR_MESSAGES) {
      return new SalaryCommitmentError(
        SALARY_COMMITMENT_ERROR_MESSAGES[code as SalaryCommitmentErrorCodeType],
        code as SalaryCommitmentErrorCodeType,
        context,
        error
      );
    }
  }

  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/not\s+found|missing commitment/i.test(message)) {
    return new SalaryCommitmentError(
      SALARY_COMMITMENT_ERROR_MESSAGES[SalaryCommitmentErrorCode.COMMITMENT_NOT_FOUND],
      SalaryCommitmentErrorCode.COMMITMENT_NOT_FOUND,
      context,
      error
    );
  }
  if (/duplicate|already exists|already committed/i.test(message)) {
    return new SalaryCommitmentError(
      SALARY_COMMITMENT_ERROR_MESSAGES[SalaryCommitmentErrorCode.DUPLICATE_COMMITMENT],
      SalaryCommitmentErrorCode.DUPLICATE_COMMITMENT,
      context,
      error
    );
  }
  if (/invalid.*hash|malformed.*hash|digest/i.test(message)) {
    return new SalaryCommitmentError(
      SALARY_COMMITMENT_ERROR_MESSAGES[SalaryCommitmentErrorCode.INVALID_COMMITMENT_HASH],
      SalaryCommitmentErrorCode.INVALID_COMMITMENT_HASH,
      context,
      error
    );
  }

  return new SalaryCommitmentError(
    SALARY_COMMITMENT_ERROR_MESSAGES[SalaryCommitmentErrorCode.CONTRACT_REJECTED],
    SalaryCommitmentErrorCode.CONTRACT_REJECTED,
    context,
    error
  );
}

export function assertSalaryCommitmentRequestHasRequiredFields(value: {
  employer?: unknown;
  employee?: unknown;
  commitmentHash?: unknown;
  cycleId?: unknown;
}): void {
  const missing: string[] = [];
  if (typeof value.employer !== "string" || value.employer.trim().length === 0) missing.push("employer");
  if (typeof value.employee !== "string" || value.employee.trim().length === 0) missing.push("employee");
  if (typeof value.commitmentHash !== "string" || value.commitmentHash.trim().length === 0) {
    missing.push("commitmentHash");
  }
  if (typeof value.cycleId !== "bigint" || value.cycleId < 0n) missing.push("cycleId");
  if (missing.length > 0) {
    throw new SalaryCommitmentError(
      SALARY_COMMITMENT_ERROR_MESSAGES[SalaryCommitmentErrorCode.INVALID_REQUEST],
      SalaryCommitmentErrorCode.INVALID_REQUEST,
      { field: missing[0], operation: "commit" }
    );
  }
}

export function assertSalaryCommitmentHash(value: unknown, field = "commitmentHash"): string {
  if (typeof value !== "string") {
    throw new SalaryCommitmentError(
      SALARY_COMMITMENT_ERROR_MESSAGES[SalaryCommitmentErrorCode.INVALID_COMMITMENT_HASH],
      SalaryCommitmentErrorCode.INVALID_COMMITMENT_HASH,
      { field }
    );
  }
  const normalized = value.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new SalaryCommitmentError(
      SALARY_COMMITMENT_ERROR_MESSAGES[SalaryCommitmentErrorCode.INVALID_COMMITMENT_HASH],
      SalaryCommitmentErrorCode.INVALID_COMMITMENT_HASH,
      { field }
    );
  }
  return normalized;
}

export function isRetryableSalaryCommitmentError(error: unknown): boolean {
  return error instanceof SalaryCommitmentError && error.retryable;
}
