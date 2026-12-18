import {
  validateEmployeeCommitmentRotation,
  EmployeeCommitmentRotationReason,
  EmployeeCommitmentRotationResultCode,
  type EmployeeCommitmentRotationRequest,
} from "../src/employees/commitmentRotation";

const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 0, 1);

const BASE_REQUEST: EmployeeCommitmentRotationRequest = {
  employeeId: "emp-001",
  newCommitmentHash: "abc123def456",
  reason: EmployeeCommitmentRotationReason.SCHEDULED_PRIVACY,
  requestedAt: NOW,
};

describe("validateEmployeeCommitmentRotation (#1172 #1173)", () => {
  it("accepts a valid rotation request", () => {
    const result = validateEmployeeCommitmentRotation(BASE_REQUEST, { now: NOW });
    expect(result.accepted).toBe(true);
    expect(result.code).toBe(EmployeeCommitmentRotationResultCode.ACCEPTED);
    expect(result.request).toBe(BASE_REQUEST);
  });

  it("rejects when newCommitmentHash is empty", () => {
    const result = validateEmployeeCommitmentRotation({
      ...BASE_REQUEST,
      newCommitmentHash: "   ",
    });
    expect(result.accepted).toBe(false);
    expect(result.code).toBe(EmployeeCommitmentRotationResultCode.REJECTED_MISSING_COMMITMENT);
  });

  it("rejects when reason is not a valid EmployeeCommitmentRotationReason", () => {
    const result = validateEmployeeCommitmentRotation({
      ...BASE_REQUEST,
      reason: "NOT_A_REASON" as EmployeeCommitmentRotationReason,
    });
    expect(result.accepted).toBe(false);
    expect(result.code).toBe(EmployeeCommitmentRotationResultCode.REJECTED_INVALID_REASON);
  });

  it("rejects when a payroll run is active", () => {
    const result = validateEmployeeCommitmentRotation(BASE_REQUEST, { runIsActive: true });
    expect(result.accepted).toBe(false);
    expect(result.code).toBe(EmployeeCommitmentRotationResultCode.REJECTED_RUN_ACTIVE);
  });

  it("rejects when the new hash matches the current commitment", () => {
    const result = validateEmployeeCommitmentRotation({
      ...BASE_REQUEST,
      currentCommitmentHash: BASE_REQUEST.newCommitmentHash,
    });
    expect(result.accepted).toBe(false);
    expect(result.code).toBe(EmployeeCommitmentRotationResultCode.REJECTED_SAME_COMMITMENT);
  });

  it("rejects when the new hash matches an existing commitment", () => {
    const result = validateEmployeeCommitmentRotation(BASE_REQUEST, {
      existingCommitmentHashes: [BASE_REQUEST.newCommitmentHash],
    });
    expect(result.accepted).toBe(false);
    expect(result.code).toBe(EmployeeCommitmentRotationResultCode.REJECTED_DUPLICATE);
  });

  it("rejects when the rotation cooldown has not elapsed", () => {
    const result = validateEmployeeCommitmentRotation(
      {
        ...BASE_REQUEST,
        lastRotatedAt: NOW - HOUR_MS,
      },
      { now: NOW, minRotationIntervalMs: 24 * HOUR_MS }
    );
    expect(result.accepted).toBe(false);
    expect(result.code).toBe(EmployeeCommitmentRotationResultCode.REJECTED_COOLDOWN);
  });

  it("accepts when the cooldown has fully elapsed", () => {
    const result = validateEmployeeCommitmentRotation(
      {
        ...BASE_REQUEST,
        lastRotatedAt: NOW - 25 * HOUR_MS,
      },
      { now: NOW }
    );
    expect(result.accepted).toBe(true);
  });

  it("accepts when cooldown is disabled", () => {
    const result = validateEmployeeCommitmentRotation(
      {
        ...BASE_REQUEST,
        lastRotatedAt: NOW - 1,
      },
      { now: NOW, minRotationIntervalMs: 0 }
    );
    expect(result.accepted).toBe(true);
  });

  it("accepts all valid rotation reasons", () => {
    for (const reason of Object.values(EmployeeCommitmentRotationReason)) {
      const result = validateEmployeeCommitmentRotation({ ...BASE_REQUEST, reason }, { now: NOW });
      expect(result.accepted).toBe(true);
    }
  });

  it("result message never contains salary or nullifier literals", () => {
    const result = validateEmployeeCommitmentRotation(BASE_REQUEST, { now: NOW });
    expect(result.message).not.toMatch(/salary|nullifier/i);
  });
});
