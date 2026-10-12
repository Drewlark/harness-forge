class Node {
  constructor() {
    this.children = new Map();
    this.entry = null; // { word, weight } when a word ends here
  }
}

const byWeightThenName = (a, b) => {
  if (a.weight !== b.weight) return b.weight - a.weight;
  return a.word < b.word ? -1 : a.word > b.word ? 1 : 0;
};

export class Autocomplete {
  #root = new Node();
  #size = 0;

  get size() {
    return this.#size;
  }

  insert(word, weight) {
    let node = this.#root;
    for (const ch of word.toLowerCase()) {
      if (!node.children.has(ch)) node.children.set(ch, new Node());
      node = node.children.get(ch);
    }
    if (!node.entry) this.#size++;
    node.entry = { word, weight };
  }

  #path(key) {
    const path = [this.#root];
    for (const ch of key) {
      const next = path[path.length - 1].children.get(ch);
      if (!next) return null;
      path.push(next);
    }
    return path;
  }

  suggest(prefix, limit) {
    const path = this.#path(prefix.toLowerCase());
    if (!path) return [];
    const found = [];
    const walk = (node) => {
      for (const child of node.children.values()) {
        if (child.entry) found.push(child.entry);
        walk(child);
      }
    };
    walk(path[path.length - 1]);
    found.sort(byWeightThenName);
    return found.slice(0, limit || 5).map((e) => e.word);
  }

  delete(word) {
    const chars = Array.from(word.toLowerCase());
    const path = this.#path(chars);
    if (!path || !path[path.length - 1].entry) return false;
    path[path.length - 1].entry = null;
    this.#size--;
    for (let i = chars.length; i > 0; i--) {
      const node = path[i];
      if (node.entry) break;
      path[i - 1].children.delete(chars[i - 1]);
    }
    return true;
  }
}
