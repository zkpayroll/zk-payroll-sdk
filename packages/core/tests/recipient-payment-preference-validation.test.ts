import {
  validateRecipientPaymentPreference,
  validateRecipientPaymentPreferenceStatus,
  validateRecipientPaymentPreferences,
  filterPreferencesWithWarnings,
  getCriticalPreferenceWarnings,
  summarizeRecipientPaymentPreferenceStatuses,
} from "../src/payroll/recipientPaymentPreferenceValidation";

import type { RecipientPaymentPreference } from "../src/payroll/recipientPaymentPreferenceValidation";

const NOW = Date.parse("2026-12-18T18:00:00.000Z");

const validPreference = (): RecipientPaymentPreference => ({
  id: "recipient-001",
  label: "Alice",
  status: "active",
  preferredAsset: "USDC",
  fallbackAsset: "XLM",
  isVerified: true,
  isActive: true,
  verifiedAt: "2026-12-18T17:00:00.000Z",
  settlementSchedule: "standard",
});

describe("Recipient Payment Preference Validation (#1124, #1125)", () => {
  describe("Valid preferences", () => {
    it("accepts a correctly configured active preference", () => {
      const result = validateRecipientPaymentPreference(validPreference(), "USDC", NOW);

      expect(result.isValid).toBe(true);
      expect(result.status).toBe("active");
      expect(result.warnings).toEqual([]);
    });

    it("normalizes preference status casing", () => {
      const result = validateRecipientPaymentPreference(
        { ...validPreference(), status: "ACTIVE" },
        "USDC",
        NOW
      );

      expect(result.status).toBe("active");
      expect(result.isValid).toBe(true);
    });
  });

  describe("Invalid inputs and statuses", () => {
    it("rejects null preference input", () => {
      const result = validateRecipientPaymentPreference(null, undefined, NOW);

      expect(result.isValid).toBe(false);
      expect(result.status).toBe("invalid");
      expect(result.warnings[0].code).toBe("INVALID_PREFERENCE_INPUT");
    });

    it("rejects missing recipient identification", () => {
      const result = validateRecipientPaymentPreference({ preferredAsset: "USDC" }, undefined, NOW);

      expect(result.isValid).toBe(false);
      expect(result.status).toBe("invalid");
    });

    it("rejects unknown preference statuses", () => {
      const result = validateRecipientPaymentPreference(
        { ...validPreference(), status: "archived_unknown" },
        undefined,
        NOW
      );

      expect(result.isValid).toBe(false);
      expect(result.status).toBe("invalid");

      expect(result.warnings.some((warning) => warning.code === "INVALID_PREFERENCE_STATUS")).toBe(
        true
      );
    });

    it.each(["suspended", "revoked"])("blocks a %s preference", (status) => {
      const result = validateRecipientPaymentPreference(
        { ...validPreference(), status },
        undefined,
        NOW
      );

      expect(result.isValid).toBe(false);
      expect(result.status).toBe(status);
    });

    it("blocks inactive preferences", () => {
      const result = validateRecipientPaymentPreference(
        { ...validPreference(), status: "inactive", isActive: false },
        undefined,
        NOW
      );

      expect(result.isValid).toBe(false);
      expect(result.status).toBe("inactive");
    });

    it("rejects conflicting active and verification flags", () => {
      const result = validateRecipientPaymentPreference(
        { ...validPreference(), isVerified: false },
        undefined,
        NOW
      );

      expect(result.isValid).toBe(false);
      expect(result.status).toBe("invalid");
    });
  });

  describe("Asset validation", () => {
    it("blocks an active preference without a preferred asset", () => {
      const result = validateRecipientPaymentPreference(
        {
          ...validPreference(),
          preferredAsset: "",
        },
        undefined,
        NOW
      );

      expect(result.isValid).toBe(false);

      expect(result.warnings.some((warning) => warning.code === "MISSING_PREFERRED_ASSET")).toBe(
        true
      );
    });

    it("warns when no fallback asset is configured", () => {
      const result = validateRecipientPaymentPreference(
        { ...validPreference(), fallbackAsset: "" },
        undefined,
        NOW
      );

      expect(result.warnings.some((warning) => warning.code === "MISSING_FALLBACK")).toBe(true);
    });

    it("warns when preferred and fallback assets are identical", () => {
      const result = validateRecipientPaymentPreference(
        { ...validPreference(), fallbackAsset: "USDC" },
        undefined,
        NOW
      );

      expect(result.warnings.some((warning) => warning.code === "DUPLICATE_FALLBACK_ASSET")).toBe(
        true
      );
    });

    it("detects company default asset mismatches", () => {
      const result = validateRecipientPaymentPreference(validPreference(), "XLM", NOW);

      expect(result.warnings.some((warning) => warning.code === "ASSET_MISMATCH")).toBe(true);
    });
  });

  describe("Verification and settlement validation", () => {
    it("warns about pending verification", () => {
      const result = validateRecipientPaymentPreference(
        {
          ...validPreference(),
          status: "pending_verification",
          isVerified: false,
        },
        undefined,
        NOW
      );

      expect(result.status).toBe("pending_verification");
      expect(result.isValid).toBe(true);

      expect(result.warnings.some((warning) => warning.code === "UNVERIFIED_PREFERENCE")).toBe(
        true
      );
    });

    it("rejects invalid verification timestamps", () => {
      const result = validateRecipientPaymentPreference(
        {
          ...validPreference(),
          verifiedAt: "not-a-valid-date",
        },
        undefined,
        NOW
      );

      expect(result.isValid).toBe(false);
      expect(result.status).toBe("invalid");
    });

    it("rejects future verification timestamps", () => {
      const result = validateRecipientPaymentPreference(
        {
          ...validPreference(),
          verifiedAt: "2027-01-01T00:00:00.000Z",
        },
        undefined,
        NOW
      );

      expect(result.isValid).toBe(false);
    });

    it("rejects unsupported settlement schedules", () => {
      const result = validateRecipientPaymentPreference(
        {
          ...validPreference(),
          settlementSchedule: "unsupported",
        },
        undefined,
        NOW
      );

      expect(result.isValid).toBe(false);
    });

    it("provides informational warnings for non-standard schedules", () => {
      const result = validateRecipientPaymentPreference(
        {
          ...validPreference(),
          settlementSchedule: "accelerated",
        },
        undefined,
        NOW
      );

      expect(result.isValid).toBe(true);

      expect(result.warnings.some((warning) => warning.code === "NON_STANDARD_SCHEDULE")).toBe(
        true
      );
    });

    it("rejects invalid reference timestamps", () => {
      expect(() =>
        validateRecipientPaymentPreference(validPreference(), undefined, Number.NaN)
      ).toThrow(RangeError);
    });
  });

  describe("Privacy protection", () => {
    it("does not expose wallet addresses or sensitive labels", () => {
      const wallet = "GBBD2V64Z3YIJDPHX7DVTQ4Z7L5PH2367P77A6XCHCS77QJ5CQD3PABC";

      const result = validateRecipientPaymentPreference(
        {
          id: wallet,
          label: "alice@example.com",
          preferredAsset: "USDC",
          isActive: false,
        },
        undefined,
        NOW
      );

      const messages = result.warnings.map((warning) => warning.message).join(" ");

      expect(messages).not.toContain(wallet);
      expect(messages).not.toContain("alice@example.com");
    });

    it("does not expose a Stellar wallet address used as a recipient label", () => {
      const wallet = "GBBD2V64Z3YIJDPHX7DVTQ4Z7L5PH2367P77A6XCHCS77QJ5CQD3PABC";

      const result = validateRecipientPaymentPreference(
        {
          ...validPreference(),
          id: "recipient-privacy-001",
          label: wallet,
          isActive: false,
        },
        undefined,
        NOW
      );

      const messages = result.warnings.map((warning) => warning.message).join(" ");

      expect(messages).not.toContain(wallet);
      expect(messages).toContain("recipient-privacy-001");
    });

    it("does not expose salary or payroll information", () => {
      const result = validateRecipientPaymentPreference(
        {
          id: "recipient-privacy",
          label: "Alice",
          preferredAsset: "USDC",
          isActive: false,
          salary: "$250000",
          payrollAmount: "50000",
        },
        undefined,
        NOW
      );

      const messages = result.warnings.map((warning) => warning.message).join(" ");

      expect(messages).not.toContain("250000");
      expect(messages).not.toContain("50000");
      expect(messages).not.toContain("$");
    });
  });

  describe("Batch validation and summaries", () => {
    it("validates multiple preferences", () => {
      const results = validateRecipientPaymentPreferences(
        [
          validPreference(),
          {
            id: "recipient-002",
            status: "inactive",
            preferredAsset: "USDC",
            isActive: false,
          },
        ],
        "USDC",
        NOW
      );

      expect(results).toHaveLength(2);
      expect(results[0].isValid).toBe(true);
      expect(results[1].isValid).toBe(false);
    });

    it("returns an empty array for an empty batch", () => {
      expect(validateRecipientPaymentPreferences([])).toEqual([]);
    });

    it("filters preferences containing warnings", () => {
      const results = validateRecipientPaymentPreferences(
        [
          validPreference(),
          {
            ...validPreference(),
            id: "recipient-002",
            fallbackAsset: "",
          },
        ],
        "USDC",
        NOW
      );

      expect(filterPreferencesWithWarnings(results)).toHaveLength(1);
    });

    it("identifies critical validation failures", () => {
      const results = validateRecipientPaymentPreferences(
        [
          validPreference(),
          {
            ...validPreference(),
            id: "recipient-002",
            status: "revoked",
          },
        ],
        "USDC",
        NOW
      );

      expect(getCriticalPreferenceWarnings(results)).toHaveLength(1);
    });

    it("generates privacy-safe aggregate summaries", () => {
      const results = validateRecipientPaymentPreferences(
        [
          validPreference(),
          {
            id: "recipient-002",
            status: "revoked",
            preferredAsset: "USDC",
          },
        ],
        "USDC",
        NOW
      );

      const summary = summarizeRecipientPaymentPreferenceStatuses(results);

      expect(summary.total).toBe(2);
      expect(summary.validCount).toBe(1);
      expect(summary.blockedCount).toBe(1);
      expect(summary.byStatus.active).toBe(1);
      expect(summary.byStatus.revoked).toBe(1);
    });
  });
});

describe("Preference status compatibility helper", () => {
  it("validates a preference using the status helper", () => {
    const result = validateRecipientPaymentPreferenceStatus(validPreference(), "USDC", NOW);

    expect(result.isValid).toBe(true);
    expect(result.status).toBe("active");
  });
});

describe("Dashboard compatibility and privacy", () => {
  it("uses a safe recipient label in warning messages", () => {
    const result = validateRecipientPaymentPreference(
      {
        ...validPreference(),
        label: "Alice",
        isActive: false,
      },
      undefined,
      NOW
    );

    const warning = result.warnings.find((item) => item.code === "INACTIVE_PREFERENCE");

    expect(warning?.message).toContain("Alice");
  });

  it("uses a safe recipient ID when the display label is sensitive", () => {
    const result = validateRecipientPaymentPreference(
      {
        ...validPreference(),
        id: "recipient-safe-123",
        label: "alice@example.com",
        isActive: false,
      },
      undefined,
      NOW
    );

    const messages = result.warnings.map((item) => item.message).join(" ");

    expect(messages).toContain("recipient-safe-123");
    expect(messages).not.toContain("alice@example.com");
  });

  it("sanitizes asset identifiers in contextual warnings", () => {
    const sensitiveAsset = "private-asset-identifier-that-is-too-long";

    const result = validateRecipientPaymentPreference(
      {
        ...validPreference(),
        preferredAsset: sensitiveAsset,
        settlementSchedule: "accelerated",
      },
      "USDC",
      NOW
    );

    const mismatch = result.warnings.find((item) => item.code === "ASSET_MISMATCH");

    const schedule = result.warnings.find((item) => item.code === "NON_STANDARD_SCHEDULE");

    expect(mismatch?.message).toContain("configured asset");
    expect(mismatch?.message).not.toContain(sensitiveAsset);
    expect(schedule?.message).toContain("accelerated");
  });

  it("detects duplicate assets regardless of letter casing", () => {
    const result = validateRecipientPaymentPreference(
      {
        ...validPreference(),
        fallbackAsset: "usdc",
      },
      undefined,
      NOW
    );

    expect(result.warnings.some((item) => item.code === "DUPLICATE_FALLBACK_ASSET")).toBe(true);
  });

  it("rejects malformed activation and verification flags", () => {
    const result = validateRecipientPaymentPreference(
      {
        ...validPreference(),
        isActive: "yes" as unknown as boolean,
      },
      undefined,
      NOW
    );

    expect(result.isValid).toBe(false);
    expect(result.status).toBe("invalid");

    expect(result.warnings.some((item) => item.code === "INVALID_PREFERENCE_INPUT")).toBe(true);
  });

  it("produces a privacy-safe singular blocked summary", () => {
    const result = validateRecipientPaymentPreference(
      {
        id: "recipient-blocked",
        preferredAsset: "USDC",
        isActive: false,
      },
      undefined,
      NOW
    );

    const summary = summarizeRecipientPaymentPreferenceStatuses([result]);

    expect(summary.total).toBe(1);
    expect(summary.blockedCount).toBe(1);
    expect(summary.summaryMessage).toContain("1 recipient payment preference blocked");
  });
});
