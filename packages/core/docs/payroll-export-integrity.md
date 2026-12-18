# Payroll export integrity

`exportDraft` returns the serialized draft and its checksum. Before importing a
draft from storage or a transport, call `validateDraftExportIntegrity(data,
checksum)` to check the exact serialized string. The result is a discriminated
object with `isValid` and a stable failure `code`; it never includes draft
contents.

`importDraft(data, checksum)` performs the same check when a checksum is
provided. The checksum remains optional for compatibility with existing
unchecked imports. Validation warnings for malformed amounts are generic and
do not include the supplied value. The checksum is intended to detect
accidental corruption, not to authenticate an exporter or replace a digital
signature.