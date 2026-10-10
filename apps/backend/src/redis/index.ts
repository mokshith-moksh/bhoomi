import type { AppConfig } from '../config';
import { systemClock } from '../clock';
import type { Logger } from '../logger';
import { MemoryStore } from './memoryStore';
import type { KeyValueStore } from './store';
import { UpstashStore } from './upstashStore';

export function createStore(config: AppConfig, logger: Logger): KeyValueStore {
  if (config.upstash) return new UpstashStore(config.upstash.url, config.upstash.token);
  logger.warn(
    'No Upstash credentials configured: using the in-memory store. State is lost on restart and is not shared between instances.',
  );
  return new MemoryStore(systemClock);
}

export type { KeyValueStore } from './store';
