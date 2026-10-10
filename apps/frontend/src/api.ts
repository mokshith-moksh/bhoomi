import type { ApiErrorResponse, CreateSearchInput, SearchStatusResponse } from '@bhoomojini/shared';
import { API_BASE_URL, CREATE_TIMEOUT_MS, REQUEST_TIMEOUT_MS } from './config';

export class ApiError extends Error {
  override name = 'ApiError';
  constructor(
    /** HTTP status, or 0 when no response was received. */
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Array<{ field: string; message: string }> = [],
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit, timeoutMs: number): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      throw new ApiError(0, 'TIMEOUT', 'The server took too long to respond. Please try again.');
    }
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your internet connection and try again.');
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    /* handled below */
  }

  if (!response.ok) {
    const error = (payload as ApiErrorResponse | null)?.error;
    throw new ApiError(
      response.status,
      error?.code ?? 'HTTP_ERROR',
      error?.message ?? `The server returned an error (${response.status}).`,
      error?.details ?? [],
    );
  }
  if (payload === null || typeof payload !== 'object') {
    throw new ApiError(response.status, 'BAD_RESPONSE', 'The server sent an unreadable response.');
  }
  return payload as T;
}

// The browser only ever talks to our own backend. It never calls the government service.
export const api = {
  createSearch: (input: CreateSearchInput) =>
    request<SearchStatusResponse>('/api/searches', { method: 'POST', body: JSON.stringify(input) }, CREATE_TIMEOUT_MS),
  getSearch: (searchId: string) =>
    request<SearchStatusResponse>(`/api/searches/${encodeURIComponent(searchId)}`, { method: 'GET' }, REQUEST_TIMEOUT_MS),
  cancelSearch: (searchId: string) =>
    request<SearchStatusResponse>(
      `/api/searches/${encodeURIComponent(searchId)}/cancel`,
      { method: 'POST' },
      REQUEST_TIMEOUT_MS,
    ),
};
