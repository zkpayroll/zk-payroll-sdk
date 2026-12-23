# Payroll dry-run preview

`executePayrollDryRun()` validates a payroll batch and returns its total,
recipient count, optional fee estimate, and stable issue codes. It does not sign,
prove, or submit the payroll. Empty batches and batches with invalid amounts,
assets, or duplicate employees are marked as not submittable; fee estimation is
skipped when validation has already failed.

Issue messages are generic and do not include employee identifiers. If the
optional fee estimator throws, the preview returns `FEE_ESTIMATION_FAILED` with
a fixed message instead of propagating the estimator's error, which may contain
payroll-sensitive details. The resulting preview is marked incomplete and not
submittable. Integrators should apply the same privacy rules to diagnostics
inside their own fee-estimation callbacks.
