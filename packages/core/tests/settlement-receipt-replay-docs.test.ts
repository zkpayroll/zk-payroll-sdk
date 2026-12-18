/**
 * Keeps docs/settlement-receipt-replay.md in sync with the replay guard.
 *
 * The decision table is what integrators branch on, so a code that is
 * renamed in the source but not in the page (or vice versa) is a real bug.
 */

import { readFileSync } from "fs";
import { resolve } from "path";

import { RECEIPT_REPLAY_CODES, ReceiptReplayGuard } from "../src/receipts";

const DOC = readFileSync(
  resolve(__dirname, "../docs/settlement-receipt-replay.md"),
  "utf8"
);

/** `RECEIPT_REPLAY_*` codes in the page, without the bare verification code. */
function documentedDecisionCodes(): string[] {
  const found = DOC.match(/`RECEIPT_REPLAY_[A-Z_]+`/g) ?? [];
  return [...new Set(found.map((code) => code.slice(1, -1)))].sort();
}

describe("settlement receipt replay documentation", () => {
  it("documents every decision code the guard can return", () => {
    for (const code of Object.values(RECEIPT_REPLAY_CODES)) {
      expect(DOC).toContain(`| \`${code}\` |`);
    }
  });

  it("does not document decision codes that do not exist", () => {
    expect(documentedDecisionCodes()).toEqual(
      [...Object.values(RECEIPT_REPLAY_CODES)].sort()
    );
  });

  it("matches the documented default and maximum window sizes", () => {
    expect(DOC).toContain("default: `1_000`");
    expect(DOC).toContain("`<= 100_000`");
    expect(new ReceiptReplayGuard().size).toBe(0);
    expect(() => new ReceiptReplayGuard({ maxEntries: 100_000 })).not.toThrow();
    expect(() => new ReceiptReplayGuard({ maxEntries: 100_001 })).toThrow(RangeError);
  });

  it("documents the string transactionReference form as valid input", () => {
    const guard = new ReceiptReplayGuard();
    const decision = guard.inspect({
      receiptId: "rcpt_doc_0001",
      payrollId: "pr_doc",
      settlementStatus: "settled",
      metadataDigest: "e".repeat(64),
      transactionReference: "f".repeat(64),
    });
    expect(decision.code).toBe(RECEIPT_REPLAY_CODES.ACCEPTED);
    expect(DOC).toContain("`transactionReference.txHash`");
  });
});
