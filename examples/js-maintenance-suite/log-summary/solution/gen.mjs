// node gen.mjs <seed> <lines> > access.log
let s = Number(process.argv[2]); const n = Number(process.argv[3]);
const r = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(r() * a.length)];
const methods = ['GET', 'GET', 'GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
const paths = ['/api/users', '/api/users', '/api/orders', '/api/orders?page=2', '/health', '/api/users?id=7', '/login', '/api/items', '/api/items?sort=asc'];
const statuses = ['200', '200', '200', '201', '204', '301', '404', '500', '503'];
const bad = ['garbage line', '2026-10-01T00:00:00Z GET /x 200', '2026-10-01T00:00:00Z FETCH /x 200 5ms', '2026-10-01T00:00:00Z GET x 200 5ms', '2026-10-01T00:00:00Z GET /x 20 5ms', '2026-10-01T00:00:00Z GET /x 200 -5ms', '2026-10-01T00:00:00Z  GET /x 200 5ms', '2026-10-01T00:00:00Z GET /x 200 5ms extra', '2026-10-01T00:00:00Z GET /x 200 5.5ms'];
const out = [];
for (let i = 0; i < n; i++) {
  const t = new Date(Date.UTC(2026, 9, 1) + i * 37000).toISOString().replace('.000', '');
  if (r() < 0.06) out.push(pick(bad)); else if (r() < 0.03) out.push(''); else out.push(`${t} ${pick(methods)} ${pick(paths)} ${pick(statuses)} ${Math.floor(r() * r() * 900) + 3}ms`);
}
process.stdout.write(out.join('\n') + '\n');
