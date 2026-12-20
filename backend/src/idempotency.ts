type Result = { status: number; body: unknown };
type Entry = { fingerprint: string; promise: Promise<Result>; expiresAt: number };

const TTL_MS = 24 * 60 * 60 * 1000;
const store = new Map<string, Entry>();
const attempts = new Map<string, number>();
const MAX_EXECUTION_ATTEMPTS = 3;

export class IdempotencyKeyReuseError extends Error {}
export class IdempotencyOutcomeUnknownError extends Error {}

export async function runIdempotent(
  key: string,
  fingerprint: string,
  exec: () => Promise<Result>,
): Promise<{ result: Result; replayed: boolean }> {
  const now = Date.now();
  for (const [k, e] of store) if (e.expiresAt <= now) store.delete(k);

  const existing = store.get(key);
  if (existing) {
    if (existing.fingerprint !== fingerprint) throw new IdempotencyKeyReuseError();
    return { result: await existing.promise, replayed: true };
  }

  const promise = exec();
  store.set(key, { fingerprint, promise, expiresAt: now + TTL_MS });
  try {
    const result = await promise;
    if (result.status >= 300) store.delete(key); // cache successes only
    return { result, replayed: false };
  } catch (err) {
    const attemptCount = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, attemptCount);
    store.delete(key);

    if (attemptCount >= MAX_EXECUTION_ATTEMPTS) {
      const unknownResult: Result = {
        status: 503,
        body: {
          error: 'OUTCOME_UNKNOWN',
          message: 'The operation outcome could not be confirmed after 3 attempts.',
        },
      };
      store.set(key, {
        fingerprint,
        promise: Promise.resolve(unknownResult),
        expiresAt: now + TTL_MS,
      });
      throw new IdempotencyOutcomeUnknownError();
    }

    // A bounded retry may execute again. It is removed after each failure so
    // a later request can make the next attempt; concurrent callers still share
    // the same in-flight promise.
    throw err;
  }
}

export function resetIdempotencyStore() {
  store.clear(); // for tests
  attempts.clear();
}
