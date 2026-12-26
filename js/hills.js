// Uphill and downhill, saved with a course's hole maps: how much higher or lower each green is than its tee, and the
// ground along the hole, for a golfer out on it.
// Heights are the US Geological Survey's, which measure the ground itself: worldwide height maps count treetops and
// roofs, and show hills on flat holes. US only, so elsewhere nothing is shown. The service is slow and sometimes down,
// so golfers' phones never ask it: the phone of an admin whose group added the course does, once, and saves the answers
// for everyone in courseMaps. map.up has the rise in yards from each set of tees, by where the hole's line starts and
// ends. map.ground has heights in meters by hole line: the green's, then the ones at groundSpots (see tees.js).
import { doc, serverTimestamp, updateDoc } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { db, ownsCourse, S } from './core.js';
import { render } from './render.js';
import { yardsByTee } from './courses.js';
import { groundAt, groundSpots, lineFrom, YDS } from './tees.js';

const HEIGHTS = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples';
const keyOf = (p) => [p[0], p[p.length - 1]].flat().map((x) => x.toFixed(5)).join();
const ownLine = (map, hole) => lineFrom(map, hole, null).p; // the map's own, whichever tees a golfer plays
// p is a hole's line from tee to green (see tees.js). Null when it isn't known.
export const riseOf = (map, p) => map.up?.[keyOf(p)] ?? null;
// How much higher the green is than where a golfer stands, in yards, or null.
export function riseFrom(map, hole, spot) {
  const p = ownLine(map, hole), [green, ...heights] = map.ground?.[keyOf(p)] || [];
  const here = green == null ? null : groundAt(p, heights, spot);
  return here == null ? null : (green - here) * YDS;
}

// The height of each spot in meters, or null where the survey has none.
async function lookUp(spots) {
  const points = spots.map(([la, lo]) => [Number(lo.toFixed(6)), Number(la.toFixed(6))]);
  const body = new URLSearchParams({ geometry: JSON.stringify({ points, spatialReference: { wkid: 4326 } }), geometryType: 'esriGeometryMultipoint', returnFirstValueOnly: 'true', f: 'json' });
  for (let tries = 1; ; tries++) {
    try {
      const res = await fetch(HEIGHTS, { method: 'POST', body }), d = res.ok ? await res.json() : null;
      if (!d?.samples) throw new Error('heights ' + res.status);
      const at = {};
      for (const x of d.samples) { const v = parseFloat(x.value); if (v > -500 && v < 9000) at[x.locationId] = Math.round(v * 10) / 10; }
      return spots.map((_, i) => at[i] ?? null);
    } catch (e) { if (tries === 3) throw e; await new Promise((r) => setTimeout(r, 2000 * tries)); }
  }
}
// Fills in what a course's saved maps are missing: all of it for a new course, or a set of tees that came later.
// Tried once each time the app opens, and again after its maps or scorecard change. One course at a time, to go easy on
// the survey's service.
const tried = new Set();
export const hillsChanged = (courseId) => { for (const k of tried) if (k.startsWith(courseId + '|')) tried.delete(k); };
const versionOf = (c) => [c.id, c.og?.id || '', c.og?.scorecard?.length || 0, c.og?.tees?.length || 0].join('|');
let line = Promise.resolve();
export function fillHills(courseId) {
  const c = S.courses[courseId];
  if (!c || !S.maps[courseId]?.holes?.length || !ownsCourse(c) || tried.has(versionOf(c))) return;
  tried.add(versionOf(c));
  line = line.then(() => fillOne(c));
}
// Every course an admin's group added, as the app opens, so nobody has to visit each one. This phone remembers which ones
// are done, to not load their maps again for this.
const DONE = 'hills-done', done = () => { try { return JSON.parse(localStorage.getItem(DONE)) || {}; } catch { return {}; } };
export function fillAllHills(loadMap) {
  const had = done();
  for (const c of Object.values(S.courses)) if (ownsCourse(c) && had[c.id] !== versionOf(c)) loadMap(c.id);
}
async function fillOne(c) {
  const courseId = c.id, map = S.maps[courseId];
  const finish = () => localStorage.setItem(DONE, JSON.stringify({ ...done(), [courseId]: versionOf(c) }));
  try {
    const sets = yardsByTee(c), up = {}, ground = {}, asks = []; // each ask: its spots, and what to do with their heights
    for (const x of map.holes) {
      for (const yards of [{}, ...sets]) {
        const p = lineFrom(map, x, yards[x.n]).p, k = keyOf(p);
        if (map.up?.[k] !== undefined || k in up) continue;
        up[k] = null;
        asks.push({ spots: [p[0], p[p.length - 1]], keep: ([a, b]) => { if (a != null && b != null) up[k] = Math.round((b - a) * YDS * 10) / 10; } });
      }
      const p = ownLine(map, x), k = keyOf(p);
      if (!map.ground?.[k]) asks.push({ spots: [p[p.length - 1], ...groundSpots(p, Math.max(0, ...sets.map((y) => y[x.n] || 0)))], keep: (all) => { ground[k] = all; } });
    }
    if (!asks.length) { finish(); return; }
    const spots = asks.flatMap((a) => a.spots), heights = [];
    for (let i = 0; i < spots.length; i += 500) heights.push(...await lookUp(spots.slice(i, i + 500)));
    for (const a of asks) a.keep(heights.splice(0, a.spots.length));
    if (S.maps[courseId] !== map) return; // its maps were looked up again meanwhile, which starts this over
    const next = { ...map, up: { ...map.up, ...up }, ground: { ...map.ground, ...ground } };
    await updateDoc(doc(db, 'courseMaps', courseId), { data: JSON.stringify(next), at: serverTimestamp() });
    S.maps[courseId] = next; finish();
    if (S.screen === 'hole') render(true);
  } catch (e) { console.error(e); }
}
