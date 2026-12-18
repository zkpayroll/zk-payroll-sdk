# Payroll Export Integrity Validation

`AuditIntegrityMarkerManager` creates and verifies tamper-evident markers for payroll and audit exports. The payload must include non-empty `exportId`, `timestamp`, and `payrollBatchId` strings plus a `records` array of JSON-compatible objects. Optional `metadata` must also be a JSON-compatible object. Object keys are canonicalized recursively, while array order is preserved.

```typescript
const manager = new AuditIntegrityMarkerManager();
const marker = manager.generateMarker(exportPayload);
const valid = manager.verifyMarker(exportPayload, marker.marker);
```

Pass the same secret key to `generateMarker` and `verifyMarker` to use HMAC-SHA256. HMAC is recommended when exports contain low-entropy or sensitive fields; an unkeyed hash detects changes but does not conceal data or prevent guessing attacks. Keep the export and key out of logs. Invalid payloads throw a generic `Invalid audit export payload` error; verification returns `false` for malformed payloads and markers.

The marker is bound to the `exportId`, timestamp, payroll batch identifier, records, and metadata. Reordering object keys does not change it; changing array order or any field does.
