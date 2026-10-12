/**
 * Call `fn` until it succeeds, waiting with exponential backoff between attempts.
 *
 *   const data = await retry((attempt) => fetchJson(url), { attempts: 5 });
 *
 * @param {(attempt: number) => unknown} fn
 * @param {object} [options]
 * @param {number} [options.attempts]   maximum number of calls to fn
 * @param {number} [options.baseDelay]  wait in ms after the first failure
 * @param {number} [options.factor]     multiplier for each further wait
 * @param {number} [options.maxDelay]   upper limit for a single wait
 * @param {(error: unknown, attempt: number) => boolean} [options.retryIf]
 * @param {(info: { attempt: number, error: unknown, delay: number | null }) => void} [options.onAttempt]
 * @param {(ms: number) => Promise<unknown>} [options.sleep]
 */
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DEFAULTS = {
  attempts: 3,
  baseDelay: 100,
  factor: 2,
  maxDelay: 10000,
  retryIf: () => true,
  onAttempt: undefined,
  sleep: defaultSleep,
};

export function backoffDelay(attempt, { baseDelay, factor, maxDelay }) {
  return Math.min(baseDelay * factor ** (attempt - 1), maxDelay);
}

export async function retry(fn, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      const willRetry = attempt < opts.attempts && opts.retryIf(error, attempt);
      const delay = willRetry ? backoffDelay(attempt, opts) : null;
      if (opts.onAttempt) opts.onAttempt({ attempt, error, delay });
      if (attempt >= opts.attempts) throw new Error(`retry: giving up after ${opts.attempts} attempts`, { cause: error });
      if (!willRetry) throw error;
      await opts.sleep(delay);
    }
  }
}
