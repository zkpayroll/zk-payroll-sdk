import { EventCursor, EventCursorStorage, parseEventCursor } from "./EventCursor";

export class LocalStorageCursorStorage implements EventCursorStorage {
  private readonly key: string;

  constructor(key: string = "zk-payroll:indexer:cursor") {
    this.key = key;
  }

  async save(cursor: EventCursor): Promise<void> {
    try {
      const serialized = JSON.stringify(cursor);
      localStorage.setItem(this.key, serialized);
    } catch {
      throw new Error("Failed to save cursor.");
    }
  }

  async load(): Promise<EventCursor | null> {
    try {
      const serialized = localStorage.getItem(this.key);
      if (serialized === null) return null;
      return parseEventCursor(JSON.parse(serialized) as unknown);
    } catch {
      throw new Error("Failed to load cursor.");
    }
  }

  async delete(): Promise<void> {
    try {
      localStorage.removeItem(this.key);
    } catch {
      throw new Error("Failed to delete cursor.");
    }
  }
}
