import { ContractExecutionError, ContractErrorCode } from "../errors";

export type SettlementFinalityStatus =
  | "finalized"
  | "pending"
  | "failed"
  | "not_found"
  | "invalid";

export interface SettlementFinalityResult {
  status: SettlementFinalityStatus;
  confirmations: number;
  transactionLedger?: number;
}

export interface SettlementTransactionStatus {
  status: "SUCCESS" | "FAILED" | "NOT_FOUND" | string;
  ledger?: number;
}

export interface SettlementFinalityClient {
  getTransaction(txHash: string): Promise<SettlementTransactionStatus>;
  getLatestLedger(): Promise<{ sequence: number }>;
}

export interface PollSettlementFinalityOptions {
  /** Maximum wait in milliseconds. Defaults to 30 seconds. */
  timeoutMs?: number;
  /** Delay between RPC checks in milliseconds. Defaults to 2 seconds. */
  intervalMs?: number;
  /** Closed ledgers required including the transaction's ledger. Defaults to 1. */
  minConfirmations?: number;
  /** Cancel polling and any pending delay. */
  signal?: AbortSignal;
}

/**
 * Evaluates transaction inclusion and ledger-depth evidence without retaining
 * or returning payroll payloads, employee data, or proof material.
 */
export function validateSettlementFinality(
  transactionStatus: SettlementTransactionStatus,
  latestLedger: number,
  minConfirmations = 1
): SettlementFinalityResult {
  if (!Number.isSafeInteger(minConfirmations) || minConfirmations < 1) {
    throw new RangeError("minConfirmations must be a positive safe integer.");
  }
  if (
    !transactionStatus ||
    typeof transactionStatus !== "object" ||
    !Number.isSafeInteger(latestLedger) ||
    latestLedger < 0
  ) {
    return { status: "invalid", confirmations: 0 };
  }
  if (transactionStatus.status === "FAILED") {
    return { status: "failed", confirmations: 0 };
  }
  if (transactionStatus.status === "NOT_FOUND") {
    return { status: "not_found", confirmations: 0 };
  }
  if (transactionStatus.status !== "SUCCESS") {
    return { status: "invalid", confirmations: 0 };
  }

  const transactionLedger = transactionStatus.ledger;
  if (!Number.isSafeInteger(transactionLedger) || (transactionLedger as number) < 1) {
    return { status: "invalid", confirmations: 0 };
  }

  const confirmations = Math.max(0, latestLedger - (transactionLedger as number) + 1);
  return {
    status: confirmations >= minConfirmations ? "finalized" : "pending",
    confirmations,
    transactionLedger,
  };
}

/**
 * Waits for a settlement transaction to be included and reach the requested
 * closed-ledger depth. Stellar's successful transaction result indicates
 * ledger inclusion; the depth option adds an operational lag cushion.
 */
export async function pollSettlementTransactionFinality(
  client: SettlementFinalityClient,
  txHash: string,
  options: PollSettlementFinalityOptions = {}
): Promise<SettlementFinalityResult> {
  const timeoutMs = options.timeoutMs ?? 30000;
  const intervalMs = options.intervalMs ?? 2000;
  const minConfirmations = options.minConfirmations ?? 1;

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError("timeoutMs must be a positive finite number.");
  }
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new RangeError("intervalMs must be a positive finite number.");
  }
  if (!Number.isSafeInteger(minConfirmations) || minConfirmations < 1) {
    throw new RangeError("minConfirmations must be a positive safe integer.");
  }
  if (!client || typeof client.getTransaction !== "function" || typeof client.getLatestLedger !== "function") {
    throw new TypeError("A settlement finality client with transaction and ledger queries is required.");
  }
  if (typeof txHash !== "string" || txHash.trim() === "") {
    throw new TypeError("A transaction reference is required.");
  }

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    throwIfAborted(options.signal);

    let transaction: SettlementTransactionStatus;
    try {
      transaction = await client.getTransaction(txHash);
    } catch {
      throw new Error("Settlement transaction status could not be verified.");
    }
    throwIfAborted(options.signal);
    if (!transaction || typeof transaction !== "object") {
      return { status: "invalid", confirmations: 0 };
    }

    if (transaction.status === "FAILED") {
      return { status: "failed", confirmations: 0 };
    }
    if (transaction.status !== "NOT_FOUND" && transaction.status !== "SUCCESS") {
      return { status: "invalid", confirmations: 0 };
    }

    if (transaction.status === "SUCCESS") {
      let latestLedger: { sequence: number };
      try {
        latestLedger = await client.getLatestLedger();
      } catch {
        throw new Error("Settlement ledger finality could not be verified.");
      }
      throwIfAborted(options.signal);
      const currentLedger =
        latestLedger && typeof latestLedger.sequence === "number"
          ? latestLedger.sequence
          : Number.NaN;
      const result = validateSettlementFinality(transaction, currentLedger, minConfirmations);
      if (result.status === "invalid") {
        return result;
      }
      if (result.status === "finalized") {
        return result;
      }
    }

    if (Date.now() >= deadline) break;
    await delay(Math.min(intervalMs, deadline - Date.now()), options.signal);
  }

  throw new ContractExecutionError(
    "Settlement transaction finality was not reached before timeout.",
    ContractErrorCode.TRANSACTION_TIMEOUT
  );
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error("Settlement finality polling was cancelled.");
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Settlement finality polling was cancelled."));
      return;
    }

    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new Error("Settlement finality polling was cancelled."));
    };
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}