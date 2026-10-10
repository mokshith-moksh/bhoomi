import type { Clock } from '../clock';
import type { KeyValueStore } from './store';

/**
 * In-process stand-in for Redis, used by the automated tests and by local development when no
 * Upstash credentials are configured. It is NOT shared between processes, so it must not be
 * used for a real deployment.
 */
export class MemoryStore implements KeyValueStore {
  private readonly data = new Map<string, { value: string; expiresAt: number | null }>();
  /** Test hook: when set, every operation rejects, simulating a Redis outage. */
  failWith: Error | null = null;

  constructor(private readonly clock: Pick<Clock, 'now'>) {}

  private live(key: string) {
    if (this.failWith) throw this.failWith;
    const entry = this.data.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== null && entry.expiresAt <= this.clock.now()) {
      this.data.delete(key);
      return undefined;
    }
    return entry;
  }

  async get(key: string) {
    return this.live(key)?.value ?? null;
  }

  async set(key: string, value: string, options: { ttlMs?: number; onlyIfAbsent?: boolean } = {}) {
    if (options.onlyIfAbsent && this.live(key)) return false;
    if (this.failWith) throw this.failWith;
    this.data.set(key, {
      value,
      expiresAt: options.ttlMs !== undefined ? this.clock.now() + options.ttlMs : null,
    });
    return true;
  }

  async del(key: string) {
    this.live(key);
    this.data.delete(key);
  }

  async deleteIfEquals(key: string, expected: string) {
    if (this.live(key)?.value !== expected) return false;
    this.data.delete(key);
    return true;
  }

  async incrementWithTtl(key: string, ttlMs: number) {
    const entry = this.live(key);
    if (!entry) {
      this.data.set(key, { value: '1', expiresAt: this.clock.now() + ttlMs });
      return 1;
    }
    const next = Number(entry.value) + 1;
    entry.value = String(next);
    return next;
  }

  async ping() {
    if (this.failWith) throw this.failWith;
  }

  keys(): string[] {
    return [...this.data.keys()].filter((k) => this.live(k));
  }
}
