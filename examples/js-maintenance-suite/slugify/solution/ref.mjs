export function slugify(text, maxLength = 40) {
  let s = text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ');
  s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length > maxLength) {
    const next = s[maxLength];
    let cut = s.slice(0, maxLength);
    if (/[a-z0-9]/.test(next) && cut.includes('-')) cut = cut.slice(0, cut.lastIndexOf('-'));
    s = cut.replace(/-+$/, '');
  }
  return s || 'n-a';
}
