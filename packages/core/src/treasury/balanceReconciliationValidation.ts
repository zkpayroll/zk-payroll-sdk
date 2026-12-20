/**
 * Validation for treasury balance reconciliation input (#1153).
 *
 * Checks that the expected and observed balance lists are well-formed before
 * reconciliation runs. Invalid states fail closed with typed issue codes and a
 * safe error message. Error messages, issue paths, and details never echo
 * asset identifiers, movement identifiers, balances, or employee data.
 */

import { ZkPayrollError } from "../core/errors";
import type {
  TreasuryBalanceMovementKind,
  TreasuryBalanceReconciliationInput,
} from "./balanceReconciliation";

// The input interface above is used only as a type; validation accepts `unknown`
// so malformed callers fail closed with issues instead of throwing.

/** Stable issue codes emitted by reconciliation input validation. */
export type TreasuryBalanceReconciliationIssueCode =
  | "MISSING_INPUT"
  | "INVALID_EXPECTED_LIST"
  | "INVALID_OBSERVED_LIST"
  | "INVALID_EXPECTED_ENTRY"
  | "INVALID_OBSERVED_ENTRY"
  | "INVALID_ASSET"
  | "INVALID_OPENING_BALANCE"
  | "INVALID_MOVEMENTS"
  | "INVALID_MOVEMENT"
  | "INVALID_MOVEMENT_ID"
  | "INVALID_MOVEMENT_KIND"
  | "INVALID_MOVEMENT_AMOUNT"
  | "INVALID_OBSERVED_BALANCE"
  | "INVALID_LEDGER"
  | "INVALID_OBSERVED_AT"
  | "DUPLICATE_EXPECTED_ASSET"
  | "DUPLICATE_OBSERVED_ASSET";

/** A single validation issue with a privacy-safe message and field path. */
export interface TreasuryBalanceReconciliationIssue {
  readonly code: TreasuryBalanceReconciliationIssueCode;
  readonly message: string;
  /** Location of the invalid field, for example `expected[0].openingBalance`. */
  readonly path: string;
}

const RECONCILIATION_INVALID_REMEDIATION =
  "Provide well-formed treasury balance reconciliation input with valid asset identifiers, " +
  "non-negative balances and movement amounts, and known movement kinds.";

/** Error thrown when treasury balance reconciliation input is invalid. */
export class TreasuryBalanceReconciliationError extends ZkPayrollError {
  public readonly issues: readonly TreasuryBalanceReconciliationIssue[];
  public readonly remediation: string;

  constructor(issues: readonly TreasuryBalanceReconciliationIssue[]) {
    super(
      "Treasury balance reconciliation input is invalid.",
      "ERR_TREASURY_BALANCE_RECONCILIATION_INVALID",
      { remediation: RECONCILIATION_INVALID_REMEDIATION }
    );
    this.name = "TreasuryBalanceReconciliationError";
    this.remediation = RECONCILIATION_INVALID_REMEDIATION;
    this.issues = issues;
  }
}

const MOVEMENT_KINDS: ReadonlySet<TreasuryBalanceMovementKind> = new Set([
  "deposit",
  "refund",
  "release",
  "payout",
  "withdrawal",
  "reserve",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isNonNegativeBigint(value: unknown): value is bigint {
  return typeof value === "bigint" && value >= 0n;
}

function validateExpectedEntry(
  value: unknown,
  path: string,
  seenAssets: Set<string>,
  issues: TreasuryBalanceReconciliationIssue[]
): void {
  if (!isRecord(value)) {
    issues.push({
      code: "INVALID_EXPECTED_ENTRY",
      message: "Expected balance entry must be an object.",
      path,
    });
    return;
  }

  if (!isNonBlankString(value.asset)) {
    issues.push({
      code: "INVALID_ASSET",
      message: "Expected balance asset must be a non-empty string.",
      path: `${path}.asset`,
    });
  } else {
    const asset = value.asset.trim();
    if (seenAssets.has(asset)) {
      issues.push({
        code: "DUPLICATE_EXPECTED_ASSET",
        message: "Expected balance list contains a duplicate asset.",
        path: `${path}.asset`,
      });
    } else {
      seenAssets.add(asset);
    }
  }

  if (!isNonNegativeBigint(value.openingBalance)) {
    issues.push({
      code: "INVALID_OPENING_BALANCE",
      message: "Opening balance must be a non-negative bigint.",
      path: `${path}.openingBalance`,
    });
  }

  const movements = value.movements;
  if (!Array.isArray(movements)) {
    issues.push({
      code: "INVALID_MOVEMENTS",
      message: "Expected balance movements must be an array.",
      path: `${path}.movements`,
    });
    return;
  }

  movements.forEach((movement: unknown, index: number) => {
    const movementPath = `${path}.movements[${index}]`;
    if (!isRecord(movement)) {
      issues.push({
        code: "INVALID_MOVEMENT",
        message: "Movement must be an object.",
        path: movementPath,
      });
      return;
    }
    if (!isNonBlankString(movement.id)) {
      issues.push({
        code: "INVALID_MOVEMENT_ID",
        message: "Movement id must be a non-empty string.",
        path: `${movementPath}.id`,
      });
    }
    if (
      typeof movement.kind !== "string" ||
      !MOVEMENT_KINDS.has(movement.kind as TreasuryBalanceMovementKind)
    ) {
      issues.push({
        code: "INVALID_MOVEMENT_KIND",
        message: "Movement kind must be a supported treasury balance movement kind.",
        path: `${movementPath}.kind`,
      });
    }
    if (!isNonNegativeBigint(movement.amount)) {
      issues.push({
        code: "INVALID_MOVEMENT_AMOUNT",
        message: "Movement amount must be a non-negative bigint.",
        path: `${movementPath}.amount`,
      });
    }
  });
}

function validateObservedEntry(
  value: unknown,
  path: string,
  seenAssets: Set<string>,
  issues: TreasuryBalanceReconciliationIssue[]
): void {
  if (!isRecord(value)) {
    issues.push({
      code: "INVALID_OBSERVED_ENTRY",
      message: "Observed balance entry must be an object.",
      path,
    });
    return;
  }

  if (!isNonBlankString(value.asset)) {
    issues.push({
      code: "INVALID_ASSET",
      message: "Observed balance asset must be a non-empty string.",
      path: `${path}.asset`,
    });
  } else {
    const asset = value.asset.trim();
    if (seenAssets.has(asset)) {
      issues.push({
        code: "DUPLICATE_OBSERVED_ASSET",
        message: "Observed balance list contains a duplicate asset.",
        path: `${path}.asset`,
      });
    } else {
      seenAssets.add(asset);
    }
  }

  if (!isNonNegativeBigint(value.balance)) {
    issues.push({
      code: "INVALID_OBSERVED_BALANCE",
      message: "Observed balance must be a non-negative bigint.",
      path: `${path}.balance`,
    });
  }

  if (
    value.ledger !== undefined &&
    (typeof value.ledger !== "number" ||
      !Number.isInteger(value.ledger) ||
      value.ledger < 0)
  ) {
    issues.push({
      code: "INVALID_LEDGER",
      message: "Observed ledger must be a non-negative integer.",
      path: `${path}.ledger`,
    });
  }

  if (
    value.observedAt !== undefined &&
    (typeof value.observedAt !== "number" ||
      !Number.isFinite(value.observedAt) ||
      value.observedAt < 0)
  ) {
    issues.push({
      code: "INVALID_OBSERVED_AT",
      message: "Observed timestamp must be a non-negative finite number.",
      path: `${path}.observedAt`,
    });
  }
}

/**
 * Collects all validation issues for treasury balance reconciliation input.
 * Never throws, including for non-object input.
 */
export function validateTreasuryBalanceReconciliationInput(
  input: unknown
): readonly TreasuryBalanceReconciliationIssue[] {
  if (!isRecord(input)) {
    return [
      {
        code: "MISSING_INPUT",
        message: "Treasury balance reconciliation input must be an object.",
        path: "input",
      },
    ];
  }

  const issues: TreasuryBalanceReconciliationIssue[] = [];
  const record = input as Record<string, unknown>;
  const expected = record.expected;
  const observed = record.observed;

  if (!Array.isArray(expected)) {
    issues.push({
      code: "INVALID_EXPECTED_LIST",
      message: "Expected treasury balances must be an array.",
      path: "expected",
    });
  } else {
    const seenAssets = new Set<string>();
    expected.forEach((entry: unknown, index: number) =>
      validateExpectedEntry(entry, `expected[${index}]`, seenAssets, issues)
    );
  }

  if (!Array.isArray(observed)) {
    issues.push({
      code: "INVALID_OBSERVED_LIST",
      message: "Observed treasury balances must be an array.",
      path: "observed",
    });
  } else {
    const seenAssets = new Set<string>();
    observed.forEach((entry: unknown, index: number) =>
      validateObservedEntry(entry, `observed[${index}]`, seenAssets, issues)
    );
  }

  return issues;
}

/**
 * Asserts that treasury balance reconciliation input is valid.
 *
 * @throws {TreasuryBalanceReconciliationError} when any issue is found.
 */
export function assertTreasuryBalanceReconciliationInput(
  input: unknown
): asserts input is TreasuryBalanceReconciliationInput {
  const issues = validateTreasuryBalanceReconciliationInput(input);
  if (issues.length > 0) {
    throw new TreasuryBalanceReconciliationError(issues);
  }
}
