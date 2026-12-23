export type CursorPosition = "ledger" | "transaction" | "operation" | "event";

export interface EventCursorState {
  ledgerSequence: number;
  transactionPosition: number;
  operationPosition: number;
  eventPosition: number;
}

export interface EventCursor {
  state: EventCursorState;
  lastEventId: string;
  lastBatchRoot: string;
  capturedAt: number;
  isCorrupted: boolean;
}

/**
 * Validate an untrusted, deserialized cursor before using it to resume event
 * processing. Invalid cursors fail with a fixed message that does not include
 * cursor identifiers or payload data.
 */
export function parseEventCursor(value: unknown): EventCursor {
  if (!isRecord(value) || !isRecord(value.state)) {
    throw new TypeError("Invalid event cursor.");
  }

  const state = value.state;
  if (
    !isCursorPosition(state.ledgerSequence) ||
    !isCursorPosition(state.transactionPosition) ||
    !isCursorPosition(state.operationPosition) ||
    !isCursorPosition(state.eventPosition) ||
    typeof value.lastEventId !== "string" ||
    typeof value.lastBatchRoot !== "string" ||
    !isCursorPosition(value.capturedAt) ||
    typeof value.isCorrupted !== "boolean"
  ) {
    throw new TypeError("Invalid event cursor.");
  }

  return {
    state: {
      ledgerSequence: state.ledgerSequence,
      transactionPosition: state.transactionPosition,
      operationPosition: state.operationPosition,
      eventPosition: state.eventPosition,
    },
    lastEventId: value.lastEventId,
    lastBatchRoot: value.lastBatchRoot,
    capturedAt: value.capturedAt,
    isCorrupted: value.isCorrupted,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCursorPosition(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export interface EventCursorStorage {
  save(cursor: EventCursor): Promise<void>;
  load(): Promise<EventCursor | null>;
  delete(): Promise<void>;
}

export interface ReplayDetectionResult {
  isReplayed: boolean;
  duplicateEventId?: string;
  duplicateBatchRoot?: string;
  reason?: string;
}

export interface EventReplayDetector {
  detectReplay(eventId: string, batchRoot: string): Promise<ReplayDetectionResult>;
  recordEvent(eventId: string, batchRoot: string): Promise<void>;
  clear(): Promise<void>;
}

export interface IdempotentEventProcessorOptions {
  cursorStorage: EventCursorStorage;
  replayDetector: EventReplayDetector;
  onCorruptionDetected?: (cursor: EventCursor) => Promise<void>;
}

export interface EventProcessingResult {
  success: boolean;
  error?: string;
  replayDetected: boolean;
  cursorAdvanced: boolean;
}
