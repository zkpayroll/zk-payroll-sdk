/**
 * Payroll run identifier helpers.
 *
 * Run IDs, request IDs and correlation IDs are opaque correlation tokens.
 * They are used to group one payroll session across submission, polling,
 * events and telemetry. They must therefore be:
 *
 * - **canonical** — the same logical ID always has the same string form;
 * - **bounded** — no unbounded strings or unbounded parameter graphs are
 *   accepted, so a malformed payload cannot exhaust the caller;
 * - **non-leaking** — validation errors describe the expected format but
 *   never echo the rejected value, which could otherwise contain payroll
 *   data (employee names, salaries, ...).
 *
 * Payroll run IDs can be namespaced by employer (`run_emp_<16 hex>_<64 hex>`).
 * The employer namespace is a truncated SHA-256 digest of the normalized
 * employer identifier, so two employers can never share a run identifier even
 * if their underlying random run hex is the same. The raw employer address is
 * never embedded in the run identifier or in error messages.
 *
 * See `packages/core/docs/payroll-run-identifiers.md` for the documented
 * behavior and migration notes.
 */

import { randomBytes, createHash } from "crypto";
import { ValidationError } from "./errors";

/** Number of hex characters in the random part of a run ID (32 bytes). */
const RUN_HEX_LENGTH = 64;

/** Number of hex characters in the hashed employer namespace. */
const EMPLOYER_NAMESPACE_HEX_LENGTH = 16;

/** Maximum length of an employer identifier accepted for namespacing. */
const MAX_EMPLOYER_ID_LENGTH = 128;

/** Maximum length of an operation name used to derive an ID. */
const MAX_OPERATION_LENGTH = 128;

/** Maximum nesting depth accepted when hashing request parameters. */
const MAX_PARAM_DEPTH = 32;

/** Maximum number of values accepted when hashing request parameters. */
const MAX_PARAM_NODES = 1000;

const RUN_HEX_PATTERN = /^[a-fA-F0-9]{64}$/;
const RUN_ID_PATTERN = /^run_[a-fA-F0-9]{64}$/;
const SCOPED_RUN_ID_PATTERN = /^run_emp_[a-fA-F0-9]{16}_[a-fA-F0-9]{64}$/i;
const REQUEST_ID_PATTERN = /^req_[a-fA-F0-9]{64}$/;
const CORRELATION_ID_PATTERN = /^corr_[a-fA-F0-9]{64}_[a-fA-F0-9]{8}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

/** Structured components of a canonical payroll run identifier. */
export interface ParsedRunIdentifier {
  /** Canonical run identifier, including the employer namespace when present. */
  readonly canonicalRunId: string;
  /** The 64-character lowercase random run hex. */
  readonly runHex: string;
  /**
   * Hashed employer namespace (`emp_<16 lowercase hex>`) when the run ID is
   * employer-scoped. `undefined` for legacy unscoped run identifiers.
   */
  readonly employerNamespace?: string;
}

/**
 * Validates and normalizes an employer identifier used to derive a run
 * identifier namespace. The rejected value is never echoed in errors.
 */
function normalizeEmployerId(employer: unknown): string {
  if (typeof employer !== "string") {
    throw new ValidationError(
      `Invalid employerId: expected a non-empty string of 1-${MAX_EMPLOYER_ID_LENGTH} characters without control characters.`,
      "employerId",
      "INVALID_EMPLOYER_ID"
    );
  }

  const trimmed = employer.trim();
  if (
    CONTROL_CHAR_PATTERN.test(employer) ||
    trimmed.length === 0 ||
    trimmed.length > MAX_EMPLOYER_ID_LENGTH
  ) {
    throw new ValidationError(
      `Invalid employerId: expected a non-empty string of 1-${MAX_EMPLOYER_ID_LENGTH} characters without control characters.`,
      "employerId",
      "INVALID_EMPLOYER_ID"
    );
  }

  return trimmed;
}

/**
 * Derives a deterministic, privacy-preserving namespace for an employer.
 *
 * The namespace is `emp_` followed by 16 lowercase hex characters taken from
 * a domain-separated SHA-256 digest of the trimmed employer identifier. It is
 * safe to persist in run identifiers, cache keys and logs without exposing
 * the employer address or any payroll data.
 *
 * @param employer - Employer identifier (for example a Stellar account address).
 * @returns Canonical namespace in the form `emp_<16 lowercase hex>`.
 * @throws ValidationError (`INVALID_EMPLOYER_ID`) when the employer value is
 *   not a bounded, non-empty string without control characters. The rejected
 *   value is never included in the message.
 */
export function deriveEmployerNamespace(employer: unknown): string {
  const normalized = normalizeEmployerId(employer);
  const digest = createHash("sha256")
    .update(`zk-payroll:employer-namespace:v1:${normalized}`)
    .digest("hex");
  return `emp_${digest.slice(0, EMPLOYER_NAMESPACE_HEX_LENGTH)}`;
}

/**
 * Normalizes a run identifier to its canonical form.
 *
 * Accepted inputs are:
 * - employer-scoped `run_emp_<16 hex>_<64 hex>` (returned lowercase and prefixed);
 * - legacy prefixed `run_<64 hex>`;
 * - bare 64-character hex (returned with the `run_` prefix).
 *
 * Whitespace is trimmed and hex letters are lowercased, so the same logical
 * run always maps to one cache/state key.
 *
 * @param runId - Run identifier to normalize.
 * @returns Canonical run identifier (scoped form preserved when present).
 * @throws ValidationError (`INVALID_RUN_ID`) when the value is not a valid
 *   run identifier. The rejected value is never included in the message.
 */
export function normalizeRunId(runId: unknown): string {
  if (typeof runId !== "string") {
    throw new ValidationError(
      "Invalid runId: expected a string in the form 'run_' followed by 64 hexadecimal characters.",
      "runId",
      "INVALID_RUN_ID"
    );
  }

  const trimmed = runId.trim();

  if (SCOPED_RUN_ID_PATTERN.test(trimmed)) {
    return `run_${trimmed.slice(4).toLowerCase()}`;
  }

  const hex = trimmed.startsWith("run_") ? trimmed.slice(4) : trimmed;

  if (!RUN_HEX_PATTERN.test(hex)) {
    throw new ValidationError(
      `Invalid runId: expected 'run_' followed by ${RUN_HEX_LENGTH} hexadecimal characters, ` +
        "an employer-scoped 'run_emp_<16 hex>_<64 hex>', or the bare hex form.",
      "runId",
      "INVALID_RUN_ID"
    );
  }

  return `run_${hex.toLowerCase()}`;
}

/**
 * Parses a run identifier into its canonical string and components.
 *
 * @param runId - Run identifier in scoped, prefixed or bare hex form.
 * @returns Parsed identifier with the optional employer namespace.
 * @throws ValidationError (`INVALID_RUN_ID`) for malformed input, without
 *   echoing the rejected value.
 */
export function parseRunIdentifier(runId: unknown): ParsedRunIdentifier {
  const canonical = normalizeRunId(runId);
  const scoped = /^run_(emp_[a-f0-9]{16})_([a-f0-9]{64})$/.exec(canonical);
  if (scoped) {
    return {
      canonicalRunId: canonical,
      employerNamespace: scoped[1],
      runHex: scoped[2],
    };
  }
  return { canonicalRunId: canonical, runHex: canonical.slice(4) };
}

/**
 * Scopes a run identifier to an employer namespace.
 *
 * Legacy unscoped run identifiers are migrated by adding the employer
 * namespace. An identifier already scoped to the same employer is returned in
 * canonical form (idempotent). An identifier scoped to a different employer is
 * rejected so runs can never be moved between employer namespaces.
 *
 * @param runId - Run identifier to scope.
 * @param employer - Employer identifier that owns the run.
 * @returns Canonical employer-scoped run identifier `run_emp_<16 hex>_<64 hex>`.
 * @throws ValidationError (`INVALID_RUN_ID`) for malformed run IDs,
 *   (`INVALID_EMPLOYER_ID`) for invalid employers, or
 *   (`RUN_ID_EMPLOYER_MISMATCH`) when the run belongs to another employer.
 */
export function scopeRunIdToEmployer(runId: unknown, employer: unknown): string {
  const namespace = deriveEmployerNamespace(employer);
  const parsed = parseRunIdentifier(runId);

  if (parsed.employerNamespace && parsed.employerNamespace !== namespace) {
    throw new ValidationError(
      "Invalid runId: the run identifier is scoped to a different employer.",
      "runId",
      "RUN_ID_EMPLOYER_MISMATCH"
    );
  }

  return `run_${namespace}_${parsed.runHex}`;
}

/**
 * Validates that a run identifier is employer-scoped and belongs to the given
 * employer, returning its canonical form.
 *
 * Unlike {@link scopeRunIdToEmployer}, legacy unscoped run identifiers are
 * rejected with `RUN_ID_NOT_SCOPED` instead of being silently migrated.
 *
 * @param runId - Run identifier to validate.
 * @param employer - Employer identifier that must own the run.
 * @returns Canonical employer-scoped run identifier.
 * @throws ValidationError (`RUN_ID_NOT_SCOPED`, `RUN_ID_EMPLOYER_MISMATCH`,
 *   `INVALID_RUN_ID`, or `INVALID_EMPLOYER_ID`) with value-free messages.
 */
export function normalizeRunIdForEmployer(runId: unknown, employer: unknown): string {
  const namespace = deriveEmployerNamespace(employer);
  const parsed = parseRunIdentifier(runId);

  if (!parsed.employerNamespace) {
    throw new ValidationError(
      "Invalid runId: expected an employer-scoped identifier in the form 'run_emp_<16 hex>_<64 hex>'.",
      "runId",
      "RUN_ID_NOT_SCOPED"
    );
  }

  if (parsed.employerNamespace !== namespace) {
    throw new ValidationError(
      "Invalid runId: the run identifier is scoped to a different employer.",
      "runId",
      "RUN_ID_EMPLOYER_MISMATCH"
    );
  }

  return parsed.canonicalRunId;
}

/**
 * Returns true when the run identifier is well-formed, employer-scoped, and
 * belongs to the given employer. Never throws.
 */
export function isRunIdScopedToEmployer(runId: unknown, employer: unknown): boolean {
  try {
    normalizeRunIdForEmployer(runId, employer);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates and canonicalizes an operation name without exposing it in
 * errors. Operation names are hashed into IDs, never echoed back.
 */
function normalizeOperation(operation: unknown, field: string): string {
  if (typeof operation !== "string") {
    throw new ValidationError("Operation must be a non-empty string.", field, "INVALID_OPERATION");
  }

  if (CONTROL_CHAR_PATTERN.test(operation)) {
    throw new ValidationError(
      `Operation must be 1-${MAX_OPERATION_LENGTH} characters without control characters.`,
      field,
      "INVALID_OPERATION"
    );
  }

  const value = operation.trim();
  if (value.length === 0 || value.length > MAX_OPERATION_LENGTH) {
    throw new ValidationError(
      `Operation must be 1-${MAX_OPERATION_LENGTH} characters without control characters.`,
      field,
      "INVALID_OPERATION"
    );
  }

  return value;
}

export class RunIdentifier {
  /**
   * Generates a new cryptographically random run identifier.
   *
   * With no argument the legacy global format `run_<32-byte hex>` is returned.
   * When an employer identifier is supplied, the run identifier is namespaced
   * to that employer: `run_emp_<16 hex>_<32-byte hex>`. Equivalent employer
   * identifiers always produce the same namespace, while the random run hex
   * remains unique per call.
   *
   * @param employer - Optional employer identifier used to namespace the run.
   * @returns A generated run identifier.
   */
  static generate(employer?: unknown): string {
    const hex = randomBytes(32).toString("hex");
    if (employer === undefined) {
      return `run_${hex}`;
    }
    return `run_${deriveEmployerNamespace(employer)}_${hex}`;
  }

  /**
   * Generates a new run identifier namespaced to the given employer.
   * Format: `run_emp_<16 hex>_<32-byte hex>`.
   *
   * @param employer - Employer identifier used to namespace the run.
   * @returns A generated employer-scoped run identifier.
   */
  static generateForEmployer(employer: unknown): string {
    const namespace = deriveEmployerNamespace(employer);
    return `run_${namespace}_${randomBytes(32).toString("hex")}`;
  }

  /**
   * Validates if a given string is a valid run identifier.
   * Valid formats are `run_<64 hex>` and `run_emp_<16 hex>_<64 hex>`.
   *
   * @param runId - The string to validate.
   * @returns True if the string is a valid run identifier, false otherwise.
   */
  static isValid(runId: string): boolean {
    return (
      typeof runId === "string" && (RUN_ID_PATTERN.test(runId) || SCOPED_RUN_ID_PATTERN.test(runId))
    );
  }

  /**
   * Normalizes a run identifier to its canonical prefixed, lowercase form.
   * See {@link normalizeRunId} for the accepted inputs and error behavior.
   */
  static normalizeRunId(runId: unknown): string {
    return normalizeRunId(runId);
  }

  /**
   * Asserts that a value is a valid run identifier. Throws a privacy-safe
   * `ValidationError` instead of echoing the rejected value.
   */
  static assertValidRunId(runId: unknown): asserts runId is string {
    normalizeRunId(runId);
  }

  /** Derives the deterministic employer namespace for a run identifier. */
  static employerNamespace(employer: unknown): string {
    return deriveEmployerNamespace(employer);
  }

  /** Parses a run identifier into its canonical form and components. */
  static parse(runId: unknown): ParsedRunIdentifier {
    return parseRunIdentifier(runId);
  }

  /** Scopes a legacy or same-employer run identifier to an employer. */
  static scopeToEmployer(runId: unknown, employer: unknown): string {
    return scopeRunIdToEmployer(runId, employer);
  }

  /** Validates that a run identifier is scoped to the given employer. */
  static normalizeForEmployer(runId: unknown, employer: unknown): string {
    return normalizeRunIdForEmployer(runId, employer);
  }

  /**
   * Generates a deterministic request identifier based on operation name
   * and optional parameters. The same inputs always produce the same
   * request ID, enabling correlation across submission and polling flows.
   *
   * Use this when you need a stable, predictable ID that can be
   * recomputed later — for example, when retrying a submission after
   * a transient failure and you want the new attempt to share the
   * same request ID as the original.
   *
   * Operation names are trimmed and bounded, and parameter objects are
   * canonicalized (recursively sorted keys). Malformed parameters — circular
   * references, unsupported numeric values, excessive depth or size — are
   * rejected with a `ValidationError` instead of throwing a raw
   * serialization error.
   *
   * Format: `req_<sha256-hex>`
   *
   * @param operation - The operation name (e.g., "private_pay", "get_balance")
   * @param params    - Optional parameters that affect the operation (sorted for stability)
   * @returns A deterministic request identifier string.
   */
  static generateRequestId(operation: string, params?: Record<string, unknown>): string {
    const op = normalizeOperation(operation, "operation");

    if (
      params !== undefined &&
      (typeof params !== "object" || params === null || Array.isArray(params))
    ) {
      throw new ValidationError(
        "Request parameters must be a plain object or undefined.",
        "params",
        "INVALID_REQUEST_PARAMS"
      );
    }

    const seed = params ? `${op}:${stableStringify(params)}` : op;
    const hash = createHash("sha256").update(seed).digest("hex");
    return `req_${hash}`;
  }

  /**
   * Validates if a given string is a valid request identifier.
   *
   * @param requestId - The string to validate.
   * @returns True if the string is a valid request identifier.
   */
  static isValidRequestId(requestId: string): boolean {
    return typeof requestId === "string" && REQUEST_ID_PATTERN.test(requestId);
  }

  /**
   * Generates a correlation ID that links a session (run) to a specific
   * operation. This is useful when a single run involves multiple
   * operations that need to be traced together — for example, when
   * a payroll run includes both a commit and a payment.
   *
   * The correlation ID embeds the run's entropy so different sessions
   * produce different IDs, while the operation name makes the ID
   * meaningful for debugging. The run ID is normalized first, so a run
   * supplied as bare hex, with mixed-case hex, or with surrounding
   * whitespace always yields the same correlation ID.
   *
   * For employer-scoped run IDs the 64-hex run component is derived from a
   * SHA-256 digest of the canonical scoped run ID. This keeps correlation IDs
   * in their existing bounded format while making correlations from different
   * employer namespaces distinct.
   *
   * Format: `corr_<64 hex>_<op-hash-prefix>`
   *
   * @param runId     - A valid run identifier from `RunIdentifier.generate()`
   * @param operation - The operation name to correlate
   * @returns A correlation identifier string.
   * @throws ValidationError when the run ID or operation is invalid. The
   *   rejected values are never included in the error message.
   */
  static generateCorrelationId(runId: string, operation: string): string {
    const parsed = parseRunIdentifier(runId);
    const op = normalizeOperation(operation, "operation");
    const opHash = createHash("sha256").update(op).digest("hex").slice(0, 8);
    const runPart = parsed.employerNamespace
      ? createHash("sha256").update(parsed.canonicalRunId).digest("hex")
      : parsed.runHex;
    return `corr_${runPart}_${opHash}`;
  }

  /**
   * Validates if a given string is a valid correlation identifier.
   *
   * @param correlationId - The string to validate.
   * @returns True if the string is a valid correlation identifier.
   */
  static isValidCorrelationId(correlationId: string): boolean {
    return typeof correlationId === "string" && CORRELATION_ID_PATTERN.test(correlationId);
  }
}

interface StringifyState {
  nodes: number;
  ancestors: Set<object>;
}

/**
 * Stable JSON serialization that produces deterministic output
 * regardless of key ordering. Handles nested objects recursively.
 *
 * Unsupported or hostile values are rejected with a privacy-safe
 * `ValidationError`; no part of the payload is included in the message.
 */
function stableStringify(obj: unknown): string {
  return serializeValue(obj, 0, { nodes: 0, ancestors: new Set<object>() });
}

function serializeValue(value: unknown, depth: number, state: StringifyState): string {
  if (depth > MAX_PARAM_DEPTH) {
    throw new ValidationError(
      `Request parameters exceed the maximum nesting depth of ${MAX_PARAM_DEPTH}.`,
      "params",
      "INVALID_REQUEST_PARAMS"
    );
  }

  state.nodes += 1;
  if (state.nodes > MAX_PARAM_NODES) {
    throw new ValidationError(
      `Request parameters exceed the maximum size of ${MAX_PARAM_NODES} values.`,
      "params",
      "INVALID_REQUEST_PARAMS"
    );
  }

  if (typeof value === "bigint") {
    throw new ValidationError(
      "Request parameters contain an unsupported numeric value.",
      "params",
      "INVALID_REQUEST_PARAMS"
    );
  }

  if (typeof value !== "object" || value === null) {
    // Preserve the existing JSON.stringify semantics for scalars so that
    // already-persisted request IDs remain reproducible.
    return JSON.stringify(value) as string;
  }

  if (state.ancestors.has(value)) {
    throw new ValidationError(
      "Request parameters must not contain circular references.",
      "params",
      "INVALID_REQUEST_PARAMS"
    );
  }

  state.ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const items = value.map((item) => serializeValue(item, depth + 1, state));
      return `[${items.join(",")}]`;
    }

    const keys = Object.keys(value as Record<string, unknown>).sort();
    const parts = keys.map(
      (key) =>
        `${JSON.stringify(key)}:${serializeValue(
          (value as Record<string, unknown>)[key],
          depth + 1,
          state
        )}`
    );
    return `{${parts.join(",")}}`;
  } finally {
    state.ancestors.delete(value);
  }
}
