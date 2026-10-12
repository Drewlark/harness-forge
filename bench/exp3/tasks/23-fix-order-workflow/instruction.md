`order.mjs` has bugs. Please make the `Order` class follow this spec exactly.

`new Order({ id, total, now })` creates an order in state `'pending'`. `now` is a function returning a timestamp (default `Date.now`). `order.state` is the current state. The error classes `TransitionError`, `GuardError` and `TerminalStateError` are defined in `errors.mjs` and re-exported by `order.mjs`.

Each method performs one transition:

| method | allowed from | to |
| --- | --- | --- |
| `pay(amount)` | `pending` | `paid` |
| `ship(trackingId)` | `paid` | `shipped` |
| `deliver()` | `shipped` | `delivered` |
| `cancel()` | `pending` or `paid` | `cancelled` |

Rules, checked in this order:

1. **Repeated events.** Calling the method whose target state is the current state is a no-op: `pay()` on a paid order, `ship()` on a shipped order, `deliver()` on a delivered order and `cancel()` on a cancelled order return without error, without checking guards and without adding to history.
2. **Terminal states.** `delivered` and `cancelled` are terminal. Any other method called in a terminal state throws a `TerminalStateError`, which is a subclass of `TransitionError`. For example `cancel()` on a delivered order.
3. **Invalid transitions.** Calling a method from a state not listed for it throws a `TransitionError` whose `from` property is the current state and `event` property is the method name, e.g. `ship('T1')` on a pending order (an order cannot ship unpaid) gives `from: 'pending', event: 'ship'`. Likewise `deliver()` on a paid order and `cancel()` on a shipped order.
4. **Guards.** `pay(amount)` throws a `GuardError` unless `amount === total`. `ship(trackingId)` throws a `GuardError` unless `trackingId` is a non-empty string.

Whenever a method throws, the state, the history and the tracking id stay exactly as they were.

A successful transition appends `{ from, to, event, at }` to the history, where `at` is the value of `now()` at that moment, e.g. `{ from: 'pending', to: 'paid', event: 'pay', at: 1000 }`. `order.history` returns a copy of the list, so changing the returned array does not affect the order.

`order.trackingId` is `null` until a successful `ship(trackingId)`, and that tracking id afterwards.

Run `node test.mjs` to check your work.
