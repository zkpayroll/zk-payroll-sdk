import {
  parseTreasuryCheckpoint,
  parseTreasuryCheckpoints,
  type RawCheckpointRecord,
} from "../../src/treasury/checkpoints";
import { generateTreasuryReconciliationReport } from "../../src/reconciliation/report";

describe("treasury balance reconciliation (#1155)", () => {
  describe("checkpoint parsing", () => {
    it("parses raw checkpoint records into sanitized parsed checkpoints", () => {
      const raw: RawCheckpointRecord = {
        checkpointId: "cp-100",
        allocatedAmount: "5000",
        disbursedAmount: "5000",
        timestamp: 1_700_000_000_000,
        employeeSecretId: "SECRET-EMP-999",
        memo: "confidential salary data",
      };

      const parsed = parseTreasuryCheckpoint(raw);

      expect(parsed.id).toBe("cp-100");
      expect(parsed.allocated).toBe(5000n);
      expect(parsed.disbursed).toBe(5000n);
      expect(parsed.timestamp).toBe(1_700_000_000_000);
      expect(parsed.status).toBe("verified");
      expect(parsed).not.toHaveProperty("employeeSecretId");
      expect(parsed).not.toHaveProperty("memo");
    });

    it("accepts bigint and number amounts and explicit status values", () => {
      const parsed = parseTreasuryCheckpoints([
        { id: "cp-1", allocatedAmount: 100n, disbursedAmount: 80, status: "pending" },
        { id: "cp-2", allocatedAmount: "200", disbursedAmount: "200", status: "discrepancy" },
      ]);

      expect(parsed[0]).toMatchObject({ allocated: 100n, disbursed: 80n, status: "pending" });
      expect(parsed[1]).toMatchObject({ allocated: 200n, disbursed: 200n, status: "discrepancy" });
    });

    it("falls back to verified/discrepancy status when status is absent or invalid", () => {
      expect(parseTreasuryCheckpoint({ id: "a", allocatedAmount: "10", disbursedAmount: "10" }).status)
        .toBe("verified");
      expect(parseTreasuryCheckpoint({ id: "b", allocatedAmount: "10", disbursedAmount: "9" }).status)
        .toBe("discrepancy");
      expect(
        parseTreasuryCheckpoint({
          id: "c",
          allocatedAmount: "10",
          disbursedAmount: "10",
          status: "unknown",
        }).status
      ).toBe("verified");
    });

    it("uses defaults for missing identifiers and amounts", () => {
      const parsed = parseTreasuryCheckpoint({});
      expect(parsed.id).toBe("unknown");
      expect(parsed.allocated).toBe(0n);
      expect(parsed.disbursed).toBe(0n);
      expect(parsed.status).toBe("verified");
      expect(Number.isFinite(parsed.timestamp)).toBe(true);
    });

    it("rejects malformed checkpoint inputs", () => {
      expect(() => parseTreasuryCheckpoint(null as unknown as RawCheckpointRecord)).toThrow();
      expect(() => parseTreasuryCheckpoints(null as unknown as RawCheckpointRecord[])).toThrow();
      expect(() =>
        parseTreasuryCheckpoint({ id: "bad", allocatedAmount: "not-a-number" })
      ).toThrow();
    });
  });

  describe("reconciliation report", () => {
    it("reconciles raw checkpoints with equal allocated and disbursed totals", () => {
      const report = generateTreasuryReconciliationReport([
        { checkpointId: "cp-1", allocatedAmount: "1000", disbursedAmount: "1000" },
        { checkpointId: "cp-2", allocatedAmount: "2000", disbursedAmount: "2000" },
      ]);

      expect(report.totalAllocated).toBe("3000");
      expect(report.totalDisbursed).toBe("3000");
      expect(report.variance).toBe("0");
      expect(report.isReconciled).toBe(true);
      expect(report.checkpoints).toHaveLength(2);
      expect(Number.isFinite(report.generatedAt)).toBe(true);
    });

    it("accepts already parsed checkpoints", () => {
      const parsed = parseTreasuryCheckpoints([
        { id: "cp-1", allocatedAmount: "100", disbursedAmount: "40" },
      ]);
      const report = generateTreasuryReconciliationReport(parsed);

      expect(report.totalAllocated).toBe("100");
      expect(report.totalDisbursed).toBe("40");
      expect(report.variance).toBe("60");
      expect(report.isReconciled).toBe(false);
      expect(report.checkpoints[0].status).toBe("discrepancy");
    });

    it("reports positive variance when allocated exceeds disbursed", () => {
      const report = generateTreasuryReconciliationReport([
        { id: "cp-1", allocatedAmount: "5000", disbursedAmount: "4000" },
      ]);

      expect(report.variance).toBe("1000");
      expect(report.isReconciled).toBe(false);
      expect(report.checkpoints[0].status).toBe("discrepancy");
    });

    it("reports negative variance when disbursed exceeds allocated", () => {
      const report = generateTreasuryReconciliationReport([
        { id: "cp-1", allocatedAmount: "4000", disbursedAmount: "5500" },
      ]);

      expect(report.variance).toBe("-1500");
      expect(report.isReconciled).toBe(false);
    });

    it("is not reconciled when totals match but a checkpoint is pending or discrepant", () => {
      const pending = generateTreasuryReconciliationReport([
        { id: "cp-1", allocatedAmount: "100", disbursedAmount: "100", status: "pending" },
      ]);
      const discrepant = generateTreasuryReconciliationReport([
        { id: "cp-1", allocatedAmount: "100", disbursedAmount: "100", status: "discrepancy" },
      ]);

      expect(pending.variance).toBe("0");
      expect(pending.isReconciled).toBe(false);
      expect(discrepant.variance).toBe("0");
      expect(discrepant.isReconciled).toBe(false);
    });

    it("handles an empty checkpoint list safely", () => {
      const report = generateTreasuryReconciliationReport([]);

      expect(report.totalAllocated).toBe("0");
      expect(report.totalDisbursed).toBe("0");
      expect(report.variance).toBe("0");
      expect(report.checkpoints).toEqual([]);
      expect(report.isReconciled).toBe(true);
    });

    it("does not expose redacted checkpoint fields in the report", () => {
      const report = generateTreasuryReconciliationReport([
        {
          id: "cp-secret",
          allocatedAmount: "100",
          disbursedAmount: "100",
          employeeSecretId: "SECRET-EMP-999",
          memo: "confidential salary data",
        },
      ]);

      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain("SECRET-EMP-999");
      expect(serialized).not.toContain("confidential salary data");
      expect(serialized).not.toContain("employeeSecretId");
      expect(serialized).not.toContain("memo");
    });
  });
});
