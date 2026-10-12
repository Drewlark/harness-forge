`emitter.mjs` exports a class `Emitter` that has several bugs. Fix it so it follows this spec exactly. Keep the public API (`on`, `once`, `off`, `emit`, `listenerCount`).

- `on(event, fn)`: registers `fn` for `event`. The same function may be registered several times; every registration is called. Returns `this`. Throws `TypeError` if `fn` is not a function.
- `once(event, fn)`: like `on`, but that registration is removed right before it is first called. Returns `this`.
- `off(event, fn)`: removes the earliest-added registration of `fn` for `event`, whether it was added with `on` or `once`. Does nothing if there is none. Returns `this`.
- `listenerCount(event)`: the number of current registrations for `event`.
- `emit(event, ...args)`: calls each listener registered for `event`, in registration order, with `args` (and `this` set to the emitter); then calls each wildcard listener (registered for the event name `'*'`), in registration order, with `(event, ...args)`. Returns `true` if at least one listener (specific or wildcard) was called, otherwise `false`.
- The set of listeners an `emit` call will invoke is fixed when that call starts. Listeners added or removed while it runs (for example by a listener) do not change which listeners that call invokes; the changes apply to later `emit` calls.

Run `node test.mjs` to check your work.
