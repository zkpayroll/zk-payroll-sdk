/**
 * Reset approval state after a draft revision (#836).
 *
 * Success, rejection and boundary cases for resetApprovalStateForRevision and
 * ApprovalInvalidationStateManager.resetForRevision.
 */

import {
  ALLOWED_APPROVAL_STATE_TRANSITIONS,
  ApprovalInvalidationError,
  ApprovalInvalidationErrorCode,
  ApprovalInvalidationStateManager,
  createApprovalStateRecord,
  resetApprovalStateForRevision,
  transitionApprovalStateToInvalidated,
  verifyApprovalStateIntegrity,
} from "../../src/payroll/approvalInvalidation";

const NOW = 1_800_000_000_000;

function approvedAt(revision: number, overrides: Parameters<typeof createApprovalStateRecord>[0] = { draftId: "draft_836" }) {
  return createApprovalStateRecord({
    status: "approved",
    approvalCount: 2,
    requiredApprovalsCount: 2,
    expiresAtMs: NOW + 60_000,
    ...overrides,
    revision,
  });
}

describe("resetApprovalStateForRevision (#836)", () => {
  describe("success", () => {
    it("resets an approved state to a fresh draft for the new revision", () => {
      const state = approvedAt(1);
      const result = resetApprovalStateForRevision(state, 2, { now: NOW, invalidatedBy: "ops" })!;

      expect(result).toBeDefined();
      expect(result.previousState).toBe(state);
      expect(result.clearedApprovalsCount).toBe(2);
      expect(result.invalidatedPriorApproval).toBe(true);

      const next = result.nextState;
      expect(next.status).toBe("draft");
      expect(next.revision).toBe(2);
      expect(next.version).toBe(state.version + 1);
      expect(next.approvalCount).toBe(0);
      expect(next.requiredApprovalsCount).toBe(2); // quorum policy preserved
      expect(next.expiresAtMs).toBeNull(); // old approval window dropped
      expect(next.isSuperseded).toBe(false);
      expect(next.invalidationCode).toBe(ApprovalInvalidationErrorCode.APPROVAL_INVALIDATED_MODIFICATION);
      expect(next.invalidatedAtMs).toBe(NOW);
      expect(next.invalidatedBy).toBe("ops");
      expect(next.changedFields).toEqual(["revision"]);
      expect(Object.isFrozen(next)).toBe(true);
      expect(verifyApprovalStateIntegrity(next)).toBe(true);
    });

    it("resets a pending state with partial approvals", () => {
      const state = approvedAt(3, { draftId: "draft_836", status: "pending", approvalCount: 1 });
      const result = resetApprovalStateForRevision(state, 4, { now: NOW })!;

      expect(result.nextState.status).toBe("draft");
      expect(result.nextState.approvalCount).toBe(0);
      expect(result.clearedApprovalsCount).toBe(1);
      expect(result.nextState.invalidatedBy).toBe("system");
    });

    it("re-pins an already invalidated state to the latest revision (draft revised twice)", () => {
      const approved = approvedAt(1);
      const invalidated = transitionApprovalStateToInvalidated(approved, {
        draftId: approved.draftId,
        now: NOW,
      }).nextState;

      const result = resetApprovalStateForRevision(invalidated, 3, { now: NOW })!;
      expect(result.nextState.revision).toBe(3);
      expect(result.nextState.status).toBe("draft");
      expect(result.invalidatedPriorApproval).toBe(true);
    });

    it("advances a draft with no approval progress without recording an invalidation", () => {
      const draft = createApprovalStateRecord({ draftId: "draft_836", revision: 1 });
      const result = resetApprovalStateForRevision(draft, 2, { now: NOW })!;

      expect(result.invalidatedPriorApproval).toBe(false);
      expect(result.clearedApprovalsCount).toBe(0);
      expect(result.nextState.revision).toBe(2);
      expect(result.nextState.invalidationCode).toBeNull();
      expect(result.nextState.invalidatedAtMs).toBeNull();
      expect(result.nextState.changedFields).toEqual([]);
    });

    it("is listed as a legal transition back to draft", () => {
      expect(ALLOWED_APPROVAL_STATE_TRANSITIONS.approved).toContain("draft");
      expect(ALLOWED_APPROVAL_STATE_TRANSITIONS.pending).toContain("draft");
      expect(ALLOWED_APPROVAL_STATE_TRANSITIONS.invalidated).toContain("draft");
      expect(ALLOWED_APPROVAL_STATE_TRANSITIONS.executed).toEqual([]);
    });
  });

  describe("rejection", () => {
    it.each(["executed", "superseded"] as const)("refuses to reset a terminal %s state", (status) => {
      const state = approvedAt(1, { draftId: "draft_836", status });
      expect(() => resetApprovalStateForRevision(state, 2)).toThrow(ApprovalInvalidationError);
    });

    it("refuses a revision that moves backwards", () => {
      const state = approvedAt(5);
      try {
        resetApprovalStateForRevision(state, 4);
        throw new Error("expected rejection");
      } catch (err) {
        expect(err).toBeInstanceOf(ApprovalInvalidationError);
        expect((err as ApprovalInvalidationError).code).toBe(
          ApprovalInvalidationErrorCode.APPROVAL_INVALIDATED_MALFORMED
        );
      }
    });

    it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
      "refuses a malformed revision %p",
      (revision) => {
        expect(() => resetApprovalStateForRevision(approvedAt(1), revision)).toThrow(
          ApprovalInvalidationError
        );
      }
    );

    it("refuses a stale expectedVersion", () => {
      const state = approvedAt(1);
      try {
        resetApprovalStateForRevision(state, 2, { expectedVersion: state.version + 7 });
        throw new Error("expected rejection");
      } catch (err) {
        expect((err as ApprovalInvalidationError).code).toBe(
          ApprovalInvalidationErrorCode.APPROVAL_INVALIDATED_MODIFICATION
        );
      }
    });
  });

  describe("boundary", () => {
    it("returns undefined when the revision did not change", () => {
      const state = approvedAt(2);
      expect(resetApprovalStateForRevision(state, 2)).toBeUndefined();
    });

    it("accepts a jump of several revisions in one reset", () => {
      const result = resetApprovalStateForRevision(approvedAt(1), 9, { now: NOW })!;
      expect(result.nextState.revision).toBe(9);
    });

    it("accepts the expectedVersion that matches exactly", () => {
      const state = approvedAt(1);
      expect(
        resetApprovalStateForRevision(state, 2, { expectedVersion: state.version })
      ).toBeDefined();
    });
  });

  describe("privacy", () => {
    it("never records sensitive values in the reset record or errors", () => {
      const state = approvedAt(1);
      const result = resetApprovalStateForRevision(state, 2, {
        now: NOW,
        invalidatedBy: "ops",
      })!;
      const serialized = JSON.stringify(result.nextState);
      expect(serialized).not.toMatch(/salary|amount|address|recipient/i);

      try {
        resetApprovalStateForRevision(state, 0);
      } catch (err) {
        expect(JSON.stringify((err as ApprovalInvalidationError).context ?? {})).not.toMatch(
          /salary|amount|address|recipient/i
        );
      }
    });
  });
});

describe("ApprovalInvalidationStateManager.resetForRevision (#836)", () => {
  it("stores the reset draft state for the new revision", () => {
    const manager = new ApprovalInvalidationStateManager();
    manager.register(approvedAt(1, { draftId: "draft_mgr" }));

    const result = manager.resetForRevision("draft_mgr", 2, { now: NOW });

    expect(result?.nextState.status).toBe("draft");
    expect(manager.get("draft_mgr")).toBe(result?.nextState);
    expect(manager.get("draft_mgr")?.approvalCount).toBe(0);
  });

  it("returns undefined and leaves the store untouched for an unknown draft or same revision", () => {
    const manager = new ApprovalInvalidationStateManager();
    const state = approvedAt(2, { draftId: "draft_same" });
    manager.register(state);

    expect(manager.resetForRevision("never_registered", 3)).toBeUndefined();
    expect(manager.resetForRevision("draft_same", 2)).toBeUndefined();
    expect(manager.get("draft_same")).toBe(state);
  });

  it("leaves the stored record untouched when the reset is rejected", () => {
    const manager = new ApprovalInvalidationStateManager();
    const executed = approvedAt(1, { draftId: "draft_exec", status: "executed" });
    manager.register(executed);

    expect(() => manager.resetForRevision("draft_exec", 2)).toThrow(ApprovalInvalidationError);
    expect(manager.get("draft_exec")).toBe(executed);
  });
});
