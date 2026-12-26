import {
  BATCH_EXECUTION_PROGRESS_MESSAGES,
  BATCH_EXECUTION_PROGRESS_STAGES,
  BatchExecutionProgressReporter,
  BatchExecutionProgressValidationError,
  assertValidBatchExecutionProgressSnapshot,
  validateBatchExecutionProgressSnapshot,
  validateBatchProgressTransition,
  type BatchExecutionProgressEvent,
  type BatchExecutionProgressSnapshot,
} from "../src/batch/batchExecutionProgress";
import { ZkPayrollError } from "../src/core/errors";

function makeClock(startMs = Date.UTC(2026, 11, 20, 0, 0, 0), stepMs = 1000): () => string {
  let current = startMs;
  return () => {
    const iso = new Date(current).toISOString();
    current += stepMs;
    return iso;
  };
}

function makeSnapshot(
  overrides: Partial<BatchExecutionProgressSnapshot> = {}
): BatchExecutionProgressSnapshot {
  return {
    batchId: "batch-2026-12-01",
    stage: "submitting",
    totalItems: 10,
    completedItems: 4,
    failedItems: 0,
    skippedItems: 1,
    remainingItems: 5,
    percentComplete: 50,
    currentChunk: 1,
    totalChunks: 2,
    sequence: 3,
    updatedAt: "2026-12-20T00:00:10.000Z",
    ...overrides,
  };
}

describe("BatchExecutionProgressReporter (#1148, #1149, #1150, #1151)", () => {
  it("tracks a full successful batch lifecycle with frozen snapshots and monotonic sequences", () => {
    const events: BatchExecutionProgressEvent[] = [];
    const reporter = new BatchExecutionProgressReporter({
      batchId: "batch-ok-1",
      totalItems: 4,
      totalChunks: 2,
      now: makeClock(),
      onProgress: (e) => events.push(e),
    });

    expect(events).toHaveLength(1);
    expect(events[0].stage).toBe("queued");
    expect(events[0].previousStage).toBeNull();
    expect(events[0].sequence).toBe(0);
    expect(events[0].percentComplete).toBe(0);
    expect(Object.isFrozen(events[0])).toBe(true);

    reporter.setStage("validating");
    reporter.setStage("proving");
    reporter.setChunk(1);
    reporter.recordItemCompleted(2);
    reporter.setStage("submitting");
    reporter.setChunk(2);
    reporter.recordItemCompleted(1);
    reporter.recordItemSkipped(1);
    reporter.setStage("confirming");
    const done = reporter.finalize();

    expect(done.stage).toBe("completed");
    expect(done.previousStage).toBe("confirming");
    expect(done.completedItems).toBe(3);
    expect(done.skippedItems).toBe(1);
    expect(done.failedItems).toBe(0);
    expect(done.remainingItems).toBe(0);
    expect(done.percentComplete).toBe(100);
    expect(done.currentChunk).toBe(2);
    expect(done.totalChunks).toBe(2);
    expect(done).toMatchObject(reporter.getSnapshot());
    expect(Object.isFrozen(reporter.getSnapshot())).toBe(true);
    expect(reporter.getHistory()).toHaveLength(events.length);
    expect(Object.isFrozen(reporter.getHistory())).toBe(true);

    // Sequences strictly increase
    for (let i = 1; i < events.length; i++) {
      expect(events[i].sequence).toBe(events[i - 1].sequence + 1);
    }
  });

  it("finalizes to partially_failed when both completed and failed items exist", () => {
    const reporter = new BatchExecutionProgressReporter({
      batchId: "batch-partial",
      totalItems: 3,
      now: makeClock(),
    });

    reporter.setStage("submitting");
    reporter.recordItemCompleted(2);
    reporter.recordItemFailed(1, "SUBMISSION_FAILED");
    const finalEvent = reporter.finalize();

    expect(finalEvent.stage).toBe("partially_failed");
    expect(finalEvent.reasonCode).toBe("PARTIAL_SETTLEMENT_FAILURE");
    expect(finalEvent.completedItems).toBe(2);
    expect(finalEvent.failedItems).toBe(1);
    expect(finalEvent.remainingItems).toBe(0);
    expect(finalEvent.percentComplete).toBe(100);
  });

  it("finalizes to failed when all processed items failed", () => {
    const reporter = new BatchExecutionProgressReporter({
      batchId: "batch-all-failed",
      totalItems: 2,
      now: makeClock(),
    });

    reporter.recordItemFailed(2, "PROOF_GENERATION_FAILED");
    const finalEvent = reporter.finalize("PROOF_GENERATION_FAILED");
    expect(finalEvent.stage).toBe("failed");
    expect(finalEvent.reasonCode).toBe("PROOF_GENERATION_FAILED");
  });

  it("supports explicit cancel and fail, and blocks updates after terminal stages", () => {
    const reporter = new BatchExecutionProgressReporter({
      batchId: "batch-cancel",
      totalItems: 5,
      now: makeClock(),
    });

    const cancelled = reporter.cancel("COMPLIANCE_HOLD");
    expect(cancelled.stage).toBe("cancelled");
    expect(cancelled.reasonCode).toBe("COMPLIANCE_HOLD");

    expect(() => reporter.recordItemCompleted(1)).toThrow(BatchExecutionProgressValidationError);
    expect(() => reporter.setStage("submitting")).toThrow(BatchExecutionProgressValidationError);
  });

  it("supports subscribe/unsubscribe and isolates throwing listeners", () => {
    const received: number[] = [];
    const reporter = new BatchExecutionProgressReporter({
      batchId: "batch-listeners",
      totalItems: 2,
      now: makeClock(),
      onProgress: () => {
        throw new Error("listener boom with secret 999999");
      },
    });

    const unsub = reporter.subscribe((e) => received.push(e.sequence));
    reporter.recordItemCompleted(1);
    unsub();
    reporter.recordItemCompleted(1);

    expect(received).toEqual([1]);
    expect(reporter.getSnapshot().completedItems).toBe(2);
  });

  it("rejects invalid constructor options and out-of-bounds mutations", () => {
    expect(
      () => new BatchExecutionProgressReporter({ batchId: "   ", totalItems: 0, totalChunks: 0 })
    ).toThrow(BatchExecutionProgressValidationError);

    const reporter = new BatchExecutionProgressReporter({
      batchId: "batch-bounds",
      totalItems: 2,
      totalChunks: 1,
      now: makeClock(),
    });

    expect(() => reporter.recordItemCompleted(0)).toThrow(BatchExecutionProgressValidationError);
    expect(() => reporter.recordItemCompleted(3)).toThrow(BatchExecutionProgressValidationError);
    expect(() => reporter.setChunk(2)).toThrow(BatchExecutionProgressValidationError);
    expect(() => reporter.finalize()).toThrow(BatchExecutionProgressValidationError);
  });
});

describe("validateBatchExecutionProgressSnapshot & transitions (#1149, #1151)", () => {
  it("accepts every valid lifecycle stage when counts are consistent", () => {
    for (const stage of BATCH_EXECUTION_PROGRESS_STAGES) {
      const snap =
        stage === "completed"
          ? makeSnapshot({
              stage,
              completedItems: 10,
              failedItems: 0,
              skippedItems: 0,
              remainingItems: 0,
              percentComplete: 100,
            })
          : stage === "partially_failed"
            ? makeSnapshot({
                stage,
                completedItems: 7,
                failedItems: 3,
                skippedItems: 0,
                remainingItems: 0,
                percentComplete: 100,
                reasonCode: "PARTIAL_SETTLEMENT_FAILURE",
              })
            : makeSnapshot({ stage });

      const result = validateBatchExecutionProgressSnapshot(snap);
      expect(result.isValid).toBe(true);
      expect(result.issues).toEqual([]);
      expect(Object.isFrozen(result)).toBe(true);

      const asserted = assertValidBatchExecutionProgressSnapshot(snap);
      expect(asserted.stage).toBe(stage);
      expect(Object.isFrozen(asserted)).toBe(true);
    }
  });

  it("accumulates structural, accounting, chunk, and timestamp errors in one pass", () => {
    const result = validateBatchExecutionProgressSnapshot({
      batchId: "",
      stage: "unknown_stage",
      totalItems: 5,
      completedItems: 3,
      failedItems: 3,
      skippedItems: 0,
      remainingItems: 1,
      percentComplete: 150,
      currentChunk: 4,
      totalChunks: 2,
      sequence: -1,
      updatedAt: "not-a-date",
      reasonCode: "BAD_REASON",
    });

    expect(result.isValid).toBe(false);
    if (result.isValid) return;

    const codes = result.issues.map((i) => i.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "BATCH_ID_REQUIRED",
        "STAGE_INVALID",
        "ITEM_ACCOUNTING_MISMATCH",
        "PERCENT_COMPLETE_INVALID",
        "CHUNK_BOUNDS_INVALID",
        "SEQUENCE_INVALID",
        "TIMESTAMP_INVALID",
        "REASON_CODE_INVALID",
      ])
    );
  });

  it("rejects non-object inputs and inconsistent terminal stages", () => {
    expect(validateBatchExecutionProgressSnapshot(null).isValid).toBe(false);
    expect(validateBatchExecutionProgressSnapshot([]).isValid).toBe(false);

    const badCompleted = validateBatchExecutionProgressSnapshot(
      makeSnapshot({
        stage: "completed",
        completedItems: 9,
        failedItems: 1,
        skippedItems: 0,
        remainingItems: 0,
        percentComplete: 100,
      })
    );
    expect(badCompleted.isValid).toBe(false);
    if (!badCompleted.isValid) {
      expect(badCompleted.issues[0].code).toBe("STAGE_CONSISTENCY_INVALID");
    }

    const badPartial = validateBatchExecutionProgressSnapshot(
      makeSnapshot({
        stage: "partially_failed",
        completedItems: 0,
        failedItems: 10,
        skippedItems: 0,
        remainingItems: 0,
        percentComplete: 100,
      })
    );
    expect(badPartial.isValid).toBe(false);
  });

  it("enforces monotonic transitions across snapshots", () => {
    const prev = makeSnapshot({
      sequence: 2,
      completedItems: 4,
      remainingItems: 5,
      skippedItems: 1,
      percentComplete: 50,
      updatedAt: "2026-12-20T00:00:10.000Z",
    });
    const validNext = makeSnapshot({
      sequence: 3,
      completedItems: 6,
      remainingItems: 3,
      skippedItems: 1,
      percentComplete: 70,
      updatedAt: "2026-12-20T00:00:12.000Z",
    });
    expect(validateBatchProgressTransition(prev, validNext).isValid).toBe(true);

    const invalidNext = makeSnapshot({
      batchId: "other-batch",
      totalItems: 12,
      completedItems: 2,
      failedItems: 0,
      skippedItems: 0,
      remainingItems: 10,
      percentComplete: 16.67,
      sequence: 2,
      updatedAt: "2026-12-20T00:00:05.000Z",
    });
    const res = validateBatchProgressTransition(prev, invalidNext);
    expect(res.isValid).toBe(false);
    if (res.isValid) return;
    expect(res.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining([
        "TRANSITION_BATCH_MISMATCH",
        "TRANSITION_TOTAL_ITEMS_CHANGED",
        "TRANSITION_SEQUENCE_NON_MONOTONIC",
        "TRANSITION_COUNT_REGRESSION",
        "TRANSITION_TIMESTAMP_REGRESSION",
      ])
    );
  });

  it("enforces privacy: rejects sensitive fields and never leaks values in errors or context", () => {
    const secretSalary = "84500.75";
    const secretEmployee = "GEMPLOYEE_SECRET_ADDRESS_12345";
    const secretProof = "zk_proof_raw_witness_999";

    const rawWithSecrets = {
      ...makeSnapshot(),
      salary: secretSalary,
      employeeId: secretEmployee,
      metadata: { proof: secretProof },
    };

    const result = validateBatchExecutionProgressSnapshot(rawWithSecrets);
    expect(result.isValid).toBe(false);
    if (result.isValid) return;

    const privacyIssues = result.issues.filter((i) => i.code === "SENSITIVE_DATA_NOT_ALLOWED");
    expect(privacyIssues).toHaveLength(3);
    expect(privacyIssues.map((i) => i.field)).toEqual(["salary", "employeeId", "metadata.proof"]);

    try {
      assertValidBatchExecutionProgressSnapshot(rawWithSecrets);
      fail("expected assertValidBatchExecutionProgressSnapshot to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(BatchExecutionProgressValidationError);
      expect(err).toBeInstanceOf(ZkPayrollError);
      const serialized = JSON.stringify({
        message: (err as Error).message,
        context: (err as BatchExecutionProgressValidationError).context,
        issues: (err as BatchExecutionProgressValidationError).issues,
      });
      expect(serialized).not.toContain(secretSalary);
      expect(serialized).not.toContain(secretEmployee);
      expect(serialized).not.toContain(secretProof);
      expect(BATCH_EXECUTION_PROGRESS_MESSAGES.SENSITIVE_DATA_NOT_ALLOWED).toBeDefined();
    }
  });
});
