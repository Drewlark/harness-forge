/** Thrown when an order method is called in a state it cannot leave that way. */
export class TransitionError extends Error {
  constructor(from, event, message = `cannot ${event} an order that is ${from}`) {
    super(message);
    this.name = 'TransitionError';
    this.from = from;
    this.event = event;
  }
}

/** Thrown when the order is already delivered or cancelled. */
export class TerminalStateError extends Error {
  constructor(from, event) {
    super(`order is ${from}; ${event} is not possible any more`);
    this.name = 'TerminalStateError';
    this.from = from;
    this.event = event;
  }
}

/** Thrown when a transition is allowed but its arguments are not acceptable. */
export class GuardError extends Error {
  constructor(event, message) {
    super(message);
    this.name = 'GuardError';
    this.event = event;
  }
}
