const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const rawBase = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');

/** Backend base URL. In development it falls back to the backend's default local port. */
export const API_BASE_URL = rawBase || (import.meta.env.DEV ? 'http://localhost:10000' : '');

export const API_CONFIGURED = API_BASE_URL !== '';

const rawPoll = Number(import.meta.env.VITE_POLL_INTERVAL_MS);
export const POLL_INTERVAL_MS = clamp(Number.isFinite(rawPoll) && rawPoll > 0 ? rawPoll : 2000, 250, 30000);

/** Ordinary request timeout. */
export const REQUEST_TIMEOUT_MS = 15000;
/** Starting a search may have to wake a sleeping backend (free hosting tiers), so it gets longer. */
export const CREATE_TIMEOUT_MS = 75000;
/** Consecutive failed progress checks tolerated before the page stops and asks the user. */
export const MAX_POLL_FAILURES = 5;
/** The page stops watching a search after this long, whatever its state. */
export const MAX_WATCH_MS = 15 * 60 * 1000;
