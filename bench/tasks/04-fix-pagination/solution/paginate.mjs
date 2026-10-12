/**
 * Number of pages needed to show `total` items, `pageSize` per page.
 */
export function pageCount(total, pageSize) {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError('pageSize must be a positive integer');
  }
  return Math.ceil(total / pageSize);
}

function clampPage(page, totalPages) {
  if (!Number.isInteger(page)) throw new TypeError('page must be an integer');
  if (page > totalPages) page = totalPages;
  if (page < 1) page = 1;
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
  const end = Math.min(start + pageSize, total);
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
  const last = Math.min(page * pageSize, total);
  if (first === last) return `${first} of ${total}`;
  return `${first}-${last} of ${total}`;
}
