/**
 * Payroll policy compiler.
 *
 * Converts human-readable payroll policy configuration (settlement windows,
 * capacity limits, reserves, audit settings) into a validated, deterministic
 * contract-call payload.
 *
 * ```ts
 * import { compilePayrollPolicy } from "@zk-payroll/core";
 *
 * const result = compilePayrollPolicy({ ... });
 * ```
 */
export * from "./types";
export * from "./compiler";
export * from "./fixtures";
export * from "./migration";
export * from "./effectiveDateGuardrails";
export * from "./configurationVersions";

// ── Payroll Policy Revision Comparison ──────────────────────────────────────
export type {
  PayrollPolicyRevisionField,
  PayrollPolicyFieldChange,
  PayrollPolicyRecipientChange,
  PayrollPolicyRevisionComparisonInput,
  PayrollPolicyRevisionComparisonResult,
  PayrollPolicyRevisionComparisonIssue,
} from "./revisionComparison";
export {
  PayrollPolicyRevisionComparisonError,
  validatePayrollPolicyRevisionComparisonInput,
  assertPayrollPolicyRevisionComparisonInput,
  comparePayrollPolicyRevisions,
} from "./revisionComparison";
