function check(iv) {
  if (!Array.isArray(iv) || iv.length !== 2 || !Number.isInteger(iv[0]) || !Number.isInteger(iv[1]) || iv[0] > iv[1]) {
    throw new RangeError(`Invalid interval: ${JSON.stringify(iv)}`);
  }
}

function normalize(list) {
  const xs = list
    .map((iv) => {
      check(iv);
      return [iv[0], iv[1]];
    })
    .filter(([s, e]) => s < e)
    .sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [s, e] of xs) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

export function merge(intervals) {
  return normalize(intervals);
}

export function insert(intervals, newInterval) {
  check(newInterval);
  return normalize([...intervals, newInterval]);
}

export function subtract(a, b) {
  const A = normalize(a);
  const B = normalize(b);
  const out = [];
  let j = 0;
  for (const [s, e] of A) {
    while (j < B.length && B[j][1] <= s) j++;
    let cur = s;
    for (let k = j; k < B.length && B[k][0] < e; k++) {
      if (B[k][0] > cur) out.push([cur, B[k][0]]);
      cur = Math.max(cur, B[k][1]);
    }
    if (cur < e) out.push([cur, e]);
  }
  return out;
}
