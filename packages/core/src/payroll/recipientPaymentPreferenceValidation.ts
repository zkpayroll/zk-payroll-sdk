/**
 * Recipient payment preference validation (#1124).
 *
 * Provides privacy-safe validation for recipient payment preferences,
 * including lifecycle status, asset configuration and settlement schedules.
 */

export type RecipientPaymentPreferenceStatus =
  "active" | "pending_verification" | "inactive" | "suspended" | "revoked" | "invalid";

export interface RecipientPaymentPreference {
  id: string;
  label?: string;
  status?: string | null;
  preferredAsset?: string;
  isVerified?: boolean;
  isActive?: boolean;
  fallbackAsset?: string;
  settlementSchedule?: string;
  verifiedAt?: string;
}

export type PaymentPreferenceWarningCode =
  | "INVALID_PREFERENCE_INPUT"
  | "INVALID_PREFERENCE_STATUS"
  | "MISSING_PREFERRED_ASSET"
  | "UNVERIFIED_PREFERENCE"
  | "INACTIVE_PREFERENCE"
  | "MISSING_FALLBACK"
  | "DUPLICATE_FALLBACK_ASSET"
  | "INVALID_VERIFICATION_TIMESTAMP"
  | "INVALID_SETTLEMENT_SCHEDULE"
  | "NON_STANDARD_SCHEDULE"
  | "ASSET_MISMATCH";

export interface PaymentPreferenceWarning {
  code: PaymentPreferenceWarningCode;
  level: "warning" | "error" | "info";
  message: string;
  suggestedAction?: string;
}

export interface RecipientPaymentPreferenceValidation {
  recipientId: string;
  status?: RecipientPaymentPreferenceStatus;
  isValid: boolean;
  warnings: PaymentPreferenceWarning[];
  validatedAt: string;
}

export interface RecipientPaymentPreferenceStatusSummary {
  total: number;
  validCount: number;
  warningCount: number;
  blockedCount: number;
  byStatus: Record<RecipientPaymentPreferenceStatus, number>;
  summaryMessage: string;
}

const VALID_STATUSES = new Set<string>([
  "active",
  "pending_verification",
  "inactive",
  "suspended",
  "revoked",
]);

const VALID_SETTLEMENT_SCHEDULES = new Set<string>([
  "standard",
  "accelerated",
  "deferred",
  "custom",
]);

type PreferenceRecord = Record<string, unknown>;

function isRecord(value: unknown): value is PreferenceRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Returns a safe display label without exposing addresses,
 * email addresses or other sensitive identifiers.
 */
function privacySafeRecipientLabel(preference: PreferenceRecord): string {
  const isSensitiveIdentifier = (value: string): boolean =>
    value.length > 64 ||
    /[@$]/.test(value) ||
    /\d{4,}/.test(value) ||
    /^[GC][A-Z2-7]{55}$/.test(value) ||
    /^[A-Z][A-Z0-9]{39,}$/.test(value) ||
    /^[a-zA-Z0-9_-]{24,}$/.test(value);

  const label = typeof preference.label === "string" ? preference.label.trim() : "";

  if (label && !isSensitiveIdentifier(label)) {
    return label;
  }

  const id = typeof preference.id === "string" ? preference.id.trim() : "";

  if (id && !isSensitiveIdentifier(id)) {
    return id;
  }

  return "Recipient";
}

/**
 * Returns an asset code safe for warning messages.
 */
function privacySafeAssetCode(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  if (!trimmed) return null;

  return /^[A-Za-z0-9._-]{1,16}$/.test(trimmed) ? trimmed : "configured asset";
}

function createWarning(
  code: PaymentPreferenceWarningCode,
  level: "warning" | "error" | "info",
  message: string,
  suggestedAction: string
): PaymentPreferenceWarning {
  return { code, level, message, suggestedAction };
}

function invalidInputResult(validatedAt: string): RecipientPaymentPreferenceValidation {
  return {
    recipientId: "unknown",
    status: "invalid",
    isValid: false,
    warnings: [
      createWarning(
        "INVALID_PREFERENCE_INPUT",
        "error",
        "Recipient payment preference record is missing required identification.",
        "Provide a valid recipient payment preference entry."
      ),
    ],
    validatedAt,
  };
}

function resolveEvaluatedStatus(
  explicitStatus: string | null,
  hasValidExplicitStatus: boolean,
  hasStructuralError: boolean,
  isActive: boolean | undefined,
  isVerified: boolean | undefined
): RecipientPaymentPreferenceStatus {
  if (hasStructuralError || (explicitStatus !== null && !hasValidExplicitStatus)) {
    return "invalid";
  }

  if (explicitStatus === "suspended" || explicitStatus === "revoked") {
    return explicitStatus;
  }

  if (explicitStatus === "inactive" || isActive === false) {
    return "inactive";
  }

  if (explicitStatus === "pending_verification" || isVerified === false) {
    return "pending_verification";
  }

  return "active";
}

/**
 * Validates a recipient's payment preference.
 *
 * @param preference Untrusted preference record.
 * @param companyDefaultAsset Company's default asset for comparison.
 * @param now Reference timestamp in epoch milliseconds.
 */
export function validateRecipientPaymentPreference(
  preference: unknown,
  companyDefaultAsset?: string,
  now: number = Date.now()
): RecipientPaymentPreferenceValidation {
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) {
    throw new RangeError("Reference timestamp must be a valid epoch value.");
  }

  const validatedAt = new Date(now).toISOString();

  if (!isRecord(preference) || typeof preference.id !== "string" || !preference.id.trim()) {
    return invalidInputResult(validatedAt);
  }

  const recipientId = preference.id.trim();
  const recipientLabel = privacySafeRecipientLabel(preference);
  const warnings: PaymentPreferenceWarning[] = [];

  const isActive = typeof preference.isActive === "boolean" ? preference.isActive : undefined;

  const isVerified = typeof preference.isVerified === "boolean" ? preference.isVerified : undefined;

  let hasStructuralError = false;

  const addWarning = (
    code: PaymentPreferenceWarningCode,
    level: "warning" | "error" | "info",
    message: string,
    action: string
  ): void => {
    warnings.push(createWarning(code, level, message, action));
  };

  if (
    (preference.isActive !== undefined && typeof preference.isActive !== "boolean") ||
    (preference.isVerified !== undefined && typeof preference.isVerified !== "boolean")
  ) {
    hasStructuralError = true;

    addWarning(
      "INVALID_PREFERENCE_INPUT",
      "error",
      `${recipientLabel}'s activation or verification flags are invalid.`,
      "Use boolean values for activation and verification."
    );
  }

  const hasExplicitStatus = preference.status !== undefined && preference.status !== null;

  const normalizedStatus =
    typeof preference.status === "string" ? preference.status.trim().toLowerCase() : null;

  const hasValidExplicitStatus = normalizedStatus !== null && VALID_STATUSES.has(normalizedStatus);

  if (hasExplicitStatus) {
    if (!hasValidExplicitStatus) {
      hasStructuralError = true;

      addWarning(
        "INVALID_PREFERENCE_STATUS",
        "error",
        `${recipientLabel}'s payment preference has an unrecognized status.`,
        "Set a supported payment preference lifecycle status."
      );
    } else if (normalizedStatus === "suspended" || normalizedStatus === "revoked") {
      addWarning(
        "INVALID_PREFERENCE_STATUS",
        "error",
        `${recipientLabel}'s payment preference is ${normalizedStatus} and cannot receive payouts.`,
        "Restore or replace the preference before disbursement."
      );
    } else if (normalizedStatus === "active" && (isActive === false || isVerified === false)) {
      hasStructuralError = true;

      addWarning(
        "INVALID_PREFERENCE_STATUS",
        "error",
        `${recipientLabel}'s active preference conflicts with its verification or activation state.`,
        "Reconcile the preference status flags and verify the configuration."
      );
    } else if (normalizedStatus === "inactive" && isActive !== false) {
      addWarning(
        "INACTIVE_PREFERENCE",
        "error",
        `${recipientLabel}'s payment preference is inactive. Payments will not be processed.`,
        "Activate the preference or select another payment method."
      );
    } else if (normalizedStatus === "pending_verification" && isVerified !== false) {
      addWarning(
        "UNVERIFIED_PREFERENCE",
        "warning",
        `${recipientLabel}'s payment preference is awaiting verification.`,
        "Verify the payment preference in recipient settings."
      );
    }
  }

  const preferredAsset =
    typeof preference.preferredAsset === "string" ? preference.preferredAsset.trim() : "";

  const fallbackAsset =
    typeof preference.fallbackAsset === "string" ? preference.fallbackAsset.trim() : "";

  const safePreferredAsset = privacySafeAssetCode(preferredAsset);

  const safeFallbackAsset = privacySafeAssetCode(fallbackAsset);

  const safeCompanyDefault = privacySafeAssetCode(companyDefaultAsset);

  if (
    (preference.preferredAsset !== undefined && typeof preference.preferredAsset !== "string") ||
    (preference.fallbackAsset !== undefined && typeof preference.fallbackAsset !== "string")
  ) {
    hasStructuralError = true;

    addWarning(
      "INVALID_PREFERENCE_INPUT",
      "error",
      `${recipientLabel}'s asset configuration is invalid.`,
      "Provide payment asset identifiers as strings."
    );
  }

  const hasBlankPreferredAsset =
    preference.preferredAsset !== undefined && preferredAsset.length === 0;

  const requiresPreferredAsset = normalizedStatus === "active" || isActive === true;

  if (hasBlankPreferredAsset || (requiresPreferredAsset && !preferredAsset)) {
    hasStructuralError = true;

    addWarning(
      "MISSING_PREFERRED_ASSET",
      "error",
      `${recipientLabel} does not have a valid preferred payout asset configured.`,
      "Configure a supported preferred payout asset."
    );
  }

  if (preferredAsset && isVerified === false) {
    addWarning(
      "UNVERIFIED_PREFERENCE",
      "warning",
      `${recipientLabel}'s payment preference has not been verified.`,
      "Verify the payment preference in recipient settings."
    );
  }

  if (preferredAsset && isActive === false) {
    addWarning(
      "INACTIVE_PREFERENCE",
      "error",
      `${recipientLabel}'s payment preference is inactive. Payments will not be processed.`,
      "Activate the preference or select another payment method."
    );
  }

  if (preferredAsset && !fallbackAsset) {
    addWarning(
      "MISSING_FALLBACK",
      "info",
      `${recipientLabel} has no fallback payment preference configured.`,
      "Consider adding a fallback asset to handle primary asset failures."
    );
  }

  if (
    preferredAsset &&
    fallbackAsset &&
    preferredAsset.toUpperCase() === fallbackAsset.toUpperCase()
  ) {
    addWarning(
      "DUPLICATE_FALLBACK_ASSET",
      "warning",
      `${recipientLabel}'s fallback asset (${safeFallbackAsset}) matches the primary preferred asset.`,
      "Choose a distinct fallback asset or remove the redundant fallback."
    );
  }

  if (preference.verifiedAt !== undefined) {
    const parsedVerifiedAt =
      typeof preference.verifiedAt === "string" ? Date.parse(preference.verifiedAt) : Number.NaN;

    if (
      typeof preference.verifiedAt !== "string" ||
      !preference.verifiedAt.trim() ||
      !Number.isFinite(parsedVerifiedAt) ||
      parsedVerifiedAt > now
    ) {
      hasStructuralError = true;

      addWarning(
        "INVALID_VERIFICATION_TIMESTAMP",
        "error",
        `${recipientLabel}'s payment preference verification timestamp is invalid.`,
        "Re-verify the preference and record a valid timestamp."
      );
    }
  }

  if (preference.settlementSchedule !== undefined) {
    const schedule =
      typeof preference.settlementSchedule === "string" ? preference.settlementSchedule.trim() : "";

    if (!VALID_SETTLEMENT_SCHEDULES.has(schedule)) {
      hasStructuralError = true;

      addWarning(
        "INVALID_SETTLEMENT_SCHEDULE",
        "error",
        `${recipientLabel}'s settlement schedule is not recognized.`,
        "Choose standard, accelerated, deferred or custom settlement."
      );
    } else if (schedule !== "standard") {
      addWarning(
        "NON_STANDARD_SCHEDULE",
        "info",
        `${recipientLabel} has a non-standard settlement schedule: ${schedule}.`,
        "Confirm that the schedule complies with payroll policy."
      );
    }
  }

  const rawCompanyDefault =
    typeof companyDefaultAsset === "string" ? companyDefaultAsset.trim() : "";

  if (
    safeCompanyDefault &&
    safePreferredAsset &&
    preferredAsset.toUpperCase() !== rawCompanyDefault.toUpperCase()
  ) {
    addWarning(
      "ASSET_MISMATCH",
      "info",
      `${recipientLabel}'s preferred asset (${safePreferredAsset}) differs from the company default (${safeCompanyDefault}).`,
      "Confirm that the asset difference is intentional."
    );
  }

  const status = resolveEvaluatedStatus(
    normalizedStatus,
    hasValidExplicitStatus,
    hasStructuralError,
    isActive,
    isVerified
  );

  return {
    recipientId,
    status,
    isValid: warnings.every((warning) => warning.level !== "error"),
    warnings,
    validatedAt,
  };
}

/**
 * Validates recipient payment preference status.
 */
export function validateRecipientPaymentPreferenceStatus(
  preference: unknown,
  companyDefaultAsset?: string,
  now: number = Date.now()
): RecipientPaymentPreferenceValidation {
  return validateRecipientPaymentPreference(preference, companyDefaultAsset, now);
}

/**
 * Validates multiple recipient payment preferences.
 */
export function validateRecipientPaymentPreferences(
  preferences: readonly unknown[],
  companyDefaultAsset?: string,
  now: number = Date.now()
): RecipientPaymentPreferenceValidation[] {
  if (!Array.isArray(preferences)) return [];

  return preferences.map((preference) =>
    validateRecipientPaymentPreference(preference, companyDefaultAsset, now)
  );
}

/**
 * Filters validations containing warnings.
 */
export function filterPreferencesWithWarnings(
  validations: readonly RecipientPaymentPreferenceValidation[]
): RecipientPaymentPreferenceValidation[] {
  return validations.filter((validation) => validation.warnings.length > 0);
}

/**
 * Returns validations containing blocking errors.
 */
export function getCriticalPreferenceWarnings(
  validations: readonly RecipientPaymentPreferenceValidation[]
): RecipientPaymentPreferenceValidation[] {
  return validations.filter((validation) =>
    validation.warnings.some((warning) => warning.level === "error")
  );
}

/**
 * Generates an aggregate summary without exposing recipient details.
 */
export function summarizeRecipientPaymentPreferenceStatuses(
  validations: readonly RecipientPaymentPreferenceValidation[]
): RecipientPaymentPreferenceStatusSummary {
  const byStatus: Record<RecipientPaymentPreferenceStatus, number> = {
    active: 0,
    pending_verification: 0,
    inactive: 0,
    suspended: 0,
    revoked: 0,
    invalid: 0,
  };

  let validCount = 0;
  let warningCount = 0;
  let blockedCount = 0;

  for (const entry of validations) {
    const status = entry.status ?? (entry.isValid ? "active" : "invalid");

    byStatus[status] += 1;

    if (!entry.isValid) {
      blockedCount += 1;
    } else if (entry.warnings.some((warning) => warning.level === "warning")) {
      warningCount += 1;
    } else {
      validCount += 1;
    }
  }

  let summaryMessage = "No recipient payment preferences to validate.";

  if (validations.length > 0) {
    if (blockedCount > 0) {
      summaryMessage = `${blockedCount} recipient payment preference${blockedCount === 1 ? "" : "s"} blocked due to inactive, suspended, revoked, or invalid status.`;
    } else if (warningCount > 0) {
      summaryMessage = `${warningCount} recipient payment preference${warningCount === 1 ? "" : "s"} require verification or review.`;
    } else {
      summaryMessage = `All ${validations.length} recipient payment preference${validations.length === 1 ? "" : "s"} are valid.`;
    }
  }

  return {
    total: validations.length,
    validCount,
    warningCount,
    blockedCount,
    byStatus,
    summaryMessage,
  };
}
