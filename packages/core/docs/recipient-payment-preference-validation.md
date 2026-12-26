# Recipient Payment Preference Validation

The ZK Payroll SDK provides recipient payment preference validation to identify configuration problems before payroll disbursement.

## Public API

Import the validation utilities:

    import {
      validateRecipientPaymentPreference,
      validateRecipientPaymentPreferenceStatus,
      validateRecipientPaymentPreferences,
      filterPreferencesWithWarnings,
      getCriticalPreferenceWarnings,
      summarizeRecipientPaymentPreferenceStatuses,
      type RecipientPaymentPreference,
    } from "@zk-payroll/core";

## Single Preference Validation

    const preference: RecipientPaymentPreference = {
      id: "recipient-001",
      label: "Alice",
      status: "active",
      preferredAsset: "USDC",
      fallbackAsset: "XLM",
      isVerified: true,
      isActive: true,
      settlementSchedule: "standard",
    };

    const result = validateRecipientPaymentPreference(
      preference,
      "USDC",
    );

    console.log(result.isValid);
    console.log(result.warnings);

## Batch Validation

    const preferences: RecipientPaymentPreference[] = [
      {
        id: "recipient-001",
        preferredAsset: "USDC",
        isVerified: true,
        isActive: true,
      },
      {
        id: "recipient-002",
        preferredAsset: "XLM",
        isVerified: false,
        isActive: true,
      },
    ];

    const results = validateRecipientPaymentPreferences(
      preferences,
      "USDC",
    );

    const summary =
      summarizeRecipientPaymentPreferenceStatuses(results);

## Filtering Results

    const warnings = filterPreferencesWithWarnings(results);

    const critical = getCriticalPreferenceWarnings(results);

## Supported Preference Statuses

- active
- pending_verification
- inactive
- suspended
- revoked
- invalid

## Supported Settlement Schedules

- standard
- accelerated
- deferred
- custom

## Warning Codes

| Code                           | Severity |
| ------------------------------ | -------- |
| INVALID_PREFERENCE_INPUT       | error    |
| INVALID_PREFERENCE_STATUS      | error    |
| MISSING_PREFERRED_ASSET        | error    |
| UNVERIFIED_PREFERENCE          | warning  |
| INACTIVE_PREFERENCE            | error    |
| MISSING_FALLBACK               | info     |
| DUPLICATE_FALLBACK_ASSET       | warning  |
| INVALID_VERIFICATION_TIMESTAMP | error    |
| INVALID_SETTLEMENT_SCHEDULE    | error    |
| NON_STANDARD_SCHEDULE          | info     |
| ASSET_MISMATCH                 | info     |

## Privacy and Security

Warning messages use privacy-safe recipient labels and sanitized asset identifiers.

Aggregate summaries do not expose individual recipient details.

The returned recipientId is retained for application-level correlation. Consumers should avoid logging complete validation results or raw preference records.

The validator does not independently verify on-chain asset availability, asset issuer trust or payment settlement.

## Validation Behaviour

- Invalid preference records are rejected safely.
- Suspended and revoked preferences produce blocking errors.
- Unverified preferences produce warnings.
- Missing required preferred assets produce blocking errors.
- Missing fallback assets produce informational warnings.
- Duplicate fallback assets are detected case-insensitively.
- Invalid and future verification timestamps are rejected.
- Unsupported settlement schedules are rejected.
- Asset mismatches are reported without exposing unsafe identifiers.
