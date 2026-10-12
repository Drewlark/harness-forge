const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);

function parse(template) {
  const root = { name: null, children: [] };
  const open = [root];
  let pos = 0;
  while (pos < template.length) {
    const top = open[open.length - 1];
    const start = template.indexOf('{{', pos);
    if (start === -1) {
      top.children.push({ type: 'text', value: template.slice(pos) });
      break;
    }
    if (start > pos) top.children.push({ type: 'text', value: template.slice(pos, start) });
    if (template.startsWith('{{{', start)) {
      const end = template.indexOf('}}}', start + 3);
      if (end === -1) throw new SyntaxError(`unclosed tag at ${start}`);
      top.children.push({ type: 'raw', name: template.slice(start + 3, end).trim() });
      pos = end + 3;
      continue;
    }
    const end = template.indexOf('}}', start + 2);
    if (end === -1) throw new SyntaxError(`unclosed tag at ${start}`);
    const inner = template.slice(start + 2, end).trim();
    pos = end + 2;
    const sigil = inner[0];
    const name = inner.slice(1).trim();
    if (sigil === '#' || sigil === '^') {
      const node = { type: sigil === '#' ? 'section' : 'inverted', name, children: [] };
      top.children.push(node);
      open.push(node);
    } else if (sigil === '/') {
      if (open.length === 1 || top.name !== name) throw new SyntaxError(`unexpected closing tag {{/${name}}}`);
      open.pop();
    } else {
      top.children.push({ type: 'var', name: inner });
    }
  }
  if (open.length > 1) throw new SyntaxError(`unclosed section {{#${open[open.length - 1].name}}}`);
  return root.children;
}

function lookup(stack, name) {
  if (name === '.') return stack[stack.length - 1];
  const [first, ...rest] = name.split('.');
  let value;
  for (let i = stack.length - 1; i >= 0; i--) {
    const ctx = stack[i];
    if (ctx !== null && typeof ctx === 'object' && first in ctx) {
      value = ctx[first];
      break;
    }
  }
  for (const key of rest) {
    if (value === null || value === undefined) return undefined;
    value = value[key];
  }
  return value;
}

function renderNodes(nodes, stack) {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') {
      out += node.value;
      continue;
    }
    const value = lookup(stack, node.name);
    if (node.type === 'var' || node.type === 'raw') {
      const s = value === null || value === undefined ? '' : String(value);
      out += node.type === 'raw' ? s : escapeHtml(s);
    } else if (node.type === 'section') {
      if (Array.isArray(value)) {
        for (const item of value) out += renderNodes(node.children, [...stack, item]);
      } else if (value !== undefined && value !== null && value !== false) {
        out += renderNodes(node.children, typeof value === 'object' ? [...stack, value] : stack);
      }
    } else if (!value || (Array.isArray(value) && value.length === 0)) {
      out += renderNodes(node.children, stack);
    }
  }
  return out;
}

export function render(template, data) {
  return renderNodes(parse(template), [data]);
}
