import { readFileSync, writeFileSync } from 'node:fs';
const re = /^\S+ (GET|POST|PUT|DELETE|PATCH) (\/\S*) (\d{3}) (\d+)ms$/;
let total = 0, skipped = 0; const byStatus = {}, paths = {}, lat = [];
for (const line of readFileSync('access.log', 'utf8').split('\n')) {
  if (line.trim() === '') continue;
  const m = re.exec(line);
  if (!m || line.split(' ').length !== 5) { skipped++; continue; }
  total++;
  byStatus[m[3]] = (byStatus[m[3]] ?? 0) + 1;
  const p = m[2].split('?')[0]; paths[p] = (paths[p] ?? 0) + 1;
  lat.push(Number(m[4]));
}
lat.sort((a, b) => a - b);
const topPaths = Object.entries(paths).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 3).map(([path, count]) => ({ path, count }));
writeFileSync('report.json', JSON.stringify({ total, skipped, byStatus, topPaths, p95LatencyMs: total ? lat[Math.ceil(0.95 * total) - 1] : null }, null, 2) + '\n');
