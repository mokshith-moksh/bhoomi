/**
 * The small set of Redis operations the application relies on. Every method is a single
 * atomic Redis command or script, so it is safe to call from several server instances.
 */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  /** Returns false only when `onlyIfAbsent` is set and the key already exists (SET NX). */
  set(key: string, value: string, options?: { ttlMs?: number; onlyIfAbsent?: boolean }): Promise<boolean>;
  del(key: string): Promise<void>;
  /** Deletes the key only if it still holds `expected`. Used to release locks safely. */
  deleteIfEquals(key: string, expected: string): Promise<boolean>;
  /** Increments a counter, giving it a TTL when it is first created. */
  incrementWithTtl(key: string, ttlMs: number): Promise<number>;
  ping(): Promise<void>;
}

export async function getJson<T>(store: KeyValueStore, key: string): Promise<T | null> {
  const raw = await store.get(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
