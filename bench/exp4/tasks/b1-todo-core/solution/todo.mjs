/**
 * An in-memory todo list. Items are created from quick-add lines (see parse.mjs):
 *   { id, title, tags, priority, due, done }
 */
import { parseLine } from './parse.mjs';

const byId = (a, b) => a.id - b.id;
const SORTS = {
  priority: (a, b) => a.priority - b.priority || byId(a, b),
  due: (a, b) => {
    if (a.due === b.due) return byId(a, b);
    if (a.due === null) return 1;
    if (b.due === null) return -1;
    return a.due < b.due ? -1 : 1;
  },
};

export class TodoList {
  constructor() {
    this.items = [];
    this.nextId = 1;
  }

  /** Add an item from a quick-add line and return it. */
  add(line) {
    const fields = parseLine(line);
    if (fields.title === '') throw new Error('empty title');
    const item = { id: this.nextId++, ...fields, done: false };
    this.items.push(item);
    return item;
  }

  /** The item with this id; throws if there is none. */
  get(id) {
    const item = this.items.find((i) => i.id === id);
    if (!item) throw new Error(`no such item: ${id}`);
    return item;
  }

  complete(id) {
    this.get(id).done = true;
  }

  remove(id) {
    this.get(id);
    this.items = this.items.filter((i) => i.id !== id);
  }

  /** Items in insertion order, optionally filtered by tag and done state, optionally sorted. */
  list({ tag, done, sort } = {}) {
    let out = [...this.items];
    if (tag !== undefined) out = out.filter((i) => i.tags.includes(tag.toLowerCase()));
    if (done !== undefined) out = out.filter((i) => i.done === done);
    if (sort !== undefined) out.sort(SORTS[sort]);
    return out;
  }
}
