/**
 * Recipient Payment Preference Validation (#1124, #1125, #1126, #1127)
 *
 * Validates single and split recipient payment preferences across Stellar
 * direct accounts, muxed accounts, and SEP-24/SEP-31 anchor rails while
 * enforcing asset allowlists, Stellar memo constraints, basis-point split
 * accounting, and strict privacy rules.
 *
 * Privacy contract:
 * - Validation issues and error messages come from a static map and never echo
 *   recipient references, Stellar destination addresses, memo values, salary
 *   amounts, or proof payloads.
 * - Forbidden sensitive fields (`salary`, `amount`, `proof`, `secret`,
 *   `blindingFactor`, `commitment`, `nullifier`, `preimage`, `payroll`) are
 *   rejected with `SENSITIVE_DATA_NOT_ALLOWED`.
 *
 * @module
 */

import { ZkPayrollError } from "../core/errors";
import { validatePayoutDestination } from "./payoutDestination";

// ---------------------------------------------------------------------------
// Constants & Types
// ---------------------------------------------------------------------------

export const PAYMENT_PREFERENCE_CHANNELS = [
  "stellar_direct",
  "stellar_muxed",
  "anchor_sep24",
  "anchor_sep31",
] as const;

export type PaymentPreferenceChannel = (typeof PAYMENT_PREFERENCE_CHANNELS)[number];

export const PAYMENT_PREFERENCE_MEMO_TYPES = ["none", "text", "id", "hash"] as const;

export type PaymentPreferenceMemoType = (typeof PAYMENT_PREFERENCE_MEMO_TYPES)[number];

const VALID_CHANNELS: ReadonlySet<string> = new Set(PAYMENT_PREFERENCE_CHANNELS);
const VALID_MEMO_TYPES: ReadonlySet<string> = new Set(PAYMENT_PREFERENCE_MEMO_TYPES);
const ASSET_CODE_PATTERN = /^[A-Z0-9]{1,12}$/;
const UINT64_MAX = 18446744073709551615n;
const HEX_64_PATTERN = /^[0-9a-fA-F]{64}$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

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

export type RecipientPaymentPreferenceErrorCode =
  | "PREFERENCE_INVALID"
  | "PREFERENCE_LIST_INVALID"
  | "RECIPIENT_REF_REQUIRED"
  | "ASSET_CODE_INVALID"
  | "ASSET_NOT_ALLOWED"
  | "DESTINATION_REQUIRED"
  | "DESTINATION_WHITESPACE"
  | "DESTINATION_UNSUPPORTED"
  | "CHANNEL_INVALID"
  | "CHANNEL_DESTINATION_MISMATCH"
  | "MEMO_TYPE_INVALID"
  | "MEMO_VALUE_INVALID"
  | "MEMO_CONFLICT_WITH_MUXED"
  | "SPLIT_BPS_INVALID"
  | "SPLIT_BPS_INCOMPLETE"
  | "SPLIT_BPS_SUM_INVALID"
  | "DUPLICATE_DESTINATION_ASSET"
  | "TIMESTAMP_INVALID"
  | "SENSITIVE_DATA_NOT_ALLOWED"
  | "RECIPIENT_PAYMENT_PREFERENCE_VALIDATION_FAILED";

/** Privacy-safe messages for every recipient payment preference error code. */
export const RECIPIENT_PAYMENT_PREFERENCE_MESSAGES: Readonly<
  Record<RecipientPaymentPreferenceErrorCode, string>
> = Object.freeze({
  PREFERENCE_INVALID: "Recipient payment preference must be a non-null plain object.",
  PREFERENCE_LIST_INVALID:
    "Recipient payment preference set must be provided as a non-empty array.",
  RECIPIENT_REF_REQUIRED: "Recipient payment preference must include a non-empty recipientRef.",
  ASSET_CODE_INVALID: "Asset code must be 1 to 12 uppercase alphanumeric characters.",
  ASSET_NOT_ALLOWED: "Selected asset code is not in the permitted payroll asset list.",
  DESTINATION_REQUIRED: "Payout destination is required.",
  DESTINATION_WHITESPACE: "Payout destination must not contain surrounding whitespace.",
  DESTINATION_UNSUPPORTED: "Payout destination must be a valid Stellar account or muxed account.",
  CHANNEL_INVALID: `Payment channel must be one of: "${PAYMENT_PREFERENCE_CHANNELS.join('", "')}".`,
  CHANNEL_DESTINATION_MISMATCH:
    "Payment channel does not match the destination account type (standard vs muxed).",
  MEMO_TYPE_INVALID: `Memo type must be one of: "${PAYMENT_PREFERENCE_MEMO_TYPES.join('", "')}".`,
  MEMO_VALUE_INVALID:
    "Memo value does not match the required format or Stellar length constraints for memoType.",
  MEMO_CONFLICT_WITH_MUXED:
    "Muxed Stellar destinations must not specify a separate memo; use memoType 'none' or omit it.",
  SPLIT_BPS_INVALID: "Split allocation (splitBps) must be an integer between 1 and 10000.",
  SPLIT_BPS_INCOMPLETE:
    "When splitBps is used in a preference set, every preference entry must specify splitBps.",
  SPLIT_BPS_SUM_INVALID: "Split allocations across a preference set must sum to exactly 10000 bps.",
  DUPLICATE_DESTINATION_ASSET:
    "Duplicate (destination, assetCode) preference entries are not permitted in the same set.",
  TIMESTAMP_INVALID: "Preference updatedAt must be a valid ISO-8601 timestamp with timezone.",
  SENSITIVE_DATA_NOT_ALLOWED:
    "Payment preference records must not include salary, amount, proof, or raw payroll fields.",
  RECIPIENT_PAYMENT_PREFERENCE_VALIDATION_FAILED:
    "One or more recipient payment preference fields failed validation.",
});

export interface RecipientPaymentPreference {
  readonly recipientRef: string;
  readonly assetCode: string;
  readonly destination: string;
  readonly channel: PaymentPreferenceChannel;
  readonly memoType?: PaymentPreferenceMemoType;
  readonly memoValue?: string;
  readonly splitBps?: number;
  readonly updatedAt: string;
}

export interface RecipientPaymentPreferenceIssue {
  readonly code: RecipientPaymentPreferenceErrorCode;
  readonly field: string;
  readonly message: string;
}

export type RecipientPaymentPreferenceValidationResult =
  | { readonly isValid: true; readonly issues: readonly [] }
  | { readonly isValid: false; readonly issues: readonly RecipientPaymentPreferenceIssue[] };

export interface ValidateRecipientPaymentPreferenceOptions {
  /** Optional allowlist of supported payroll asset codes (e.g. `["USDC", "XLM"]`). */
  readonly allowedAssets?: readonly string[];
}

export class RecipientPaymentPreferenceValidationError extends ZkPayrollError {
  public readonly issues: readonly RecipientPaymentPreferenceIssue[];

  constructor(
    issues: readonly RecipientPaymentPreferenceIssue[],
    code: RecipientPaymentPreferenceErrorCode = "RECIPIENT_PAYMENT_PREFERENCE_VALIDATION_FAILED"
  ) {
    const primaryCode = issues.length === 1 ? issues[0].code : code;
    const message = RECIPIENT_PAYMENT_PREFERENCE_MESSAGES[primaryCode];
    const frozenIssues = Object.freeze(issues.map((i) => Object.freeze({ ...i })));
    super(message, primaryCode, {
      issueCount: frozenIssues.length,
      fields: frozenIssues.map((i) => i.field),
      codes: frozenIssues.map((i) => i.code),
    });
    this.name = "RecipientPaymentPreferenceValidationError";
    this.issues = frozenIssues;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeIssue(
  code: RecipientPaymentPreferenceErrorCode,
  field: string
): RecipientPaymentPreferenceIssue {
  return Object.freeze({
    code,
    field,
    message: RECIPIENT_PAYMENT_PREFERENCE_MESSAGES[code],
  });
}

function makeResult(
  issues: RecipientPaymentPreferenceIssue[]
): RecipientPaymentPreferenceValidationResult {
  if (issues.length === 0) {
    return Object.freeze({ isValid: true, issues: Object.freeze([] as const) });
  }
  return Object.freeze({ isValid: false, issues: Object.freeze(issues) });
}

function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(value).length;
  }
  return Buffer.byteLength(value, "utf8");
}

function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_TIMESTAMP_PATTERN.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

function findSensitiveKeys(
  obj: Record<string, unknown>,
  prefix = ""
): RecipientPaymentPreferenceIssue[] {
  const issues: RecipientPaymentPreferenceIssue[] = [];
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

function isValidMemoValue(memoType: PaymentPreferenceMemoType, value: unknown): boolean {
  if (memoType === "none") {
    return value === undefined || value === "";
  }
  if (typeof value !== "string" || value.length === 0) return false;
  if (memoType === "text") {
    return utf8ByteLength(value) <= 28;
  }
  if (memoType === "id") {
    if (!/^\d+$/.test(value)) return false;
    try {
      const parsed = BigInt(value);
      return parsed >= 0n && parsed <= UINT64_MAX;
    } catch {
      return false;
    }
  }
  if (memoType === "hash") {
    return HEX_64_PATTERN.test(value);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------------

/**
 * Validates a single {@link RecipientPaymentPreference} record, accumulating
 * every field, rail, memo, split, and privacy issue in one pass.
 */
export function validateRecipientPaymentPreference(
  raw: unknown,
  options: ValidateRecipientPaymentPreferenceOptions = {}
): RecipientPaymentPreferenceValidationResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return makeResult([makeIssue("PREFERENCE_INVALID", "preference")]);
  }

  const record = raw as Record<string, unknown>;
  const issues: RecipientPaymentPreferenceIssue[] = [];

  issues.push(...findSensitiveKeys(record));

  if (typeof record.recipientRef !== "string" || record.recipientRef.trim().length === 0) {
    issues.push(makeIssue("RECIPIENT_REF_REQUIRED", "recipientRef"));
  }

  const assetValid =
    typeof record.assetCode === "string" && ASSET_CODE_PATTERN.test(record.assetCode);
  if (!assetValid) {
    issues.push(makeIssue("ASSET_CODE_INVALID", "assetCode"));
  } else if (options.allowedAssets && !options.allowedAssets.includes(record.assetCode as string)) {
    issues.push(makeIssue("ASSET_NOT_ALLOWED", "assetCode"));
  }

  const destResult = validatePayoutDestination(record.destination);
  if (!destResult.ok) {
    issues.push(makeIssue(destResult.code, "destination"));
  }

  const channelValid = typeof record.channel === "string" && VALID_CHANNELS.has(record.channel);
  if (!channelValid) {
    issues.push(makeIssue("CHANNEL_INVALID", "channel"));
  } else if (destResult.ok) {
    if (record.channel === "stellar_muxed" && destResult.kind !== "muxed_account") {
      issues.push(makeIssue("CHANNEL_DESTINATION_MISMATCH", "channel"));
    } else if (record.channel === "stellar_direct" && destResult.kind !== "account") {
      issues.push(makeIssue("CHANNEL_DESTINATION_MISMATCH", "channel"));
    }
  }

  const memoTypeRaw = record.memoType ?? "none";
  const memoTypeValid = typeof memoTypeRaw === "string" && VALID_MEMO_TYPES.has(memoTypeRaw);
  if (!memoTypeValid) {
    issues.push(makeIssue("MEMO_TYPE_INVALID", "memoType"));
  } else {
    const memoType = memoTypeRaw as PaymentPreferenceMemoType;
    if (destResult.ok && destResult.kind === "muxed_account" && memoType !== "none") {
      issues.push(makeIssue("MEMO_CONFLICT_WITH_MUXED", "memoType"));
    } else if (!isValidMemoValue(memoType, record.memoValue)) {
      issues.push(makeIssue("MEMO_VALUE_INVALID", "memoValue"));
    }
  }

  if (record.splitBps !== undefined) {
    if (
      typeof record.splitBps !== "number" ||
      !Number.isSafeInteger(record.splitBps) ||
      record.splitBps < 1 ||
      record.splitBps > 10_000
    ) {
      issues.push(makeIssue("SPLIT_BPS_INVALID", "splitBps"));
    }
  }

  if (!isValidIsoTimestamp(record.updatedAt)) {
    issues.push(makeIssue("TIMESTAMP_INVALID", "updatedAt"));
  }

  return makeResult(issues);
}

/**
 * Validates `raw` and returns a frozen {@link RecipientPaymentPreference}, or
 * throws a privacy-safe {@link RecipientPaymentPreferenceValidationError}.
 */
export function assertValidRecipientPaymentPreference(
  raw: unknown,
  options: ValidateRecipientPaymentPreferenceOptions = {}
): RecipientPaymentPreference {
  const result = validateRecipientPaymentPreference(raw, options);
  if (!result.isValid) {
    throw new RecipientPaymentPreferenceValidationError(result.issues);
  }
  const p = raw as RecipientPaymentPreference;
  return Object.freeze({
    recipientRef: p.recipientRef.trim(),
    assetCode: p.assetCode,
    destination: p.destination,
    channel: p.channel,
    ...(p.memoType !== undefined ? { memoType: p.memoType } : {}),
    ...(p.memoValue !== undefined && p.memoValue !== "" ? { memoValue: p.memoValue } : {}),
    ...(p.splitBps !== undefined ? { splitBps: p.splitBps } : {}),
    updatedAt: p.updatedAt,
  });
}

/**
 * Validates a set of payment preferences for a recipient (e.g. split payouts
 * across multiple destinations or assets). Enforces unique `(destination, assetCode)`
 * entries and, when `splitBps` is used, exact 10,000 bps total allocation.
 */
export function validateRecipientPaymentPreferenceSet(
  rawList: unknown,
  options: ValidateRecipientPaymentPreferenceOptions = {}
): RecipientPaymentPreferenceValidationResult {
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return makeResult([makeIssue("PREFERENCE_LIST_INVALID", "preferences")]);
  }

  const issues: RecipientPaymentPreferenceIssue[] = [];
  const seenPairs = new Set<string>();
  let anySplit = false;
  let allSplit = true;
  let splitSum = 0;
  let splitValuesValid = true;

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    const check = validateRecipientPaymentPreference(item, options);
    if (!check.isValid) {
      for (const issue of check.issues) {
        issues.push(makeIssue(issue.code, `preferences[${i}].${issue.field}`));
      }
    }

    if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      if (typeof rec.destination === "string" && typeof rec.assetCode === "string") {
        const pairKey = `${rec.destination.trim()}:${rec.assetCode}`;
        if (seenPairs.has(pairKey)) {
          issues.push(makeIssue("DUPLICATE_DESTINATION_ASSET", `preferences[${i}].destination`));
        } else {
          seenPairs.add(pairKey);
        }
      }

      if (rec.splitBps !== undefined) {
        anySplit = true;
        if (
          typeof rec.splitBps === "number" &&
          Number.isSafeInteger(rec.splitBps) &&
          rec.splitBps >= 1 &&
          rec.splitBps <= 10_000
        ) {
          splitSum += rec.splitBps;
        } else {
          splitValuesValid = false;
        }
      } else {
        allSplit = false;
      }
    } else {
      allSplit = false;
    }
  }

  if (anySplit && !allSplit) {
    issues.push(makeIssue("SPLIT_BPS_INCOMPLETE", "preferences"));
  } else if (anySplit && allSplit && splitValuesValid && splitSum !== 10_000) {
    issues.push(makeIssue("SPLIT_BPS_SUM_INVALID", "preferences"));
  }

  return makeResult(issues);
}
