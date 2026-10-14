/**
 * Zero-dependency HTML → readable Markdown heuristic for the web fetch tool.
 *
 * Claude Code's WebFetch converts HTML to Markdown and calls it "lossy by design"
 * (research/01 §2.1); the goal is readable main content at a fraction of the tokens,
 * not fidelity. Heuristics:
 *  - drop non-content elements (script, style, noscript, template, svg, iframe, …)
 *    and page chrome (nav, footer, aside, form, button, dialog; header outside main content)
 *  - prefer `<main>`, then the longest `<article>`, then `<body>`
 *  - convert headings, links (resolved against the page URL), lists, code/pre,
 *    blockquotes, tables, emphasis and images with alt text
 *  - decode entities and collapse whitespace
 */

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', copy: '©', reg: '®', trade: '™',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', laquo: '«', raquo: '»', times: '×', divide: '÷', euro: '€',
  pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', deg: '°', plusmn: '±', larr: '←', rarr: '→', uarr: '↑', darr: '↓', shy: '',
  zwj: '', zwnj: '', thinsp: ' ', ensp: ' ', emsp: ' ', hearts: '♥', check: '✓',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      if (!Number.isFinite(n) || n < 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return m;
      return n === 0 ? '' : String.fromCodePoint(n);
    }
    return NAMED[code] ?? NAMED[code.toLowerCase()] ?? m;
  });
}

const DROP_BLOCKS = ['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'embed', 'video', 'audio', 'map', 'head'];
const CHROME_BLOCKS = ['nav', 'footer', 'aside', 'form', 'button', 'select', 'dialog', 'menu'];

function removeElements(html: string, tags: string[]): string {
  let out = html;
  for (const tag of tags) {
    // Repeat to handle simple nesting of the same tag.
    const re = new RegExp(`<${tag}\\b[^>]*>(?:(?!<${tag}\\b)[\\s\\S])*?<\\/${tag}\\s*>`, 'gi');
    for (let i = 0; i < 6; i++) {
      const next = out.replace(re, ' ');
      if (next === out) break;
      out = next;
    }
    out = out.replace(new RegExp(`<${tag}\\b[^>]*\\/>`, 'gi'), ' ');
  }
  return out;
}

function innerOf(html: string, tag: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, 'gi');
  for (const m of html.matchAll(re)) out.push(m[1]);
  return out;
}

function attr(attrs: string, name: string): string | undefined {
  const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'));
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : undefined;
}

function resolveUrl(href: string, base?: string): string {
  try {
    return base ? new URL(href, base).toString() : href;
  } catch {
    return href;
  }
}

export interface HtmlToMarkdownResult {
  title?: string;
  markdown: string;
}

export function htmlToMarkdown(html: string, baseUrl?: string): HtmlToMarkdownResult {
  // Comments, CDATA, then declarations / processing instructions (<!DOCTYPE …>, <?xml …?>).
  let doc = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '').replace(/<[!?][^>]*>/g, '');
  const titleMatch = doc.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() || undefined : undefined;
  const baseTag = doc.match(/<base\b[^>]*href\s*=\s*["']([^"']+)["']/i);
  const base = baseTag ? resolveUrl(baseTag[1], baseUrl) : baseUrl;
  doc = removeElements(doc, DROP_BLOCKS);

  let content: string;
  const main = innerOf(doc, 'main');
  const articles = innerOf(doc, 'article');
  if (main.length) content = main.sort((a, b) => b.length - a.length)[0];
  else if (articles.length) content = articles.sort((a, b) => b.length - a.length)[0];
  else {
    const body = innerOf(doc, 'body');
    content = body.length ? body[0] : doc;
    content = removeElements(content, ['header']);
  }
  content = removeElements(content, CHROME_BLOCKS);
  content = removeHidden(content);

  return { title, markdown: convert(content, base) };
}

/** True when a tag's attributes hide it: `hidden`, `aria-hidden="true"` or inline `display:none`. */
function isHidden(attrs: string): boolean {
  // Parse name/value pairs so words inside values (class="overflow-hidden") never match.
  const a = new Map<string, string>();
  for (const m of attrs.matchAll(/([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    const name = m[1].toLowerCase();
    if (!a.has(name)) a.set(name, (m[2] ?? m[3] ?? m[4] ?? '').trim().toLowerCase());
  }
  return (a.has('hidden') && a.get('hidden') !== 'false') || a.get('aria-hidden') === 'true' || /(?:^|;)\s*display\s*:\s*none\b/.test(a.get('style') ?? '');
}

/** Drop elements explicitly hidden from users/assistive tech (up to the first matching close tag). */
function removeHidden(html: string): string {
  const open = /<(div|section|span|ul)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  let out = '';
  let last = 0;
  for (let m: RegExpExecArray | null; (m = open.exec(html)); ) {
    if (!isHidden(m[2])) continue;
    const close = new RegExp(`<\\/${m[1]}\\s*>`, 'gi');
    close.lastIndex = open.lastIndex;
    const c = close.exec(html);
    if (!c) break;
    out += html.slice(last, m.index) + ' ';
    last = open.lastIndex = c.index + c[0].length;
  }
  return out + html.slice(last);
}

function convert(html: string, base?: string): string {
  const out: string[] = [];
  const lists: Array<{ ordered: boolean; n: number; items: number }> = [];
  const tables: Array<{ rows: number; cells: number; rowOpen: boolean }> = [];
  let itemAt = -1; // index in `out` of the latest list marker
  const links: Array<{ href?: string; start: number }> = [];
  let pre = 0;
  let quote = 0;
  let fenceIndex = -1;
  const push = (s: string) => out.push(s);
  const newline = (n = 1) => {
    const prefix = quote ? '> '.repeat(quote) : '';
    push('\n'.repeat(n) + prefix);
  };
  /** Close a table row; the first row becomes the header, followed by the GFM separator. */
  const endRow = (t: (typeof tables)[number] | undefined) => {
    if (!t?.rowOpen) return;
    t.rowOpen = false;
    if (t.rows++ === 0) {
      newline(1);
      push('|' + ' --- |'.repeat(Math.max(1, t.cells)));
    }
  };

  const tokenRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|(<)/g;
  for (const m of html.matchAll(tokenRe)) {
    if (m[3] !== undefined || m[4] !== undefined) {
      const raw = m[3] ?? m[4];
      if (pre) push(decodeEntities(raw));
      else {
        const t = decodeEntities(raw).replace(/[\s ]+/g, ' ');
        if (t) push(t);
      }
      continue;
    }
    const closing = m[0][1] === '/';
    const tag = m[1].toLowerCase();
    const attrs = m[2] ?? '';
    switch (tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
        if (closing) newline(2);
        else {
          newline(2);
          push(`${'#'.repeat(Number(tag[1]))} `);
        }
        break;
      case 'p': case 'div': case 'section': case 'header': case 'figure': case 'figcaption': case 'details': case 'summary': case 'address': case 'dl':
        // `<li><p>x</p></li>`: keep the first block's text on the bullet line.
        if (!closing && itemAt >= 0 && out.slice(itemAt + 1).every((x) => !x.trim())) break;
        newline(2);
        break;
      case 'dt': case 'dd':
        if (!closing) newline(1);
        break;
      case 'br':
        newline(1);
        break;
      case 'hr':
        newline(2);
        push('---');
        newline(2);
        break;
      case 'ul': case 'ol':
        if (closing) {
          lists.pop();
          itemAt = -1;
          if (!lists.length) newline(2);
        } else {
          lists.push({ ordered: tag === 'ol', n: Number(attr(attrs, 'start') ?? 1) || 1, items: 0 });
          if (lists.length === 1) newline(2);
        }
        break;
      case 'li':
        if (closing) itemAt = -1;
        else {
          const l = lists[lists.length - 1];
          // Items stay tight: drop block spacing left by the previous item's last <p>/<div>.
          const floor = Math.max(itemAt + 1, links[links.length - 1]?.start ?? 0);
          if (l?.items && !pre) while (out.length > floor && !out[out.length - 1].trim()) out.pop();
          if (l) l.items++;
          newline(1);
          push('  '.repeat(Math.max(0, lists.length - 1)));
          push(l?.ordered ? `${l.n++}. ` : '- ');
          itemAt = out.length - 1;
        }
        break;
      case 'pre':
        if (closing) {
          pre = Math.max(0, pre - 1);
          if (!pre) {
            push('\n```');
            newline(2);
          }
        } else {
          if (!pre) {
            newline(2);
            const lang = (attr(attrs, 'class') ?? '').match(/(?:language|lang)-([\w+-]+)/)?.[1] ?? '';
            push('```' + lang + '\n');
            fenceIndex = out.length - 1;
          }
          pre++;
        }
        break;
      case 'code':
        if (!pre) push('`');
        else if (!closing && fenceIndex >= 0 && out.slice(fenceIndex + 1).every((x) => !x.trim()) && out[fenceIndex] === '```\n') {
          const lang = (attr(attrs, 'class') ?? '').match(/(?:language|lang)-([\w+-]+)/)?.[1];
          if (lang) out[fenceIndex] = '```' + lang + '\n';
          out.splice(fenceIndex + 1);
        }
        break;
      case 'strong': case 'b':
        push('**');
        break;
      case 'em': case 'i':
        push('_');
        break;
      case 'blockquote':
        if (closing) {
          quote = Math.max(0, quote - 1);
          newline(2);
        } else {
          quote++;
          newline(2);
        }
        break;
      case 'a':
        if (!closing) links.push({ href: attr(attrs, 'href'), start: out.length });
        else {
          const l = links.pop();
          if (!l) break;
          const text = out.splice(l.start).join('').replace(/\s+/g, ' ').trim();
          const href = l.href?.trim();
          if (!text) break;
          if (!href || /^(javascript|data|vbscript):/i.test(href) || href.startsWith('#')) push(text);
          else push(`[${text}](${resolveUrl(href, base)})`);
        }
        break;
      case 'img': {
        const alt = attr(attrs, 'alt')?.trim();
        const src = attr(attrs, 'src');
        if (alt && src && !/^data:/i.test(src)) push(`![${alt}](${resolveUrl(src, base)})`);
        else if (alt) push(alt);
        break;
      }
      case 'table':
        if (closing) endRow(tables.pop());
        else tables.push({ rows: 0, cells: 0, rowOpen: false });
        newline(2);
        break;
      case 'tr': {
        const t = tables[tables.length - 1];
        endRow(t);
        if (!closing) {
          newline(1);
          push('|');
          if (t) {
            t.rowOpen = true;
            t.cells = 0;
          }
        }
        break;
      }
      case 'td': case 'th':
        if (closing) push(' |');
        else {
          push(' ');
          const t = tables[tables.length - 1];
          if (t) t.cells++;
        }
        break;
      default:
        break;
    }
  }
  // Post-process outside fenced code blocks only (code keeps its whitespace).
  const segments = out.join('').split(/(```[^\n]*\n[\s\S]*?\n```)/);
  const text = segments
    .map((seg, i) =>
      i % 2 === 1
        ? seg
        : seg
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n[ \t]+(?![ \t]|- |\d+\. )/g, '\n')
            .replace(/(\S)[ \t]{2,}/g, '$1 ')
            .replace(/\*\*\*\*/g, '')
            .replace(/\n(?:> ?)+\n/g, '\n\n')
            .replace(/\n{3,}/g, '\n\n'),
    )
    .join('')
    .trim();
  return text;
}
