/**
 * Parse INI-style text into plain strings:
 *
 *   # a comment
 *   ; also a comment
 *   name = demo
 *   [server]
 *   port = 8080
 *
 * gives { name: 'demo', server: { port: '8080' } }. Keys before the first [section] header are
 * top-level. Keys and values are trimmed.
 */
export function parseIni(text) {
  const out = {};
  const seen = new Set();
  let section = null;
  text.split('\n').forEach((raw, i) => {
    const no = i + 1;
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) return;
    const header = line.match(/^\[(.+)\]$/);
    if (header) {
      section = header[1].trim();
      out[section] ??= {};
      return;
    }
    const eq = line.indexOf('=');
    if (eq === -1) throw new SyntaxError(`line ${no}: expected key = value`);
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    const id = JSON.stringify([section, key]);
    if (seen.has(id)) throw new SyntaxError(`line ${no}: duplicate key ${key}`);
    seen.add(id);
    if (section) out[section][key] = value;
    else out[key] = value;
  });
  return out;
}
