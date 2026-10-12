const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day of week', min: 0, max: 6 },
];

function parseField(text, { name, min, max }) {
  const values = new Set();
  for (const item of text.split(',')) {
    const m = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(item);
    if (!m) throw new SyntaxError(`invalid ${name} field: ${JSON.stringify(text)}`);
    const [, star, a, b, s] = m;
    if (s !== undefined && !star && b === undefined) throw new SyntaxError(`step needs * or a range: ${JSON.stringify(item)}`);
    let lo = min;
    let hi = max;
    if (!star) {
      lo = Number(a);
      hi = b === undefined ? lo : Number(b);
      if (lo < min || lo > max || hi < min || hi > max) throw new RangeError(`${name} value out of range: ${JSON.stringify(item)}`);
      if (lo > hi) throw new RangeError(`${name} range start is after its end: ${JSON.stringify(item)}`);
    }
    const step = s === undefined ? 1 : Number(s);
    if (step === 0) throw new RangeError(`${name} step must be at least 1`);
    for (let v = lo; v <= hi; v++) if (v % step === 0) values.add(v);
  }
  return { values, restricted: text !== '*' };
}

export function parseCron(expression) {
  const parts = String(expression).trim().split(/\s+/);
  if (parts.length !== 5) throw new SyntaxError(`expected 5 fields, got ${parts.length}`);
  const [minute, hour, dom, month, dow] = parts.map((p, i) => parseField(p, FIELDS[i]));
  return { minute, hour, dom, month, dow };
}

function dayMatches(f, t) {
  const domOk = f.dom.values.has(t.getUTCDate());
  const dowOk = f.dow.values.has(t.getUTCDay());
  if (f.dom.restricted && f.dow.restricted) return domOk || dowOk;
  return domOk && dowOk;
}

export function nextCron(expression, after) {
  const f = parseCron(expression);
  let t = new Date(Math.floor(after.getTime() / 60_000) * 60_000 + 60_000);
  const lastYear = after.getUTCFullYear() + 10;
  while (t.getUTCFullYear() <= lastYear) {
    const y = t.getUTCFullYear();
    const mo = t.getUTCMonth();
    const d = t.getUTCDate();
    const h = t.getUTCHours();
    if (!f.month.values.has(mo + 1)) {
      t = new Date(Date.UTC(y, mo + 1, 1));
    } else if (!dayMatches(f, t)) {
      t = new Date(Date.UTC(y, mo, d + 1));
    } else if (!f.hour.values.has(h)) {
      t = new Date(Date.UTC(y, mo, d, h + 1));
    } else if (!f.minute.values.has(t.getUTCMinutes())) {
      t = new Date(t.getTime() + 60_000);
    } else {
      return t;
    }
  }
  return null;
}
