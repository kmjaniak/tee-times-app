// Hole maps from OpenStreetMap, private hole notes and hole-by-hole scores.
import { doc, getDoc, serverTimestamp, setDoc } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { db, fmtDay, friendlyError, h, isFormScreen, ownsCourse, S, safely, toast } from './core.js';
import { go, header, render } from './render.js';
import { coursePosition } from './weather.js';
import { canScore, roundForScores } from './scores.js';
import { satMap } from './satellite.js';
import { holesOf, setHole, watchCards } from './live.js';
import { cheerHole } from './celebrate.js';

// ---------- Hole maps ----------
// Hole-by-hole maps come from OpenStreetMap, where volunteers map golf courses: each hole's line from tee
// to green (with its number and par), and the tees, greens, bunkers, fairways and water around it.
// An admin's phone looks the course up and saves what it finds in courseMaps/{courseId} as one JSON
// text: { v, holes: [{ n, par, hcp, p: [[lat, lng], ...] }], f: [{ t, p }] }. Everyone else just reads it.
// Nothing about a course is built in: a course nobody has mapped simply has no hole maps.
// Two public map servers: if the first is busy, try the other.
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const HOLE_FEATURES = ['fairway', 'water_hazard', 'lateral_water_hazard', 'bunker', 'tee', 'green'];
async function overpass(q) {
  for (const url of OVERPASS) {
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) });
      if (res.ok) return await res.json();
    } catch (e) { console.error(e); }
  }
  throw new Error('The map server is busy. Try again in a few minutes.');
}
// Words that say nothing about which course it is.
const COURSE_FILLER = new Set(['golf', 'club', 'course', 'country', 'the', 'cc', 'gc', 'resort', 'and', 'at', 'of', 'g']);
export const courseWords = (s) => (s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && !COURSE_FILLER.has(w));
const wordMatch = (a, b) => { const B = new Set(courseWords(b)); return courseWords(a).filter((w) => B.has(w)).length; };
// Find the course's outline in OpenStreetMap: first by name and town, then by what's near its position.
async function findCourseOutline(c) {
  const parts = (c.address || '').split(',').map((x) => x.trim()).filter(Boolean);
  const town = parts.length >= 3 ? parts[parts.length - 2] : parts[parts.length - 1] || '';
  try {
    const url = NOMINATIM + '?format=json&limit=8&q=' + encodeURIComponent(c.name + (town ? ', ' + town : ''));
    const hits = (await (await fetch(url)).json()).filter((x) => x.type === 'golf_course' && (x.osm_type === 'way' || x.osm_type === 'relation'));
    const best = hits.sort((x, y) => wordMatch(c.name, y.name) - wordMatch(c.name, x.name))[0];
    if (best && wordMatch(c.name, best.name)) return { type: best.osm_type, id: best.osm_id, name: best.name };
  } catch (e) { console.error(e); }
  const pos = c.og?.lat != null ? { lat: c.og.lat, lng: c.og.lng } : await coursePosition(c).catch(() => null);
  if (!pos) return null;
  const d = await overpass('[out:json][timeout:25];(way(around:4000,' + pos.lat + ',' + pos.lng + ')[leisure=golf_course];relation(around:4000,' + pos.lat + ',' + pos.lng + ')[leisure=golf_course];);out tags center;');
  const km = (e) => Math.hypot((e.center.lat - pos.lat) * 111, (e.center.lon - pos.lng) * 111 * Math.cos(pos.lat * Math.PI / 180));
  const list = (d.elements || []).filter((e) => e.center).sort((x, y) => (wordMatch(c.name, y.tags?.name) - wordMatch(c.name, x.tags?.name)) || (km(x) - km(y)));
  const e = list[0];
  return e ? { type: e.type, id: e.id, name: e.tags?.name || '' } : null;
}
const r5 = (x) => Math.round(x * 1e5) / 1e5;
// Pull the holes and the features around them, and shape them into what we save.
async function fetchHoleMap(c) {
  const outline = await findCourseOutline(c);
  if (!outline) return null;
  const pick = '(way(area.c)[golf~"^(hole|' + HOLE_FEATURES.join('|') + ')$"];way(area.c)[natural=water];);out geom;';
  let d = await overpass('[out:json][timeout:50];' + outline.type + '(' + outline.id + ');map_to_area->.c;' + pick);
  let ways = (d.elements || []).filter((e) => e.type === 'way' && e.geometry?.length > 1);
  if (!ways.some((w) => w.tags.golf === 'hole')) return null;
  let holes = ways.filter((w) => w.tags.golf === 'hole' && /^\d+$/.test(w.tags.ref || ''));
  // Some places map two courses inside one outline ("Raven 1", "Baytowne 1"): keep the set named like this course.
  const setOf = (w) => (w.tags.name || '').replace(/\s*\d+\s*$/, '').trim();
  const sets = [...new Set(holes.map(setOf))];
  if (sets.length > 1) {
    const best = sets.sort((a, b) => (wordMatch(c.name, b) - wordMatch(c.name, a)) || (holes.filter((w) => setOf(w) === b).length - holes.filter((w) => setOf(w) === a).length))[0];
    holes = holes.filter((w) => setOf(w) === best);
  }
  const byN = new Map();
  for (const w of holes) { const n = Number(w.tags.ref); if (n >= 1 && n <= 36 && !byN.has(n)) byN.set(n, w); }
  const out = {
    v: 1,
    holes: [...byN.entries()].sort((a, b) => a[0] - b[0]).map(([n, w]) => ({
      n, par: Number(w.tags.par) || null, hcp: Number(w.tags.handicap) || null, p: w.geometry.map((g) => [r5(g.lat), r5(g.lon)]) })),
    f: ways.filter((w) => w.tags.golf !== 'hole').map((w) => ({ t: w.tags.natural === 'water' ? 'water' : w.tags.golf.replace('lateral_', ''), p: w.geometry.map((g) => [r5(g.lat), r5(g.lon)]) })),
  };
  return { outline, data: out };
}
// Admins: look the course up and save its hole maps. quiet = after saving a course, say nothing if none are found.
export async function findHoleMaps(c, quiet) {
  if (!ownsCourse(c) || S.mapBusy[c.id]) return;
  S.mapBusy[c.id] = true;
  try {
    const got = await fetchHoleMap(c);
    if (!got) { if (!quiet) toast("No hole maps found for " + c.name + ". Nobody has mapped its holes in OpenStreetMap yet."); return; }
    let text = JSON.stringify(got.data);
    if (text.length > 850000) { got.data.f = got.data.f.filter((x) => x.t !== 'bunker'); text = JSON.stringify(got.data); }
    await setDoc(doc(db, 'courseMaps', c.id), { data: text, osm: got.outline.type + '/' + got.outline.id, at: serverTimestamp() });
    S.maps[c.id] = got.data;
    toast('Hole maps saved for ' + c.name + ': ' + got.data.holes.length + ' holes.');
  } catch (e) { console.error(e); if (!quiet) toast(e.message?.startsWith('The map server') ? e.message : friendlyError(e)); }
  finally { S.mapBusy[c.id] = false; if (!isFormScreen()) render(true); }
}
// Load a course's saved hole maps once (null when there are none).
function ensureMap(courseId) {
  if (!courseId || S.maps[courseId] !== undefined || S.mapLoading[courseId]) return;
  S.mapLoading[courseId] = true;
  getDoc(doc(db, 'courseMaps', courseId)).then((d) => {
    try { S.maps[courseId] = d.exists() ? JSON.parse(d.data().data) : null; } catch (e) { S.maps[courseId] = null; }
  }, (e) => { console.error(e); S.maps[courseId] = null; }).finally(() => { S.mapLoading[courseId] = false; if (!isFormScreen() || S.screen === 'hole') render(true); });
}
export const hasMap = (courseId) => { ensureMap(courseId); return !!S.maps[courseId]?.holes?.length; };

// Your own notes and score history at a course, in myHoles/{uid}_{courseId}. Only you can read them.
// null means it couldn't be loaded: then nothing is saved either, so a bad connection can't wipe it.
// scores: { roundId: [strokes on hole 1, hole 2, ...] }, dates: { roundId: 'YYYY-MM-DD' }, notes: { '7': 'text' }.
function ensureMine(courseId) {
  if (S.mine[courseId] !== undefined || S.mineLoading[courseId]) return;
  S.mineLoading[courseId] = true;
  getDoc(doc(db, 'myHoles', S.user.uid + '_' + courseId)).then((d) => {
    S.mine[courseId] = d.exists() ? d.data() : { uid: S.user.uid, courseId, notes: {}, scores: {}, dates: {} };
  }, (e) => { console.error(e); S.mine[courseId] = null; })
    .finally(() => { S.mineLoading[courseId] = false; waitingHoles.splice(0).forEach((a) => keepMyHoles(...a)); if (S.screen === 'hole') render(true); });
}
let mineTimer = null;
function saveMine(courseId) {
  clearTimeout(mineTimer);
  mineTimer = setTimeout(() => safely(() => setDoc(doc(db, 'myHoles', S.user.uid + '_' + courseId), S.mine[courseId])), 700);
}
// Copies your card from a round into your own history, whoever in the foursome typed it in.
const waitingHoles = [];
export function keepMyHoles(courseId, rid, date, card) {
  if (S.mine[courseId] === undefined) { waitingHoles.push([courseId, rid, date, card]); ensureMine(courseId); return; }
  const mine = S.mine[courseId];
  if (!mine || !Object.keys(card).length) return;
  const old = mine.scores[rid] || [];
  const next = Array.from({ length: Math.max(18, old.length) }, (_, i) => card[i + 1] || (i < 18 ? null : old[i] || null));
  if (JSON.stringify(next) === JSON.stringify(old)) return;
  mine.scores[rid] = next; mine.dates[rid] = date;
  saveMine(courseId);
}

// Draw one hole, turned so you look from the tee toward the green, like a yardage book.
export const svgEl = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
export function holeLength(hole) {
  const R = 6371000, rad = Math.PI / 180;
  let m = 0;
  for (let i = 1; i < hole.p.length; i++) {
    const [a1, o1] = hole.p[i - 1], [a2, o2] = hole.p[i];
    m += R * Math.hypot((a2 - a1) * rad, (o2 - o1) * rad * Math.cos(((a1 + a2) / 2) * rad));
  }
  return Math.round(m * 1.09361);
}
function holeSvg(map, hole) {
  const [lat0, lng0] = hole.p[0];
  const kx = Math.cos(lat0 * Math.PI / 180) * 111320, ky = 110540;
  const first = [0, 0], last = [(hole.p[hole.p.length - 1][1] - lng0) * kx, -(hole.p[hole.p.length - 1][0] - lat0) * ky];
  const ang = Math.atan2(last[0] - first[0], -(last[1] - first[1]));
  const cs = Math.cos(-ang), sn = Math.sin(-ang);
  const xy = ([la, lo]) => { const x = (lo - lng0) * kx, y = -(la - lat0) * ky; return [x * cs - y * sn, x * sn + y * cs]; };
  const line = hole.p.map(xy);
  let x0 = Math.min(...line.map((q) => q[0])) - 45, x1 = Math.max(...line.map((q) => q[0])) + 45;
  let y0 = Math.min(...line.map((q) => q[1])) - 40, y1 = Math.max(...line.map((q) => q[1])) + 30;
  const H = y1 - y0, W = x1 - x0;
  if (W < H * 0.75) { const add = (H * 0.75 - W) / 2; x0 -= add; x1 += add; } else { const add = (W / 0.75 - H) / 2; y0 -= add; y1 += add; }
  const s = svgEl('svg', { viewBox: [x0, y0, x1 - x0, y1 - y0].map((v) => v.toFixed(1)).join(' '), class: 'holesvg', role: 'img', 'aria-label': 'Map of hole ' + hole.n });
  s.append(svgEl('rect', { x: x0, y: y0, width: x1 - x0, height: y1 - y0, class: 'h-rough' }));
  const inView = (pts) => pts.some(([x, y]) => x > x0 - 20 && x < x1 + 20 && y > y0 - 20 && y < y1 + 20);
  const path = (pts) => 'M' + pts.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L') + 'Z';
  const feats = map.f.map((f) => ({ t: f.t, pts: f.p.map(xy) })).filter((f) => inView(f.pts));
  // No fairway mapped here: shade a strip along the hole line instead (not on par 3s).
  if (hole.par !== 3 && !feats.some((f) => f.t === 'fairway' && inView(f.pts))) {
    const strip = line.slice(); const n = strip.length;
    s.append(svgEl('polyline', { points: strip.map(([x, y]) => x.toFixed(1) + ',' + y.toFixed(1)).join(' '), class: 'h-strip', 'stroke-width': n > 1 ? 32 : 0 }));
  }
  for (const t of HOLE_FEATURES.concat('water').sort((a, b) => HOLE_ORDER.indexOf(a) - HOLE_ORDER.indexOf(b))) {
    for (const f of feats.filter((x) => x.t === t)) s.append(svgEl('path', { d: path(f.pts), class: 'h-' + (t === 'water_hazard' ? 'water' : t) }));
  }
  s.append(svgEl('polyline', { points: line.map(([x, y]) => x.toFixed(1) + ',' + y.toFixed(1)).join(' '), class: 'h-line' }));
  const [px, py] = line[line.length - 1], [tx, ty] = line[0];
  s.append(svgEl('circle', { cx: tx, cy: ty, r: 4, class: 'h-teedot' }));
  const flag = svgEl('g', { class: 'h-flag' });
  flag.append(svgEl('line', { x1: px, y1: py, x2: px, y2: py - 16 }), svgEl('path', { d: 'M' + px + ' ' + (py - 16) + 'l9 3.5l-9 3.5z' }), svgEl('circle', { cx: px, cy: py, r: 1.6 }));
  s.append(flag);
  return s;
}
const HOLE_ORDER = ['fairway', 'water', 'water_hazard', 'tee', 'green', 'bunker'];

export function screenHole() {
  const c = S.courses[S.params.course];
  if (!c) return [header('Hole maps', 'Not found', true), h('main', null)];
  ensureMap(c.id); ensureMine(c.id);
  const map = S.maps[c.id];
  if (map === undefined) return [header(c.name, 'Hole maps', true), h('main', null, h('div', { class: 'center' }, 'Loading…'))];
  if (!map?.holes?.length) return [header(c.name, 'Hole maps', true), h('main', null, h('div', { class: 'card' }, h('div', { class: 'muted' }, 'No hole maps for this course yet.')))];
  const holes = map.holes;
  let i = holes.findIndex((x) => x.n === Number(S.params.n)); if (i < 0) i = 0;
  const hole = holes[i];
  const to = (k) => { if (k < 0 || k >= holes.length) return; S.params = { ...S.params, n: holes[k].n }; render(true); };
  const yds = holeLength(hole);
  const key = S.settings.mapboxKey;
  const [satPic, satInfo] = key ? satMap(map, hole, key, c.id) : [null, null];
  // Swipe left or right on the drawn map to change holes.
  const pic = satPic || h('div', { class: 'holemap' }, holeSvg(map, hole),
    h('div', { class: 'holechips' }, hole.par ? h('span', null, 'Par ' + hole.par) : null, h('span', null, yds + ' yds'), hole.hcp ? h('span', null, 'Hcp ' + hole.hcp) : null));
  let sx = null;
  if (!satPic) pic.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
  if (!satPic) pic.addEventListener('touchend', (e) => { if (sx == null) return; const dx = e.changedTouches[0].clientX - sx; sx = null; if (Math.abs(dx) > 50) to(i + (dx < 0 ? 1 : -1)); });
  const strip = h('div', { class: 'holestrip', role: 'tablist', 'aria-label': 'Holes' }, holes.map((x, k) =>
    h('button', { class: k === i ? 'on' : '', role: 'tab', 'aria-selected': k === i ? 'true' : 'false', 'aria-label': 'Hole ' + x.n, onClick: () => to(k) }, x.n)));
  setTimeout(() => strip.querySelector('.on')?.scrollIntoView({ inline: 'center', block: 'nearest' }), 0);
  const mine = S.mine[c.id];
  // Scoring: from a round you played that's today or already over.
  const r = S.params.round ? roundForScores(S.params.round) : null;
  let scoreCard = null;
  if (r && canScore(r.r) && r.playing.includes(S.user.uid) && hole.n <= 18) {
    const rid = r.r.id, uid = S.user.uid;
    watchCards(rid);
    // Rounds scored before scores were shared are only in your own history; the first change here shares that card.
    const own = () => { const card = holesOf(rid, uid); return Object.keys(card).length ? card : Object.fromEntries((mine?.scores[rid] || []).slice(0, 18).map((v, k) => [k + 1, v]).filter(([, v]) => v)); };
    const sumText = (card) => { const v = Object.values(card); return v.length ? v.length + (v.length === 1 ? ' hole · ' : ' holes · ') + v.reduce((x, y) => x + y, 0) + ' so far' : 'Tap + or − to start at ' + (hole.par ? 'par' : '4'); };
    let cur = own()[hole.n];
    const sum = h('div', { class: 'muted small' }, sumText(own()));
    const num = h('span', { 'aria-live': 'polite', 'aria-label': cur ? cur + ' strokes' : 'No score yet' }, cur || '–');
    const set = (v) => {
      const card = own();
      card[hole.n] = Math.max(1, Math.min(15, v));
      const shared = holesOf(rid, uid);
      for (const [n, x] of Object.entries(card)) if (shared[n] !== x) setHole(rid, uid, Number(n), x);
      cheerHole(rid, uid, hole);
      cur = card[hole.n]; num.textContent = cur; num.setAttribute('aria-label', cur + ' strokes');
      sum.textContent = sumText(card);
      keepMyHoles(c.id, rid, r.r.date, card);
    };
    scoreCard = h('div', { class: 'card' },
      h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:12px' },
        h('div', null, h('div', { class: 'title' }, 'Your score'), sum),
        h('div', { class: 'stepper' },
          h('button', { 'aria-label': 'One less', onClick: () => set(cur ? cur - 1 : (hole.par || 4)) }, '−'),
          num,
          h('button', { 'aria-label': 'One more', onClick: () => set(cur ? cur + 1 : (hole.par || 4)) }, '+'))),
      h('div', { class: 'btns' },
        h('button', { class: 'smallbtn', onClick: () => go('card', { id: rid, n: hole.n }) }, 'Score my foursome'),
        h('button', { class: 'smallbtn', onClick: () => go('live', { id: rid }) }, 'Leaderboard')));
  }
  // Your history on this hole, from every round you scored hole by hole here.
  let hist = null;
  if (mine) {
    const past = Object.entries(mine.scores).map(([rid, a]) => ({ d: mine.dates[rid] || '', v: a?.[hole.n - 1] })).filter((x) => x.v).sort((a, b) => b.d.localeCompare(a.d));
    hist = h('div', { class: 'card' }, h('div', { class: 'title' }, 'Your history here'),
      past.length ? [
        h('div', { class: 'histline' },
          h('div', null, h('b', null, (past.reduce((t, x) => t + x.v, 0) / past.length).toFixed(1)), h('span', null, 'average')),
          h('div', null, h('b', null, Math.min(...past.map((x) => x.v))), h('span', null, 'best')),
          h('div', null, h('b', null, past.length), h('span', null, past.length === 1 ? 'round' : 'rounds'))),
        h('div', { class: 'muted small' }, 'Last: ' + past.slice(0, 5).map((x) => x.v + (x.d ? ' (' + fmtDay(x.d, { month: 'short', day: 'numeric' }) + ')' : '')).join(', '))]
        : h('div', { class: 'muted small' }, 'Your scores on this hole show up here once you enter them hole by hole.'));
  }
  let notes = null;
  if (mine) {
    const box = h('textarea', { rows: 3, maxlength: 500, placeholder: 'Notes for next time, like where to aim or what to avoid.' }, mine.notes[hole.n] || '');
    box.addEventListener('input', () => { mine.notes[hole.n] = box.value.slice(0, 500); if (!mine.notes[hole.n]) delete mine.notes[hole.n]; saveMine(c.id); });
    notes = h('div', { class: 'card' }, h('label', null, 'My notes', box), h('div', { class: 'muted small' }, 'Only you can see these.'));
  }
  return [header(c.name, 'Hole ' + hole.n, true), h('main', null,
    strip,
    pic,
    satInfo,
    h('div', { class: 'btns' },
      h('button', { class: 'btn quiet', disabled: i === 0, onClick: () => to(i - 1) }, i > 0 ? '‹ Hole ' + holes[i - 1].n : '‹'),
      h('button', { class: 'btn quiet', disabled: i === holes.length - 1, onClick: () => to(i + 1) }, i < holes.length - 1 ? 'Hole ' + holes[i + 1].n + ' ›' : '›')),
    scoreCard,
    hist,
    notes,
    h('div', { class: 'muted small', style: 'text-align:center' }, 'Map data © OpenStreetMap contributors'))];
}
// The button that opens a course's hole maps (from the course page, a round, or scores).
export function holeMapsButton(courseId, round, label, cls) {
  if (!hasMap(courseId)) return null;
  return h('button', { class: cls || 'btn ghost', onClick: () => go('hole', { course: courseId, n: 1, round: round || null }) }, label || 'Hole maps');
}
