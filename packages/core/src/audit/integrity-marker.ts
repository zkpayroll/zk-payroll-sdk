import { createHash, createHmac, timingSafeEqual } from "crypto";

export interface AuditExportPayload {
  exportId: string;
  timestamp: string;
  payrollBatchId: string;
  records: Array<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
}

export interface IntegrityMarkerResult {
  exportId: string;
  marker: string;
  algorithm: string;
  createdAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalize(value: unknown, ancestors: WeakSet<object> = new WeakSet()): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value)!;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return JSON.stringify(value)!;
  }
  if (typeof value !== "object") {
    throw new Error("Invalid audit export payload");
  }
  if (ancestors.has(value)) {
    throw new Error("Invalid audit export payload");
  }

  ancestors.add(value);
  let result: string;
  if (Array.isArray(value)) {
    result = `[${Array.from(value, (item) => canonicalize(item, ancestors)).join(",")}]`;
  } else {
    if (!isRecord(value)) {
      throw new Error("Invalid audit export payload");
    }
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key], ancestors)}`);
    result = `{${entries.join(",")}}`;
  }
  ancestors.delete(value);
  return result;
}

function canonicalizePayload(payload: unknown): { exportId: string; canonicalString: string } {
  try {
    if (!isRecord(payload)) {
      throw new Error("Invalid audit export payload");
    }
    if (
      typeof payload.exportId !== "string" ||
      payload.exportId.trim().length === 0 ||
      typeof payload.timestamp !== "string" ||
      payload.timestamp.trim().length === 0 ||
      typeof payload.payrollBatchId !== "string" ||
      payload.payrollBatchId.trim().length === 0 ||
      !Array.isArray(payload.records) ||
      !payload.records.every(isRecord) ||
      (payload.metadata !== undefined && !isRecord(payload.metadata))
    ) {
      throw new Error("Invalid audit export payload");
    }

    const canonicalString = canonicalize({
      exportId: payload.exportId,
      timestamp: payload.timestamp,
      payrollBatchId: payload.payrollBatchId,
      records: payload.records,
      metadata: payload.metadata ?? {},
    });
    return { exportId: payload.exportId, canonicalString };
  } catch {
    throw new Error("Invalid audit export payload");
  }
}

export class AuditIntegrityMarkerManager {
  private algorithm: string;

  constructor(algorithm: string = "sha256") {
    this.algorithm = algorithm;
  }

  public generateMarker(payload: AuditExportPayload, secretKey?: string): IntegrityMarkerResult {
    const { exportId, canonicalString } = canonicalizePayload(payload);

    let marker: string;
    if (secretKey !== undefined) {
      marker = createHmac(this.algorithm, secretKey).update(canonicalString).digest("hex");
    } else {
      marker = createHash(this.algorithm).update(canonicalString).digest("hex");
    }

    return {
      exportId,
      marker,
      algorithm: this.algorithm,
      createdAt: new Date().toISOString(),
    };
  }

  public verifyMarker(payload: AuditExportPayload, marker: string, secretKey?: string): boolean {
    try {
      if (typeof marker !== "string" || !/^[a-f\d]+$/i.test(marker)) {
        return false;
      }
      const generated = this.generateMarker(payload, secretKey);
      const expected = Buffer.from(generated.marker, "hex");
      const supplied = Buffer.from(marker, "hex");
      return expected.length === supplied.length && timingSafeEqual(expected, supplied);
    } catch {
      return false;
    }
  }
}
