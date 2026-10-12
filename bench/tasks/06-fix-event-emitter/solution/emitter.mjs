export class Emitter {
  constructor() {
    /** @type {Map<string, { fn: Function, once: boolean }[]>} */
    this._listeners = new Map();
  }

  on(event, fn) {
    this._add(event, fn, false);
    return this;
  }

  once(event, fn) {
    this._add(event, fn, true);
    return this;
  }

  _add(event, fn, once) {
    if (typeof fn !== 'function') throw new TypeError('listener must be a function');
    if (!this._listeners.has(event)) this._listeners.set(event, []);
    this._listeners.get(event).push({ fn, once });
  }

  _removeEntry(event, entry) {
    const list = this._listeners.get(event);
    if (!list) return;
    const i = list.indexOf(entry);
    if (i !== -1) list.splice(i, 1);
    if (list.length === 0) this._listeners.delete(event);
  }

  off(event, fn) {
    const list = this._listeners.get(event);
    if (!list) return this;
    const entry = list.find((e) => e.fn === fn);
    if (entry) this._removeEntry(event, entry);
    return this;
  }

  listenerCount(event) {
    const list = this._listeners.get(event);
    return list ? list.length : 0;
  }

  emit(event, ...args) {
    const specific = [...(this._listeners.get(event) || [])];
    const wildcards = event === '*' ? [] : [...(this._listeners.get('*') || [])];
    let called = false;
    for (const entry of specific) {
      if (entry.once) this._removeEntry(event, entry);
      called = true;
      entry.fn.apply(this, args);
    }
    for (const entry of wildcards) {
      if (entry.once) this._removeEntry('*', entry);
      called = true;
      entry.fn.call(this, event, ...args);
    }
    return called;
  }
}
