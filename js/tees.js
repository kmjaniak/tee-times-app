// Where a hole starts on its map for one golfer: at the tee box they really play from.
// The free maps draw one line per hole, usually from the back tees, and don't say which box is which color. The
// scorecard says how far each set of tees plays, so the box for a golfer's tees is the one that far from the green.
// No imports from the app, so it can be tried on its own.
export const YDS = 1.09361;
export const metersBetween = ([a1, o1], [a2, o2]) => { const r = Math.PI / 180; return 6371000 * Math.hypot((a2 - a1) * r, (o2 - o1) * r * Math.cos(((a1 + a2) / 2) * r)); };
export const middle = (poly) => [0, 1].map((k) => poly.reduce((t, q) => t + q[k], 0) / poly.length);

// The middle of the green: the green mapped nearest the end of the hole line, or the end of the line.
export function greenOf(map, hole) {
  const end = hole.p[hole.p.length - 1];
  let best = null, bd = 60;
  for (const f of map.f) if (f.t === 'green') { const d = Math.min(...f.p.map((q) => metersBetween(q, end))); if (d < bd) { bd = d; best = f.p; } }
  return { mid: best ? middle(best) : end, poly: best };
}

// A line in flat meters around its start: xy() turns a spot into meters and back() returns it, L is the line's points,
// and left is how far each still is from the end.
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function flat(p) {
  const [la, lo] = p[0], ky = 6371000 * Math.PI / 180, kx = ky * Math.cos(la * Math.PI / 180);
  const xy = (q) => [(q[1] - lo) * kx, (q[0] - la) * ky], back = ([x, y]) => [la + y / ky, lo + x / kx];
  const L = p.map(xy), n = L.length, left = L.map(() => 0);
  for (let k = n - 2; k >= 0; k--) left[k] = left[k + 1] + dist(L[k], L[k + 1]);
  return { L, n, left, xy, back };
}

const SIDE = 35; // meters: a tee box farther than this from the hole's line belongs to another hole
const SLACK = 15; // yards: how far outside a box the scorecard's distance can land and still mean that box
// yards is the hole's length on the scorecard from the golfer's tees, or null.
// Returns { p, at }: the line to draw, from their tee to the middle of the green, and how its start was found:
// 'box' (a mapped tee box), 'line' (that far back along the hole's line, with no box mapped there) or 'map' (the map's own start).
export function lineFrom(map, hole, yards) {
  const mid = greenOf(map, hole).mid, p = [...hole.p.slice(0, -1), mid];
  if (!yards) return { p, at: 'map' };
  const { L, n, left, xy, back } = flat(p);
  // How a spot plays: which part of the line it's beside (the first part also reaches back behind its start), how far
  // to the side, and the yards to the green from there, going around the bends still ahead.
  const plays = (q) => {
    let best = null;
    for (let k = 0; k < n - 1; k++) {
      const [ax, ay] = L[k], dx = L[k + 1][0] - ax, dy = L[k + 1][1] - ay, t0 = ((q[0] - ax) * dx + (q[1] - ay) * dy) / ((dx * dx + dy * dy) || 1);
      const t = Math.min(1, k ? Math.max(0, t0) : t0), side = Math.hypot(ax + dx * t - q[0], ay + dy * t - q[1]);
      if (!best || side < best.side) best = { k, side };
    }
    return { ...best, yds: (dist(q, L[best.k + 1]) + left[best.k + 1]) * YDS };
  };
  let box = null;
  for (const f of map.f) {
    if (f.t !== 'tee') continue;
    const pts = f.p.map(xy), c = middle(pts), at = plays(c);
    if (at.side > SIDE) continue;
    const ds = pts.map((q) => plays(q).yds), near = Math.min(...ds), far = Math.max(...ds);
    const off = Math.max(0, near - yards, yards - far), from = Math.abs(at.yds - yards);
    if (off <= SLACK && (!box || off < box.off || (off === box.off && from < box.from))) box = { off, from, c, ...at, want: Math.max(near, Math.min(far, yards)) };
  }
  if (box) {
    // From the middle of the box, forward or back to where the scorecard's distance falls in it.
    const a = L[box.k + 1], d = dist(box.c, a) || 1, s = (box.want - box.yds) / YDS / d;
    return { p: [back([box.c[0] + (box.c[0] - a[0]) * s, box.c[1] + (box.c[1] - a[1]) * s]), ...p.slice(box.k + 1)], at: 'box' };
  }
  const m = yards / YDS;
  let k = 0; while (k < n - 2 && left[k + 1] >= m) k++;
  const a = L[k + 1], b = L[k], s = (m - left[k + 1]) / (dist(a, b) || 1);
  return { p: [back([a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s]), ...p.slice(k + 1)], at: 'line' };
}

// ---------- The ground along a hole ----------
// Its heights are saved every STEP meters from the green back past the farthest tee, on the hole's line and WIDE meters
// to each side of it, so the app can tell how high a golfer is standing anywhere on the hole.
const STEP = 20, WIDE = 30;
export function groundSpots(p, longest) {
  const { L, n, left, back } = flat(p), rows = Math.ceil((Math.max(left[0], (longest || 0) / YDS) + 10) / STEP) + 1, out = [];
  for (let i = 0; i < rows; i++) {
    let k = 0; while (k < n - 2 && left[k + 1] > i * STEP) k++;
    const a = L[k + 1], len = dist(a, L[k]) || 1, u = [(L[k][0] - a[0]) / len, (L[k][1] - a[1]) / len], m = i * STEP - left[k + 1]; // u points back to the tee
    for (const side of [-WIDE, 0, WIDE]) out.push(back([a[0] + u[0] * m - u[1] * side, a[1] + u[1] * m + u[0] * side]));
  }
  return out;
}
// The height at a spot, from the ones saved for groundSpots (three to a row), or null off the end of them.
export function groundAt(p, heights, q) {
  const { L, n, left, xy } = flat(p), [x, y] = xy(q);
  let best = null;
  for (let k = 0; k < n - 1; k++) {
    const a = L[k + 1], len = dist(a, L[k]) || 1, u = [(L[k][0] - a[0]) / len, (L[k][1] - a[1]) / len], m = (x - a[0]) * u[0] + (y - a[1]) * u[1];
    const on = Math.max(0, k ? Math.min(len, m) : m), off = Math.hypot(x - a[0] - u[0] * on, y - a[1] - u[1] * on);
    if (!best || off < best.off) best = { off, along: left[k + 1] + on, side: (y - a[1]) * u[0] - (x - a[0]) * u[1] };
  }
  const i = best.along / STEP, r = Math.floor(i), s = Math.max(-1, Math.min(1, best.side / WIDE)) + 1, c = Math.min(1, Math.floor(s));
  const row = (j) => { const a = heights[3 * j + c], b = heights[3 * j + c + 1]; return a == null || b == null ? null : a + (b - a) * (s - c); };
  const a = row(r), b = i === r ? a : row(r + 1);
  return a == null || b == null ? null : a + (b - a) * (i - r);
}
