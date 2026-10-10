import { randomUUID } from 'node:crypto';
import type { Clock } from '../clock';
import { describeError, type Logger } from '../logger';
import { keys } from '../redis/keys';
import { getJson, type KeyValueStore } from '../redis/store';
import type { AttemptOutcome } from '../services/govClient';

export type BlockReason = 'RATE_LIMITED' | 'CIRCUIT_OPEN';

/** Dispatch is paused for longer than the caller is prepared to wait, or the queue is too long. */
export class DispatchBlockedError extends Error {
  override name = 'DispatchBlockedError';
  constructor(
    readonly reason: BlockReason | 'BUSY',
    readonly waitMs: number,
  ) {
    super(`dispatch blocked: ${reason}`);
  }
}

export interface DispatcherOptions {
  minRequestIntervalMs: number;
  httpTimeoutMs: number;
  circuitFailureThreshold: number;
  circuitOpenMs: number;
  maxBlockWaitMs: number;
  maxDispatchWaitMs: number;
  defaultRetryAfterMs: number;
}

export type DispatchResult<T> =
  | { sent: false; value: T }
  | { sent: true; outcome: AttemptOutcome<T> };

interface Block {
  until: number;
  reason: BlockReason;
}

const LOCK_POLL_MS = 200;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;

/**
 * The single gate every request to the government service passes through.
 *
 * Coordination lives in Redis so that it holds across server instances:
 *  - a lock (SET NX PX) allows one outbound request at a time, globally. It carries a TTL
 *    longer than any single attempt, so a crashed process cannot hold it forever;
 *  - a "next start" timestamp enforces the minimum gap between request starts;
 *  - a "block" record pauses all dispatch during a 429 cooldown or while the circuit is open.
 *
 * The pacing and block keys are only ever written by the current lock holder, which is what
 * makes their read-then-write updates safe.
 */
export class GlobalDispatcher {
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: KeyValueStore,
    private readonly clock: Clock,
    private readonly options: DispatcherOptions,
    private readonly logger: Logger,
  ) {}

  /**
   * Runs one outbound attempt under the global gate.
   * `precheck` runs after the gate is held and before anything is sent; returning a value
   * (for example a cache entry another search just wrote) skips the request entirely.
   */
  async execute<T>(params: {
    signal: AbortSignal;
    precheck?: () => Promise<T | undefined>;
    attempt: (signal: AbortSignal) => Promise<AttemptOutcome<T>>;
  }): Promise<DispatchResult<T>> {
    const { signal, precheck, attempt } = params;
    const deadline = this.clock.now() + this.options.maxDispatchWaitMs;
    const releaseLocal = await this.acquireLocal(signal);
    try {
      const token = await this.acquireGlobal(signal, deadline);
      try {
        if (precheck) {
          const hit = await precheck();
          if (hit !== undefined) return { sent: false, value: hit };
        }
        await this.pace(signal);
        const outcome = await attempt(signal);
        await this.record(outcome);
        return { sent: true, outcome };
      } finally {
        await this.store
          .deleteIfEquals(keys.dispatchLock, token)
          .catch((err) => this.logger.warn('dispatch lock release failed', { error: describeError(err) }));
      }
    } finally {
      releaseLocal();
    }
  }

  /** In-process queue, so each instance contends for the Redis lock with one waiter at a time. */
  private async acquireLocal(signal: AbortSignal): Promise<() => void> {
    let release!: () => void;
    const mine = new Promise<void>((resolve) => (release = resolve));
    const previous = this.tail;
    this.tail = previous.then(() => mine);
    try {
      await Promise.race([previous, rejectOnAbort(signal)]);
      signal.throwIfAborted();
    } catch (err) {
      release();
      throw err;
    }
    return release;
  }

  private async acquireGlobal(signal: AbortSignal, deadline: number): Promise<string> {
    const token = randomUUID();
    const lockTtlMs = this.options.minRequestIntervalMs + this.options.httpTimeoutMs + 5000;
    let waitLimit = deadline;
    for (;;) {
      signal.throwIfAborted();
      const acquired = await this.store.set(keys.dispatchLock, token, {
        ttlMs: lockTtlMs,
        onlyIfAbsent: true,
      });
      if (!acquired) {
        if (this.clock.now() >= waitLimit) throw new DispatchBlockedError('BUSY', 0);
        await this.clock.sleep(LOCK_POLL_MS + Math.floor(this.clock.random() * 100), signal);
        continue;
      }

      const block = await this.readBlock().catch(async (err) => {
        await this.store.deleteIfEquals(keys.dispatchLock, token).catch(() => {});
        throw err;
      });
      if (!block) return token;

      // Dispatch is paused. Give the lock back and wait the cooldown out, if it is short enough.
      await this.store.deleteIfEquals(keys.dispatchLock, token);
      const waitMs = block.until - this.clock.now();
      if (waitMs > this.options.maxBlockWaitMs) throw new DispatchBlockedError(block.reason, waitMs);
      await this.clock.sleep(waitMs + 1, signal);
      waitLimit += waitMs;
    }
  }

  private async readBlock(): Promise<Block | null> {
    const block = await getJson<Block>(this.store, keys.dispatchBlock);
    if (!block || typeof block.until !== 'number' || block.until <= this.clock.now()) return null;
    return block;
  }

  private async pace(signal: AbortSignal): Promise<void> {
    const next = Number((await this.store.get(keys.dispatchNextStart)) ?? 0);
    const waitMs = next - this.clock.now();
    if (waitMs > 0) await this.clock.sleep(waitMs, signal);
    const interval = this.options.minRequestIntervalMs;
    await this.store.set(keys.dispatchNextStart, String(this.clock.now() + interval), {
      ttlMs: interval * 2,
    });
  }

  private async record(outcome: AttemptOutcome<unknown>): Promise<void> {
    if (outcome.kind === 'ok') {
      await this.store.del(keys.dispatchFailures);
      return;
    }
    if (outcome.kind === 'rate_limited') {
      const cooldown = outcome.retryAfterMs ?? this.options.defaultRetryAfterMs;
      await this.block('RATE_LIMITED', Math.max(cooldown, this.options.minRequestIntervalMs));
      return;
    }
    if (outcome.kind === 'transient') {
      const failures = await this.store.incrementWithTtl(keys.dispatchFailures, FAILURE_WINDOW_MS);
      if (failures >= this.options.circuitFailureThreshold) {
        this.logger.warn('circuit breaker opened', { failures, cause: outcome.cause });
        await this.block('CIRCUIT_OPEN', this.options.circuitOpenMs);
      }
    }
  }

  private async block(reason: BlockReason, durationMs: number): Promise<void> {
    const until = this.clock.now() + durationMs;
    const existing = await this.readBlock();
    if (existing && existing.until >= until) return;
    const block: Block = { until, reason };
    await this.store.set(keys.dispatchBlock, JSON.stringify(block), { ttlMs: durationMs });
  }
}

function rejectOnAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}
