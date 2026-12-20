import {
  pollSettlementTransactionFinality,
  validateSettlementFinality,
} from "../src/settlement";

describe("validateSettlementFinality", () => {
  it("finalizes a successful transaction at the requested ledger depth", () => {
    expect(
      validateSettlementFinality({ status: "SUCCESS", ledger: 120 }, 122, 3)
    ).toEqual({ status: "finalized", confirmations: 3, transactionLedger: 120 });
  });

  it("keeps transactions pending when the latest ledger is behind or depth is short", () => {
    expect(validateSettlementFinality({ status: "SUCCESS", ledger: 120 }, 119, 1)).toEqual({
      status: "pending",
      confirmations: 0,
      transactionLedger: 120,
    });
    expect(validateSettlementFinality({ status: "SUCCESS", ledger: 120 }, 120, 2).status).toBe(
      "pending"
    );
  });

  it("handles failed, missing, and malformed transaction evidence", () => {
    expect(validateSettlementFinality({ status: "FAILED" }, 120).status).toBe("failed");
    expect(validateSettlementFinality({ status: "NOT_FOUND" }, 120).status).toBe("not_found");
    expect(validateSettlementFinality({ status: "SUCCESS" }, 120).status).toBe("invalid");
    expect(validateSettlementFinality({ status: "UNKNOWN" }, 120).status).toBe("invalid");
    expect(validateSettlementFinality({ status: "SUCCESS", ledger: 0 }, 120).status).toBe("invalid");
  });

  it("rejects invalid confirmation thresholds", () => {
    expect(() => validateSettlementFinality({ status: "SUCCESS", ledger: 1 }, 1, 0)).toThrow(
      "minConfirmations"
    );
  });
});

describe("pollSettlementTransactionFinality", () => {
  it("polls through shallow ledger depth and returns when the threshold is met", async () => {
    const client = {
      getTransaction: jest.fn().mockResolvedValue({ status: "SUCCESS", ledger: 40 }),
      getLatestLedger: jest
        .fn()
        .mockResolvedValueOnce({ sequence: 40 })
        .mockResolvedValueOnce({ sequence: 41 }),
    };

    await expect(
      pollSettlementTransactionFinality(client, "transaction-secret", {
        minConfirmations: 2,
        intervalMs: 1,
      })
    ).resolves.toEqual({ status: "finalized", confirmations: 2, transactionLedger: 40 });
    expect(client.getLatestLedger).toHaveBeenCalledTimes(2);
  });

  it("returns failed transactions without requesting ledger depth", async () => {
    const client = {
      getTransaction: jest.fn().mockResolvedValue({ status: "FAILED" }),
      getLatestLedger: jest.fn(),
    };

    await expect(pollSettlementTransactionFinality(client, "reference")).resolves.toEqual({
      status: "failed",
      confirmations: 0,
    });
    expect(client.getLatestLedger).not.toHaveBeenCalled();
  });

  it("sanitizes RPC errors and timeout messages", async () => {
    const failingClient = {
      getTransaction: jest.fn().mockRejectedValue(new Error("payroll salary employee proof")),
      getLatestLedger: jest.fn(),
    };
    await expect(pollSettlementTransactionFinality(failingClient, "reference")).rejects.toThrow(
      "Settlement transaction status could not be verified."
    );

    const pendingClient = {
      getTransaction: jest.fn().mockResolvedValue({ status: "NOT_FOUND" }),
      getLatestLedger: jest.fn(),
    };
    await expect(
      pollSettlementTransactionFinality(pendingClient, "sensitive-reference", {
        timeoutMs: 1,
        intervalMs: 1,
      })
    ).rejects.toThrow("Settlement transaction finality was not reached before timeout.");
  });

  it("rejects invalid polling boundaries", async () => {
    const client = {
      getTransaction: jest.fn(),
      getLatestLedger: jest.fn(),
    };
    await expect(
      pollSettlementTransactionFinality(client, "reference", { minConfirmations: 0 })
    ).rejects.toThrow("minConfirmations");
    await expect(
      pollSettlementTransactionFinality(client, "reference", { timeoutMs: Number.NaN })
    ).rejects.toThrow("timeoutMs");
  });

  it("stops immediately when the signal is already aborted", async () => {
    const client = {
      getTransaction: jest.fn(),
      getLatestLedger: jest.fn(),
    };
    const controller = new AbortController();
    controller.abort();

    await expect(
      pollSettlementTransactionFinality(client, "reference", { signal: controller.signal })
    ).rejects.toThrow("Settlement finality polling was cancelled.");
    expect(client.getTransaction).not.toHaveBeenCalled();
  });

  it("cancels an in-flight wait between polling attempts", async () => {
    const controller = new AbortController();
    const client = {
      getTransaction: jest.fn().mockResolvedValue({ status: "SUCCESS", ledger: 40 }),
      getLatestLedger: jest.fn().mockResolvedValue({ sequence: 40 }),
    };

    const result = pollSettlementTransactionFinality(client, "reference", {
      minConfirmations: 2,
      intervalMs: 1000,
      timeoutMs: 60000,
      signal: controller.signal,
    });

    await Promise.resolve();
    controller.abort();

    await expect(result).rejects.toThrow("Settlement finality polling was cancelled.");
    expect(client.getTransaction).toHaveBeenCalledTimes(1);
  });

  it("never surfaces the raw transaction reference in thrown errors", async () => {
    const client = {
      getTransaction: jest.fn().mockRejectedValue(new Error("boom")),
      getLatestLedger: jest.fn(),
    };

    let caught: Error | undefined;
    try {
      await pollSettlementTransactionFinality(client, "SECRET-PAYROLL-TX-REF");
    } catch (error) {
      caught = error as Error;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).not.toContain("SECRET-PAYROLL-TX-REF");
  });
});