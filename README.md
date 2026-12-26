# ZK Payroll SDK

TypeScript SDK for interacting with the ZK Payroll smart contracts.

## Installation

```bash
npm install @zk-payroll/sdk
```

## Quickstart

Minimal examples using fake data — initialize the SDK, validate a payroll
draft, and read payroll status.

```typescript
import { PayrollContract, ConfigPresets, DraftBuilder } from "@zk-payroll/sdk";

// 1. Initialize the SDK
const config = ConfigPresets.testnet().withContractId("CCONTRACT_ID_EXAMPLE").build();
const contract = new PayrollContract(config);

// 2. Validate a payroll draft before submitting it
const { errors, warnings } = new DraftBuilder()
  .add({ recipientId: "GABC...EXAMPLE", amount: "100.00", asset: "native" })
  .validate();
if (errors.length > 0) {
  console.error("Draft is invalid:", errors);
}

// 3. Read payroll status (balance) for an address
const balance = await contract.getBalance("GABC...EXAMPLE");
```

## Usage

```typescript
import { PayrollService, DEFAULT_CONFIG } from "@zk-payroll/sdk";

// Initialize service
const service = new PayrollService(DEFAULT_CONFIG);

// Process a private payment
await service.processPayment(
  "G...", // Recipient Stellar address
  1000n // Amount
);
```

## Features

- **Typed Contract Clients**: Fully typed client wrappers for PayrollRegistry, SalaryCommitment, ProofVerifier, PaymentExecutor, PreflightClient, and AuditHold contracts.
- **ZK Proof Generation**: Client-side proof generation using snarkjs for privacy.
- **Caching**: Built-in caching for proofs and circuit artifacts.
- **Error Handling**: Robust error typing and management.
- **Safe Payroll Batch Submission**: Sequential batch execution with progress callbacks, guarded retries, and privacy-preserving error handling.
- **Contract Event Decoding**: Typed decoding of contract status and lifecycle events including employee status transitions.
- **Mock Testing Environment**: Comprehensive testing utilities for unit tests without a live network.

## Payroll reliability helpers

The core package exports stable `PayrollRunStatus` values and
`parsePayrollRunStatus()` for untrusted API or contract responses. Large period
histories can be consumed with `iteratePayrollPeriods()` or
`collectPayrollPeriods()`; both support cursors, page limits, and cancellation.

Wrap idempotent RPC reads with `withRpcRetry()` to retry transient failures with
bounded exponential backoff. Validation and contract reverts are never retried.
Use an idempotency key before applying retries to a write operation.

Pagination guardrails protect consumers from accidental unbounded pagination
requests and loops: `iterateGuardedPages()` / `collectGuardedPages()` traverse
any paginated source under configurable page-size, page-budget, and
record-budget caps, detect sources that repeat cursors, and support abort
signals — with privacy-safe, actionable errors. The same protections already
apply to `iteratePayrollPeriods()` / `collectPayrollPeriods()`.

`validatePayoutDestination()` validates Stellar account and muxed-account
destinations without including rejected values in error messages. The same
validation runs automatically before `PayrollService` submits a payment.

### Safe Payout Batch Chunking

`chunkPayoutBatches()` splits raw payout entries into validated batches according to a configured maximum batch size (safety limit). This helps developers ensure that large payroll runs are safely grouped before processing or signing.

```typescript
import { chunkPayoutBatches } from "@zk-payroll/core";

const { chunks, errors } = chunkPayoutBatches(entries, { maxBatchSize: 100 });

if (errors.length > 0) {
  // validation failed before chunking.
  // errors are privacy-safe and never leak sensitive values.
  console.error("Batch validation failed", errors);
} else {
  // process the valid chunks
  for (const chunk of chunks) {
    await processBatch(chunk);
  }
}
```

The chunking helper validates all entries first, returning structured `BatchValidationError` objects if any recipient, amount, or asset is invalid. If validation fails, no chunks are produced. Error messages are actionable but carefully avoid echoing sensitive values like amounts.

### Resuming an interrupted batch submission

`submitSequentialPayrollBatches()` (and `PayrollService#submitBatchPaymentsSafely()`)
accept an `onCheckpoint` callback that fires after every batch completes
successfully, and a `resumeToken` option to continue a submission that was
interrupted (process crash, network loss, manual cancellation) without
resubmitting already-completed batches.

```typescript
import { submitSequentialPayrollBatches } from "@zk-payroll/core";

let lastCheckpoint: string | undefined;

const result = await submitSequentialPayrollBatches(entries, submitBatch, {
  batchSize: 50,
  onCheckpoint: (resumeToken) => {
    lastCheckpoint = resumeToken;
    // Persist to disk / a queue / local storage so it survives a restart.
  },
});

// ...process crashes or is cancelled before completion...

const resumed = await submitSequentialPayrollBatches(entries, submitBatch, {
  batchSize: 50, // must match the original run
  resumeToken: lastCheckpoint,
});
```

A resume token is opaque and **privacy-safe**: it never contains recipient
addresses or payment amounts, only a non-reversible commitment hash of the
batch entries plus batch/item counters. Before skipping any batches, the SDK
independently re-derives that commitment from the `entries` passed to the
resumed call and rejects the token with an actionable `ValidationError` if:

- the entries collection has changed since the token was issued (different
  commitment hash),
- `batchSize` does not match the value used to create the token, or
- the token is malformed, corrupted, or references a batch index outside the
  current submission plan.

On failure or cancellation, `SafeBatchSubmissionResult.error.resumeToken` is
also populated (when at least one batch already succeeded), so callers that
don't wire up `onCheckpoint` can still resume from the returned error.

## Destination validation extension point

Host applications can register a custom destination validator to add
organizational rules — allowlists, compliance holds, internal account
classification — on top of the built-in Stellar checks. The hook runs inside
`PayrollService` after built-in validation and before proof generation, so
blocked destinations never reach a submission.

```typescript
import { PayrollService } from "@zk-payroll/core";

// Register an organizational destination policy
PayrollService.setDestinationValidationHook((destination) => {
  if (isApprovedPayoutAccount(destination)) {
    return { ok: true, kind: "internal_treasury" };
  }
  // Reject with a stable code and sanitized message —
  // never echo the rejected destination value.
  return {
    ok: false,
    code: "COMPANY_DESTINATION_NOT_ALLOWED",
    message: "Destination is not on the approved payout list.",
  };
});

// Pre-flight check without submitting a payment
const result = await PayrollService.validateDestination(someDestination);
if (!result.ok) {
  console.error(result.code, result.message); // safe to log
}

// Restore built-in-only validation
PayrollService.resetDestinationValidationHook();
```

The gate fails closed: if the registered hook throws, the destination is
rejected with `DESTINATION_VALIDATION_UNAVAILABLE` and the fault detail is
discarded. Rejected values are never reflected in results, errors, progress
events, or logs — only stable codes and sanitized, actionable messages.

## Withholding configuration validation

`validateWithholdingConfig()` gates tax / statutory withholding rules before
they are applied to a payroll run. It returns an explicit result —
`{ ok: true, state: "validated", config, displayEmployeeId }` or
`{ ok: false, code, message, state }` — and never throws unless you call
`assertWithholdingConfig()`.

```typescript
import { PayrollService } from "@zk-payroll/core";

const result = PayrollService.validateWithholdingConfig(
  { employeeId: "emp-123456", method: "percentage", rate: 12.5 },
  { expectedEmployeeId: "emp-123456" }
);

if (!result.ok) {
  console.error(result.code, result.message); // safe to log: no identifiers, no amounts
} else {
  const { method, rate, rounding } = result.config; // normalized, ready to apply
}
```

The validator covers the payroll workflow's real failure states: a missing or
unsupported `method`; missing, negative, zero, out-of-range, or over-precise
percentage rates (`0 < rate <= 100`, with `maxRate` / `allowZeroRate` policy
knobs); missing, negative, zero, or malformed fixed amounts; a per-run cap that
contradicts the configured amount; unsupported rounding modes; empty
jurisdiction labels; and employee bindings that do not match the run
(`requireEmployeeId`, `expectedEmployeeId`).

Failure messages carry only stable codes, sanitized text, and a redacted
employee identifier (`emp***321`); configured amounts are always `[REDACTED]`
unless `includeAmounts: true` is set for internal debugging.
`validateBatchWithholdingConfigs()` aggregates per-entry issues with their
array indexes for per-employee rule sets, `assertWithholdingConfig()` throws a
typed `WithholdingConfigError` when a hard gate is needed, and
`PayrollService.validateWithholdingConfig()` exposes the same check as an
instance and static helper.

## Audit Grant Scope Reader

Read the **effective** audit access scope for an auditor, not just the scope that was last written to disk (`#497`). Auditors accumulate grants over time — a `read-only` window, a later `full-audit` grant, one that quietly expired, one an admin revoked. `readEffectiveAuditGrantScope()` folds every grant into one typed answer so a payroll workflow never hands departmental breakdowns to a stale grant, and never blocks a legitimate auditor because it read the wrong record.

- **Fail-Closed Scope Resolution**: Reports the widest scope among grants that are **live** at the reference time — a lapsed `full-audit` grant can never widen current access, and `scope` is `null` when nothing is live.
- **Typed Lifecycle State**: Per-grant `"active" | "expired" | "revoked"` plus an effective `"active" | "expired" | "revoked" | "none"` state, with expiry ranked above revocation so a lapsed grant stays recoverable.
- **Privacy Guaranteed**: The report is metadata-only — view-key tokens, secret keys, salaries, and employee records are never copied through, and unknown fields on the source record are dropped. Every message masks addresses (`GBS***JHR`) and is safe to log verbatim.
- **Actionable Errors**: Coded `ValidationError`s (`AUDIT_GRANT_SCOPE_INVALID`, `AUDIT_GRANT_LIFECYCLE_INVALID`, …) name the offending field path without echoing payloads or payroll values.

```typescript
import {
  readEffectiveAuditGrantScope,
  auditScopeSatisfies,
} from "@zk-payroll/core";

const report = readEffectiveAuditGrantScope(persistedGrants);

if (!report.allGranteesActive) {
  // Privacy-safe: grantee addresses are masked.
  console.warn(report.message);
  // e.g. "1 of 2 grantee(s) have no live audit access: GBS***JHR"
}

for (const entry of report.grantees) {
  console.log(entry.redactedGrantee, entry.scope, entry.state);
  // e.g. "GBS***JHR" "read-only" "active"

  // A null scope (lapsed or fully revoked) never satisfies a requirement.
  if (!auditScopeSatisfies(entry.scope, "full-audit")) {
    console.log(`Limited to ${entry.scope ?? "no access"} (${entry.state})`);
    continue;
  }

  // Safe to include departmental breakdowns for this reviewer.
  await buildSelectiveDisclosurePackage(entry.grants);
}
```

## Payroll Recipient Lock Status Reader

Expose whether a payout recipient is locked because of an active payroll execution (`#512`). This strengthens operational workflows by preventing duplicate payouts, race conditions, and double-settlement during in-flight batch execution while keeping private salary and employee data protected.

- **Privacy Guaranteed**: Private compensation and salary figures are never part of lock evaluations or messages. Recipient addresses and internal payroll identifiers are automatically masked (`GA2C...6E67`, `pay...-01`) for safe logging and UI display.
- **Contract & Offline Evaluation**: Query live on-chain lock status via `fetchRecipientLockStatus()` / `PayrollService#getRecipientLockStatus()`, or evaluate offline in-flight state via `evaluateRecipientLockStatus()` / `evaluateBatchRecipientLockStatus()`.
- **UI & Dashboard Safe**: Formatted labels (`formatRecipientLockStatus()`) provide single-line status summaries with status badges (`🔒 LOCKED` / `🔓 UNLOCKED`).

```typescript
import {
  fetchRecipientLockStatus,
  evaluateRecipientLockStatus,
  evaluateBatchRecipientLockStatus,
  formatRecipientLockStatus,
  isRecipientLocked,
  PayrollService,
} from "@zk-payroll/core";

// 1. Query on-chain lock status from contract
const status = await payrollService.getRecipientLockStatus(recipientAddress, employerAddress);

if (status.isLocked) {
  // Recipient is actively locked in an in-flight payroll run
  console.log(formatRecipientLockStatus(status));
  // e.g. "Recipient GA2C...6E67: 🔒 LOCKED (active_payroll_execution in run pay...-01 since 2026-09-29T12:00:00.000Z)"
} else {
  console.log("Safe to proceed with payout:", status.canReceivePayout);
}

// 2. Pure offline evaluation across active in-flight executions
const activeExecutions = [
  {
    payrollId: "batch-run-2024-09",
    status: "executing",
    recipients: ["GA2C5RFPE6GCKMY3Z4DC6NOURMDRYZ3UMDVQ4N5ACFBPQ4E3Y3376E67"],
    lockedAt: Date.now() - 10 * 60 * 1000,
  },
];

const evalStatus = evaluateRecipientLockStatus(recipientAddress, activeExecutions, {
  lockTimeoutMs: 60 * 60 * 1000, // 1 hour timeout
});

// 3. Batch evaluation for pre-flight payroll checks
const batchSummary = evaluateBatchRecipientLockStatus(
  ["GA2C...6E67", "GBBD...7WHF"],
  activeExecutions
);
console.log(`Checked ${batchSummary.totalChecked} recipients: ${batchSummary.lockedCount} locked.`);
```

## Payroll Draft Lock Inspection Helper

Inspect payroll draft lock readiness and operational lock state before submission or settlement (`#537`). Evaluates whether a draft can be safely locked, whether it is already locked or expired, whether any recipients are locked by in-flight active payroll executions, and whether draft checksums and authorizer requirements are met.

- **Privacy Guaranteed**: Salary amounts and employee compensation figures are never exposed in blocker messages, warnings, or summaries. Recipient addresses and draft labels are automatically masked (`GA2C...6E67`, `Eng...oll`).
- **Comprehensive Blocker Detection**: Validates empty drafts, duplicate recipients, expired locks, authorizer permissions, checksum integrity, and cross-checks in-flight active executions for recipient locks.
- **Fluent & Service Integration**: Available via `inspectDraftLock()`, `assertDraftLockable()`, `draftBuilder.inspectLock()`, or `PayrollService#inspectDraftLock()`.

```typescript
import {
  DraftBuilder,
  inspectDraftLock,
  assertDraftLockable,
  formatDraftLockInspectionSummary,
} from "@zk-payroll/core";

// 1. Build and inspect a draft before locking
const builder = new DraftBuilder(undefined, "March Payroll")
  .add({ recipientId: "GA2C5RFPE6GCKMY3Z4DC6NOURMDRYZ3UMDVQ4N5ACFBPQ4E3Y3376E67", amount: "1000", asset: "native" })
  .add({ recipientId: "GBBDU6DDT5I7VO6JCT262L7X3T32NZZ6XUMG575U5K7F5T27YJ3W7WHF", amount: "2500", asset: "native" });

const inspection = builder.inspectLock({
  activeExecutions: inFlightRuns,
  authorizer: "GADMIN...",
  allowedAuthorizers: ["GADMIN..."],
});

console.log(inspection.summary);
// e.g. "Draft (Mar...oll): ✅ LOCK READY | 2 entries | 2 recipients | assets: native"

if (!inspection.canLock) {
  // Actionable, privacy-safe blockers
  for (const blocker of inspection.blockers) {
    console.error(`[${blocker.code}] ${blocker.message}`);
  }
} else {
  // Safe to lock and submit
  builder.assertLockable();
}
```

## Approval snapshot freshness checks

Use approval snapshot freshness helpers to reject approval snapshots that are
stale or expired before execution. Checks use explicit stale and maximum-age
thresholds, a small clock-skew tolerance, and structured results that never
expose draft entries, recipients, or salary amounts:

```typescript
import {
  createApprovalSnapshot,
  evaluateApprovalSnapshotFreshness,
  validateApprovalSnapshotFreshness,
  assertApprovalSnapshotFresh,
} from "@zk-payroll/core";

const snapshot = createApprovalSnapshot(draft, approver);
const freshness = evaluateApprovalSnapshotFreshness(snapshot, {
  maxAgeMs: 24 * 60 * 60 * 1000,
  staleAfterMs: 60 * 60 * 1000,
});

if (freshness.status === "expired") {
  // Re-approve the draft before execution.
}

const validation = validateApprovalSnapshotFreshness(snapshot);
if (validation.isValid) {
  assertApprovalSnapshotFresh(snapshot);
}
```

`validateApprovalSnapshotFreshness()` accumulates every metadata and option
issue, reports stale snapshots as warnings and expired snapshots as errors, and
never echoes sensitive payroll data. `assertApprovalSnapshotFresh()` throws a
privacy-safe `ApprovalSnapshotFreshnessError` when the snapshot is not fresh.
See [Approval snapshot freshness checks](packages/core/docs/approval-snapshot-freshness.md)
for statuses, defaults, boundaries, validation rules, and error codes.

## Payroll schedule timezone handling

Resolve and validate payroll schedules configured in local IANA timezones while
keeping canonical payroll periods and cycle bounds on UTC boundaries. Daylight
saving gaps and overlaps are rejected by default, with explicit opt-in
resolution policies:

```typescript
import {
  normalizePayrollScheduleWithTimezone,
  resolvePayrollLocalDateTime,
  validatePayrollScheduleTimezone,
} from "@zk-payroll/core";

const resolution = resolvePayrollLocalDateTime(
  { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
  "America/New_York"
);
resolution.timestamp; // UTC instant for 09:30 local time

const schedule = normalizePayrollScheduleWithTimezone({
  localDateTime: { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
  timezone: "America/New_York",
  periodLabel: "2026-09",
});

const validation = validatePayrollScheduleTimezone({
  localDateTime: { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
  timezone: "America/New_York",
});
if (!validation.isValid) {
  console.error(validation.errors.join("; "));
}
```

`resolvePayrollLocalDateTime()` rejects ambiguous fall-back times and
nonexistent spring-forward times with `PayrollTimezoneBoundaryError` unless
`ambiguousTime: "earlier" | "later"` or `nonexistentTime: "shift_forward"` is
set. `normalizePayrollScheduleWithTimezone()` resolves local wall-clock
execution times before normalization, while `validatePayrollScheduleTimezone()`
accumulates field and option issues, warns on deterministic DST resolution, and
supports `strict` mode. See
[Payroll schedule timezone handling](packages/core/docs/payroll-schedule-timezone.md)
for resolution rules, validation codes, and privacy guarantees.

## SDK Blocked Execution Diagnostics

Pure, privacy-safe diagnostics engine for identifying, categorizing, and explaining why a payroll execution is blocked prior to on-chain submission (`#605`).

- **Zero Information Leakage**: Never exposes individual compensation numbers, private keys, or unmasked recipient credentials. Only aggregate totals, masked identifiers (`GA2C...6E67`, `EMP***1`), and operational metadata are emitted.
- **Comprehensive Blocker Detection**: Evaluates treasury reserves & buffers, ZK proof freshness and verification, contract pause states, batch capacity limits, approval governance, wallet rotation cooldowns, recipient eligibility, and session auth nonces.
- **Actionable Remediation**: Every blocker and warning provides a structured remediation with action types (`fund_treasury`, `generate_proof`, `split_batch`, `reauthenticate`, `resolve_recipients`, etc.) and suggested resolution steps.
- **Fluent & Service Integration**: Available via `diagnoseBlockedExecution()`, `assertCanExecute()`, `formatBlockedExecutionReport()`, or `PayrollService#diagnoseBlockedExecution()`.

```typescript
import {
  diagnoseBlockedExecution,
  assertCanExecute,
  formatBlockedExecutionReport,
} from "@zk-payroll/core";

const report = diagnoseBlockedExecution({
  runId: "run_001",
  totalAmount: 50_000,
  treasuryBalance: 20_000, // Shortfall: $30,000
  hasProof: false,         // Missing ZK proof
});

console.log(formatBlockedExecutionReport(report));

if (report.isBlocked) {
  console.log(`Execution blocked by ${report.blockerCount} issue(s):`);
  for (const blocker of report.blockers) {
    console.log(`[${blocker.code}] ${blocker.message}`);
    console.log(` -> Action: ${blocker.remediation.label} (${blocker.remediation.suggestedAction})`);
  }
} else {
  assertCanExecute(report);
}
```

## Event Stream Deduplication

The SDK provides deduplication helpers to prevent processing the same payroll event more than once. This strengthens payroll workflows while keeping private salary and employee data protected.

```typescript
import { detectDuplicates, formatDeduplicationSummary } from "@zk-payroll/core";

// Detect duplicate entries in a payroll batch
const entries = [
  { recipient: "GA1...", amount: 1000n, asset: "native" },
  { recipient: "GB2...", amount: 2000n, asset: "native" },
  { recipient: "GA1...", amount: 1000n, asset: "native" }, // Duplicate
];

const result = detectDuplicates(entries);
if (result.hasDuplicates) {
  console.log(formatDeduplicationSummary(result));
  // Output: "Duplicate recipient: GA1... at indices [0, 2]"
}
```

The deduplication helper:
- Validates input data and configuration before processing
- Provides privacy-safe error messages that don't expose sensitive payroll values
- Supports configurable deduplication keys (recipient, amount, asset)
- Returns detailed duplicate information for debugging without revealing full addresses or amounts

## Duplicate employee record validation

`PayrollRequestBuilder` rejects payroll requests that reference the same
employee more than once, catching accidental re-submissions and duplicated rows
before a request is created. Detection is case-insensitive by default and
messages expose only a masked identifier (`EMP***001`) — never the full
employee ID.

```typescript
import { PayrollRequestBuilder, detectDuplicateEmployeeRecords } from "@zk-payroll/core";

const builder = new PayrollRequestBuilder()
  .add({ recipient: "GA1...", amount: 1000n, asset: "native", employeeId: "EMP-001" })
  .add({ recipient: "GB2...", amount: 2000n, asset: "native", employeeId: "emp-001" });

// Inspect without building — returns a structured, privacy-safe report.
const report = builder.validate();
// report.errors[0].code === "DUPLICATE_EMPLOYEE_ID"

// build() throws when duplicates are present, naming only the masked id.
builder.build(); // Error: ... Duplicate employee record "EMP***001" (also at index 0)

// Or scan a plain list of records directly.
detectDuplicateEmployeeRecords([{ employeeId: "EMP-001" }, { employeeId: "EMP-001" }]);
```

Entries without an `employeeId` are ignored, so existing request flows are
unaffected.

## Configurable SDK logging

Host applications can route SDK diagnostics into their own logger. All log
context is redacted before it reaches the host, so sensitive payroll values
never leak into application logs.

```typescript
import { setSdkLogger, createConsoleLogger, resetSdkLogger } from "@zk-payroll/core";

// Forward SDK logs to your own pipeline…
setSdkLogger((entry) => myLogger[entry.level](entry.event, entry.context));
// …or bridge to the console, or silence the SDK entirely (the default).
setSdkLogger(createConsoleLogger());
resetSdkLogger();
```

Per-instance `SdkLogger` injection (`new PayrollService(..., logger)`) keeps
working; `setSdkLogger()` additionally configures the process-wide default.

## Payroll completion polling

`pollPayrollCompletion()` / `waitForPayrollRunCompletion()` provide bounded
polling with cancellation support for long-running payrolls. Timeouts throw a
`ContractExecutionError` (`TRANSACTION_TIMEOUT`) whose message never echoes
status values.

```typescript
import { pollPayrollCompletion, waitForPayrollRunCompletion } from "@zk-payroll/core";

const controller = new AbortController();
const { value } = await waitForPayrollRunCompletion(() => fetchRunStatus(runId), {
  timeoutMs: 90_000,
  intervalMs: 2_000,
  signal: controller.signal, // abort when the user navigates away
});
```

## Transaction fee estimation

Estimate what a Soroban transaction will cost **before** it is signed or
submitted. `TransactionFeeEstimator` wraps RPC simulation and returns a
privacy-safe `TransactionFeeEstimate` — base fee, Soroban resource fee, an
optional safety buffer, and a human-readable breakdown — never recipient
addresses, amounts, or proofs.

```typescript
import {
  TransactionFeeEstimator,
  estimatePreparedTransactionFee,
} from "@zk-payroll/core";

const estimator = new TransactionFeeEstimator(server, { bufferBps: 1_000 }); // +10%

// Build the unsigned transaction first — no signing, no submission.
const prepared = await contractWrapper.buildPrivatePayInvocation(
  recipient,
  amount,
  asset,
  proof,
  sourcePublicKey
);

// Option A: simulate an unsigned transaction
const estimate = await estimator.estimate(prepared.transaction);

// Option B: reuse the simulation already performed while building (no extra RPC)
const same = estimatePreparedTransactionFee(prepared.transaction, { bufferBps: 1_000 });

console.log(estimate.totalFee, estimate.breakdown);
// "Base: 100, Resource: 1234, Buffer: 133, Total: 1467 stroops"
```

`PayrollContractWrapper.estimatePrivatePayFee(recipient, amount, asset, proof,
sourcePublicKey, network?, options?)` is the payroll-specific wrapper: it builds
and simulates a `private_pay` invocation without a signer and without
broadcasting, then returns the exact fee the assembled transaction would carry.
Fee-estimation failures are typed and sanitized — a `ValidationError` for
non-Soroban/empty transactions and a `ContractExecutionError` with
`SIMULATION_FAILED` for rejected simulations — and never echo rejected
destination, amount, or proof values.

## Transaction fee ceiling

Gate an estimate against an explicit maximum **before** anything is signed or
submitted. Pass `feeCeiling` (stroops) to any estimation entry point — the
cap is applied to the total the transaction would actually carry, including
the safety buffer — or run the validator yourself for a non-throwing
pre-flight check.

```typescript
import { validateFeeCeiling, TransactionFeeCeilingError } from "@zk-payroll/core";

// Fail fast when the simulated total (base + resource + buffer) is too expensive:
const estimate = await contractWrapper.estimatePrivatePayFee(
  recipient,
  amount,
  asset,
  proof,
  sourcePublicKey,
  undefined,
  { bufferBps: 1_000, feeCeiling: 5_000n } // throws TransactionFeeCeilingError
);

// Or check without throwing:
const check = validateFeeCeiling(estimate.totalFee, 5_000n, { warnBps: 8_000 });
if (!check.ok) {
  console.error(check.code, check.message); // safe to log
} else if (check.state === "approaching_ceiling") {
  console.warn(check.warning); // 80%+ of the ceiling already committed
}
```

`validateFeeCeiling()` returns `{ ok: true, state, fee, ceiling, headroom,
utilizationBps, warning }` or `{ ok: false, state, code, message }`. States
are `within_ceiling`, `approaching_ceiling` (default ≥ 80% of the ceiling,
tunable via `warnBps`, `0` disables), `exceeds_ceiling`, and `invalid`
(malformed fee, non-positive ceiling, or an out-of-range `warnBps`).
`assertFeeWithinCeiling()` throws a typed `TransactionFeeCeilingError`,
`validateTransactionFeeCeiling()` applies the same gate to a
`TransactionFeeEstimate`, and `isFeeWithinCeiling()` is the boolean shortcut.
Messages carry fee figures and an optional operation label only — never
recipients, payroll amounts, or proofs — and a malformed `feeCeiling` option
surfaces as a `ValidationError` (`FEE_ESTIMATION_INVALID_CEILING`).

## Request identifier propagation

Pass a `requestId` to correlate one payroll operation across transaction
confirmation polling, emitted events, error messages, network timing records
and outbound HTTP artifact requests.

```typescript
import { RunIdentifier, TransactionWatcher, timeAxiosRequest } from "@zk-payroll/core";

const runId = RunIdentifier.generate();
const requestId = RunIdentifier.generateCorrelationId(runId, "private_pay");

const watcher = new TransactionWatcher(server);
watcher.on("timeout", ({ txHash, requestId }) => log.warn({ txHash, requestId }));
await watcher.waitForConfirmation(txHash, { requestId });

// HTTP(S) requests carry it as an `X-Request-Id` header and on their timing record
const { timing } = await timeAxiosRequest({ url: artifactUrl }, onTiming, requestId);
```

- `polling`, `confirmed`, `timeout` and `cancelled` events, the
  `ConfirmationResult`, and failure/timeout/cancellation error messages all
  include the `requestId`.
- With `installAxiosTiming()`, an `X-Request-Id` header already set on a
  request is recorded on its timing record.
- IDs must be 1–128 characters of letters, digits, `.`, `_`, `:` or `-`
  (all `RunIdentifier` formats and UUIDs qualify). Anything else throws a
  `ValidationError` with code `INVALID_REQUEST_ID` **before** any network
  call, and the error never echoes the rejected value — so free-form text
  such as names or salary amounts can't leak into logs or telemetry.

Run IDs supplied by an external system should be canonicalized with
`normalizeRunId(runId)` before being used as cache or recovery state keys;
this accepts both `run_<hex>` and bare hex, trims whitespace, lowercases hex,
and throws a value-free `ValidationError` for malformed input. To isolate runs
per employer, generate with `RunIdentifier.generate(employer)` or migrate
existing IDs with `scopeRunIdToEmployer(runId, employer)`; scoped IDs use the
form `run_emp_<16 hex>_<64 hex>` and strict lookups use
`normalizeRunIdForEmployer(runId, employer)`. See
[Payroll run identifiers](packages/core/docs/payroll-run-identifiers.md) for
the full format, failure and compatibility behavior.

For settlement receipts, pass a `ReceiptReplayGuard` to
`verifyPayrollReceipt()` to reject duplicate receipts or reused transaction
hashes. See [Settlement receipt replay protection](packages/core/docs/settlement-receipt-replay.md).

For draft updates and multi-signature authorization, the SDK invalidates approvals
when post-approval edits or expiration occur without exposing payroll data. Hardened
lifecycle state transitions enforce terminal immutability for executed runs and
optimistic concurrency versioning. See [Payroll approval invalidation](packages/core/docs/approval-invalidation.md).

Before synthesizing ZK proofs, witness inputs undergo boundary and credential checks
with state machine guarantees protecting against finalized run submissions. See
[Proof input validation and lifecycle state handling](packages/core/docs/proof-input-validation.md).


## Auditor grant expiry validation

Validate grant expiry descriptors before rendering audit dashboards or gating
access. Validation accumulates every issue, returns normalized timestamps and
status, and never echoes auditor identifiers or payroll values:

```typescript
import {
  validateAuditorGrantExpiry,
  assertAuditorGrantActive,
  AuditorGrantExpiredError,
} from "@zk-payroll/core";

const result = validateAuditorGrantExpiry({
  auditorId: auditorId,
  grantedAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2027-01-01T00:00:00.000Z",
});

if (!result.isValid) {
  console.error(result.issues.map((issue) => issue.message).join("; "));
} else {
  assertAuditorGrantActive({ auditorId, expiresAt: result.normalized.expiresAtMs });
}
```

`assertAuditorGrantActive()` throws a privacy-safe `AuditorGrantExpiredError`
whose message contains only a redacted auditor identifier and the bounded
expiry timestamp. Versioned state transitions and the full status/retention
contract are described in [Auditor grant expiry](./docs/auditor-grant-expiry.md).

## Payout batch retry errors

Retry failures expose stable codes and canonical operator messages through
`getPayoutBatchRetryStateErrorMessage()` and
`formatPayoutBatchRetryStateError()`. Raw processor text, amounts, and
recipients are never echoed. See
[Payout batch retry errors](./docs/payout-batch-retry-errors.md).

## Beneficiary change verification

Changing an employee payout destination is a two-step workflow: request the
change with a caller-minted, time-boxed token, then present that token back
before expiry. Reviews carry masked destination previews only, never the raw
addresses.

```typescript
import {
  requestBeneficiaryChange,
  verifyBeneficiaryChange,
  BeneficiaryChangeStateManager,
} from "@zk-payroll/core";

const requested = requestBeneficiaryChange({
  requestId: "beneficiary-change-42",
  employeeId: "EMP-001",
  currentDestination: currentPayoutAddress,
  proposedDestination: newPayoutAddress,
  verificationToken: serverMintedToken,
  expiresAt: Date.now() + 15 * 60 * 1000,
});

if (requested.ok) {
  const verified = verifyBeneficiaryChange(requested.request, presentedToken, Date.now());
  // Apply the change only when verified.ok is true.
}
```

For persisted or multi-operator flows, `BeneficiaryChangeStateManager` records
hash-chained revisions, rejects duplicate request ids, consumes a request
exactly once, locks after repeated wrong tokens, and distinguishes `pending`,
`verified`, `applied`, `expired`, and `locked` states. See
[Beneficiary change verification](packages/core/docs/beneficiary-change-verification.md)
for the lifecycle, error codes, and privacy guarantees.

## Payout batch retry state

`PayoutBatchRetryStateManager` hardens retries of partially settled payout
batches with optimistic concurrency, bounded retry attempts, immutable settled
items, and a hash-chained revision history:

```typescript
import { PayoutBatchRetryStateManager } from "@zk-payroll/core";

const retries = new PayoutBatchRetryStateManager();
retries.initializeBatch("batch-42", failedItemIds, { updatedBy: "operator-1" });
retries.update({
  batchId: "batch-42",
  expectedVersion: 1,
  targetStatus: "retrying",
  updatedBy: "operator-2",
  settledItemIds: ["payout-7"],
});
```

Stale writes, retry payloads that still contain settled payouts, and updates to
closed batches are rejected with a typed `PayoutBatchRetryStateError`.

Use `validatePayoutBatchRetryUpdate()` when a form or recovery tool should
collect failures instead of catching exceptions, and
`validatePayoutBatchRetryState()` before trusting a persisted snapshot. Both
return structured issues; `assertValidPayoutBatchRetryUpdate()` and
`assertValidPayoutBatchRetryState()` remain available for exception-based
callers.

See [Payout batch retries](packages/core/docs/payout-batch-retries.md) for the
lifecycle, attempt and item-set rules, error codes, clock boundaries, and
privacy guarantees.

## Payroll run summaries

`createExecutionSummary()` builds the normalized summary; pair it with
`formatPayrollRunSummary()` (human-readable text for notifications and audits)
or `toPayrollRunDashboardView()` (JSON-safe view with counts, success rate,
and timing for dashboards). Recipient addresses are truncated by default and
are only revealed in full with explicit `fullRecipients: true` in authorized
audit contexts.

```typescript
import { createExecutionSummary, formatPayrollRunSummary } from "@zk-payroll/core";

const summary = createExecutionSummary(outcomes, durationMs);
console.log(formatPayrollRunSummary(summary));
```

## Payroll command serialization

`encodePayrollCommandEntry()` / `encodePayrollRequest()` serialize payroll
command payloads to the versioned binary wire format (tags `0x05`/`0x06`),
validating entries against contract expectations (non-empty recipient,
positive amount, non-empty asset) at encode time so incompatible requests
fail fast with a clear `SerializationError` instead of an opaque on-chain
revert.

```typescript
import { encodePayrollRequest, decodePayrollRequest } from "@zk-payroll/core";

const bytes = encodePayrollRequest(request);
const roundTripped = decodePayrollRequest(bytes);
```

`validateSettlementReceipt()` validates settlement receipts produced after
payroll finalization before they enter reconciliation or archival flows. It
checks the receipt and payroll identifiers, settled status, transaction
reference, and metadata digest — returning an explicit result with a stable
error code and a sanitized, actionable message that never echoes rejected
values. The display receipt ID in the result is redacted for safe logging.

## Payroll run amendments

The SDK provides `createPayrollRunAmendment`, `inspectPayrollRunAmendment`, `validatePayrollRunAmendment`, and `authorizePayrollRunAmendment` to support controlled, privacy-preserving modifications to active payroll runs before settlement:

- **Create & Diff**: Compares existing and proposed commitments, deriving deterministic diffs (`added`, `removed`, `modified`) and aggregate inspection summaries.
- **Privacy Guarantees**: Raw compensation amounts and recipient addresses are masked in public descriptions and omitted from validation error messages. Reasons are restricted to lowercase operational codes (e.g. `retroactive_adjustment`, `hours_correction`) to prevent accidental PII/salary leakage.
- **Authorization Lifecycle**: Enforces authorizer role checks, positive revision increments, duplicate recipient detection, and terminal state safeguards.

```typescript
import {
  createPayrollRunAmendment,
  inspectPayrollRunAmendment,
  validatePayrollRunAmendment,
  authorizePayrollRunAmendment,
} from "@zk-payroll/core";

// 1. Create a proposed amendment run with calculated diffs
const amendment = createPayrollRunAmendment({
  payrollId: "pay-2026-09-01",
  revision: 2,
  authorizer: "GADMIN...",
  reason: "retroactive_adjustment",
  currentCommitments: [{ recipient: "G_ALICE...", amount: 5000n, asset: "USDC" }],
  proposedCommitments: [{ recipient: "G_ALICE...", amount: 5500n, asset: "USDC" }],
});

// 2. Inspect aggregate diffs and risk level (privacy-safe, no exposed salary data)
const inspection = inspectPayrollRunAmendment(amendment);
console.log(inspection.redactedDescription);
// "Amendment (rev 2) for payroll pay...-01: 0 added, 1 modified, 0 removed across asset(s) USDC."

// 3. Validate against operational constraints and allowed signers
const validation = validatePayrollRunAmendment(amendment, {
  allowedAuthorizers: ["GADMIN..."],
  currentPayrollStatus: "draft",
});

if (validation.ok) {
  // 4. Authorize for contract submission
  const authorized = authorizePayrollRunAmendment(amendment, "GADMIN...");
}
```
..

## Signed payroll instruction builder

### Payroll owner transfer safety

The authorization role-transfer helper bounds nominee acceptance windows to 5 minutes–30 days and requires valid signer addresses and safe epoch-millisecond timestamps. Transfer reasons are restricted to short lowercase operational codes; free text is rejected so employee or compensation details cannot leak through transfer summaries or errors. Treat `finalized` as the signal to submit the contract role assignment; `pending`, `accepted`, cancelled, and expired proposals must not change the on-chain owner.

`SignedPayrollInstructionBuilder` composes a payroll request, deterministically
serializes it (the same encoder used for on-chain command payloads), and
produces a signed, auditable instruction — independent of transaction
assembly and submission. It's the right building block when a payroll
instruction needs to be authorized, persisted, or handed to an approver
*before* a Soroban transaction exists.

```typescript
import {
  SignedPayrollInstructionBuilder,
  KeypairInstructionSigner,
  verifySignedPayrollInstruction,
  describeSignedPayrollInstruction,
} from "@zk-payroll/core";

const instruction = await new SignedPayrollInstructionBuilder()
  .add({ recipient: "GABC...", amount: 1000n, asset: "native" })
  .withContext({ network: "testnet", contractId: "CABC..." })
  .sign(new KeypairInstructionSigner(employerKeypair));

// Safe to log or display — never contains recipient/amount values.
console.log(describeSignedPayrollInstruction(instruction));

// Independently verify integrity (unmodified since signing) and authenticity
// (the signature matches signerPublicKey) before acting on the instruction.
const check = await verifySignedPayrollInstruction(instruction);
if (!check.ok) {
  console.error(check.code, check.message); // safe to log
}
```

`sign()` throws a typed `PayrollInstructionError` for empty or invalid
entries, an unavailable signer, or a signing failure — messages carry only
stable codes and field/index references, never recipient, amount, or asset
values. Any object implementing `getPublicKey()` / `signPayload()` can be
used as the signer (`KeypairInstructionSigner` adapts a Stellar `Keypair`),
so hardware wallets, browser extensions, or KMS-backed signers work the same
way as backend keypairs.

## SDK / contract revision compatibility warnings

`checkConnectedContractCompatibility()` warns when the connected payroll
contract's revision falls outside the range this SDK version has been built
and tested against (`SDK_SUPPORTED_CONTRACT_REVISION_RANGE`). It's a
read-only, unsigned check — safe to run at startup or before a payroll run —
and never throws: RPC failures, an invalid contract ID, or a contract that
doesn't expose a revision method all resolve to `status: "unknown"` with a
stable code instead of crashing the workflow.

```typescript
import { checkConnectedContractCompatibility } from "@zk-payroll/core";

const warning = await checkConnectedContractCompatibility({ server, contractId });

if (!warning.compatible) {
  console.warn(warning.code, warning.message); // safe to log — no payroll values
}
```

States: `compatible`, `outdated` (contract revision below the SDK's minimum
— upgrade the contract or use an older SDK), `ahead` (contract revision
above the SDK's maximum — upgrade the SDK), and `unknown` (revision could
not be determined; treat as unverified rather than a hard failure). Only
integer revision numbers are read from or reported by this check — never
recipient, amount, or employee data.

Use `checkContractRevisionCompatibility(revision, range?)` directly when you
already have the revision (e.g. from your own contract read) and just need
the comparison, without an RPC round-trip.

## Explicit Operation Result Types

Instead of relying on thrown exceptions alone, `runSdkOperation()` returns an
explicit discriminated result: `{ ok: true, value }` on success and
`{ ok: false, error }` on failure. Failure results carry a stable error code,
a sanitized message, retryability classification, and actionable remediation
guidance — with sensitive payroll values (amounts, salaries, keys, recipients)
redacted before the result is ever returned.

```typescript
import { runSdkOperation, unwrapSdkOperationResult } from "@zk-payroll/core";

const result = await runSdkOperation(() => client.pay(params), {
  operation: "payroll_pay",
  validate: () => (params.amount > 0n ? { ok: true } : { ok: false, message: "Amount must be positive." }),
  onEvent: (event) => logger.info(event), // sanitized, safe to log
});

if (result.ok) {
  console.log("Correlation ID:", result.correlationId);
} else {
  console.error(result.error.code, result.error.message); // never contains payroll values
  console.error(result.error.remediation.action); // actionable next step
  console.error("Retryable:", result.error.retryable);
}

// Or throw on failure with a sanitized, typed error:
const value = unwrapSdkOperationResult(result);
```

`EmployeeLifecycleClient` methods (`create`, `suspend`, `reactivate`,
`offboard`) return the same explicit result shape, validate destinations
locally before any network call, and never throw for expected failures.

## Contract error remediation hints

`toUserFriendlyErrorWithGuidance()` combines the SDK's existing
`toUserFriendlyError()` message mapping with audience-specific "what do I do
now" guidance, so applications can surface an actionable next step alongside
any contract, wallet, network, or validation error without building their own
error-code lookup table.

```typescript
import { toUserFriendlyErrorWithGuidance } from "@zk-payroll/core";

try {
  await payroll.processPayment(params);
} catch (err) {
  const { friendlyMessage, remediation } = toUserFriendlyErrorWithGuidance(err);
  showToast(friendlyMessage, remediation.action);
  // remediation.selfServiceable tells you whether to show a "retry" action
  // or a "contact your administrator" action.
}
```

Guidance is tailored per audience via `RemediationAudience` (`"admin"`,
`"contributor"`, `"sdk-user"` (default), `"auditor"`) — the same error can
tell an SDK-integrating application to "contact your payroll administrator"
while telling an admin to "verify the calling account holds the required
contract role." Use `mapErrorToRemediation(error, audience)` directly (from
the same module) when you only need the guidance, not the friendly message.

Guidance text is static, curated copy keyed by stable error code — never
interpolated from the underlying error — so it cannot leak recipient
addresses, amounts, or other private payroll values even if the original
error message contains them. Unrecognized error codes always resolve to a
safe, generic fallback (`remediation.known === false`) instead of throwing.

## Zero-Knowledge Proof Generation

The SDK includes production-ready ZK proof generation using snarkjs:

```typescript
import { SnarkjsProofGenerator, MemoryCacheProvider } from "@zk-payroll/sdk";

// Configure circuit artifacts
const config = {
  wasmUrl: "https://cdn.example.com/payroll_circuit.wasm",
  zkeyUrl: "https://cdn.example.com/payroll_circuit.zkey",
  artifactCacheTTL: 86400, // 24 hours
};

// Create generator with caching
const cache = new MemoryCacheProvider<string>();
const generator = new SnarkjsProofGenerator(config, cache);

// Generate proof
const witness = {
  recipient: "GDZQHV...",
  amount: 1000000n,
  nullifier: 123456789n,
  secret: 987654321n,
};

const proof = await generator.generateProof(witness);
```

See [ZK Proof Generation Guide](./docs/ZK_PROOF_GENERATION.md) for detailed documentation.

## Testing

The SDK includes a powerful mock testing environment for writing unit tests:

```typescript
import { MockContractEnvironment, MockPayrollContract } from "@zk-payroll/sdk";

const mockEnv = new MockContractEnvironment();
mockEnv.expectInvoke("deposit").toReturn("tx_hash_123");

const mockContract = new MockPayrollContract(mockEnv);
const txHash = await mockContract.deposit(1000n);
```

See the [Testing Guide](docs/TESTING.md) for complete documentation.

## Typed Contract Clients

The SDK provides typed client wrappers for the core ZK Payroll contracts. Each client exposes typed methods that encode arguments and decode responses automatically.

### PayrollRegistryClient

```typescript
import { PayrollRegistryClient, rpc } from "@zk-payroll/sdk";

const server = new rpc.Server("https://soroban-testnet.stellar.org");
const client = new PayrollRegistryClient(server, "CCONTRACT_ID...");

// Register a payroll relationship
await client.register(
  { employer: "G...", employee: "G...", salary: 1000n, token: "C...", metadata: "engineering" },
  signer
);

// Query a registry entry
const entry = await client.getRegistry("G...", "G...", signer);
console.log(entry.salary, entry.active);

// List employees
const employees = await client.getEmployees("G...", 0, 10, signer);

// Check if a registry exists
const exists = await client.registryExists("G...", "G...", signer);
```

### SalaryCommitmentClient

```typescript
import { SalaryCommitmentClient } from "@zk-payroll/sdk";

const client = new SalaryCommitmentClient(server, "CCONTRACT_ID...");

// Commit to a salary amount (hidden via hash)
await client.commit(
  { employer: "G...", employee: "G...", commitmentHash: "abcd...", cycleId: 1n },
  signer
);

// Retrieve a commitment
const commitment = await client.getCommitment("G...", "G...", 1n, signer);

// Batch commit multiple salaries
await client.batchCommit(
  "G...",
  [
    { employee: "G...1", commitmentHash: "abcd", cycleId: 1n },
    { employee: "G...2", commitmentHash: "ef01", cycleId: 1n },
  ],
  signer
);

// Verify a commitment against a ZK proof
const isValid = await client.verifyCommitment("G...", "G...", 1n, proof, signer);

// Reveal the actual salary
await client.revealSalary("G...", "G...", 1n, 1000n, signer);
```

### ProofVerifierClient

```typescript
import { ProofVerifierClient } from "@zk-payroll/sdk";

const client = new ProofVerifierClient(server, "CCONTRACT_ID...");

// Verify a ZK proof on-chain
const valid = await client.verify(
  {
    pi_a: ["1", "2"],
    pi_b: [
      ["3", "4"],
      ["5", "6"],
    ],
    pi_c: ["7", "8"],
    publicSignals: ["sig1"],
  },
  ["input1"],
  1, // verification key ID
  signer
);

// Add a new verification key
const vkId = await client.addVerificationKey("aabbcc...", "groth16 key", signer);

// Get active verification key
const activeId = await client.getActiveVerificationKeyId(signer);

// Get verification key info
const info = await client.getVerificationKeyInfo(1, signer);
```

### PaymentExecutorClient

```typescript
import { PaymentExecutorClient } from "@zk-payroll/sdk";

const client = new PaymentExecutorClient(server, "CCONTRACT_ID...");

// Execute an immediate payment
const result = await client.execute(
  { recipient: "G...", amount: 1000n, asset: "C...", memo: "salary" },
  signer
);
console.log("Transaction:", result.txHash);

// Schedule a future payment
const scheduled = await client.schedule(
  { recipient: "G...", amount: 500n, asset: "C...", executeAt: 1700000000, memo: "bonus" },
  signer
);
console.log("Payment ID:", scheduled.paymentId);

// Cancel a scheduled payment with an optional reason code
await client.cancel(scheduled.paymentId, signer, "insufficient_funds");

// Get pending payments
const payments = await client.getPendingPayments("G...", 0n, 20, signer);
```

### PreflightClient

Expose the contract preflight response as typed, actionable execution blockers. This strengthens a practical payroll workflow while keeping private salary and employee data protected.

```typescript
import { PreflightClient } from "@zk-payroll/sdk";

const client = new PreflightClient(server, "CCONTRACT_ID...");

// Validate an execution via dry-run simulation
const result = await client.preflightExecute(
  { recipient: "G...", amount: 1000n, asset: "native", memo: "salary" },
  signer.publicKey() // Can check without signing
);

if (!result.canProceed) {
  console.error("Dry run failed:", result.findings);
} else {
  console.log("Safe to execute!");
}
```

### AuditHoldClient

Query and release compliance holds. Release authorization is validated locally
before any network call, and the authorization token and hold notes are never
exposed in errors or dashboard-facing output.

```typescript
import { AuditHoldClient } from "@zk-payroll/sdk";

### Employer Onboarding Readiness

Before starting an employer payroll workflow, use `checkEmployerReadiness` to verify the employer
address and signer match, the RPC and payroll contract are available, and the employer account
exists on the selected network. The check is read-only and returns fixed diagnostic messages; it
does not include signer errors, addresses, balances, employee data, or salary values in its result.

```typescript
import { checkEmployerReadiness } from "@zk-payroll/sdk";

const readiness = await checkEmployerReadiness({
  config: clientConfig,
  employerAddress,
  signer,
});

if (!readiness.canProceed) {
  for (const check of readiness.checks) {
    console.error(`[${check.code}] ${check.message}`);
  }
  throw new Error(`Employer readiness status: ${readiness.status}`);
}

// Continue with employer onboarding or PayrollService setup.
```

If the employer account is missing, create and fund it on the configured network. A `ready`
result confirms account existence and setup checks; it does not read account balances or guarantee
that the employer has enough XLM for transaction fees or enough of the payment asset for a payroll
run.

## Multi-Asset Support

// Check a hold's status (malformed responses parse to state: "unknown", fail closed)
const hold = await client.getAuditHoldStatus("hold-1", signer);

// Release a hold once compliance clears it
const release = await client.releaseAuditHold(
  {
    holdId: "hold-1",
    releasedBy: "G...",
    authorizationToken: process.env.HOLD_RELEASE_TOKEN!,
    releaseReason: "KYC review completed",
  },
  signer
);
console.log(release.explanation); // dashboards-safe summary
```

## Environment Variables

The SDK and its examples read configuration from environment variables so that
contracts, RPC endpoints, and circuit artifacts can be swapped per environment
without code changes. Never commit secrets (private keys) to version control.

| Variable | Required | Default | Description |
|---|---|---|---|
| `STELLAR_RPC_URL` / `SOROBAN_RPC_URL` | No | `https://soroban-testnet.stellar.org` | Soroban RPC endpoint for contract calls |
| `PAYROLL_CONTRACT_ID` / `CONTRACT_ID` | Yes for live calls | `""` | Deployed Payroll contract address (`C...`) |
| `REGISTRY_CONTRACT_ID` | No | — | PayrollRegistry contract address |
| `SALARY_COMMITMENT_CONTRACT_ID` | No | — | SalaryCommitment contract address |
| `PROOF_VERIFIER_CONTRACT_ID` | No | — | ProofVerifier contract address |
| `PAYMENT_EXECUTOR_CONTRACT_ID` | No | — | PaymentExecutor contract address |
| `WASM_URL` | No* | — | URL or local path to the circuit `.wasm` artifact |
| `ZKEY_URL` | No* | — | URL or local path to the proving key `.zkey` artifact |
| `NETWORK_PASSPHRASE` / `STELLAR_NETWORK` | No | `Test SDF Network ; September 2015` | Stellar network passphrase (`testnet` / `mainnet`) |
| `SIGNER_SECRET` / `STELLAR_SECRET_KEY` | No | — | Secret key for local signing (use only in local dev / tests) |
| `ARTIFACT_CACHE_TTL` | No | `86400` | Cache TTL in seconds for proof artifacts |

\* Required when using `SnarkjsProofGenerator` for real proof generation.
See [Setup Guide](./docs/setup.md) for `.env` examples and local quick-start.

**Privacy note:** The SDK never logs `recipient`, `amount`, `witness`, or
`privateKey` values. Logging hooks receive `[redacted]` for those fields via
`redactSensitive` – even when `STELLAR_SECRET_KEY` is set, the secret is
excluded from logs, exports, telemetry, and events.

## Safe Credential and Payroll Data Handling

Applications interacting with private zero-knowledge payroll contracts handle highly sensitive assets: Stellar secret keys (`S...`), zero-knowledge witness secrets, private viewing keys, and confidential employee compensation amounts.

The SDK includes dedicated safeguards to prevent credentials and private payroll data from leaking into persistent logs, unencrypted storage, or public telemetry:

- **Runtime Credential Scanning**: `validateSafeCredentialUsage()` and `assertSafeCredentialUsage()` detect accidentally exposed secret seeds, private hex keys, seed phrases, and plaintext salaries before payloads are logged or transmitted.
- **Deep Sanitization for Persistence**: `sanitizeForPersistence()` deeply walks complex payloads and strips or masks credentials and salary records before database persistence or caching.
- **Safe Credential Masking**: `maskCredential()` partially masks secret seeds (e.g. `S****...****XYZ`) for safe administrative display without exposing the secret body.
- **Leak Auditing**: `SafeCredentialAuditor` tracks operations across batch jobs to guarantee no secret leakage occurred.

```typescript
import {
  validateSafeCredentialUsage,
  assertSafeCredentialUsage,
  sanitizeForPersistence,
  maskCredential,
  SafeCredentialAuditor,
} from "@zk-payroll/core";

// 1. Assert payload safety before logging or submitting
assertSafeCredentialUsage(payload, { context: "logging" });

// 2. Deeply sanitize before storing to database or local cache
const safeRecord = sanitizeForPersistence(payrollDraft, {
  removeSecrets: true,
  redactCompensation: true,
  maskIdentifiers: true,
});
await db.collection("payroll_drafts").insertOne(safeRecord);

// 3. Mask keys safely for audit or administrative logs
const displayKey = maskCredential(process.env.STELLAR_SECRET_KEY);
console.log(`Configured signer: ${displayKey}`);
```

For complete architectural patterns, threat models, and an incident response checklist, see the [Safe Credential Handling Guide](./docs/SAFE_CREDENTIAL_HANDLING.md).

## Documentation

- [Setup Guide](./docs/setup.md) - Environment variables and local development setup
- [Safe Credential Handling](./docs/SAFE_CREDENTIAL_HANDLING.md) - Best practices for protecting secret keys, viewing keys, and employee salary data
- [Troubleshooting Guide](./docs/TROUBLESHOOTING.md) - Fixes for common install, build, and test failures
- [API Reference](./docs/API.md) - Complete API documentation
- [Pagination Helpers](./docs/pagination.md) - Cursor- and offset-based pagination for payroll history and audit records
- [Audit Grant Scope Reader](./docs/audit-grant-scope.md) - Effective audit scope and lifecycle state for an auditor's grants
- [Auditor Grant Expiry](./docs/auditor-grant-expiry.md) - Expiry statuses, retention/purging, safe errors, and versioned grant state
- [Payout Batch Retry Errors](./docs/payout-batch-retry-errors.md) - Privacy-safe retry diagnostics and public formatting helpers
- [Payroll UX Helpers](./docs/payroll-ux-helpers.md) - Configurable logging, completion polling, run summaries, and command serialization
- [Cache Invalidation Helpers](./docs/CACHE_INVALIDATION.md) - Predictable event-driven and manual cache invalidation, key management, and staleness detection
- [Deterministic Test Fixtures](./docs/DETERMINISTIC_FIXTURES.md) - Reusable fixture builders and valid/invalid scenarios for batches, employees, transactions, proofs, and reconciliation
- [ZK Proof Generation](./docs/ZK_PROOF_GENERATION.md) - Detailed proof generation guide
- [Examples](./examples/README.md) - Runnable examples and setup steps

## Development

```bash
# 1. Clone and install
git clone https://github.com/your-org/zk-payroll-sdk.git
cd zk-payroll-sdk
npm install

# 2. Configure environment (copy and edit)
cp .env.example .env
# Edit .env with your RPC URL, contract IDs and artifact URLs

# 3. Build, typecheck, lint, and test
npm run build
npm run typecheck
npm run lint
npm test

# Or run via Turbo in the monorepo root
npm run build -w packages/core
npm run test -w packages/core
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [docs/setup.md](./docs/setup.md) for
full contributor workflow, pre-commit hooks, and troubleshooting.

---

## Treasury Balance Reservations & State Hardening (#880, #881, #882, #883)

The SDK provides immutable, versioned state management and safe error handling for treasury reservations:
- **State Machine**: Tracks reservation lifecycles (`ACTIVE` -> `COMMITTED` / `RELEASED` / `EXPIRED`) with cryptographic SHA-256 state hash chaining via `TreasuryReservationStateManager`.
- **Double-Spend Protection**: Idempotent commits and releases prevent overallocation and duplicate disbursements.
- **Safe Error Model**: `SafeTreasuryReservationError` guarantees corporate treasury reserves, individual payouts, and proprietary balances are never leaked.
- **Documentation**: See [`packages/core/docs/treasury-reservations.md`](packages/core/docs/treasury-reservations.md).

---

## Employer Role Changes & Administrative Access (#884, #885, #886, #888)

The SDK provides strongly-typed validation, hardened state handling, and privacy-preserving error handling for employer administrative roles:
- **Roles**: `EMPLOYER_ADMIN`, `PAYROLL_OPERATOR`, `AUDITOR`, `SIGNER`.
- **Validation**: Enforces valid Stellar public key formatting, role constraints, expiration horizons, and self-admin preservation via `validateEmployerRoleChange()` and `assertValidEmployerRoleChange()`.
- **Role State**: `EmployerRoleStateManager` stores immutable, SHA-256 hash-chained grant/revoke/transfer records with idempotency, revision checks, atomic transfers, last-admin protection, and scope integrity verification.
- **Safe Errors**: Structured error handling (`EmployerRoleError`) ensuring private employee identifiers and salary data are never exposed.
- **Documentation**: See [`packages/core/docs/employer-role-changes.md`](packages/core/docs/employer-role-changes.md).

## Salary Commitment Versions & State Hardening (#889, #890, #891, #892, #893)

The SDK tracks salary commitment versions (V1 Pedersen, V2 Poseidon bound, V3 multi-asset) throughout proof input handling:
- **Version State**: `SalaryCommitmentVersionStateManager` keeps immutable, SHA-256 hash-chained snapshots, allows same-or-newer versions only, and enforces single-use nullifiers.
- **Typed Validation**: `validateSalaryCommitmentVersion()` and `validateWitnessCommitmentVersion()` return typed results instead of leaking rejected values; assertion helpers are available for exception-based flows.
- **Witness Checks**: Version headers are validated before witness compilation and bound to proof input session integrity hashes.
- **Safe Errors**: `SalaryCommitmentVersionError` and `SalaryCommitmentVersionValidationError` provide actionable codes without exposing salaries, preimages, employees, nullifiers, or digests.
- **Documentation**: See [`packages/core/docs/salary-commitment-versions.md`](packages/core/docs/salary-commitment-versions.md).

## Payout Batch Retries (#902)

The SDK documents and enforces a single batch-level retry contract:

- **State machine**: Versioned transitions with optimistic concurrency, terminal `completed`/`exhausted` states, and a SHA-256 hash-chained history.
- **Bounded retries**: Attempt accounting, immutable `maxAttempts`, and settled-item protection prevent duplicate payouts.
- **Typed validation**: `validatePayoutBatchRetryUpdate()` and `validatePayoutBatchRetryState()` collect structured issues without throwing; `assert*` variants are available for fail-fast flows.
- **Safe errors**: `PayoutBatchRetryStateError` reports stable codes and actionable messages without exposing employee, recipient, salary, or free-text failure data.
- **Documentation**: See [`packages/core/docs/payout-batch-retries.md`](packages/core/docs/payout-batch-retries.md).

## Retention Policy Updates & Safe Validation (#909, #910, #911, #912)

The SDK provides hardened, privacy-preserving retention policy update handling:
- **Typed validation**: `validateRetentionPolicyUpdate()` and `validateRetentionPolicyState()` accumulate structural, compliance, statutory-floor, legal-hold, and timestamp issues without leaking sensitive values. Throwing `assert*` variants are available for fail-fast flows.
- **Safe errors**: `RetentionPolicyError` carries stable `retentionCode` values and structured `issues`. `formatRetentionPolicyError()` and `redactPolicyActorId()` produce actionable diagnostics without exposing salaries, employee identifiers, secrets, or full actor IDs.
- **State hardening**: `applyRetentionPolicyUpdate()` and `RetentionPolicyStateManager` enforce optimistic concurrency, hash-chained immutable revisions, statutory floor checks, and legal-hold protections.
- **Documentation**: See [`packages/core/docs/retention-policy-updates.md`](packages/core/docs/retention-policy-updates.md).

```typescript
import {
  validateRetentionPolicyUpdate,
  formatRetentionPolicyError,
} from "@zk-payroll/core";

const result = validateRetentionPolicyUpdate(currentPolicy, {
  policyId: "org-retention-default",
  expectedVersion: currentPolicy.version,
  retentionDays: 2555,
  updatedBy: "compliance-officer-01",
  updateReason: "Maintain 7-year statutory retention window",
});

if (!result.isValid) {
  console.error(formatRetentionPolicyError(result.issues));
}
```

## Partial Batch Failure Recovery & Payroll Period State Management

Maintains state consistency and safe error management across batch payouts and payroll periods:
- State consistency during partial batch failure recovery with test suite (`packages/core/src/batches/partialBatchFailure.ts`, `packages/core/tests/batches/partial-batch-failure.test.ts`)
- Strongly typed payroll period request validation logic (`packages/core/src/payroll/periodValidation.ts`)
- Safe custom error types with actionable messages for payroll periods (`packages/core/src/payroll/periodErrors.ts`)
- Payroll period state manager for transitions and queries (`packages/core/src/payroll/periodStateManager.ts`)

## Payroll Period Boundaries & Treasury Validation

Provides robust validation and documentation for payroll period boundaries and treasury reservations:
- Period boundary edge cases documentation and comprehensive test suite (`packages/core/docs/payroll-period-boundaries.md`, `packages/core/tests/payroll/payroll-period-boundaries.test.ts`)
- Employer role change documentation and edge cases (`packages/core/docs/employer-role-changes.md`)
- Strongly typed treasury reservation validation logic (`packages/core/src/treasury/reservationValidation.ts`)
