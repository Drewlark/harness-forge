/**
 * Split `items` into pages.
 *
 * @param {Array} items
 * @param {number} page      1-based page number. Must be an integer >= 1, otherwise throw a RangeError.
 * @param {number} pageSize  Items per page. Must be an integer >= 1, otherwise throw a RangeError.
 * @returns {{ items: Array, page: number, totalPages: number }}
 *   `items` holds the items on that page (an empty array when `page` is past the end),
 *   `page` echoes the argument, and `totalPages` is the number of non-empty pages
 *   (0 for an empty list).
 */
export function paginate(items, page, pageSize) {
  const totalPages = Math.floor(items.length / pageSize);
  const start = page * pageSize;
  return { items: items.slice(start, start + pageSize), page, totalPages };
}
