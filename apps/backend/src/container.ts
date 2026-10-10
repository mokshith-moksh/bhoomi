import type { Clock } from './clock';
import type { AppConfig } from './config';
import type { Logger } from './logger';
import { GlobalDispatcher } from './queue/dispatcher';
import type { KeyValueStore } from './redis/store';
import { GovClient, type FetchLike } from './services/govClient';
import { SearchService, type KeepAlive } from './services/searchService';
import { UpstreamService } from './services/upstreamService';

/** Wires the services together. Tests pass a fake store, clock and fetch. */
export function buildServices(deps: {
  config: AppConfig;
  store: KeyValueStore;
  clock: Clock;
  fetchImpl: FetchLike;
  logger: Logger;
  keepAlive?: KeepAlive;
}) {
  const { config, store, clock, fetchImpl, logger } = deps;
  const dispatcher = new GlobalDispatcher(store, clock, config, logger);
  const gov = new GovClient(fetchImpl, config.httpTimeoutMs, () => clock.now());
  const upstream = new UpstreamService(store, dispatcher, gov, clock, config, logger);
  const service = new SearchService(store, upstream, clock, config, logger, deps.keepAlive);
  return { dispatcher, gov, upstream, service };
}
