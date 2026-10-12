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

  off(event, fn) {
    const list = this._listeners.get(event);
    if (!list) return this;
    const i = list.findIndex((entry) => entry.fn === fn);
    if (i !== -1) list.splice(i, 1);
    if (list.length === 0) this._listeners.delete(event);
    return this;
  }

  listenerCount(event) {
    const list = this._listeners.get(event);
    return list ? list.length : 0;
  }

  emit(event, ...args) {
    const list = this._listeners.get(event) || [];
    for (const entry of list) {
      if (entry.once) this.off(event, entry.fn);
      entry.fn.apply(this, args);
    }
    const wildcards = this._listeners.get('*') || [];
    for (const entry of wildcards) {
      if (entry.once) this.off('*', entry.fn);
      entry.fn.apply(this, args);
    }
    return list.length > 0;
  }
}
