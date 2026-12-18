/**
 * Typed Payroll Run Identifier Module (#924).
 *
 * Exposes strongly-typed branded identifiers, validation helpers, assertions,
 * and privacy-preserving error handlers for payroll run identifiers.
 *
 * @module
 */

export * from "./types";
export * from "./errors";
export * from "./validation";
export {
  RunIdentifier,
  normalizeRunId,
  parseRunIdentifier,
  deriveEmployerNamespace,
  scopeRunIdToEmployer,
  normalizeRunIdForEmployer,
  isRunIdScopedToEmployer,
} from "../core/run-identifier";
export type { ParsedRunIdentifier } from "../core/run-identifier";
