function isValid(r) {
  const name = (v) => typeof v === 'string' && v.length > 0;
  const score = (v) => typeof v === 'number' && v >= 0;
  return !!r && name(r.home) && name(r.away) && r.home !== r.away && score(r.homeScore) && score(r.awayScore);
}

function pointsFor(own, other) {
  if (own > other) return 3;
  if (own === other) return 1;
  return 0;
}

export function standings(results) {
  const valid = results.filter(isValid);
  const table = new Map();
  const entry = (name) => {
    if (!table.has(name)) table.set(name, { name, points: 0, played: 0, diff: 0, h2h: 0 });
    return table.get(name);
  };
  for (const r of valid) {
    const home = entry(r.home);
    const away = entry(r.away);
    home.played++;
    away.played++;
    home.diff += r.homeScore - r.awayScore;
    away.diff += r.awayScore - r.homeScore;
    home.points += pointsFor(r.homeScore, r.awayScore);
    away.points += pointsFor(r.awayScore, r.homeScore);
  }
  for (const r of valid) {
    const home = table.get(r.home);
    const away = table.get(r.away);
    if (home.points !== away.points) continue;
    home.h2h += pointsFor(r.homeScore, r.awayScore);
    away.h2h += pointsFor(r.awayScore, r.homeScore);
  }
  const key = (a, b) => b.points - a.points || b.h2h - a.h2h || b.diff - a.diff;
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const rows = [...table.values()].sort((a, b) => key(a, b) || byName(a, b));
  return rows.map((row, i) => {
    let j = i;
    while (j > 0 && key(rows[j - 1], row) === 0) j--;
    return { rank: j + 1, name: row.name, points: row.points, played: row.played, diff: row.diff };
  });
}

export function formatTop(results, n) {
  return standings(results)
    .filter((row) => row.rank <= n)
    .map((row) => `${row.rank}. ${row.name} (${row.points})`)
    .join('\n');
}
