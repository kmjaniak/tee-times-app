// The drawn course pictures: a whole course from above, one hole from tee to green, or a small tile for the rounds list.
// They're drawn from the hole maps the app already keeps (OpenStreetMap, see holes.js). A course nobody has mapped
// gets plain hills with a flag, so nobody mistakes it for that course.
import { h, S } from './core.js';
import { hasMap } from './holes.js';

const C = { rough: '#5E9A4E', tree: '#3F7A3C', fairway: '#93C46B', tee: '#A9D37F', green: '#C9E79B', bunker: '#F4E6BE', water: '#5FA9CF', flag: '#E2502B' };
const f1 = (n) => n.toFixed(1);
const pathOf = (pts, close) => 'M' + pts.map((p) => f1(p[0]) + ' ' + f1(p[1])).join('L') + (close ? 'Z' : '');
const flagAt = (x, y, k) => '<g transform="translate(' + f1(x) + ' ' + f1(y) + ') scale(' + k + ')"><path d="M0 0V-22" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><path d="M0-22L14-17L0-12Z" fill="' + C.flag + '"/></g>';
// Meters east and south of the course's first tee.
function flatten(map) {
  const [la0, lo0] = map.holes[0].p[0], kx = Math.cos(la0 * Math.PI / 180) * 111320, ky = 110540;
  return ([la, lo]) => [(lo - lo0) * kx, -(la - la0) * ky];
}
// How far a point is from the nearest hole's line, so trees stay off the fairways.
function offLine(p, lines) {
  let best = Infinity;
  for (const l of lines) for (let i = 1; i < l.length; i++) {
    const [ax, ay] = l[i - 1], dx = l[i][0] - ax, dy = l[i][1] - ay;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy));
  }
  return best;
}
// place: turns [lat, lng] into a spot in the picture. fair: how wide to draw a fairway nobody has mapped.
function scene(map, holes, place, w, ht, { fair, trees, tree }) {
  const lines = holes.map((x) => x.p.map(place)), feats = map.f.map((x) => ({ t: x.t.replace('_hazard', ''), p: x.p.map(place) }));
  let out = '', seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; // the same trees every time
  for (let i = 0; i < trees; i++) {
    const p = [rnd() * w, rnd() * ht], r = tree * (0.7 + rnd() * 0.6);
    if (offLine(p, lines) > fair / 2 + tree + 3) out += '<circle cx="' + f1(p[0]) + '" cy="' + f1(p[1]) + '" r="' + f1(r) + '" fill="' + C.tree + '"/>';
  }
  const layer = (t) => { for (const x of feats) if (x.t === t && x.p.length > 2) out += '<path d="' + pathOf(x.p, true) + '" fill="' + C[t] + '"/>'; };
  layer('water');
  // Holes with no fairway mapped get a strip along their line instead (not par 3s).
  const mown = feats.filter((x) => x.t === 'fairway').flatMap((x) => x.p);
  holes.forEach((x, i) => { if (x.par !== 3 && !mown.some((p) => offLine(p, [lines[i]]) < fair / 2)) out += '<path d="' + pathOf(lines[i]) + '" fill="none" stroke="' + C.fairway + '" stroke-width="' + f1(fair) + '" stroke-linecap="round" stroke-linejoin="round"/>'; });
  ['fairway', 'tee', 'green', 'bunker'].forEach(layer);
  return out;
}
function drawCourse(map, w, ht) {
  const xy = flatten(map), turned = (a) => ([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  const box = (pts) => { const X = pts.map((p) => p[0]), Y = pts.map((p) => p[1]); return [Math.min(...X), Math.max(...X), Math.min(...Y), Math.max(...Y)]; };
  // Turn the course so its long side runs across the picture, then zoom in until it fills the width.
  const all = map.holes.flatMap((x) => x.p.map(xy));
  const shape = (a) => { const [x0, x1, y0, y1] = box(all.map(turned(a))); return (y1 - y0) / (x1 - x0); };
  let a = 0;
  for (let k = 1; k < 12; k++) if (shape(k * Math.PI / 12) < shape(a)) a = k * Math.PI / 12;
  const turn = turned(a), [x0, x1, y0, y1] = box(all.map(turn)), s = (w - 24) / (x1 - x0);
  const place = (q) => { const [x, y] = turn(xy(q)); return [(x - (x0 + x1) / 2) * s + w / 2, (y - (y0 + y1) / 2) * s + ht / 2 + 6]; };
  let out = scene(map, map.holes, place, w, ht, { fair: Math.max(6, 38 * s), trees: 800, tree: 3.2 });
  for (const x of map.holes) { const e = place(x.p[x.p.length - 1]); out += flagAt(e[0], e[1], 0.85); }
  return out;
}
// across: the tee on the left and the green on the right. Otherwise the tee is at the bottom.
function drawHole(map, hole, w, ht, across) {
  const xy = flatten(map), line = hole.p.map(xy), a = line[0], b = line[line.length - 1], small = w < 100;
  const ang = -Math.atan2(b[1] - a[1], b[0] - a[0]) - (across ? 0 : Math.PI / 2), c = Math.cos(ang), sn = Math.sin(ang);
  const raw = ([x, y]) => [(x - a[0]) * c - (y - a[1]) * sn, (x - a[0]) * sn + (y - a[1]) * c];
  const pts = line.map(raw), side = across ? 1 : 0, long = 1 - side, pad = small ? 14 : 44, tops = small ? 20 : 30;
  const lo = Math.min(...pts.map((p) => p[side])), hi = Math.max(...pts.map((p) => p[side])), l0 = Math.min(...pts.map((p) => p[long])), l1 = Math.max(...pts.map((p) => p[long]));
  // Zoom out far enough for a sharp dogleg to fit too.
  const s = Math.min(((across ? w : ht) - 2 * pad) / (l1 - l0 || 1), ((across ? ht : w) - tops - 14) / (hi - lo || 1));
  const at = (p) => { const u = (p[long] - (l0 + l1) / 2) * s, v = (p[side] - (lo + hi) / 2) * s; return across ? [w / 2 + u, ht / 2 + 7 + v] : [w / 2 + v, ht / 2 + 5 + u]; };
  const place = (q) => at(raw(xy(q))), t = at(pts[0]), e = at(pts[pts.length - 1]);
  return scene(map, [hole], place, w, ht, { fair: Math.min(44 * s, small ? 16 : 40), trees: small ? 30 : 260, tree: small ? 3.6 : 5.5 })
    + '<circle cx="' + f1(t[0]) + '" cy="' + f1(t[1]) + '" r="' + (small ? 3.6 : 5) + '" fill="#D9AE2B" stroke="#fff" stroke-width="' + (small ? 1.6 : 2) + '"/>' + flagAt(e[0], e[1], small ? 0.7 : 1.3);
}
function drawHills(w, ht) {
  const x = (k) => f1(w * k), y = (k) => f1(ht * k);
  return '<rect width="' + w + '" height="' + ht + '" fill="#BFE0EE"/>'
    + '<path d="M0 ' + y(0.62) + 'Q' + x(0.25) + ' ' + y(0.28) + ' ' + x(0.55) + ' ' + y(0.56) + 'T' + w + ' ' + y(0.42) + 'V' + ht + 'H0Z" fill="' + C.tree + '"/>'
    + '<path d="M0 ' + y(0.82) + 'Q' + x(0.4) + ' ' + y(0.4) + ' ' + w + ' ' + y(0.72) + 'V' + ht + 'H0Z" fill="' + C.rough + '"/>'
    + '<ellipse cx="' + x(0.6) + '" cy="' + y(0.82) + '" rx="' + x(0.27) + '" ry="' + y(0.11) + '" fill="' + C.green + '"/>' + flagAt(w * 0.62, ht * 0.82, w < 100 ? 0.95 : 1.7);
}

// Each picture is drawn once and kept, so redrawing a page only has to compare its address.
const drawn = new Map();
function picture(key, w, ht, draw) {
  if (!drawn.has(key)) {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + ht + '" width="' + w + '" height="' + ht + '"><rect width="' + w + '" height="' + ht + '" fill="' + C.rough + '"/>' + draw() + '</svg>';
    drawn.set(key, URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })));
  }
  return h('img', { src: drawn.get(key), alt: '', width: w, height: ht });
}
// what: 'course', 'tile' or a hole number. Plain green until the hole maps have loaded, so the page doesn't jump.
function pictureOf(id, what, w, ht) {
  const mapped = hasMap(id), size = w + 'x' + ht;
  if (!mapped) return S.maps[id] === undefined && S.courses[id] ? null : picture('hills|' + size, w, ht, () => drawHills(w, ht));
  const map = S.maps[id], hole = what === 'course' ? null : map.holes.find((x) => x.n === what) || map.holes[0];
  // The counts are part of the key, so pictures are redrawn after an admin looks the maps up again.
  return picture([id, what, size, map.holes.length, map.f.length].join('|'), w, ht, () => (hole ? drawHole(map, hole, w, ht, what !== 'tile') : drawCourse(map, w, ht)));
}
const banner = (id, what, ht) => h('div', { class: 'pic', style: 'aspect-ratio:560 / ' + ht }, pictureOf(id, what, 560, ht),
  S.maps[id]?.holes?.length ? h('span', { class: 'credit' }, '© OpenStreetMap') : null);
export const coursePic = (id) => banner(id, 'course', 290);
export const holePic = (id, n) => banner(id, n, 160);
export const courseTile = (id) => h('span', { class: 'tile' }, pictureOf(id, 'tile', 58, 72));
