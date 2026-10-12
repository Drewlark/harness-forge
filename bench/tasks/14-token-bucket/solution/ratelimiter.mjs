// Token-bucket rate limiter. See instruction for the spec.

const positiveFinite = (x) => typeof x === 'number' && Number.isFinite(x) && x > 0;

export class RateLimiter {
  #capacity;
  #rate;
  #now;
  #tokens;
  #last;

  constructor({ capacity, refillPerSec, now = Date.now } = {}) {
    if (!positiveFinite(capacity)) throw new RangeError('capacity must be a finite number > 0');
    if (!positiveFinite(refillPerSec)) throw new RangeError('refillPerSec must be a finite number > 0');
    this.#capacity = capacity;
    this.#rate = refillPerSec;
    this.#now = now;
    this.#tokens = capacity;
    this.#last = now();
  }

  #refill() {
    const t = this.#now();
    if (t > this.#last) {
      this.#tokens = Math.min(this.#capacity, this.#tokens + ((t - this.#last) / 1000) * this.#rate);
      this.#last = t;
    }
  }

  #check(n) {
    if (!positiveFinite(n) || n > this.#capacity) throw new RangeError(`n must be in (0, ${this.#capacity}]`);
  }

  get available() {
    this.#refill();
    return this.#tokens;
  }

  tryRemove(n = 1) {
    this.#check(n);
    this.#refill();
    if (this.#tokens < n) return false;
    this.#tokens -= n;
    return true;
  }

  timeUntil(n = 1) {
    this.#check(n);
    this.#refill();
    if (this.#tokens >= n) return 0;
    return Math.ceil(((n - this.#tokens) / this.#rate) * 1000);
  }
}
