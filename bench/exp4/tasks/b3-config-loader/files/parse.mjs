/**
 * Parse INI-style text into plain strings:
 *
 *   # a comment
 *   name = demo
 *   [server]
 *   port = 8080
 *
 * gives { name: 'demo', server: { port: '8080' } }. Keys before the first [section] header are
 * top-level. Keys and values are trimmed.
 */
export function parseIni(text) {
  const out = {};
  let section = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const header = line.match(/^\[(.+)\]$/);
    if (header) {
      section = header[1].trim();
      out[section] ??= {};
      continue;
    }
    const eq = line.indexOf('=');
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (section) out[section][key] = value;
    else out[key] = value;
  }
  return out;
}
