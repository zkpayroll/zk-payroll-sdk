# Event cursor parsing

`LocalStorageCursorStorage` treats stored cursor JSON as untrusted input. On
load, it validates that the cursor contains a state with non-negative safe
integer ledger, transaction, operation, and event positions; string event and
batch identifiers; a non-negative safe integer capture time; and a boolean
corruption flag. Zero is valid for positions and capture time.

Malformed JSON or a cursor with an invalid shape causes `load()` to reject with
the fixed message `Failed to load cursor.`. It does not silently reset to the
beginning of the event stream, and errors do not include serialized cursor
contents or identifiers. `parseEventCursor()` is exported for validating
deserialized cursor data in other storage adapters; it rejects invalid values
with the fixed message `Invalid event cursor.`.
