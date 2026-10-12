import { GuardError, TerminalStateError, TransitionError } from './errors.mjs';

export { GuardError, TerminalStateError, TransitionError };

const TRANSITIONS = {
  pay: { from: ['pending'], to: 'paid' },
  ship: { from: ['paid'], to: 'shipped' },
  deliver: { from: ['shipped'], to: 'delivered' },
  cancel: { from: ['pending', 'paid'], to: 'cancelled' },
};

const TERMINAL = new Set(['delivered', 'cancelled']);

export class Order {
  #state = 'pending';
  #history = [];
  #trackingId = null;
  #now;

  constructor({ id, total, now = Date.now }) {
    this.id = id;
    this.total = total;
    this.#now = now;
  }

  get state() {
    return this.#state;
  }

  get history() {
    return this.#history.map((entry) => ({ ...entry }));
  }

  get trackingId() {
    return this.#trackingId;
  }

  pay(amount) {
    this.#apply('pay', () => {
      if (amount !== this.total) throw new GuardError('pay', `amount ${amount} does not match total ${this.total}`);
    });
  }

  ship(trackingId) {
    this.#trackingId = trackingId;
    this.#apply(
      'ship',
      () => {
        if (typeof trackingId !== 'string' || trackingId === '') throw new GuardError('ship', 'a tracking id is required');
      },
      () => {
        this.#trackingId = trackingId;
      },
    );
  }

  deliver() {
    this.#apply('deliver');
  }

  cancel() {
    this.#apply('cancel');
  }

  #apply(event, guard = () => {}, effect = () => {}) {
    const { from, to } = TRANSITIONS[event];
    const current = this.#state;
    if (current === to) return;
    if (TERMINAL.has(current)) throw new TerminalStateError(current, event);
    if (!from.includes(current)) throw new TransitionError(current, event);
    guard();
    effect();
    this.#state = to;
    this.#history.push({ from: current, to, event, at: this.#now() });
  }
}
