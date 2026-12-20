import type { NextFunction, Request, Response } from 'express';
import { getMiddlewareConfig } from './config';

const config = getMiddlewareConfig();
export const IDEMPOTENCY_TTL_MS = config.idempotencyTtlMs;
export const CLEANUP_INTERVAL_MS = config.idempotencyCleanupIntervalMs;

interface IdempotencyEntry {
  statusCode: number;
  body: unknown;
  createdAt: number;
}

interface PendingIdempotencyEntry {
  promise: Promise<{ statusCode: number; body: unknown }>;
  createdAt: number;
}

const store = new Map<string, IdempotencyEntry>();
const pendingStore = new Map<string, PendingIdempotencyEntry>();

const cleanupTimer = setInterval(() => {
  const cutoff = Date.now() - IDEMPOTENCY_TTL_MS;
  for (const [key, entry] of store) {
    if (entry.createdAt < cutoff) {
      store.delete(key);
    }
  }
}, CLEANUP_INTERVAL_MS);

cleanupTimer.unref();

/**
 * Replays the first JSON response sent for an `Idempotency-Key` header value
 * (after trimming) for 10 minutes.
 *
 * Requests without the header, or with a blank value, pass through unchanged.
 * On a cache hit it responds with the stored status and body and does not
 * call `next()`. On a miss it wraps `res.json` so the first JSON response is
 * stored, whatever its status code: an error response is replayed too, so a
 * client retrying after a 4xx or 5xx must use a new key. Responses sent with
 * `res.send`/`res.end` instead of `res.json` are not stored.
 *
 * Keys are global, not scoped per route, method, or caller. The same key on a
 * different endpoint returns the cached response.
 *
 * Never throws.
 *
 * Concurrency: requests that arrive while the first response is in flight
 * wait for and replay that response instead of running the handler again.
 * The cache is an in-memory `Map` in this process, cleared on restart and not
 * shared across replicas. This does not replace a store-level uniqueness check.
 *
 * @param req - Incoming request; only the `idempotency-key` header is read.
 * @param res - Response; `res.json` is wrapped on a cache miss.
 * @param next - Called on a cache miss or when no key is supplied.
 */
export function idempotencyMiddleware(req: Request, res: Response, next: NextFunction): void {
  const rawKey = req.headers['idempotency-key'];
  const key = Array.isArray(rawKey) ? rawKey[0] : rawKey;

  if (!key || typeof key !== 'string' || key.trim().length === 0) {
    next();
    return;
  }

  const trimmedKey = key.trim();
  const now = Date.now();
  const existing = store.get(trimmedKey);

  if (existing) {
    if (now - existing.createdAt < IDEMPOTENCY_TTL_MS) {
      res.status(existing.statusCode).json(existing.body);
      return;
    }
    store.delete(trimmedKey);
  }

  const pending = pendingStore.get(trimmedKey);
  if (pending) {
    pending.promise.then(({ statusCode, body }) => {
      res.status(statusCode).json(body);
    });
    return;
  }

  let resolvePending!: (result: { statusCode: number; body: unknown }) => void;
  const pendingPromise = new Promise<{ statusCode: number; body: unknown }>((resolve) => {
    resolvePending = resolve;
  });
  pendingStore.set(trimmedKey, {
    promise: pendingPromise,
    createdAt: now,
  });

  const originalJson = res.json.bind(res);
  res.json = function (body: unknown) {
    const result = { statusCode: res.statusCode, body };
    store.set(trimmedKey, { ...result, createdAt: now });
    pendingStore.delete(trimmedKey);
    resolvePending(result);
    return originalJson(body);
  };

  next();
}

/**
 * Clears every cached idempotency entry. For tests only; do not call from
 * application code.
 */
export function __resetIdempotencyStoreForTests(): void {
  store.clear();
  pendingStore.clear();
}
