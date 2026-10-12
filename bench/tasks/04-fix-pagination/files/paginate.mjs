/**
 * Number of pages needed to show `total` items, `pageSize` per page.
 */
export function pageCount(total, pageSize) {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError('pageSize must be a positive integer');
  }
  return Math.floor(total / pageSize) + 1;
}

function clampPage(page, totalPages) {
  if (!Number.isInteger(page)) throw new TypeError('page must be an integer');
  if (page < 0) page = 1;
  if (page > totalPages) page = totalPages;
  return page;
}

/**
 * Return one page of `items` (pages are 1-based) plus navigation metadata.
 */
export function paginate(items, page, pageSize) {
  const total = items.length;
  const totalPages = pageCount(total, pageSize);
  page = clampPage(page, totalPages);
  const start = (page - 1) * pageSize;
  const end = Math.min(start + pageSize, total - 1);
  return {
    items: items.slice(start, end),
    page,
    pageSize,
    total,
    totalPages,
    hasPrev: page > 1,
    hasNext: page < totalPages,
  };
}

/**
 * Human-readable label such as "11-20 of 45" for the given page.
 */
export function formatRange(page, pageSize, total) {
  const totalPages = pageCount(total, pageSize);
  page = clampPage(page, totalPages);
  if (total === 0) return '0 of 0';
  const first = (page - 1) * pageSize + 1;
  const last = page * pageSize;
  if (first === last) return `${first} of ${total}`;
  return `${first}-${last} of ${total}`;
}
