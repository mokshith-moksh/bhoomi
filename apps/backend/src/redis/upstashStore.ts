import { Redis } from '@upstash/redis';
import type { KeyValueStore } from './store';

const DELETE_IF_EQUALS = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

const INCREMENT_WITH_TTL = `
local value = redis.call('INCR', KEYS[1])
if value == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return value`;

/** Upstash Redis over its HTTPS REST interface (works from any host, no TCP connection pool). */
export class UpstashStore implements KeyValueStore {
  private readonly redis: Redis;

  constructor(url: string, token: string) {
    // Values are stored and returned as plain strings; JSON handling stays in the application.
    this.redis = new Redis({ url, token, automaticDeserialization: false });
  }

  async get(key: string) {
    const value = await this.redis.get<string | null>(key);
    return value === null || value === undefined ? null : String(value);
  }

  async set(key: string, value: string, options: { ttlMs?: number; onlyIfAbsent?: boolean } = {}) {
    const { ttlMs, onlyIfAbsent } = options;
    let reply: unknown;
    if (ttlMs !== undefined && onlyIfAbsent) {
      reply = await this.redis.set(key, value, { px: ttlMs, nx: true });
    } else if (ttlMs !== undefined) {
      reply = await this.redis.set(key, value, { px: ttlMs });
    } else if (onlyIfAbsent) {
      reply = await this.redis.set(key, value, { nx: true });
    } else {
      reply = await this.redis.set(key, value);
    }
    return reply === 'OK';
  }

  async del(key: string) {
    await this.redis.del(key);
  }

  async deleteIfEquals(key: string, expected: string) {
    const deleted = await this.redis.eval(DELETE_IF_EQUALS, [key], [expected]);
    return Number(deleted) === 1;
  }

  async incrementWithTtl(key: string, ttlMs: number) {
    return Number(await this.redis.eval(INCREMENT_WITH_TTL, [key], [String(ttlMs)]));
  }

  async ping() {
    await this.redis.ping();
  }
}
