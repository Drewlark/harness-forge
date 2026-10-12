/**
 * Sliding-window (sliding log) rate limiter.
 *
 *   const limiter = createRateLimiter({ limit: 10, windowMs: 60_000 });
 *   const { allowed, remaining, retryAfterMs } = limiter.tryAcquire(userId);
 */
export function createRateLimiter({ limit, windowMs, now = Date.now } = {}) {
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError(`limit must be a positive integer, got ${limit}`);
  }
  if (typeof windowMs !== 'number' || !(windowMs > 0)) {
    throw new RangeError(`windowMs must be a positive number, got ${windowMs}`);
  }

  /** key -> timestamps of allowed requests, oldest first */
  const log = new Map();

  /** The timestamps still inside the window ending at `t`. */
  function inWindow(stamps, t) {
    const start = t - windowMs;
    let i = 0;
    while (i < stamps.length && stamps[i] <= start) i++;
    return i === 0 ? stamps : stamps.slice(i);
  }

  function tryAcquire(key) {
    const t = now();
    const stamps = inWindow(log.get(key) ?? [], t);
    if (stamps.length >= limit) {
      stamps.push(t);
      log.set(key, stamps);
      return { allowed: false, remaining: 0, retryAfterMs: stamps[0] + windowMs - t };
    }
    stamps.push(t);
    log.set(key, stamps);
    return { allowed: true, remaining: limit - stamps.length, retryAfterMs: 0 };
  }

  function reset(key) {
    log.delete(key);
  }

  function prune() {
    const t = now();
    for (const [key, stamps] of log) {
      const kept = inWindow(stamps, t);
      if (kept.length > 0) log.set(key, kept);
      else log.delete(key);
    }
  }

  function size() {
    return log.size;
  }

  return { tryAcquire, reset, prune, size };
}
