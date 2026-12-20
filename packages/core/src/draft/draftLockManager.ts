/**
 * Payroll Draft Locking Behavior & Validation (#1128, #1129, #1130)
 *
 * Manages exclusive, TTL-bounded locking of payroll drafts prior to approval
 * and submission, blocks concurrent mutations while locked, and validates lock
 * records and lifecycle transitions without exposing sensitive payroll data.
 *
 * Privacy contract:
 * - Error messages and validation issues come strictly from
 *   {@link DRAFT_LOCK_BEHAVIOR_MESSAGES} and never echo `draftId`, `actorId`,
 *   `draftChecksum`, salary amounts, employee identifiers, or proof data.
 * - Forbidden sensitive fields on lock records are rejected with
 *   `SENSITIVE_DATA_NOT_ALLOWED`.
 *
 * @module
 */

import { ZkPayrollError } from "../core/errors";

// ---------------------------------------------------------------------------
// Constants & Types
// ---------------------------------------------------------------------------

export const DRAFT_LOCK_LIFECYCLE_STATES = ["unlocked", "locked", "released"] as const;
export type DraftLockLifecycleState = (typeof DRAFT_LOCK_LIFECYCLE_STATES)[number];

export const DRAFT_LOCK_REASON_CODES = [
  "APPROVAL_REVIEW",
  "PROOF_GENERATION",
  "SUBMISSION_PREP",
  "COMPLIANCE_CHECK",
  "OPERATOR_HOLD",
] as const;
export type DraftLockReasonCode = (typeof DRAFT_LOCK_REASON_CODES)[number];

export const MIN_DRAFT_LOCK_TTL_MS = 60_000; // 1 minute
export const MAX_DRAFT_LOCK_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const VALID_LIFECYCLE_STATES: ReadonlySet<string> = new Set(DRAFT_LOCK_LIFECYCLE_STATES);
const VALID_REASON_CODES: ReadonlySet<string> = new Set(DRAFT_LOCK_REASON_CODES);
const HEX_64_PATTERN = /^[0-9a-fA-F]{64}$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const FORBIDDEN_SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  "salary",
  "salaries",
  "amount",
  "amounts",
  "recipient",
  "recipients",
  "employee",
  "employees",
  "employeeid",
  "proof",
  "proofs",
  "secret",
  "secrets",
  "blindingfactor",
  "commitment",
  "nullifier",
  "preimage",
  "payroll",
  "payrolldata",
]);

export type DraftLockBehaviorErrorCode =
  | "LOCK_RECORD_INVALID"
  | "DRAFT_ID_REQUIRED"
  | "DRAFT_CHECKSUM_INVALID"
  | "LOCK_STATE_INVALID"
  | "LOCK_HOLDER_REQUIRED"
  | "LOCK_TIMESTAMP_INVALID"
  | "LOCK_EXPIRY_INVALID"
  | "LOCK_TTL_OUT_OF_RANGE"
  | "LOCK_REVISION_INVALID"
  | "LOCK_REASON_CODE_INVALID"
  | "DRAFT_LOCK_HELD_BY_OTHER"
  | "DRAFT_LOCK_CHECKSUM_MISMATCH"
  | "DRAFT_LOCK_NOT_HELD"
  | "DRAFT_LOCK_EXPIRED"
  | "DRAFT_MUTATION_BLOCKED"
  | "LOCK_TRANSITION_ID_MISMATCH"
  | "LOCK_TRANSITION_REVISION_NON_MONOTONIC"
  | "LOCK_TRANSITION_INVALID"
  | "SENSITIVE_DATA_NOT_ALLOWED"
  | "DRAFT_LOCK_VALIDATION_FAILED";

/** Privacy-safe static messages for every draft locking error code. */
export const DRAFT_LOCK_BEHAVIOR_MESSAGES: Readonly<Record<DraftLockBehaviorErrorCode, string>> =
  Object.freeze({
    LOCK_RECORD_INVALID: "Draft lock record must be a non-null plain object.",
    DRAFT_ID_REQUIRED: "Draft lock must include a non-empty draftId.",
    DRAFT_CHECKSUM_INVALID:
      "Draft lock checksum must be a 64-character hexadecimal SHA-256 digest.",
    LOCK_STATE_INVALID: `Draft lock state must be one of: "${DRAFT_LOCK_LIFECYCLE_STATES.join('", "')}".`,
    LOCK_HOLDER_REQUIRED: "A locked draft must identify a non-empty actorId (lockedBy).",
    LOCK_TIMESTAMP_INVALID: "Draft lock timestamps must be valid ISO-8601 strings with timezone.",
    LOCK_EXPIRY_INVALID: "Draft lock expiresAt must be strictly later than lockedAt.",
    LOCK_TTL_OUT_OF_RANGE: `Draft lock TTL must be a safe integer between ${MIN_DRAFT_LOCK_TTL_MS} and ${MAX_DRAFT_LOCK_TTL_MS} ms.`,
    LOCK_REVISION_INVALID: "Draft lock revision must be a non-negative safe integer.",
    LOCK_REASON_CODE_INVALID: `Draft lock reasonCode must be one of: "${DRAFT_LOCK_REASON_CODES.join('", "')}".`,
    DRAFT_LOCK_HELD_BY_OTHER: "Payroll draft is currently locked by another actor.",
    DRAFT_LOCK_CHECKSUM_MISMATCH:
      "Payroll draft checksum does not match the active lock; reload the latest draft revision.",
    DRAFT_LOCK_NOT_HELD: "No active draft lock is held by the requesting actor.",
    DRAFT_LOCK_EXPIRED: "The payroll draft lock has expired and must be re-acquired.",
    DRAFT_MUTATION_BLOCKED: "Cannot edit a payroll draft while an active lock is held.",
    LOCK_TRANSITION_ID_MISMATCH: "Consecutive draft lock records must reference the same draftId.",
    LOCK_TRANSITION_REVISION_NON_MONOTONIC:
      "Draft lock revision must strictly increase across consecutive state transitions.",
    LOCK_TRANSITION_INVALID: "Requested draft lock lifecycle transition is not permitted.",
    SENSITIVE_DATA_NOT_ALLOWED:
      "Draft lock records must not include salary, employee, recipient, proof, or payroll fields.",
    DRAFT_LOCK_VALIDATION_FAILED:
      "One or more payroll draft lock fields failed validation. Inspect the structured issues.",
  });

export interface DraftLockRecord {
  readonly draftId: string;
  readonly draftChecksum: string;
  readonly state: DraftLockLifecycleState;
  readonly lockedBy: string | null;
  readonly lockedAt: string | null;
  readonly expiresAt: string | null;
  readonly releasedAt?: string | null;
  readonly revision: number;
  readonly reasonCode?: DraftLockReasonCode;
}

export interface DraftLockValidationIssue {
  readonly code: DraftLockBehaviorErrorCode;
  readonly field: string;
  readonly message: string;
}

export type DraftLockValidationResult =
  | { readonly isValid: true; readonly issues: readonly [] }
  | { readonly isValid: false; readonly issues: readonly DraftLockValidationIssue[] };

export interface AcquireDraftLockInput {
  readonly draftId: string;
  readonly draftChecksum: string;
  readonly actorId: string;
  readonly ttlMs?: number;
  readonly reasonCode?: DraftLockReasonCode;
}

export interface RenewDraftLockInput {
  readonly draftId: string;
  readonly actorId: string;
  readonly extendMs: number;
}

export interface ReleaseDraftLockInput {
  readonly draftId: string;
  readonly actorId: string;
  readonly force?: boolean;
}

export class DraftLockBehaviorError extends ZkPayrollError {
  public readonly issues: readonly DraftLockValidationIssue[];

  constructor(
    issues: readonly DraftLockValidationIssue[],
    code: DraftLockBehaviorErrorCode = "DRAFT_LOCK_VALIDATION_FAILED"
  ) {
    const primaryCode = issues.length === 1 ? issues[0].code : code;
    const message = DRAFT_LOCK_BEHAVIOR_MESSAGES[primaryCode];
    const frozenIssues = Object.freeze(issues.map((i) => Object.freeze({ ...i })));
    super(message, primaryCode, {
      issueCount: frozenIssues.length,
      fields: frozenIssues.map((i) => i.field),
      codes: frozenIssues.map((i) => i.code),
    });
    this.name = "DraftLockBehaviorError";
    this.issues = frozenIssues;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeIssue(code: DraftLockBehaviorErrorCode, field: string): DraftLockValidationIssue {
  return Object.freeze({
    code,
    field,
    message: DRAFT_LOCK_BEHAVIOR_MESSAGES[code],
  });
}

function makeResult(issues: DraftLockValidationIssue[]): DraftLockValidationResult {
  if (issues.length === 0) {
    return Object.freeze({ isValid: true, issues: Object.freeze([] as const) });
  }
  return Object.freeze({ isValid: false, issues: Object.freeze(issues) });
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_TIMESTAMP_PATTERN.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

function findSensitiveKeys(obj: Record<string, unknown>, prefix = ""): DraftLockValidationIssue[] {
  const issues: DraftLockValidationIssue[] = [];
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
// Validators
// ---------------------------------------------------------------------------

/** Validates a {@link DraftLockRecord} and accumulates all structural, timing, and privacy issues. */
export function validateDraftLockRecord(raw: unknown): DraftLockValidationResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return makeResult([makeIssue("LOCK_RECORD_INVALID", "lock")]);
  }

  const record = raw as Record<string, unknown>;
  const issues: DraftLockValidationIssue[] = [];

  issues.push(...findSensitiveKeys(record));

  if (!isNonEmptyString(record.draftId)) {
    issues.push(makeIssue("DRAFT_ID_REQUIRED", "draftId"));
  }

  if (typeof record.draftChecksum !== "string" || !HEX_64_PATTERN.test(record.draftChecksum)) {
    issues.push(makeIssue("DRAFT_CHECKSUM_INVALID", "draftChecksum"));
  }

  const stateValid = typeof record.state === "string" && VALID_LIFECYCLE_STATES.has(record.state);
  if (!stateValid) {
    issues.push(makeIssue("LOCK_STATE_INVALID", "state"));
  }

  if (
    typeof record.revision !== "number" ||
    !Number.isSafeInteger(record.revision) ||
    record.revision < 0
  ) {
    issues.push(makeIssue("LOCK_REVISION_INVALID", "revision"));
  }

  if (
    record.reasonCode !== undefined &&
    (typeof record.reasonCode !== "string" || !VALID_REASON_CODES.has(record.reasonCode))
  ) {
    issues.push(makeIssue("LOCK_REASON_CODE_INVALID", "reasonCode"));
  }

  if (stateValid && record.state === "locked") {
    if (!isNonEmptyString(record.lockedBy)) {
      issues.push(makeIssue("LOCK_HOLDER_REQUIRED", "lockedBy"));
    }
    const hasLockedAt = isValidIsoTimestamp(record.lockedAt);
    const hasExpiresAt = isValidIsoTimestamp(record.expiresAt);
    if (!hasLockedAt) {
      issues.push(makeIssue("LOCK_TIMESTAMP_INVALID", "lockedAt"));
    }
    if (!hasExpiresAt) {
      issues.push(makeIssue("LOCK_TIMESTAMP_INVALID", "expiresAt"));
    }
    if (hasLockedAt && hasExpiresAt) {
      const ttl = Date.parse(record.expiresAt as string) - Date.parse(record.lockedAt as string);
      if (ttl <= 0) {
        issues.push(makeIssue("LOCK_EXPIRY_INVALID", "expiresAt"));
      }
    }
  } else if (stateValid && record.state === "released") {
    if (
      record.releasedAt !== undefined &&
      record.releasedAt !== null &&
      !isValidIsoTimestamp(record.releasedAt)
    ) {
      issues.push(makeIssue("LOCK_TIMESTAMP_INVALID", "releasedAt"));
    }
  }

  return makeResult(issues);
}

/** Validates `raw` and returns a frozen {@link DraftLockRecord} or throws {@link DraftLockBehaviorError}. */
export function assertValidDraftLockRecord(raw: unknown): DraftLockRecord {
  const check = validateDraftLockRecord(raw);
  if (!check.isValid) {
    throw new DraftLockBehaviorError(check.issues);
  }
  const r = raw as DraftLockRecord;
  return Object.freeze({
    draftId: r.draftId.trim(),
    draftChecksum: r.draftChecksum,
    state: r.state,
    lockedBy: r.lockedBy,
    lockedAt: r.lockedAt,
    expiresAt: r.expiresAt,
    ...(r.releasedAt !== undefined ? { releasedAt: r.releasedAt } : {}),
    revision: r.revision,
    ...(r.reasonCode !== undefined ? { reasonCode: r.reasonCode } : {}),
  });
}

/** Validates a transition between two snapshots of a draft lock record. */
export function validateDraftLockTransition(
  previous: DraftLockRecord,
  next: DraftLockRecord
): DraftLockValidationResult {
  const prevCheck = validateDraftLockRecord(previous);
  if (!prevCheck.isValid) {
    return makeResult(prevCheck.issues.map((i) => makeIssue(i.code, `previous.${i.field}`)));
  }
  const nextCheck = validateDraftLockRecord(next);
  if (!nextCheck.isValid) {
    return makeResult(nextCheck.issues.map((i) => makeIssue(i.code, `next.${i.field}`)));
  }

  const issues: DraftLockValidationIssue[] = [];
  if (previous.draftId.trim() !== next.draftId.trim()) {
    issues.push(makeIssue("LOCK_TRANSITION_ID_MISMATCH", "draftId"));
  }
  if (next.revision <= previous.revision) {
    issues.push(makeIssue("LOCK_TRANSITION_REVISION_NON_MONOTONIC", "revision"));
  }
  if (previous.state === "unlocked" && next.state === "released") {
    issues.push(makeIssue("LOCK_TRANSITION_INVALID", "state"));
  }

  return makeResult(issues);
}

// ---------------------------------------------------------------------------
// Stateful Draft Lock Controller
// ---------------------------------------------------------------------------

/**
 * In-memory exclusive lock controller enforcing TTL-bounded payroll draft
 * locking, renewal, expiry reclamation, and edit-mutation guards.
 */
export class PayrollDraftLockController {
  private readonly locks = new Map<string, DraftLockRecord>();
  private readonly nowMs: () => number;

  constructor(options: { readonly nowMs?: () => number } = {}) {
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private isActivelyLocked(record: DraftLockRecord | undefined): record is DraftLockRecord {
    if (!record || record.state !== "locked" || !record.expiresAt) return false;
    return Date.parse(record.expiresAt) > this.nowMs();
  }

  /** Acquires (or idempotently renews for the same holder) an exclusive lock on a draft. */
  public acquireLock(input: AcquireDraftLockInput): DraftLockRecord {
    const issues: DraftLockValidationIssue[] = [];
    if (!isNonEmptyString(input?.draftId)) issues.push(makeIssue("DRAFT_ID_REQUIRED", "draftId"));
    if (typeof input?.draftChecksum !== "string" || !HEX_64_PATTERN.test(input.draftChecksum)) {
      issues.push(makeIssue("DRAFT_CHECKSUM_INVALID", "draftChecksum"));
    }
    if (!isNonEmptyString(input?.actorId)) {
      issues.push(makeIssue("LOCK_HOLDER_REQUIRED", "actorId"));
    }
    const ttlMs = input?.ttlMs ?? 15 * 60_000;
    if (
      typeof ttlMs !== "number" ||
      !Number.isSafeInteger(ttlMs) ||
      ttlMs < MIN_DRAFT_LOCK_TTL_MS ||
      ttlMs > MAX_DRAFT_LOCK_TTL_MS
    ) {
      issues.push(makeIssue("LOCK_TTL_OUT_OF_RANGE", "ttlMs"));
    }
    if (input?.reasonCode !== undefined && !VALID_REASON_CODES.has(input.reasonCode)) {
      issues.push(makeIssue("LOCK_REASON_CODE_INVALID", "reasonCode"));
    }
    if (issues.length > 0) {
      throw new DraftLockBehaviorError(issues);
    }

    const draftId = input.draftId.trim();
    const actorId = input.actorId.trim();
    const existing = this.locks.get(draftId);

    if (this.isActivelyLocked(existing)) {
      if (existing.lockedBy !== actorId) {
        throw new DraftLockBehaviorError([makeIssue("DRAFT_LOCK_HELD_BY_OTHER", "draftId")]);
      }
      if (existing.draftChecksum !== input.draftChecksum) {
        throw new DraftLockBehaviorError([
          makeIssue("DRAFT_LOCK_CHECKSUM_MISMATCH", "draftChecksum"),
        ]);
      }
    }

    const now = this.nowMs();
    const next: DraftLockRecord = Object.freeze({
      draftId,
      draftChecksum: input.draftChecksum,
      state: "locked",
      lockedBy: actorId,
      lockedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      releasedAt: null,
      revision: (existing?.revision ?? 0) + 1,
      reasonCode: input.reasonCode ?? "APPROVAL_REVIEW",
    });

    this.locks.set(draftId, next);
    return next;
  }

  /** Extends an active, non-expired lock held by `actorId`. */
  public renewLock(input: RenewDraftLockInput): DraftLockRecord {
    const draftId = isNonEmptyString(input?.draftId) ? input.draftId.trim() : "";
    const actorId = isNonEmptyString(input?.actorId) ? input.actorId.trim() : "";
    if (!draftId) throw new DraftLockBehaviorError([makeIssue("DRAFT_ID_REQUIRED", "draftId")]);
    if (!actorId) throw new DraftLockBehaviorError([makeIssue("LOCK_HOLDER_REQUIRED", "actorId")]);
    if (
      typeof input.extendMs !== "number" ||
      !Number.isSafeInteger(input.extendMs) ||
      input.extendMs < MIN_DRAFT_LOCK_TTL_MS ||
      input.extendMs > MAX_DRAFT_LOCK_TTL_MS
    ) {
      throw new DraftLockBehaviorError([makeIssue("LOCK_TTL_OUT_OF_RANGE", "extendMs")]);
    }

    const existing = this.locks.get(draftId);
    if (!existing || existing.state !== "locked") {
      throw new DraftLockBehaviorError([makeIssue("DRAFT_LOCK_NOT_HELD", "draftId")]);
    }
    if (!this.isActivelyLocked(existing)) {
      throw new DraftLockBehaviorError([makeIssue("DRAFT_LOCK_EXPIRED", "expiresAt")]);
    }
    if (existing.lockedBy !== actorId) {
      throw new DraftLockBehaviorError([makeIssue("DRAFT_LOCK_HELD_BY_OTHER", "actorId")]);
    }

    const now = this.nowMs();
    const renewed: DraftLockRecord = Object.freeze({
      ...existing,
      expiresAt: new Date(now + input.extendMs).toISOString(),
      revision: existing.revision + 1,
    });
    this.locks.set(draftId, renewed);
    return renewed;
  }

  /** Releases a lock held by `actorId` (or force-releases when `force: true`). */
  public releaseLock(input: ReleaseDraftLockInput): DraftLockRecord {
    const draftId = isNonEmptyString(input?.draftId) ? input.draftId.trim() : "";
    const actorId = isNonEmptyString(input?.actorId) ? input.actorId.trim() : "";
    if (!draftId) throw new DraftLockBehaviorError([makeIssue("DRAFT_ID_REQUIRED", "draftId")]);
    if (!actorId) throw new DraftLockBehaviorError([makeIssue("LOCK_HOLDER_REQUIRED", "actorId")]);

    const existing = this.locks.get(draftId);
    if (!existing || existing.state !== "locked") {
      throw new DraftLockBehaviorError([makeIssue("DRAFT_LOCK_NOT_HELD", "draftId")]);
    }
    if (this.isActivelyLocked(existing) && existing.lockedBy !== actorId && !input.force) {
      throw new DraftLockBehaviorError([makeIssue("DRAFT_LOCK_HELD_BY_OTHER", "actorId")]);
    }

    const released: DraftLockRecord = Object.freeze({
      ...existing,
      state: "released",
      releasedAt: new Date(this.nowMs()).toISOString(),
      revision: existing.revision + 1,
    });
    this.locks.set(draftId, released);
    return released;
  }

  /** Returns the current lock record if present, plus whether it is actively locked or expired. */
  public getLockStatus(draftId: string): {
    readonly state: "unlocked" | "locked" | "expired" | "released";
    readonly record: DraftLockRecord | null;
  } {
    const record = this.locks.get(draftId.trim());
    if (!record) return Object.freeze({ state: "unlocked", record: null });
    if (record.state === "released") return Object.freeze({ state: "released", record });
    if (record.state === "locked") {
      return Object.freeze({
        state: this.isActivelyLocked(record) ? "locked" : "expired",
        record,
      });
    }
    return Object.freeze({ state: "unlocked", record });
  }

  /**
   * Guards draft mutations: throws `DRAFT_MUTATION_BLOCKED` whenever an active,
   * non-expired lock exists on `draftId`.
   */
  public assertDraftEditable(draftId: string): void {
    const existing = this.locks.get(draftId.trim());
    if (this.isActivelyLocked(existing)) {
      throw new DraftLockBehaviorError([makeIssue("DRAFT_MUTATION_BLOCKED", "draftId")]);
    }
  }
}
