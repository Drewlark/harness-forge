// Token-bucket rate limiter. See instruction for the spec.

export class RateLimiter {
  constructor({ capacity, refillPerSec, now = Date.now } = {}) {
    throw new Error('not implemented');
  }

  get available() {
    throw new Error('not implemented');
  }

  tryRemove(n = 1) {
    throw new Error('not implemented');
  }

  timeUntil(n = 1) {
    throw new Error('not implemented');
  }
}
