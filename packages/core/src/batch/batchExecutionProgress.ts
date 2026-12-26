/**
 * Batch Execution Progress Reporting & Validation (#1148, #1149, #1150, #1151)
 *
 * Provides privacy-safe progress reporting, snapshot validation, and monotonic
 * state-transition checks for multi-recipient ZK Payroll batch executions.
 *
 * Privacy contract:
 * - Progress snapshots, emitted events, validation issues, and error messages
 *   carry only aggregate item/chunk counts, lifecycle stage, sequence numbers,
 *   and timestamps.
 * - Salary values, employee identifiers, recipient addresses, proofs, blinding
 *   factors, and raw payroll payloads are strictly forbidden and never echoed
 *   in errors or logs.
 *
 * @module
 */

import { ZkPayrollError } from "../core/errors";

// ---------------------------------------------------------------------------
// Lifecycle stages
// ---------------------------------------------------------------------------

/** Ordered lifecycle stages for a batch payroll execution. */
export const BATCH_EXECUTION_PROGRESS_STAGES = [
  "queued",
  "validating",
  "proving",
  "submitting",
  "confirming",
  "completed",
  "partially_failed",
  "failed",
  "cancelled",
] as const;

/** Stage of a batch payroll execution. */
export type BatchExecutionProgressStage = (typeof BATCH_EXECUTION_PROGRESS_STAGES)[number];

/** Terminal stages after which no further progress mutations are permitted. */
export const BATCH_EXECUTION_TERMINAL_STAGES: ReadonlySet<BatchExecutionProgressStage> = new Set([
  "completed",
  "partially_failed",
  "failed",
  "cancelled",
]);

const VALID_STAGE_SET: ReadonlySet<string> = new Set(BATCH_EXECUTION_PROGRESS_STAGES);

/** Sensitive field names that must never appear in progress snapshots or metadata. */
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
  "employeeids",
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

/** Safe reason codes allowed on progress events without leaking raw error details. */
export const BATCH_PROGRESS_REASON_CODES = [
  "VALIDATION_FAILED",
  "PROOF_GENERATION_FAILED",
  "SUBMISSION_FAILED",
  "PARTIAL_SETTLEMENT_FAILURE",
  "OPERATOR_CANCELLED",
  "COMPLIANCE_HOLD",
  "TIMEOUT",
  "UNKNOWN",
] as const;

export type BatchProgressReasonCode = (typeof BATCH_PROGRESS_REASON_CODES)[number];

const VALID_REASON_CODE_SET: ReadonlySet<string> = new Set(BATCH_PROGRESS_REASON_CODES);

// ---------------------------------------------------------------------------
// Error codes and static privacy-safe messages
// ---------------------------------------------------------------------------

export type BatchExecutionProgressValidationErrorCode =
  | "PROGRESS_SNAPSHOT_INVALID"
  | "BATCH_ID_REQUIRED"
  | "STAGE_INVALID"
  | "TOTAL_ITEMS_INVALID"
  | "ITEM_COUNT_INVALID"
  | "ITEM_ACCOUNTING_MISMATCH"
  | "PERCENT_COMPLETE_INVALID"
  | "CHUNK_BOUNDS_INVALID"
  | "SEQUENCE_INVALID"
  | "TIMESTAMP_INVALID"
  | "STAGE_CONSISTENCY_INVALID"
  | "REASON_CODE_INVALID"
  | "SENSITIVE_DATA_NOT_ALLOWED"
  | "TRANSITION_BATCH_MISMATCH"
  | "TRANSITION_TOTAL_ITEMS_CHANGED"
  | "TRANSITION_FROM_TERMINAL_STAGE"
  | "TRANSITION_SEQUENCE_NON_MONOTONIC"
  | "TRANSITION_COUNT_REGRESSION"
  | "TRANSITION_TIMESTAMP_REGRESSION"
  | "BATCH_PROGRESS_VALIDATION_FAILED";

/** Static privacy-safe messages: never echo caller-supplied values. */
export const BATCH_EXECUTION_PROGRESS_MESSAGES: Readonly<
  Record<BatchExecutionProgressValidationErrorCode, string>
> = Object.freeze({
  PROGRESS_SNAPSHOT_INVALID: "Batch execution progress snapshot must be a non-null plain object.",
  BATCH_ID_REQUIRED: "Batch identifier must be a non-empty string.",
  STAGE_INVALID: `Batch execution stage must be one of: "${BATCH_EXECUTION_PROGRESS_STAGES.join('", "')}".`,
  TOTAL_ITEMS_INVALID: "Total batch item count must be a positive safe integer.",
  ITEM_COUNT_INVALID: "Batch item counts must be non-negative safe integers.",
  ITEM_ACCOUNTING_MISMATCH:
    "Completed, failed, skipped, and remaining item counts must sum to totalItems.",
  PERCENT_COMPLETE_INVALID:
    "Completion percentage must be a finite number between 0 and 100 consistent with item progress.",
  CHUNK_BOUNDS_INVALID:
    "Chunk progress must specify a positive totalChunks and a currentChunk within [0, totalChunks].",
  SEQUENCE_INVALID: "Progress sequence number must be a non-negative safe integer.",
  TIMESTAMP_INVALID: "Progress updatedAt timestamp must be a valid ISO-8601 string.",
  STAGE_CONSISTENCY_INVALID:
    "Batch execution stage is inconsistent with the recorded completed, failed, and remaining item counts.",
  REASON_CODE_INVALID: `Progress reasonCode must be one of: "${BATCH_PROGRESS_REASON_CODES.join('", "')}".`,
  SENSITIVE_DATA_NOT_ALLOWED:
    "Progress snapshots and events must not include salary, employee, recipient, proof, or payroll fields.",
  TRANSITION_BATCH_MISMATCH:
    "Consecutive progress snapshots must reference the same batch identifier.",
  TRANSITION_TOTAL_ITEMS_CHANGED:
    "Total batch item count must remain immutable across progress updates.",
  TRANSITION_FROM_TERMINAL_STAGE:
    "Cannot record further progress updates after a batch reaches a terminal stage.",
  TRANSITION_SEQUENCE_NON_MONOTONIC:
    "Progress sequence number must strictly increase across consecutive snapshots.",
  TRANSITION_COUNT_REGRESSION:
    "Completed, failed, and skipped item counts must never decrease across progress updates.",
  TRANSITION_TIMESTAMP_REGRESSION:
    "Progress updatedAt timestamp must not move backwards across consecutive snapshots.",
  BATCH_PROGRESS_VALIDATION_FAILED:
    "Batch execution progress validation failed. Review the structured issues and retry.",
});

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

/** Immutable aggregate progress snapshot for a running or finished batch. */
export interface BatchExecutionProgressSnapshot {
  readonly batchId: string;
  readonly stage: BatchExecutionProgressStage;
  readonly totalItems: number;
  readonly completedItems: number;
  readonly failedItems: number;
  readonly skippedItems: number;
  readonly remainingItems: number;
  readonly percentComplete: number;
  readonly currentChunk?: number;
  readonly totalChunks?: number;
  readonly sequence: number;
  readonly updatedAt: string;
  readonly reasonCode?: BatchProgressReasonCode;
}

/** Progress event emitted whenever a batch advances or changes lifecycle stage. */
export interface BatchExecutionProgressEvent extends BatchExecutionProgressSnapshot {
  readonly previousStage: BatchExecutionProgressStage | null;
}

/** Listener callback for batch execution progress events. */
export type BatchExecutionProgressListener = (event: BatchExecutionProgressEvent) => void;

/** Single structured validation issue. */
export interface BatchExecutionProgressIssue {
  readonly code: BatchExecutionProgressValidationErrorCode;
  readonly field: string;
  readonly message: string;
}

/** Validation result returned by snapshot and transition validators. */
export type BatchExecutionProgressValidationResult =
  | { readonly isValid: true; readonly issues: readonly [] }
  | { readonly isValid: false; readonly issues: readonly BatchExecutionProgressIssue[] };

/** Options used to construct a {@link BatchExecutionProgressReporter}. */
export interface BatchExecutionProgressReporterOptions {
  readonly batchId: string;
  readonly totalItems: number;
  readonly totalChunks?: number;
  readonly now?: () => string;
  readonly onProgress?: BatchExecutionProgressListener;
}

// ---------------------------------------------------------------------------
// Error class
// ---------------------------------------------------------------------------

/**
 * Thrown when a batch execution progress snapshot, transition, or reporter
 * mutation violates validation or privacy invariants.
 */
export class BatchExecutionProgressValidationError extends ZkPayrollError {
  public readonly issues: readonly BatchExecutionProgressIssue[];

  constructor(
    issues: readonly BatchExecutionProgressIssue[],
    code: BatchExecutionProgressValidationErrorCode = "BATCH_PROGRESS_VALIDATION_FAILED"
  ) {
    const primaryCode = issues.length === 1 ? issues[0].code : code;
    const message = BATCH_EXECUTION_PROGRESS_MESSAGES[primaryCode];
    const frozenIssues = Object.freeze(issues.map((issue) => Object.freeze({ ...issue })));
    super(message, primaryCode, {
      issueCount: frozenIssues.length,
      fields: frozenIssues.map((i) => i.field),
      codes: frozenIssues.map((i) => i.code),
    });
    this.name = "BatchExecutionProgressValidationError";
    this.issues = frozenIssues;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0) return false;
  // Require full ISO-8601 date-time with timezone offset or Z
  const isoPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
  if (!isoPattern.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

function computePercentComplete(processed: number, total: number): number {
  if (total <= 0) return 0;
  const clamped = Math.max(0, Math.min(processed, total));
  return Math.round((clamped / total) * 10000) / 100;
}

function makeIssue(
  code: BatchExecutionProgressValidationErrorCode,
  field: string
): BatchExecutionProgressIssue {
  return Object.freeze({
    code,
    field,
    message: BATCH_EXECUTION_PROGRESS_MESSAGES[code],
  });
}

function makeValidationResult(
  issues: BatchExecutionProgressIssue[]
): BatchExecutionProgressValidationResult {
  if (issues.length === 0) {
    return Object.freeze({ isValid: true, issues: Object.freeze([] as const) });
  }
  return Object.freeze({ isValid: false, issues: Object.freeze(issues) });
}

function findSensitiveFields(
  obj: Record<string, unknown>,
  prefix = ""
): BatchExecutionProgressIssue[] {
  const issues: BatchExecutionProgressIssue[] = [];
  for (const key of Object.keys(obj)) {
    const normalized = key.toLowerCase().replace(/[_-]/g, "");
    const fieldPath = prefix ? `${prefix}.${key}` : key;
    if (FORBIDDEN_SENSITIVE_KEYS.has(normalized)) {
      issues.push(makeIssue("SENSITIVE_DATA_NOT_ALLOWED", fieldPath));
      continue;
    }
    const val = obj[key];
    if (val && typeof val === "object" && !Array.isArray(val)) {
      issues.push(...findSensitiveFields(val as Record<string, unknown>, fieldPath));
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------------

/**
 * Validates a raw batch execution progress snapshot, accumulating all
 * structural, accounting, lifecycle, and privacy violations.
 */
export function validateBatchExecutionProgressSnapshot(
  raw: unknown
): BatchExecutionProgressValidationResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return makeValidationResult([makeIssue("PROGRESS_SNAPSHOT_INVALID", "snapshot")]);
  }

  const record = raw as Record<string, unknown>;
  const issues: BatchExecutionProgressIssue[] = [];

  // Privacy guard first: reject any forbidden sensitive fields.
  issues.push(...findSensitiveFields(record));

  if (typeof record.batchId !== "string" || record.batchId.trim().length === 0) {
    issues.push(makeIssue("BATCH_ID_REQUIRED", "batchId"));
  }

  const validStage = typeof record.stage === "string" && VALID_STAGE_SET.has(record.stage);
  if (!validStage) {
    issues.push(makeIssue("STAGE_INVALID", "stage"));
  }

  const hasTotal = isPositiveSafeInt(record.totalItems);
  if (!hasTotal) {
    issues.push(makeIssue("TOTAL_ITEMS_INVALID", "totalItems"));
  }

  const hasCompleted = isNonNegativeSafeInt(record.completedItems);
  if (!hasCompleted) {
    issues.push(makeIssue("ITEM_COUNT_INVALID", "completedItems"));
  }

  const hasFailed = isNonNegativeSafeInt(record.failedItems);
  if (!hasFailed) {
    issues.push(makeIssue("ITEM_COUNT_INVALID", "failedItems"));
  }

  const hasSkipped = isNonNegativeSafeInt(record.skippedItems);
  if (!hasSkipped) {
    issues.push(makeIssue("ITEM_COUNT_INVALID", "skippedItems"));
  }

  const hasRemaining = isNonNegativeSafeInt(record.remainingItems);
  if (!hasRemaining) {
    issues.push(makeIssue("ITEM_COUNT_INVALID", "remainingItems"));
  }

  const allCountsValid = hasTotal && hasCompleted && hasFailed && hasSkipped && hasRemaining;
  if (allCountsValid) {
    const total = record.totalItems as number;
    const completed = record.completedItems as number;
    const failed = record.failedItems as number;
    const skipped = record.skippedItems as number;
    const remaining = record.remainingItems as number;
    const processed = completed + failed + skipped;

    if (processed + remaining !== total) {
      issues.push(makeIssue("ITEM_ACCOUNTING_MISMATCH", "remainingItems"));
    }

    if (
      typeof record.percentComplete !== "number" ||
      !Number.isFinite(record.percentComplete) ||
      record.percentComplete < 0 ||
      record.percentComplete > 100 ||
      (processed === 0 && record.percentComplete !== 0) ||
      (processed === total && remaining === 0 && record.percentComplete !== 100)
    ) {
      issues.push(makeIssue("PERCENT_COMPLETE_INVALID", "percentComplete"));
    }

    if (validStage) {
      const stage = record.stage as BatchExecutionProgressStage;
      if (stage === "completed" && (remaining !== 0 || failed !== 0)) {
        issues.push(makeIssue("STAGE_CONSISTENCY_INVALID", "stage"));
      } else if (
        stage === "partially_failed" &&
        (remaining !== 0 || failed === 0 || completed === 0)
      ) {
        issues.push(makeIssue("STAGE_CONSISTENCY_INVALID", "stage"));
      }
    }
  } else if (
    typeof record.percentComplete !== "number" ||
    !Number.isFinite(record.percentComplete) ||
    record.percentComplete < 0 ||
    record.percentComplete > 100
  ) {
    issues.push(makeIssue("PERCENT_COMPLETE_INVALID", "percentComplete"));
  }

  const hasCurrentChunk = record.currentChunk !== undefined;
  const hasTotalChunks = record.totalChunks !== undefined;
  if (hasCurrentChunk || hasTotalChunks) {
    if (
      !isPositiveSafeInt(record.totalChunks) ||
      !isNonNegativeSafeInt(record.currentChunk) ||
      (record.currentChunk as number) > (record.totalChunks as number)
    ) {
      issues.push(makeIssue("CHUNK_BOUNDS_INVALID", "currentChunk"));
    }
  }

  if (!isNonNegativeSafeInt(record.sequence)) {
    issues.push(makeIssue("SEQUENCE_INVALID", "sequence"));
  }

  if (!isValidIsoTimestamp(record.updatedAt)) {
    issues.push(makeIssue("TIMESTAMP_INVALID", "updatedAt"));
  }

  if (
    record.reasonCode !== undefined &&
    (typeof record.reasonCode !== "string" || !VALID_REASON_CODE_SET.has(record.reasonCode))
  ) {
    issues.push(makeIssue("REASON_CODE_INVALID", "reasonCode"));
  }

  return makeValidationResult(issues);
}

/**
 * Validates `raw` and returns a frozen {@link BatchExecutionProgressSnapshot},
 * or throws a privacy-safe {@link BatchExecutionProgressValidationError}.
 */
export function assertValidBatchExecutionProgressSnapshot(
  raw: unknown
): BatchExecutionProgressSnapshot {
  const result = validateBatchExecutionProgressSnapshot(raw);
  if (!result.isValid) {
    throw new BatchExecutionProgressValidationError(result.issues);
  }
  const s = raw as BatchExecutionProgressSnapshot;
  return Object.freeze({
    batchId: s.batchId.trim(),
    stage: s.stage,
    totalItems: s.totalItems,
    completedItems: s.completedItems,
    failedItems: s.failedItems,
    skippedItems: s.skippedItems,
    remainingItems: s.remainingItems,
    percentComplete: s.percentComplete,
    ...(s.currentChunk !== undefined ? { currentChunk: s.currentChunk } : {}),
    ...(s.totalChunks !== undefined ? { totalChunks: s.totalChunks } : {}),
    sequence: s.sequence,
    updatedAt: s.updatedAt,
    ...(s.reasonCode !== undefined ? { reasonCode: s.reasonCode } : {}),
  });
}

/**
 * Validates that moving from `previous` to `next` is a monotonic, legal
 * batch progress transition.
 */
export function validateBatchProgressTransition(
  previous: BatchExecutionProgressSnapshot,
  next: BatchExecutionProgressSnapshot
): BatchExecutionProgressValidationResult {
  const prevCheck = validateBatchExecutionProgressSnapshot(previous);
  if (!prevCheck.isValid) {
    return makeValidationResult(
      prevCheck.issues.map((i) => makeIssue(i.code, `previous.${i.field}`))
    );
  }
  const nextCheck = validateBatchExecutionProgressSnapshot(next);
  if (!nextCheck.isValid) {
    return makeValidationResult(nextCheck.issues.map((i) => makeIssue(i.code, `next.${i.field}`)));
  }

  const issues: BatchExecutionProgressIssue[] = [];

  if (previous.batchId.trim() !== next.batchId.trim()) {
    issues.push(makeIssue("TRANSITION_BATCH_MISMATCH", "batchId"));
  }
  if (previous.totalItems !== next.totalItems) {
    issues.push(makeIssue("TRANSITION_TOTAL_ITEMS_CHANGED", "totalItems"));
  }
  if (BATCH_EXECUTION_TERMINAL_STAGES.has(previous.stage)) {
    issues.push(makeIssue("TRANSITION_FROM_TERMINAL_STAGE", "stage"));
  }
  if (next.sequence <= previous.sequence) {
    issues.push(makeIssue("TRANSITION_SEQUENCE_NON_MONOTONIC", "sequence"));
  }
  if (next.completedItems < previous.completedItems) {
    issues.push(makeIssue("TRANSITION_COUNT_REGRESSION", "completedItems"));
  }
  if (next.failedItems < previous.failedItems) {
    issues.push(makeIssue("TRANSITION_COUNT_REGRESSION", "failedItems"));
  }
  if (next.skippedItems < previous.skippedItems) {
    issues.push(makeIssue("TRANSITION_COUNT_REGRESSION", "skippedItems"));
  }
  if (Date.parse(next.updatedAt) < Date.parse(previous.updatedAt)) {
    issues.push(makeIssue("TRANSITION_TIMESTAMP_REGRESSION", "updatedAt"));
  }

  return makeValidationResult(issues);
}

// ---------------------------------------------------------------------------
// Stateful progress reporter
// ---------------------------------------------------------------------------

/**
 * Tracks and emits validated, immutable, privacy-safe batch execution progress
 * snapshots across lifecycle stages and chunked payouts.
 */
export class BatchExecutionProgressReporter {
  private snapshot: BatchExecutionProgressSnapshot;
  private readonly now: () => string;
  private readonly listeners = new Set<BatchExecutionProgressListener>();
  private readonly history: BatchExecutionProgressEvent[] = [];

  constructor(options: BatchExecutionProgressReporterOptions) {
    const issues: BatchExecutionProgressIssue[] = [];
    if (typeof options?.batchId !== "string" || options.batchId.trim().length === 0) {
      issues.push(makeIssue("BATCH_ID_REQUIRED", "batchId"));
    }
    if (!isPositiveSafeInt(options?.totalItems)) {
      issues.push(makeIssue("TOTAL_ITEMS_INVALID", "totalItems"));
    }
    if (options?.totalChunks !== undefined && !isPositiveSafeInt(options.totalChunks)) {
      issues.push(makeIssue("CHUNK_BOUNDS_INVALID", "totalChunks"));
    }
    if (issues.length > 0) {
      throw new BatchExecutionProgressValidationError(issues);
    }

    this.now = options.now ?? (() => new Date().toISOString());
    const initialTimestamp = this.now();
    if (!isValidIsoTimestamp(initialTimestamp)) {
      throw new BatchExecutionProgressValidationError([
        makeIssue("TIMESTAMP_INVALID", "updatedAt"),
      ]);
    }

    this.snapshot = Object.freeze({
      batchId: options.batchId.trim(),
      stage: "queued",
      totalItems: options.totalItems,
      completedItems: 0,
      failedItems: 0,
      skippedItems: 0,
      remainingItems: options.totalItems,
      percentComplete: 0,
      ...(options.totalChunks !== undefined
        ? { currentChunk: 0, totalChunks: options.totalChunks }
        : {}),
      sequence: 0,
      updatedAt: initialTimestamp,
    });

    if (options.onProgress) {
      this.listeners.add(options.onProgress);
    }

    const initialEvent: BatchExecutionProgressEvent = Object.freeze({
      ...this.snapshot,
      previousStage: null,
    });
    this.history.push(initialEvent);
    this.emit(initialEvent);
  }

  /** Returns the latest immutable progress snapshot. */
  public getSnapshot(): BatchExecutionProgressSnapshot {
    return this.snapshot;
  }

  /** Returns an immutable list of all emitted progress events in sequence order. */
  public getHistory(): readonly BatchExecutionProgressEvent[] {
    return Object.freeze([...this.history]);
  }

  /** Subscribes a listener to future progress events and returns an unsubscribe handle. */
  public subscribe(listener: BatchExecutionProgressListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Transitions the batch to a non-terminal or terminal stage. */
  public setStage(
    stage: BatchExecutionProgressStage,
    reasonCode?: BatchProgressReasonCode
  ): BatchExecutionProgressEvent {
    return this.applyUpdate({ stage, reasonCode });
  }

  /** Records one or more successfully processed items. */
  public recordItemCompleted(count = 1): BatchExecutionProgressEvent {
    if (!isPositiveSafeInt(count)) {
      throw new BatchExecutionProgressValidationError([
        makeIssue("ITEM_COUNT_INVALID", "completedItems"),
      ]);
    }
    return this.applyUpdate({
      completedItems: this.snapshot.completedItems + count,
      remainingItems: this.snapshot.remainingItems - count,
    });
  }

  /** Records one or more failed items with an optional safe reason code. */
  public recordItemFailed(
    count = 1,
    reasonCode?: BatchProgressReasonCode
  ): BatchExecutionProgressEvent {
    if (!isPositiveSafeInt(count)) {
      throw new BatchExecutionProgressValidationError([
        makeIssue("ITEM_COUNT_INVALID", "failedItems"),
      ]);
    }
    return this.applyUpdate({
      failedItems: this.snapshot.failedItems + count,
      remainingItems: this.snapshot.remainingItems - count,
      reasonCode,
    });
  }

  /** Records one or more skipped items. */
  public recordItemSkipped(count = 1): BatchExecutionProgressEvent {
    if (!isPositiveSafeInt(count)) {
      throw new BatchExecutionProgressValidationError([
        makeIssue("ITEM_COUNT_INVALID", "skippedItems"),
      ]);
    }
    return this.applyUpdate({
      skippedItems: this.snapshot.skippedItems + count,
      remainingItems: this.snapshot.remainingItems - count,
    });
  }

  /** Updates the active chunk counter when chunk tracking was enabled. */
  public setChunk(currentChunk: number): BatchExecutionProgressEvent {
    if (
      this.snapshot.totalChunks === undefined ||
      !isNonNegativeSafeInt(currentChunk) ||
      currentChunk > this.snapshot.totalChunks
    ) {
      throw new BatchExecutionProgressValidationError([
        makeIssue("CHUNK_BOUNDS_INVALID", "currentChunk"),
      ]);
    }
    return this.applyUpdate({ currentChunk });
  }

  /**
   * Finalizes the batch once all items are accounted for, selecting
   * `"completed"`, `"partially_failed"`, or `"failed"` based on counts.
   */
  public finalize(reasonCode?: BatchProgressReasonCode): BatchExecutionProgressEvent {
    if (this.snapshot.remainingItems !== 0) {
      throw new BatchExecutionProgressValidationError([
        makeIssue("STAGE_CONSISTENCY_INVALID", "stage"),
      ]);
    }
    let stage: BatchExecutionProgressStage = "completed";
    let effectiveReason = reasonCode;
    if (this.snapshot.failedItems > 0 && this.snapshot.completedItems > 0) {
      stage = "partially_failed";
      effectiveReason = reasonCode ?? "PARTIAL_SETTLEMENT_FAILURE";
    } else if (this.snapshot.failedItems > 0) {
      stage = "failed";
      effectiveReason = reasonCode ?? "SUBMISSION_FAILED";
    }
    return this.applyUpdate({ stage, reasonCode: effectiveReason });
  }

  /** Marks the batch as failed with a privacy-safe reason code. */
  public fail(reasonCode: BatchProgressReasonCode = "UNKNOWN"): BatchExecutionProgressEvent {
    return this.applyUpdate({ stage: "failed", reasonCode });
  }

  /** Marks the batch as cancelled with a privacy-safe reason code. */
  public cancel(
    reasonCode: BatchProgressReasonCode = "OPERATOR_CANCELLED"
  ): BatchExecutionProgressEvent {
    return this.applyUpdate({ stage: "cancelled", reasonCode });
  }

  private applyUpdate(patch: {
    stage?: BatchExecutionProgressStage;
    completedItems?: number;
    failedItems?: number;
    skippedItems?: number;
    remainingItems?: number;
    currentChunk?: number;
    reasonCode?: BatchProgressReasonCode;
  }): BatchExecutionProgressEvent {
    const prev = this.snapshot;
    const completedItems = patch.completedItems ?? prev.completedItems;
    const failedItems = patch.failedItems ?? prev.failedItems;
    const skippedItems = patch.skippedItems ?? prev.skippedItems;
    const remainingItems = patch.remainingItems ?? prev.remainingItems;
    const processed = completedItems + failedItems + skippedItems;
    const nextTimestamp = this.now();

    const candidate: BatchExecutionProgressSnapshot = Object.freeze({
      batchId: prev.batchId,
      stage: patch.stage ?? prev.stage,
      totalItems: prev.totalItems,
      completedItems,
      failedItems,
      skippedItems,
      remainingItems,
      percentComplete: computePercentComplete(processed, prev.totalItems),
      ...(prev.totalChunks !== undefined
        ? {
            currentChunk: patch.currentChunk ?? prev.currentChunk ?? 0,
            totalChunks: prev.totalChunks,
          }
        : {}),
      sequence: prev.sequence + 1,
      updatedAt: nextTimestamp,
      ...(patch.reasonCode !== undefined
        ? { reasonCode: patch.reasonCode }
        : prev.reasonCode !== undefined
          ? { reasonCode: prev.reasonCode }
          : {}),
    });

    const transition = validateBatchProgressTransition(prev, candidate);
    if (!transition.isValid) {
      throw new BatchExecutionProgressValidationError(transition.issues);
    }

    this.snapshot = candidate;
    const event: BatchExecutionProgressEvent = Object.freeze({
      ...candidate,
      previousStage: prev.stage,
    });
    this.history.push(event);
    this.emit(event);
    return event;
  }

  private emit(event: BatchExecutionProgressEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Listener failures must never disrupt payroll batch execution or leak state.
      }
    }
  }
}
