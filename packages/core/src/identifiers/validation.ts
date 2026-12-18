/**
 * Typed validation implementation for payroll run identifiers (#924).
 *
 * @module
 */

import {
  PayrollRunId,
  PayrollRequestId,
  PayrollCorrelationId,
  PayrollRunIdFormat,
  PayrollRunIdValidationOptions,
  PayrollRunIdValidationResult,
} from "./types";
import {
  PayrollRunIdentifierError,
  PayrollRunIdentifierErrorCode,
  PAYROLL_RUN_IDENTIFIER_ERROR_MESSAGES,
} from "./errors";
import { deriveEmployerNamespace } from "../core/run-identifier";

const RUN_HEX_LENGTH = 64;
const EMPLOYER_SCOPE_HEX_LENGTH = 16;
const DEFAULT_MAX_LENGTH = 128;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const REQUEST_ID_PATTERN = /^req_[a-fA-F0-9]{64}$/;
const CORRELATION_ID_PATTERN = /^corr_[a-fA-F0-9]{64}_[a-fA-F0-9]{8}$/;

function invalidResult(
  code: PayrollRunIdentifierErrorCode,
  message?: string
): PayrollRunIdValidationResult {
  return {
    isValid: false,
    code,
    message: message ?? PAYROLL_RUN_IDENTIFIER_ERROR_MESSAGES[code],
  };
}

/**
 * Validates untrusted input as a typed payroll run identifier without throwing.
 *
 * Accepts canonical `run_<64 hex>`, bare 64-character hex, and
 * employer-scoped `run_emp_<16 hex>_<64 hex>` identifiers. When `options.employer`
 * is supplied, the identifier must be scoped to that employer.
 *
 * @param input - The candidate identifier value to validate.
 * @param options - Configuration options for format, casing, prefix and employer scope.
 * @returns A structured {@link PayrollRunIdValidationResult}.
 */
export function validatePayrollRunId(
  input: unknown,
  options: PayrollRunIdValidationOptions = {}
): PayrollRunIdValidationResult {
  const maxLength = options.maxLength ?? DEFAULT_MAX_LENGTH;
  const allowBareHex = options.allowBareHex ?? true;
  const strictPrefix = options.strictPrefix ?? false;
  const requireLowercase = options.requireLowercase ?? false;

  // 1. Check type
  if (typeof input !== "string") {
    return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_INVALID_TYPE);
  }

  // 2. Empty / whitespace-only input
  if (input.trim().length === 0) {
    return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_EMPTY);
  }

  // 3. Control characters
  if (CONTROL_CHAR_PATTERN.test(input)) {
    return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_CONTROL_CHARACTERS);
  }

  // 4. Length checks
  if (input.length > maxLength) {
    return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_TOO_LONG);
  }

  const trimmed = input.trim();
  const hasPrefix = trimmed.startsWith("run_");

  // Resolve the required employer namespace up front when an employer is supplied.
  let expectedEmployerNamespace: string | undefined;
  if (options.employer !== undefined) {
    try {
      expectedEmployerNamespace = deriveEmployerNamespace(options.employer);
    } catch {
      return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_EMPLOYER_INVALID);
    }
  }

  // 4. Employer-scoped format: run_emp_<16 hex>_<64 hex>
  if (trimmed.toLowerCase().startsWith("run_emp_")) {
    const parts = trimmed.slice(4).split("_");
    if (parts.length !== 3 || parts[0].toLowerCase() !== "emp") {
      return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_INVALID_FORMAT);
    }

    const [, scopePart, hexPart] = parts;
    if (scopePart.length !== EMPLOYER_SCOPE_HEX_LENGTH || hexPart.length !== RUN_HEX_LENGTH) {
      return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_INVALID_FORMAT);
    }

    if (!/^[a-fA-F0-9]+$/.test(scopePart) || !/^[a-fA-F0-9]+$/.test(hexPart)) {
      return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_MALFORMED_HEX);
    }

    if (requireLowercase && /[A-F]/.test(scopePart + hexPart)) {
      return invalidResult(
        PayrollRunIdentifierErrorCode.RUN_ID_INVALID_FORMAT,
        "Payroll run identifier must only contain lowercase hexadecimal characters."
      );
    }

    if (expectedEmployerNamespace !== undefined) {
      if (`emp_${scopePart.toLowerCase()}` !== expectedEmployerNamespace) {
        return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_EMPLOYER_MISMATCH);
      }
    }

    const canonical = `run_emp_${scopePart.toLowerCase()}_${hexPart.toLowerCase()}` as PayrollRunId;
    return {
      isValid: true,
      runId: canonical,
      format: "employer_scoped",
    };
  }

  // 5. Legacy format: run_<64 hex> or bare 64 hex
  if (strictPrefix && !hasPrefix) {
    return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_MISSING_PREFIX);
  }

  if (!hasPrefix && !allowBareHex) {
    return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_INVALID_FORMAT);
  }

  const hexPart = hasPrefix ? trimmed.slice(4) : trimmed;

  if (hexPart.length !== RUN_HEX_LENGTH) {
    return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_INVALID_FORMAT);
  }

  if (!/^[a-fA-F0-9]+$/.test(hexPart)) {
    return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_MALFORMED_HEX);
  }

  if (requireLowercase && /[A-F]/.test(hexPart)) {
    return invalidResult(
      PayrollRunIdentifierErrorCode.RUN_ID_INVALID_FORMAT,
      "Payroll run identifier must only contain lowercase hexadecimal characters."
    );
  }

  if (expectedEmployerNamespace !== undefined) {
    return invalidResult(PayrollRunIdentifierErrorCode.RUN_ID_EMPLOYER_SCOPE_REQUIRED);
  }

  const canonical = `run_${hexPart.toLowerCase()}` as PayrollRunId;
  const detectedFormat: PayrollRunIdFormat = hasPrefix ? "canonical" : "bare_hex";

  return {
    isValid: true,
    runId: canonical,
    format: detectedFormat,
  };
}

/**
 * Asserts that the given input is a valid payroll run identifier.
 * Throws {@link PayrollRunIdentifierError} if validation fails.
 *
 * @param input - The candidate identifier to check.
 * @param options - Configuration options.
 * @throws {PayrollRunIdentifierError} If invalid, without leaking input content.
 */
export function assertValidPayrollRunId(
  input: unknown,
  options: PayrollRunIdValidationOptions = {}
): asserts input is PayrollRunId {
  const result = validatePayrollRunId(input, options);
  if (!result.isValid || !result.runId) {
    const code =
      (result.code as PayrollRunIdentifierErrorCode) ??
      PayrollRunIdentifierErrorCode.RUN_ID_INVALID_FORMAT;
    const message = result.message ?? PAYROLL_RUN_IDENTIFIER_ERROR_MESSAGES[code];
    throw new PayrollRunIdentifierError(message, code, {
      hasPrefix: typeof input === "string" && input.trim().startsWith("run_"),
      hasEmployerScope:
        typeof input === "string" && input.trim().toLowerCase().startsWith("run_emp_"),
      length: typeof input === "string" ? input.length : 0,
    });
  }
}

/**
 * Parses and returns a canonical typed {@link PayrollRunId} from untrusted input.
 *
 * @param input - Untrusted identifier.
 * @param options - Validation options.
 * @returns Canonical branded identifier (employer-scoped form preserved).
 * @throws {PayrollRunIdentifierError} If invalid.
 */
export function parsePayrollRunId(
  input: unknown,
  options: PayrollRunIdValidationOptions = {}
): PayrollRunId {
  assertValidPayrollRunId(input, options);
  const result = validatePayrollRunId(input, options);
  return result.runId!;
}

/**
 * Type guard returning true if the input is a valid payroll run identifier.
 */
export function isValidPayrollRunId(
  input: unknown,
  options: PayrollRunIdValidationOptions = {}
): input is PayrollRunId {
  return validatePayrollRunId(input, options).isValid;
}

/**
 * Validates whether an input is a valid deterministic request identifier (`req_<64 hex>`).
 */
export function validateRequestId(input: unknown): boolean {
  return typeof input === "string" && REQUEST_ID_PATTERN.test(input.trim());
}

/**
 * Asserts that an input is a valid request identifier.
 */
export function assertValidRequestId(input: unknown): asserts input is PayrollRequestId {
  if (!validateRequestId(input)) {
    throw new PayrollRunIdentifierError(
      PAYROLL_RUN_IDENTIFIER_ERROR_MESSAGES[PayrollRunIdentifierErrorCode.REQUEST_ID_INVALID],
      PayrollRunIdentifierErrorCode.REQUEST_ID_INVALID
    );
  }
}

/**
 * Validates whether an input is a valid correlation identifier (`corr_<64 hex>_<8 hex>`).
 */
export function validateCorrelationId(input: unknown): boolean {
  return typeof input === "string" && CORRELATION_ID_PATTERN.test(input.trim());
}

/**
 * Asserts that an input is a valid correlation identifier.
 */
export function assertValidCorrelationId(input: unknown): asserts input is PayrollCorrelationId {
  if (!validateCorrelationId(input)) {
    throw new PayrollRunIdentifierError(
      PAYROLL_RUN_IDENTIFIER_ERROR_MESSAGES[PayrollRunIdentifierErrorCode.CORRELATION_ID_INVALID],
      PayrollRunIdentifierErrorCode.CORRELATION_ID_INVALID
    );
  }
}
