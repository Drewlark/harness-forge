/**
 * An in-memory todo list. Items are created from quick-add lines (see parse.mjs):
 *   { id, title, tags, priority, due, done }
 */
import { parseLine } from './parse.mjs';

export class TodoList {
  constructor() {
    this.items = [];
    this.nextId = 1;
  }

  /** Add an item from a quick-add line and return it. */
  add(line) {
    const fields = parseLine(line);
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
    this.items = this.items.filter((i) => i.id !== id);
  }

  /** Items in insertion order, optionally only those carrying a tag. */
  list({ tag } = {}) {
    let out = this.items;
    if (tag !== undefined) out = out.filter((i) => i.tags.includes(tag));
    return out;
  }
}
