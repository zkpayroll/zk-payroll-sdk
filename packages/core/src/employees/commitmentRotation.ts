/**
 * Typed employee commitment rotation requests.
 *
 * Commitment rotation re-randomizes an employee's ZK commitment without
 * changing underlying payroll data. Callers use it to break long-lived
 * commitment linkage across payroll periods.
 *
 * Privacy guarantee: no function in this module accepts or returns raw salary
 * amounts, nullifiers, or other private payroll fields. All sensitive data is
 * handled exclusively by the commitment-generation layer (proofs module).
 */

/** Reason codes for a commitment rotation request. */
export const EmployeeCommitmentRotationReason = {
  /** Scheduled privacy re-randomization. */
  SCHEDULED_PRIVACY: "SCHEDULED_PRIVACY",
  /** Prior commitment hash may be linked or compromised. */
  LINKAGE_RISK: "LINKAGE_RISK",
  /** Policy requires a fresh commitment. */
  POLICY_REFRESH: "POLICY_REFRESH",
  /** Operator-initiated rotation. */
  MANUAL: "MANUAL",
} as const;

export type EmployeeCommitmentRotationReason =
  (typeof EmployeeCommitmentRotationReason)[keyof typeof EmployeeCommitmentRotationReason];

/** Outcome codes for a rotation validation result. */
export const EmployeeCommitmentRotationResultCode = {
  ACCEPTED: "ACCEPTED",
  REJECTED_INVALID_REASON: "REJECTED_INVALID_REASON",
  REJECTED_MISSING_COMMITMENT: "REJECTED_MISSING_COMMITMENT",
  REJECTED_SAME_COMMITMENT: "REJECTED_SAME_COMMITMENT",
  REJECTED_DUPLICATE: "REJECTED_DUPLICATE",
  REJECTED_RUN_ACTIVE: "REJECTED_RUN_ACTIVE",
  REJECTED_COOLDOWN: "REJECTED_COOLDOWN",
} as const;

export type EmployeeCommitmentRotationResultCode =
  (typeof EmployeeCommitmentRotationResultCode)[keyof typeof EmployeeCommitmentRotationResultCode];

/**
 * A typed request to rotate an employee's ZK commitment.
 *
 * The `newCommitmentHash` is the only commitment-related field accepted here;
 * the raw inputs used to derive it (salary, nullifier, recipient) must never
 * be passed through or stored in this struct.
 */
export interface EmployeeCommitmentRotationRequest {
  /** Stable employee identifier (never a raw salary or nullifier). */
  employeeId: string;
  /**
   * Hash of the new commitment (e.g. poseidon hash hex string).
   * Must be a non-empty string and differ from `currentCommitmentHash`.
   */
  newCommitmentHash: string;
  /** Structured reason for the rotation. */
  reason: EmployeeCommitmentRotationReason;
  /** Epoch timestamp (ms) when this request was created. */
  requestedAt: number;
  /** Hash of the commitment being rotated, if known. */
  currentCommitmentHash?: string;
  /** Epoch timestamp (ms) of the previous successful rotation, if any. */
  lastRotatedAt?: number;
}

/** Result of validating an {@link EmployeeCommitmentRotationRequest}. */
export interface EmployeeCommitmentRotationResult {
  accepted: boolean;
  code: EmployeeCommitmentRotationResultCode;
  /** Safe user-facing message. Never includes salary or nullifier values. */
  message: string;
  /** The validated request, present only when `accepted` is true. */
  request?: EmployeeCommitmentRotationRequest;
}

/** Options for {@link validateEmployeeCommitmentRotation}. */
export interface EmployeeCommitmentRotationValidationOptions {
  /**
   * Existing commitment hashes for this employee.
   * Used to detect duplicate rotation requests.
   */
  existingCommitmentHashes?: string[];
  /**
   * When true, reject the request because a payroll run is currently active
   * for this employee. Active runs hold a commitment snapshot; rotating it
   * mid-run would desync the proof.
   */
  runIsActive?: boolean;
  /** Reference time used for cooldown checks; defaults to `Date.now()`. */
  now?: number;
  /**
   * Minimum interval between rotations in milliseconds. Defaults to 24 hours.
   * Pass `0` to disable the cooldown.
   */
  minRotationIntervalMs?: number;
}

const DEFAULT_MIN_ROTATION_INTERVAL_MS = 24 * 60 * 60 * 1000;

function rejected(
  code: EmployeeCommitmentRotationResultCode,
  message: string
): EmployeeCommitmentRotationResult {
  return { accepted: false, code, message };
}

/**
 * Validates an employee commitment rotation request and returns a structured
 * result.
 *
 * @param request - The rotation request to validate.
 * @param options - Optional validation context.
 * @returns An {@link EmployeeCommitmentRotationResult} describing whether the
 *   request was accepted and why.
 */
export function validateEmployeeCommitmentRotation(
  request: EmployeeCommitmentRotationRequest,
  options: EmployeeCommitmentRotationValidationOptions = {}
): EmployeeCommitmentRotationResult {
  const {
    existingCommitmentHashes = [],
    runIsActive = false,
    now = Date.now(),
    minRotationIntervalMs = DEFAULT_MIN_ROTATION_INTERVAL_MS,
  } = options;

  const newHash = request.newCommitmentHash?.trim();
  if (!newHash || typeof request.newCommitmentHash !== "string") {
    return rejected(
      EmployeeCommitmentRotationResultCode.REJECTED_MISSING_COMMITMENT,
      "A new commitment hash is required for the rotation request."
    );
  }

  const validReasons = Object.values(EmployeeCommitmentRotationReason) as string[];
  if (!validReasons.includes(request.reason)) {
    return rejected(
      EmployeeCommitmentRotationResultCode.REJECTED_INVALID_REASON,
      "The rotation reason is not recognized. Use a supported EmployeeCommitmentRotationReason."
    );
  }

  if (runIsActive) {
    return rejected(
      EmployeeCommitmentRotationResultCode.REJECTED_RUN_ACTIVE,
      "Commitment rotation is not permitted while a payroll run is active for this employee."
    );
  }

  if (request.currentCommitmentHash && request.currentCommitmentHash.trim() === newHash) {
    return rejected(
      EmployeeCommitmentRotationResultCode.REJECTED_SAME_COMMITMENT,
      "The new commitment hash matches the current commitment. Generate a fresh commitment before rotating."
    );
  }

  if (existingCommitmentHashes.includes(newHash)) {
    return rejected(
      EmployeeCommitmentRotationResultCode.REJECTED_DUPLICATE,
      "The new commitment hash matches an existing commitment. Generate a fresh commitment before rotating."
    );
  }

  if (
    request.lastRotatedAt !== undefined &&
    minRotationIntervalMs > 0 &&
    now - request.lastRotatedAt < minRotationIntervalMs
  ) {
    return rejected(
      EmployeeCommitmentRotationResultCode.REJECTED_COOLDOWN,
      "Commitment rotation cooldown is still active for this employee. Wait until the interval elapses."
    );
  }

  return {
    accepted: true,
    code: EmployeeCommitmentRotationResultCode.ACCEPTED,
    message: "Employee commitment rotation request accepted.",
    request,
  };
}
