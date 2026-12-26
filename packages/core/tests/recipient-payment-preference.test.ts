import { Account, Keypair, MuxedAccount } from "@stellar/stellar-sdk";
import {
  RECIPIENT_PAYMENT_PREFERENCE_MESSAGES,
  RecipientPaymentPreferenceValidationError,
  assertValidRecipientPaymentPreference,
  validateRecipientPaymentPreference,
  validateRecipientPaymentPreferenceSet,
  type RecipientPaymentPreference,
} from "../src/employees/recipientPaymentPreference";
import { ZkPayrollError } from "../src/core/errors";

const ACCOUNT_A = Keypair.random().publicKey();
const ACCOUNT_B = Keypair.random().publicKey();
const MUXED_A = new MuxedAccount(new Account(ACCOUNT_A, "0"), "123456789").accountId();

function makePreference(
  overrides: Partial<RecipientPaymentPreference> = {}
): RecipientPaymentPreference {
  return {
    recipientRef: "rec-opaque-001",
    assetCode: "USDC",
    destination: ACCOUNT_A,
    channel: "stellar_direct",
    memoType: "none",
    updatedAt: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

describe("Recipient Payment Preference Validation (#1124, #1125, #1126, #1127)", () => {
  it("accepts valid direct, muxed, and memo-bearing preferences and freezes asserted output", () => {
    const direct = assertValidRecipientPaymentPreference(
      makePreference({ memoType: "text", memoValue: "Payroll Dec" }),
      { allowedAssets: ["USDC", "XLM"] }
    );
    expect(direct.assetCode).toBe("USDC");
    expect(Object.isFrozen(direct)).toBe(true);

    const idMemo = validateRecipientPaymentPreference(
      makePreference({ memoType: "id", memoValue: "18446744073709551615" })
    );
    expect(idMemo.isValid).toBe(true);

    const hashMemo = validateRecipientPaymentPreference(
      makePreference({ memoType: "hash", memoValue: "a".repeat(64) })
    );
    expect(hashMemo.isValid).toBe(true);

    const muxed = assertValidRecipientPaymentPreference(
      makePreference({
        destination: MUXED_A,
        channel: "stellar_muxed",
        memoType: "none",
      })
    );
    expect(muxed.channel).toBe("stellar_muxed");
  });

  it("rejects mismatched channels, invalid memos, and muxed+memo conflicts", () => {
    const channelMismatch = validateRecipientPaymentPreference(
      makePreference({ destination: ACCOUNT_A, channel: "stellar_muxed" })
    );
    expect(channelMismatch.isValid).toBe(false);
    if (!channelMismatch.isValid) {
      expect(channelMismatch.issues.map((i) => i.code)).toContain("CHANNEL_DESTINATION_MISMATCH");
    }

    const muxedMemoConflict = validateRecipientPaymentPreference(
      makePreference({
        destination: MUXED_A,
        channel: "stellar_muxed",
        memoType: "id",
        memoValue: "42",
      })
    );
    expect(muxedMemoConflict.isValid).toBe(false);
    if (!muxedMemoConflict.isValid) {
      expect(muxedMemoConflict.issues.map((i) => i.code)).toContain("MEMO_CONFLICT_WITH_MUXED");
    }

    // Multibyte UTF-8 text memo exceeding 28 bytes (15 * 2 = 30 bytes)
    const oversizedTextMemo = validateRecipientPaymentPreference(
      makePreference({ memoType: "text", memoValue: "é".repeat(15) })
    );
    expect(oversizedTextMemo.isValid).toBe(false);
    if (!oversizedTextMemo.isValid) {
      expect(oversizedTextMemo.issues[0].code).toBe("MEMO_VALUE_INVALID");
    }

    // Uint64 overflow on memoType 'id'
    const overflowIdMemo = validateRecipientPaymentPreference(
      makePreference({ memoType: "id", memoValue: "18446744073709551616" })
    );
    expect(overflowIdMemo.isValid).toBe(false);

    // Invalid hex hash length
    const badHashMemo = validateRecipientPaymentPreference(
      makePreference({ memoType: "hash", memoValue: "abc123" })
    );
    expect(badHashMemo.isValid).toBe(false);
  });

  it("enforces asset allowlists, destination validation, split bounds, and timestamps", () => {
    const res = validateRecipientPaymentPreference(
      {
        recipientRef: "  ",
        assetCode: "EURC",
        destination: ` ${ACCOUNT_A} `,
        channel: "wire_transfer",
        splitBps: 10001,
        updatedAt: "2026-12-20",
      },
      { allowedAssets: ["USDC", "XLM"] }
    );
    expect(res.isValid).toBe(false);
    if (res.isValid) return;

    expect(res.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining([
        "RECIPIENT_REF_REQUIRED",
        "ASSET_NOT_ALLOWED",
        "DESTINATION_WHITESPACE",
        "CHANNEL_INVALID",
        "SPLIT_BPS_INVALID",
        "TIMESTAMP_INVALID",
      ])
    );
  });

  it("validates split payout preference sets and rejects duplicates or non-10000 sums", () => {
    expect(validateRecipientPaymentPreferenceSet([]).isValid).toBe(false);

    const validSet = validateRecipientPaymentPreferenceSet(
      [
        makePreference({ destination: ACCOUNT_A, splitBps: 7500 }),
        makePreference({ destination: ACCOUNT_B, splitBps: 2500 }),
      ],
      { allowedAssets: ["USDC"] }
    );
    expect(validSet.isValid).toBe(true);

    const badSum = validateRecipientPaymentPreferenceSet([
      makePreference({ destination: ACCOUNT_A, splitBps: 6000 }),
      makePreference({ destination: ACCOUNT_B, splitBps: 3000 }),
    ]);
    expect(badSum.isValid).toBe(false);
    if (!badSum.isValid) {
      expect(badSum.issues.map((i) => i.code)).toContain("SPLIT_BPS_SUM_INVALID");
    }

    const incompleteSplit = validateRecipientPaymentPreferenceSet([
      makePreference({ destination: ACCOUNT_A, splitBps: 5000 }),
      makePreference({ destination: ACCOUNT_B }),
    ]);
    expect(incompleteSplit.isValid).toBe(false);
    if (!incompleteSplit.isValid) {
      expect(incompleteSplit.issues.map((i) => i.code)).toContain("SPLIT_BPS_INCOMPLETE");
    }

    const duplicatePair = validateRecipientPaymentPreferenceSet([
      makePreference({ destination: ACCOUNT_A, splitBps: 5000 }),
      makePreference({ destination: ACCOUNT_A, splitBps: 5000 }),
    ]);
    expect(duplicatePair.isValid).toBe(false);
    if (!duplicatePair.isValid) {
      expect(duplicatePair.issues.map((i) => i.code)).toContain("DUPLICATE_DESTINATION_ASSET");
    }
  });

  it("enforces privacy: rejects sensitive fields and never leaks addresses, memos, or salaries", () => {
    const secretSalary = "142000.50";
    const secretMemo = "SECRET_MEMO_9999999999999999999999";

    const poisoned = {
      ...makePreference({
        recipientRef: "EMP_PRIVATE_REF_777",
        destination: "BAD_DESTINATION_SECRET_XYZ",
        memoType: "text",
        memoValue: secretMemo,
      }),
      salary: secretSalary,
    };

    try {
      assertValidRecipientPaymentPreference(poisoned);
      fail("expected assertValidRecipientPaymentPreference to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(RecipientPaymentPreferenceValidationError);
      expect(err).toBeInstanceOf(ZkPayrollError);
      const serialized = JSON.stringify({
        message: (err as Error).message,
        context: (err as RecipientPaymentPreferenceValidationError).context,
        issues: (err as RecipientPaymentPreferenceValidationError).issues,
      });
      expect(serialized).not.toContain(secretSalary);
      expect(serialized).not.toContain(secretMemo);
      expect(serialized).not.toContain("EMP_PRIVATE_REF_777");
      expect(serialized).not.toContain("BAD_DESTINATION_SECRET_XYZ");
      expect(RECIPIENT_PAYMENT_PREFERENCE_MESSAGES.SENSITIVE_DATA_NOT_ALLOWED).toBeDefined();
    }
  });
});
