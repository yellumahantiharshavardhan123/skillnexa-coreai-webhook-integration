import fs from 'node:fs';
import path from 'node:path';

/**
 * Idempotency store with in-flight request coalescing and optional JSON file persistence.
 * Ensures duplicate event_id deliveries (sequential or concurrent) produce at most one alert.
 */
export class IdempotencyStore {
  constructor(storePath = '') {
    this.storePath = storePath;
    this.processed = new Map();
    this.inFlight = new Map();
    this.#loadFromDisk();
  }

  #loadFromDisk() {
    if (!this.storePath) return;
    try {
      if (!fs.existsSync(this.storePath)) return;
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [key, val] of Object.entries(parsed)) {
          this.processed.set(key, val);
        }
      }
    } catch {
      // If corrupted or unreadable, start with empty in-memory map rather than crashing.
    }
  }

  #persistToDisk() {
    if (!this.storePath) return;
    const dir = path.dirname(this.storePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.storePath}.tmp.${process.pid}`;
    const data = Object.fromEntries(this.processed.entries());
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.storePath);
  }

  getProcessed(eventId) {
    return this.processed.get(eventId) || null;
  }

  /**
   * Executes `fn` once per `eventId`, coalescing concurrent in-flight calls.
   * Only marks `eventId` as processed if `fn` resolves successfully.
   */
  async runOnce(eventId, fn) {
    const existing = this.processed.get(eventId);
    if (existing) {
      return { duplicate: true, record: existing };
    }

    if (this.inFlight.has(eventId)) {
      const record = await this.inFlight.get(eventId);
      return { duplicate: true, record };
    }

    const promise = (async () => {
      const result = await fn();
      const record = {
        processedAt: new Date().toISOString(),
        ...result,
      };
      this.processed.set(eventId, record);
      this.#persistToDisk();
      return record;
    })();

    this.inFlight.set(eventId, promise);
    try {
      const record = await promise;
      return { duplicate: false, record };
    } finally {
      this.inFlight.delete(eventId);
    }
  }
}
