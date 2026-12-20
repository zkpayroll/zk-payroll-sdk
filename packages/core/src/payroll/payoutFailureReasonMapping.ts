/**
 * Payout failure reason mapping.
 *
 * Maps raw payout failure codes and error messages to stable, privacy-safe
 * diagnostics. Messages and actions are static strings and never include
 * salaries, employee identifiers, recipient addresses, proofs, or payroll
 * payloads.
 */

export type PayoutFailureCode =
  | "TRANSIENT_FAILED"
  | "INSUFFICIENT_BALANCE"
  | "INSUFFICIENT_ALLOWANCE"
  | "UNAUTHORIZED"
  | "INVALID_RECIPIENT"
  | "INVALID_AMOUNT"
  | "PRECISION_LOSS"
  | "CONTRACT_REJECTED"
  | "NETWORK_ERROR"
  | "TIMEOUT"
  | "UNKNOWN";

export interface PayoutFailureReasonMapping {
  /** Stable machine-readable failure code. */
  readonly code: PayoutFailureCode;
  /** Whether retrying the payout may succeed. */
  readonly retryable: boolean;
  /** Safe human-readable explanation of the failure. */
  readonly message: string;
  /** Actionable next step for the integrator. */
  readonly action: string;
  /** Suggested backoff in milliseconds before retrying, if retryable. */
  readonly retryAfterMs?: number;
}

const FAILURE_REASON_MAP: Readonly<Record<PayoutFailureCode, PayoutFailureReasonMapping>> =
  Object.freeze({
    INSUFFICIENT_BALANCE: Object.freeze({
      code: "INSUFFICIENT_BALANCE",
      retryable: true,
      message: "The source account has insufficient balance for this payout.",
      action: "Fund the source account and retry.",
      retryAfterMs: 5000,
    }),
    INSUFFICIENT_ALLOWANCE: Object.freeze({
      code: "INSUFFICIENT_ALLOWANCE",
      retryable: true,
      message: "The spender allowance is insufficient for this payout.",
      action: "Increase the token allowance for the payment executor and retry.",
      retryAfterMs: 5000,
    }),
    UNAUTHORIZED: Object.freeze({
      code: "UNAUTHORIZED",
      retryable: false,
      message: "The signer is not authorized to execute this payout.",
      action: "Verify the signer key and its role in the payroll contract.",
    }),
    INVALID_RECIPIENT: Object.freeze({
      code: "INVALID_RECIPIENT",
      retryable: false,
      message: "The recipient or asset address is missing or malformed.",
      action: "Provide a valid Stellar address for the recipient and asset.",
    }),
    INVALID_AMOUNT: Object.freeze({
      code: "INVALID_AMOUNT",
      retryable: false,
      message: "The payout amount is invalid.",
      action: "Set a positive amount in the smallest unit of the asset.",
    }),
    PRECISION_LOSS: Object.freeze({
      code: "PRECISION_LOSS",
      retryable: false,
      message: "The payout amount cannot be represented exactly for this asset.",
      action: "Adjust the amount or asset decimals to avoid precision loss.",
    }),
    CONTRACT_REJECTED: Object.freeze({
      code: "CONTRACT_REJECTED",
      retryable: false,
      message: "The payroll contract rejected the payout.",
      action: "Review the contract state and payout parameters before retrying.",
    }),
    NETWORK_ERROR: Object.freeze({
      code: "NETWORK_ERROR",
      retryable: true,
      message: "A network error occurred while submitting the payout.",
      action: "Check network connectivity and retry.",
      retryAfterMs: 3000,
    }),
    TIMEOUT: Object.freeze({
      code: "TIMEOUT",
      retryable: true,
      message: "The payout transaction timed out.",
      action: "Retry the payout after a short backoff.",
      retryAfterMs: 2000,
    }),
    TRANSIENT_FAILED: Object.freeze({
      code: "TRANSIENT_FAILED",
      retryable: false,
      message: "The payout transaction failed.",
      action: "Inspect the cause and contact support if the issue persists.",
    }),
    UNKNOWN: Object.freeze({
      code: "UNKNOWN",
      retryable: false,
      message: "The payout transaction failed for an unknown reason.",
      action: "Inspect the cause and contact support if the issue persists.",
    }),
  });

/** Maps external or legacy failure codes to stable payout failure codes. */
export const RAW_PAYOUT_FAILURE_REASON_ALIASES: Readonly<Record<string, PayoutFailureCode>> =
  Object.freeze({
    INSUFFICIENT_BALANCE: "INSUFFICIENT_BALANCE",
    INSUFFICIENT_FUNDS: "INSUFFICIENT_BALANCE",
    INSUFFICIENT_FUNDS_FOR_PAYOUT: "INSUFFICIENT_BALANCE",
    BALANCE_TOO_LOW: "INSUFFICIENT_BALANCE",
    LOW_BALANCE: "INSUFFICIENT_BALANCE",
    INSUFFICIENT_ALLOWANCE: "INSUFFICIENT_ALLOWANCE",
    ALLOWANCE_TOO_LOW: "INSUFFICIENT_ALLOWANCE",
    UNAUTHORIZED: "UNAUTHORIZED",
    NOT_AUTHORIZED: "UNAUTHORIZED",
    AUTH_FAILED: "UNAUTHORIZED",
    FORBIDDEN: "UNAUTHORIZED",
    INVALID_RECIPIENT: "INVALID_RECIPIENT",
    BAD_RECIPIENT: "INVALID_RECIPIENT",
    INVALID_ADDRESS: "INVALID_RECIPIENT",
    INVALID_AMOUNT: "INVALID_AMOUNT",
    NEGATIVE_AMOUNT: "INVALID_AMOUNT",
    ZERO_AMOUNT: "INVALID_AMOUNT",
    PRECISION_LOSS: "PRECISION_LOSS",
    ROUNDING_LOSS: "PRECISION_LOSS",
    CONTRACT_REJECTED: "CONTRACT_REJECTED",
    CONTRACT_REVERTED: "CONTRACT_REJECTED",
    CONTRACT_REVERT: "CONTRACT_REJECTED",
    REJECTED: "CONTRACT_REJECTED",
    NETWORK_ERROR: "NETWORK_ERROR",
    CONNECTION_ERROR: "NETWORK_ERROR",
    RPC_ERROR: "NETWORK_ERROR",
    TIMEOUT: "TIMEOUT",
    TIMED_OUT: "TIMEOUT",
    TX_TIMEOUT: "TIMEOUT",
    RPC_TIMEOUT: "TIMEOUT",
    TRANSIENT_FAILED: "TRANSIENT_FAILED",
    UNKNOWN_ERROR: "TRANSIENT_FAILED",
    UNKNOWN: "UNKNOWN",
  });

/**
 * Resolves a raw machine-readable failure code to a stable payout failure code.
 * Returns `undefined` when the code is not recognized.
 */
export function resolvePayoutFailureCode(rawCode: string): PayoutFailureCode | undefined {
  if (typeof rawCode !== "string") return undefined;
  const normalized = rawCode.trim().toUpperCase();
  if (!normalized) return undefined;

  const direct = RAW_PAYOUT_FAILURE_REASON_ALIASES[normalized];
  if (direct) return direct;

  const prefix = normalized.split(":")[0]?.trim();
  if (prefix && prefix !== normalized) {
    return RAW_PAYOUT_FAILURE_REASON_ALIASES[prefix];
  }
  return undefined;
}

function extractRawCode(input: unknown): string | undefined {
  if (typeof input === "string") {
    return input;
  }
  if (!input || typeof input !== "object") {
    return undefined;
  }

  const candidate = input as Record<string, unknown>;
  const diagnostics = candidate.diagnostics;
  if (diagnostics && typeof diagnostics === "object") {
    const nested = (diagnostics as Record<string, unknown>).code;
    if (typeof nested === "string") return nested;
  }

  for (const key of ["code", "errorCode", "reasonCode", "failureCode"]) {
    const value = candidate[key];
    if (typeof value === "string") return value;
  }
  return undefined;
}

function extractMessage(input: unknown): string {
  if (input instanceof Error) {
    return input.message;
  }
  if (typeof input === "string") {
    return input;
  }
  if (!input || typeof input !== "object") {
    return "";
  }

  const candidate = input as Record<string, unknown>;
  if (candidate.error instanceof Error) {
    return candidate.error.message;
  }
  if (typeof candidate.message === "string") {
    return candidate.message;
  }
  return "";
}

function codeFromMessage(message: string): PayoutFailureCode | undefined {
  const lower = message.trim().toLowerCase();
  if (!lower) return undefined;

  if (/(insufficient|too low|low).*(balance|funds)|balance.*(too low|insufficient)/.test(lower)) {
    return "INSUFFICIENT_BALANCE";
  }
  if (lower.includes("allowance")) {
    return "INSUFFICIENT_ALLOWANCE";
  }
  if (/\bunauthorized\b|\bnot authorized\b|\bauth(entication|orization)?\b.*\bfailed\b/.test(lower)) {
    return "UNAUTHORIZED";
  }
  if (/precision|rounding (loss|error)|not exactly representable/.test(lower)) {
    return "PRECISION_LOSS";
  }
  if (/invalid (recipient|address)|malformed (recipient|address)/.test(lower)) {
    return "INVALID_RECIPIENT";
  }
  if (/invalid amount|amount must be (positive|greater)|amount is (negative|zero)/.test(lower)) {
    return "INVALID_AMOUNT";
  }
  if (/\btimeout\b|timed out/.test(lower)) {
    return "TIMEOUT";
  }
  if (/\bnetwork\b|connection|fetch failed|\brpc\b/.test(lower)) {
    return "NETWORK_ERROR";
  }
  if (/contract|\breject(ed|ion)?\b|\brevert(ed)?\b/.test(lower)) {
    return "CONTRACT_REJECTED";
  }
  return undefined;
}

/**
 * Maps a raw payout failure code, error, or message to stable diagnostics.
 * The returned object never echoes the original error text.
 */
export function mapPayoutFailureReason(input: unknown): PayoutFailureReasonMapping {
  const rawCode = extractRawCode(input);
  const fromCode = rawCode ? resolvePayoutFailureCode(rawCode) : undefined;
  if (fromCode) {
    return { ...FAILURE_REASON_MAP[fromCode] };
  }

  const message = extractMessage(input);
  const fromMessage = codeFromMessage(message);
  if (fromMessage) {
    return { ...FAILURE_REASON_MAP[fromMessage] };
  }

  // A message that starts with a known code prefix, e.g. "RPC_TIMEOUT: ...".
  const prefixedCode = message.match(/^[A-Za-z0-9_:-]+/)?.[0];
  const fromPrefix = prefixedCode ? resolvePayoutFailureCode(prefixedCode) : undefined;
  if (fromPrefix) {
    return { ...FAILURE_REASON_MAP[fromPrefix] };
  }

  return { ...FAILURE_REASON_MAP.TRANSIENT_FAILED };
}

/** Returns whether a payout failure may succeed on retry. */
export function isRetryablePayoutFailure(input: unknown): boolean {
  return mapPayoutFailureReason(input).retryable;
}
