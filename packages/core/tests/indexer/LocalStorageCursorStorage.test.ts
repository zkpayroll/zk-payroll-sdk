import { LocalStorageCursorStorage } from "../../src/indexer/LocalStorageCursorStorage";
import { parseEventCursor, type EventCursor } from "../../src/indexer/EventCursor";

describe("event cursor parsing", () => {
  const validCursor: EventCursor = {
    state: {
      ledgerSequence: 0,
      transactionPosition: 0,
      operationPosition: 0,
      eventPosition: 0,
    },
    lastEventId: "event-id",
    lastBatchRoot: "batch-root",
    capturedAt: 0,
    isCorrupted: false,
  };

  it("accepts a valid cursor at the zero boundary", () => {
    expect(parseEventCursor(validCursor)).toEqual(validCursor);
  });

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid cursor positions without exposing cursor data (%s)",
    (ledgerSequence) => {
      const invalidCursor = {
        ...validCursor,
        state: { ...validCursor.state, ledgerSequence },
        lastEventId: "sensitive-event-id",
      };

      expect(() => parseEventCursor(invalidCursor)).toThrow("Invalid event cursor.");
      expect(() => parseEventCursor(invalidCursor)).not.toThrow("sensitive-event-id");
    }
  );

  it("rejects malformed or incomplete cursor objects", () => {
    expect(() => parseEventCursor(null)).toThrow("Invalid event cursor.");
    expect(() => parseEventCursor({ ...validCursor, state: {} })).toThrow(
      "Invalid event cursor."
    );
  });

  describe("LocalStorageCursorStorage.load", () => {
    const values = new Map<string, string>();
    const localStorageMock = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };

    beforeAll(() => {
      Object.defineProperty(global, "localStorage", {
        value: localStorageMock,
        configurable: true,
      });
    });

    beforeEach(() => values.clear());

    it("loads a valid serialized cursor", async () => {
      const storage = new LocalStorageCursorStorage();
      await storage.save(validCursor);

      await expect(storage.load()).resolves.toEqual(validCursor);
    });

    it("rejects malformed serialized cursors with a fixed error", async () => {
      const storage = new LocalStorageCursorStorage();
      values.set("zk-payroll:indexer:cursor", '{"lastEventId":"private-data"}');

      await expect(storage.load()).rejects.toThrow("Failed to load cursor.");
      await expect(storage.load()).rejects.not.toThrow("private-data");
    });

    it("does not treat an empty stored value as a missing cursor", async () => {
      const storage = new LocalStorageCursorStorage();
      values.set("zk-payroll:indexer:cursor", "");

      await expect(storage.load()).rejects.toThrow("Failed to load cursor.");
    });
  });
});
