// URL slug generator. See instruction for the spec.

const MAX = 50;

export function slugify(str) {
  if (typeof str !== 'string') throw new TypeError('slugify expects a string');
  const slug = str
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length <= MAX) return slug;
  const head = slug.slice(0, MAX);
  if (slug[MAX] === '-') return head;
  const cut = head.lastIndexOf('-');
  return cut === -1 ? head : head.slice(0, cut);
}
