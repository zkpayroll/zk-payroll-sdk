/**
 * ZK Payroll SDK — Main entry point.
 *
 * Architecture layers:
 *   api/      — Public-facing classes and interfaces
 *   core/     — Business logic (ZK proofs, payroll, caching)
 *   adapters/ — Low-level blockchain/Soroban wrappers
 */

// ── API Layer ───────────────────────────────────────────────────────────────
export * from "./api";

// ── Core Layer ──────────────────────────────────────────────────────────────
export * from "./core";

// ── Network Fallback Strategy ───────────────────────────────────────────────
export * from "./network";
// Fallback endpoints, retry/fallback bounds, and typed failure states are
// defined in the network module and re-exported here for SDK consumers.

// ── Backward-compat error aliases (not in the core layer) ───────────────────
export { PayrollError, PayrollServiceErrorCode, handleApiError } from "./errors";

// ── Adapters Layer ──────────────────────────────────────────────────────────
export { PayrollService } from "./payroll";
export type { PayrollServiceOptions } from "./payroll";
export { PayrollContract } from "./contract";
export { ZKProofGenerator } from "./crypto/proofs";
export { SnarkjsProofGenerator } from "./crypto/SnarkjsProofGenerator";
export { WorkerProofGenerator } from "./crypto/WorkerProofGenerator";
export type { WorkerLike, WorkerProofOptions } from "./crypto/WorkerProofGenerator";
export type { WorkerRequest, WorkerResponse, ProofProgressStage } from "./crypto/WorkerMessages";
export {
  ZkPayrollError,
  NetworkError,
  ProofGenerationError,
  ContractExecutionError,
  RpcTimeoutError,
  InvalidResponseError,
  ValidationError,
  ContractErrorCode,
  WalletError,
  WalletRejectionError,
  WalletErrorCode,
  ReconciliationErrorCode,
  toUserFriendlyError,
  formatRedactedError,
  DEFAULT_ERROR_MESSAGES,
  mapRpcError,
  ErrorCategory,
  ERROR_CODE_REGISTRY,
  getErrorCategory,
  isRetryableErrorCode,
  getSuggestedMessage,
  getErrorCodesByCategory,
} from "./errors";
export {
  SalaryCommitmentError,
  SalaryCommitmentErrorCode,
  SALARY_COMMITMENT_ERROR_MESSAGES,
  getSalaryCommitmentErrorMessage,
  isRetryableSalaryCommitmentError,
  isSalaryCommitmentError,
  isSalaryCommitmentVersionError,
  mapSalaryCommitmentError,
  assertSalaryCommitmentRequestHasRequiredFields,
  assertSalaryCommitmentHash,
} from "./proofs/salaryCommitmentErrors";
export type { SalaryCommitmentErrorCodeType } from "./proofs/salaryCommitmentErrors";
export type {
  ErrorContext,
  ContractErrorCodeType,
  WalletErrorCodeType,
  ReconciliationErrorCodeType,
  UserFriendlyError,
  FormattedError,
  ErrorMessageOverrides,
  ErrorCategoryType,
  ErrorCodeEntry,
} from "./errors";
export type {
  ClientConfig,
  RetryPolicyConfig,
  FeatureFlagsConfig,
  ConfigValidationErrorDetail,
  ConfigValidationResult,
  ConfigMigrationWarning,
  ConfigMigrationResult,
  LoadClientConfigOptions,
} from "./config";
export {
  DEFAULT_CONFIG,
  ConfigPresets,
  ConfigBuilder,
  validateConfig,
  assertValidConfig,
  migrateConfig,
  detectDeprecatedConfigFields,
  loadClientConfig,
} from "./config";
export * from "./cache";
export * from "./amendments";
export * from "./types";
export * from "./progress";
export {
  BATCH_EXECUTION_PROGRESS_STAGES,
  BATCH_EXECUTION_TERMINAL_STAGES,
  BATCH_PROGRESS_REASON_CODES,
  BATCH_EXECUTION_PROGRESS_MESSAGES,
  BatchExecutionProgressValidationError,
  BatchExecutionProgressReporter,
  validateBatchExecutionProgressSnapshot,
  assertValidBatchExecutionProgressSnapshot,
  validateBatchProgressTransition,
} from "./batch/batchExecutionProgress";
export type {
  BatchExecutionProgressStage,
  BatchProgressReasonCode,
  BatchExecutionProgressValidationErrorCode,
  BatchExecutionProgressSnapshot,
  BatchExecutionProgressEvent,
  BatchExecutionProgressListener,
  BatchExecutionProgressIssue,
  BatchExecutionProgressValidationResult,
  BatchExecutionProgressReporterOptions,
} from "./batch/batchExecutionProgress";
export * from "./roles";
export {
  IdempotencyRegistry,
  IdempotencyKeyConflictError,
  IdempotencyKeyRequiredError,
  createPaymentIdempotencyKey,
  createPayrollIdempotencyKey,
} from "./core/idempotency";
export type { PayrollIdempotencyKeyInput, PaymentIdempotencyKeyInput } from "./core/idempotency";
export { Semaphore } from "./core/concurrency";
export * from "./crypto/IProofGenerator";
export * from "./proofs/freshness";
export { resolveProofConfig, resolveProofConfigFromEnv } from "./crypto/ProofConfigResolver";
export type { ProofConfigResolverOptions } from "./crypto/ProofConfigResolver";
// Keep backward compatibility with existing adapters barrel export
export * from "./adapters";

// ── Polling Helpers ───────────────────────────────────────────────────────────
export * from "./polling";

// ── Contract Error Remediation ───────────────────────────────────────────────
export * from "./remediation";

// ── Logging ─────────────────────────────────────────────────────────────────
export * from "./logging";

// ── Batch Utilities ─────────────────────────────────────────────────────────
export * from "./batch";

// ── Testing Utilities ───────────────────────────────────────────────────────
export * from "./testing";

// ── Events ──────────────────────────────────────────────────────────────────
export { TransactionWatcher } from "./events";
export type { ConfirmationOptions, ConfirmationResult } from "./events";
export * from "./events/index";
export * from "./event-parser";

// ── Proofs ────────────────────────────────────────────────────────────────────
export {
  MissingProofError,
  isMissingProofError,
  isProofError,
  getMissingProofRemediation,
  getProofRemediation,
  getMissingProofErrorRemediation,
  formatMissingProofError,
  formatProofError,
  MISSING_PROOF_REMEDIATION,
  GENERIC_PROOF_REMEDIATION,
  ProofVerificationError,
  ProofVerificationErrorCode,
  ProofInputValidationError,
  ProofInputValidationErrorCode,
  PROOF_INPUT_VALIDATION_ERROR_MESSAGES,
  isProofInputValidationError,
  getProofInputValidationErrorMessage,
  formatProofInputValidationError,
} from "./proofs/errors";
export type { ProofVerificationErrorCodeType, ProofInputViolation } from "./proofs/errors";
export * from "./proofs/proofInputValidator";

// ── Proof Verification Adapter ───────────────────────────────────────────────
export * from "./proofs/types";
export * from "./proofs/verifierAdapter";

// ── Payroll Receipts & Replay Protection ─────────────────────────────────────
export * from "./receipts";
export { ProofVerificationClient, verifyProofWithAdapter } from "./client";
export {
  extendRetentionPolicyForClient,
  RetentionExtensionAuthorizationError,
  RetentionExtensionAuthorizationErrorCode,
  RETENTION_EXTENSION_ROLES,
} from "./client";
export type {
  RetentionExtensionAuthorization,
  RetentionExtensionAuthorizationErrorCode as RetentionExtensionAuthorizationErrorCodeType,
  RetentionExtensionRequest,
  RetentionExtensionRole,
} from "./client";

// ── Proof Artifact Lifecycle ────────────────────────────────────────────────
export * from "./artifacts";

// ── Typed Contract Clients ───────────────────────────────────────────────────
export * from "./clients";
export * from "./pause/status";

// ── Environment Sanity Checker ──────────────────────────────────────────────
export * from "./sanity";
export * from "./employer-readiness";

// ── Proof Readiness Checker ─────────────────────────────────────────────────
export * from "./proof-readiness";

// ── Funding Source Readiness Check ──────────────────────────────────────────
export * from "./funding";

// ── Audit Grant Scope Reader ────────────────────────────────────────────────
export type { ViewKeyScope } from "./audit/viewKeyHelpers";
export {
  AUDIT_GRANT_SCOPES,
  readEffectiveAuditGrantScope,
  resolveAuditGrantState,
  selectWidestAuditScope,
  auditScopeSatisfies,
} from "./audit/grantScope";
export type {
  AuditGrantRecord,
  AuditGrantScopeReport,
  AuditGrantScopeErrorCode,
  AuditGrantState,
  AuditGrantLifecycleState,
  EffectiveAuditGrant,
  ResolvedAuditGrant,
} from "./audit/grantScope";

// ── Auditor Grant Expiry (#904, #905, #907, #908) ────────────────────────────
export * from "./audit/accessExpiry";
export * from "./audit/grantExpiryErrors";
export * from "./audit/grantExpiryValidation";
export * from "./audit/grantExpiryState";

// ── Transaction Simulation ──────────────────────────────────────────────────
export * from "./simulation";

// ── Draft Persistence ───────────────────────────────────────────────────────
export * from "./draft";

// ── Payroll Request Builder ─────────────────────────────────────────────────
export {
  PayrollRequestBuilder,
  deriveIdempotencyKey,
  buildDuplicateEmployeeValidationErrors,
  detectDuplicateEmployeeRecords,
  findDuplicateEmployeeIds,
} from "./request";
export type {
  DuplicateEmployeeOptions,
  DuplicateEmployeeRecord,
  DuplicateEmployeeReport,
  EmployeeIdentifiedRecord,
  PayrollRequest,
  PayrollRequestEntry,
  PayrollRequestErrorCode,
  PayrollRequestValidationEntry,
  PayrollRequestValidationReport,
  SubmissionContext,
} from "./request";

// ── Signed Payroll Instruction Builder ──────────────────────────────────────
export * from "./instructions";

// ── SDK / Contract Revision Compatibility ───────────────────────────────────
export * from "./compatibility";

// ── History Filter Builders ─────────────────────────────────────────────────
export * from "./filters";

// ── Archived Payroll History Helpers ────────────────────────────────────────
export * from "./archived";

// ── Redaction Utilities ─────────────────────────────────────────────────────
export * from "./redaction";
export * from "./payroll/settlementStartLedger";
export * from "./payroll/runLookup";

// ── Multi-Asset Metadata ────────────────────────────────────────────────────
export * from "./assets";

// ── Settlement & Destination Validation ──────────────────────────────────────
export * from "./settlement";
export * from "./summary";
export * from "./signing";
export * from "./payroll/approvalInvalidationReasons";

// ── Compliance Holds ─────────────────────────────────────────────────────────
export * from "./compliance";

// ── Privacy & Safe Credential Handling ─────────────────────────────────────
export * from "./privacy";

// ── Payout Schedules & Collision Detection ──────────────────────────────────
export * from "./schedules";

// ── Salary Policy Change Impact Analysis ────────────────────────────────────
// The module lives in `payroll/`; the root barrel points at the real path
// (it previously referenced a non-existent `./salary-policy`).
export * from "./payroll/salaryPolicyImpact";

// ── Payroll Payload Schema Detection & Migration ────────────────────────────
export * from "./schema";
export * from "./migrations";
export { detectPayrollPayloadSchema } from "./payroll/payloadSchema";
// ── Cross-Currency Rounding Safeguards ──────────────────────────────────────
export * from "./settlement/roundingSafeguards";

// ── Audit Sequence Verification ─────────────────────────────────────────────
export * from "./audit/sequenceVerification";

// ── Stalled Payroll Run Recovery Guidance ───────────────────────────────────
export * from "./recovery/stalledRunRecovery";

// ── Payroll Policy Effective-Date Guardrails ────────────────────────────────
export * from "./policy/effectiveDateGuardrails";

// ── Payroll Policy Evaluation ───────────────────────────────────────────────
export * from "./policies";

// ── Duplicate Payout Instruction Detection ──────────────────────────────────
export * from "./payroll/duplicatePayoutInstructionDetector";

// ── Payroll Responsibility Delegation Audit (#708) ─────────────────────────
export * from "./audit/responsibilityDelegationAudit";
export * from "./audit/integrity-marker";

// ── Payroll Period Reopening Restrictions (#707) ───────────────────────────
export * from "./payroll/periodReopeningRestrictions";

// ── Treasury Balance Buffer Enforcement (#706) ─────────────────────────────
export * from "./treasury/balanceBufferEnforcement";

// ── Treasury Balance Reconciliation (#1152, #1153) ─────────────────────────
export * from "./treasury/balanceReconciliation";
export * from "./treasury/balanceReconciliationValidation";

// ── Emergency Payroll Pause Authorization (#692) ───────────────────────────
export * from "./pause/emergencyPauseAuthorization";

// ── SDK Payroll Cache Invalidation Helpers ─────────────────────────────────
export * from "./events/invalidationBridge";
export * from "./payroll/cacheInvalidator";

// ── Payroll Review Decision Completeness Validation (#711) ─────────────────
export * from "./payroll/reviewDecisionCompleteness";

// ── Latest Approved Payroll Revision Reader (#815) ──────────────────────────
export * from "./payroll/latestApprovedRevisionReader";

// ── Treasury Liquidity Forecast Safeguards ─────────────────────────────────
export * from "./treasury/liquidityForecastSafeguards";

// ── Organization Configuration Change Ledger (#701) ─────────────────────────
export * from "./audit/organizationConfigChangeLedger";
// Interrupted Payroll Run Recovery Controls (#742)
export * from "./payroll/runRecovery";
// Payroll run status transition validation (#978, #1095)
export {
  PAYROLL_RUN_STATUS_TRANSITIONS,
  PayrollRunStatusTransitionError,
  assertPayrollRunStatusHistory,
  assertPayrollRunStatusTransition,
  canTransitionPayrollRunStatus,
  getAllowedPayrollRunStatusTransitions,
  validatePayrollRunStatusHistory,
  validatePayrollRunStatusTransition,
} from "./payroll/runStatus";
export type {
  PayrollRunStatusHistoryValidationResult,
  PayrollRunStatusTransitionErrorCode,
  PayrollRunStatusTransitionValidationResult,
} from "./payroll/runStatus";
// Deterministic payroll metadata serialization (#982)
export {
  PayrollMetadataSerializationError,
  serializePayrollMetadata,
} from "./payroll/metadataSerialization";
export type {
  PayrollMetadataPath,
  PayrollMetadataSerializationErrorCode,
} from "./payroll/metadataSerialization";

// ── Payroll Policy Revision Comparison ──────────────────────────────────────
export type {
  PayrollPolicyRevisionField,
  PayrollPolicyFieldChange,
  PayrollPolicyRecipientChange,
  PayrollPolicyRevisionComparisonInput,
  PayrollPolicyRevisionComparisonResult,
  PayrollPolicyRevisionComparisonIssue,
} from "./policy/revisionComparison";
export {
  PayrollPolicyRevisionComparisonError,
  validatePayrollPolicyRevisionComparisonInput,
  assertPayrollPolicyRevisionComparisonInput,
  comparePayrollPolicyRevisions,
} from "./policy/revisionComparison";

// ── Payroll Approval Invalidation (#920, #921, #922, #923) ──────────────────
export * from "./payroll/approvalInvalidation";
export * from "./payroll/approvalInvalidationState";

// ── Proof Input Validation & State (#914, #915, #916, #918, #889, #890, #893) ─
export * from "./proofs/inputValidation";
export * from "./proofs/proofInputValidator";
export * from "./proofs/proofInputState";
export * from "./proofs/salaryCommitmentVersionState";

// ── Typed Payroll Run Identifiers (#924) ────────────────────────────────────
export * from "./identifiers";

// ── Treasury Balance Reservations State & Errors (#880, #883) ───────────────
export * from "./treasury/reservationErrors";
export * from "./treasury/reservationStateManager";

// ── Employer Role Changes (#884, #885, #886, #888) ─────────────────────────
export * from "./access";

// ── Partial Batch Failure Recovery & Payroll Period State Management (#856, #874, #875, #878) ──
export * from "./batches/partialBatchFailure";
export * from "./batches/retryState";
export * from "./batches/retryValidation";
export * from "./payroll/periodValidation";
export * from "./payroll/periodErrors";
export * from "./payroll/finalizedRunErrors";
export * from "./payroll/cancellation";
export * from "./payroll/cancellationFlow";
export * from "./payroll/cancellationFlowValidation";
export * from "./payroll/cancelledStatus";
export * from "./ledger/sequence";
export * from "./proofs/publicInputLength";
export * from "./payroll/periodStateManager";

// ── Treasury Reservation Validation (#879) ──────────────────────────────────
export * from "./treasury/reservationValidation";

// ── Retention Policy Updates (#909, #910, #911, #912) ───────────────────────
export * from "./retention";

// ── Payout Batch Retry State & Validation (#899, #901, #902, #903) ──────────
export * from "./batches/retryState";
export * from "./batches/retryValidation";

// ── Precision Validation, Hash Normalization, Batch Corrections, & Activation (#991, #995, #996, #999) ──
export * from "./payroll/payoutPrecisionVerification";

// ── Payout Failure Reason Mapping (#1156) ───────────────────────────────────
export * from "./payroll/payoutFailureReasonMapping";
export * from "./receipts/hashNormalization";
export * from "./batch/batchCorrectionRequest";
export {
  assertCompanyCanSubmitPayroll,
  guardPayrollSubmission,
  validateCompanyActivationForSubmission,
  PayrollSubmissionCompanyNotActivatedError,
} from "./payroll/companyActivationGuard";

// ── Salary Commitment Schemes, Employer Role Refresh, & Auditor Period Reads (#850, #851, #853) ──
export * from "./proofs/salaryCommitmentSchemeValidation";
export * from "./verification/employerRoleOwnership";
export * from "./api/auditorArchivedPeriodReader";

// Recipient Payment Preference Validation (#1124, #1125, #1126)
export * from "./payroll/recipientPaymentPreferenceValidation";
