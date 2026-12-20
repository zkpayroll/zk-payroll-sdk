# Payroll Draft Locking Behavior

`@zk-payroll/core` provides TTL-bounded exclusive payroll draft locking, lock record/transition validation, and mutation guards (`packages/core/src/draft/draftLockManager.ts`).

## Lifecycle & Concurrency Semantics

1. **Acquire (`acquireLock`):** Grants an exclusive lock bound to a 64-hex SHA-256 `draftChecksum` and TTL in `[60_000 ms, 86_400_000 ms]`.
   - Rejects with `DRAFT_LOCK_HELD_BY_OTHER` if another actor holds an active, unexpired lock.
   - Rejects with `DRAFT_LOCK_CHECKSUM_MISMATCH` if the same actor tries to re-acquire with a different draft checksum while locked.
   - Automatically reclaims an expired lock.
2. **Renew (`renewLock`):** Extends `expiresAt` and increments `revision` for the active lock holder; rejects expired locks (`DRAFT_LOCK_EXPIRED`) and non-holders (`DRAFT_LOCK_HELD_BY_OTHER`).
3. **Mutation Guard (`assertDraftEditable`):** Throws `DRAFT_MUTATION_BLOCKED` while an active, unexpired lock exists; succeeds once released or expired.
4. **Release (`releaseLock`):** Transitions an active lock to `released` with `releasedAt`; only the lock holder may release unless `force: true` is passed for administrative recovery.

## Privacy Contract

- Every message in `DRAFT_LOCK_BEHAVIOR_MESSAGES` is static: `draftId`, `actorId`, `draftChecksum`, salary amounts, employee identifiers, and proofs are never echoed in error messages or error context.
- Forbidden sensitive fields (`salary`, `amount`, `recipient`, `employeeId`, `proof`, `secret`, `blindingFactor`, `commitment`, `nullifier`, `preimage`, `payroll`) are rejected with `SENSITIVE_DATA_NOT_ALLOWED`.

## Usage

```ts
import { PayrollDraftLockController } from "@zk-payroll/core";

const controller = new PayrollDraftLockController();
const lock = controller.acquireLock({
  draftId: "draft-2026-12",
  draftChecksum: "a".repeat(64),
  actorId: "operator-1",
  ttlMs: 10 * 60_000,
  reasonCode: "APPROVAL_REVIEW",
});

// Blocks edits while locked:
controller.assertDraftEditable("draft-2026-12"); // throws DRAFT_MUTATION_BLOCKED

controller.releaseLock({ draftId: lock.draftId, actorId: "operator-1" });
controller.assertDraftEditable("draft-2026-12"); // succeeds
```
