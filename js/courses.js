// Courses: the list, a course page, editing, and course details from OpenGolfAPI.
import {
  arrayRemove, arrayUnion, collection, deleteDoc, doc, getDoc, getDocs, limit, query, serverTimestamp,
  updateDoc, where, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import {
  canPost, db, digits, firstOf, fmtDay, fmtTime, gcol, gdoc, h, hcpRaw, isIOS, isAdmin, me, nowIs, ownsCourse, S, safely, sheet, svgIcon,
  TEE_COLOR, teeOf, TEES, toast, todayStr
} from './core.js';
import { roundState } from './data.js';
import { courseHandicap, strokesByHole } from '../logic.js';
import { back, go, header, navBar, render, tab } from './render.js';
import { infoIcon } from './help.js';
import { courseFinder, courseSort, findSpots, lastSpot, locate, locateError, milesText, SORTS, sortCourses } from './find.js';
import { myTime } from './rounds.js';
import { courseWords, findHoleMaps, hasMap } from './holes.js';
import { coursePhoto } from './photo.js';
import { groupSwitch } from './groups.js';

// ---------- Course details from OpenGolfAPI ----------
// OpenGolfAPI is a free, open database of US golf courses (OpenStreetMap data, ODbL license), no key
// needed. When an admin picks a course in the search on the course form (js/find.js), the app saves its
// tees (rating, slope, yardage), par, hole-by-hole scorecard and a few facts on the course.
const OG = 'https://api.opengolfapi.org';
const OG_CREDIT = 'Course data © OpenStreetMap contributors (ODbL) via OpenGolfAPI';
export async function ogSearch(q, near, more = {}) {
  const res = await fetch(OG + '/v1/courses/search?' + new URLSearchParams({ ...(q ? { q } : {}), ...(near ? { lat: near.lat, lng: near.lng } : {}), ...more }));
  if (!res.ok) throw new Error('course database ' + res.status);
  return (await res.json()).courses || [];
}
// Keep just what the app shows, without empty values.
function ogTrim(d) {
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  return {
    id: d.id, name: d.course_name || d.club_name || '', par: num(d.par), holes: num(d.holes), yardage: num(d.yardage),
    state: d.state || null, type: d.type || null, architect: d.architect || null, yearBuilt: num(d.year_built),
    tees: (d.tees || []).filter((t) => t.tee_name).map((t) => ({ name: t.tee_name, color: (t.tee_color || '').toLowerCase(), gender: t.gender || '', rating: num(t.course_rating), slope: num(t.slope), par: num(t.par), yardage: num(t.yardage) })),
    scorecard: (d.holes_data || []).map((x) => ({ n: x.number, par: num(x.par), hcp: num(x.handicap_index), yards: x.yardages || {} })),
    facilities: Object.entries(d.facilities || {}).filter(([, v]) => v === true).map(([k]) => k.replace(/_/g, ' ')),
  };
}
export async function ogDetail(id) {
  const res = await fetch(OG + '/api/v1/courses/' + encodeURIComponent(id));
  if (!res.ok) throw new Error('course database ' + res.status);
  const d = await res.json();
  return { og: ogTrim(d), lat: d.lat ?? null, lng: d.lng ?? null, phone: d.phone || '', website: d.website || '', city: d.city || '', state: d.state || '' };
}
// The database has some half-filled courses: missing holes, or every hole down as par 4. Those cards are worse
// than none, so the app only uses one that covers 9, 18 or 27 holes with a believable mix of pars.
export const fullCard = (og) => { const x = og?.scorecard || []; return x.length > 0 && x.length % 9 === 0 && x.every((q) => q.par) && new Set(x.map((q) => q.par)).size > 1; };
export const scorecardOf = (c) => (fullCard(c?.og) ? c.og.scorecard : []);
const kmApart = (a, b) => Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 111 * Math.cos(a.lat * Math.PI / 180));
// Some courses are listed twice, once half-filled. When this entry has no usable scorecard, look for the other one:
// within 3 km, with the same words in its name.
export async function fullerEntry(det) {
  const words = courseWords(det.og.name);
  if (fullCard(det.og) || det.lat == null || !words.length) return det;
  const list = (await ogSearch(words.join(' '), det)).filter((x) => x.id !== det.og.id && kmApart(det, { lat: x.latitude, lng: x.longitude }) < 3
    && words.every((w) => courseWords(x.course_name || x.name).includes(w)));
  for (const x of list.slice(0, 3)) { const other = await ogDetail(x.id); if (fullCard(other.og)) return other; }
  return det;
}
// Looks a course up in the course database by itself (admins' phones, once per course) and saves the
// match when it's clearly the same course: close to its map position, or the only result in its state.
// A course saved with a half-filled scorecard is looked up again, and replaced if there's a full one.
const ogTried = new Set();
export async function autoMatchCourse(c) {
  if (!c?.id || fullCard(c.og) || ogTried.has(c.id) || !ownsCourse(c) || !c.name) return;
  ogTried.add(c.id);
  try {
    if (c.og) {
      const det = await fullerEntry(await ogDetail(c.og.id));
      if (fullCard(det.og)) await updateDoc(doc(db, 'courseLibrary', c.id), { og: det.og });
      return;
    }
    const list = await ogSearch(c.name.replace(/\b(golf|country|club|course|resort|cc|the)\b/gi, ' ').replace(/\s+/g, ' ').trim() || c.name);
    const st = ((c.address || '').match(/\b([A-Z]{2})\b(?:\s+\d{5})?\s*$/) || [])[1];
    const km = (x) => c.lat == null ? Infinity : Math.hypot((x.latitude - c.lat) * 111, (x.longitude - c.lng) * 111 * Math.cos(c.lat * Math.PI / 180));
    const near = list.filter((x) => km(x) < 3).sort((a, b) => km(a) - km(b));
    const inState = st ? list.filter((x) => x.state === st) : [];
    const pick = near[0] || (inState.length === 1 ? inState[0] : null) || (list.length === 1 && !st ? list[0] : null);
    if (!pick) return;
    const det = await fullerEntry(await ogDetail(pick.id));
    const upd = { og: det.og };
    if (c.lat == null && det.lat != null) Object.assign(upd, { lat: det.lat, lng: det.lng });
    await updateDoc(doc(db, 'courseLibrary', c.id), upd);
  } catch (e) { console.error(e); }
}
// The tees a golfer plays at a course: the ones they picked there, else the ones that match the tee color on
// their profile (men's ratings first). Null when the course has no tee data or no tees of that color.
// played is the set saved with a round's scores, so changing your tees later leaves that round alone.
const teeKey = (t) => (t.name + '|' + (t.gender || '')).toLowerCase();
const teeColorKey = (t) => (t.color || t.name).toLowerCase();
export function teeFor(c, uid, played) {
  const tees = (c?.og?.tees || []).filter((t) => t.rating && t.slope);
  const picked = S.members[uid]?.tees?.[c?.id], want = teeOf(uid).toLowerCase();
  const same = (t) => teeColorKey(t) === want || t.name.toLowerCase() === want;
  return (played && tees.find((t) => teeKey(t) === played)) || tees.find((t) => teeKey(t) === picked) || tees.find((t) => same(t) && /^m/i.test(t.gender)) || tees.find(same) || null;
}
// What's saved with a round's scores: { tee: 'white|male' }, or nothing when the app doesn't know their tees.
export const teeStamp = (c, uid, played) => { const t = teeFor(c, uid, played); return t ? { tee: teeKey(t) } : {}; };
// The strokes a golfer gets at a course from the tees they play there (their course handicap).
// handicap is the one they had for the round; null when they have none.
const parFor = (c, t) => { const pars = scorecardOf(c).map((x) => x.par); return t?.par || c?.og?.par || (pars.length && pars.every(Boolean) ? pars.reduce((a, b) => a + b, 0) : null); };
export function strokesAt(c, uid, handicap, count, share, played) {
  const t = teeFor(c, uid, played);
  return courseHandicap(handicap, t, parFor(c, t), count, share);
}
export const strokesText = (n) => (n < 0 ? 'gives back ' : 'gets ') + Math.abs(n) + (Math.abs(n) === 1 ? ' stroke' : ' strokes');
// The info button beside a golfer's strokes: their own numbers, step by step.
// ballPct is the best ball percentage for the round, when there is one. change opens the round's tee picker.
export function strokesInfo(c, uid, handicap, count = 18, ballPct = 100, played = null, change = null) {
  const mine = uid === S.user.uid, who = mine ? 'Your' : firstOf(uid) + "'s";
  return infoIcon('How ' + (mine ? 'your' : who) + ' strokes are worked out', () => {
    const v = parseFloat(handicap), t = teeFor(c, uid, played), par = parFor(c, t), n = strokesAt(c, uid, handicap, count, 1, played);
    const line = (a, b, cls) => h('div', { class: 'sumline' + (cls || '') }, h('span', null, a), h('span', null, b));
    const signed = (x) => (x < 0 ? '−' : '+') + ' ' + Math.abs(x).toFixed(1);
    const full = t && par && count === 18 && t.rating > 50 && par > 50;
    sheet(who + ' handicap strokes', [...(change ? [{ label: 'Change tees for this round', run: change }] : []), { label: 'More about handicap strokes', run: () => go('help', { topic: 'strokes' }) }], [
      full ? [line(t.name + ' tees: handicap ' + v.toFixed(1) + ' × slope ' + t.slope + ' ÷ 113', (v * t.slope / 113).toFixed(1)),
        line('Course rating ' + t.rating.toFixed(1) + ' − par ' + par, signed(t.rating - par)),
        line('Course handicap, rounded', String(n), ' total')]
        : [line('Handicap', v.toFixed(1)), line(t && par ? 'Adjusted for the ' + t.name + ' tees and ' + count + ' holes' : count === 9 ? 'Half for nine holes, rounded' : 'Rounded', String(n), ' total')],
      ballPct < 100 ? line('In best ball: ' + ballPct + '%, rounded', String(strokesAt(c, uid, handicap, count, ballPct / 100, played))) : null,
      h('div', { class: 'muted small' }, t && par ? 'Slope and rating measure how hard these tees play, so a golfer gets more strokes on hard tees than on easy ones.'
        : "The app doesn't have a slope and rating for " + (mine ? 'your' : 'their') + ' tees at this course, so it uses the handicap as it is.'),
      n ? h('div', { class: 'muted small' }, n > 0 ? 'The strokes come off the hardest holes first.' : 'A golfer this good for these tees gives strokes back, on the easiest holes.') : null]);
  });
}
export const teeDot = (t) => TEE_COLOR[t.name] || TEE_COLOR[t.color.charAt(0).toUpperCase() + t.color.slice(1)] || '#ccc';
const teeName = (t) => t.name + (t.gender && !/^m/i.test(t.gender) ? ' (' + t.gender.toLowerCase() + ')' : '');
// Names of the tees a course really has, for the guest form; the usual colors when nobody has them on file.
export function teeNames(c) {
  const names = [...new Set((c?.og?.tees || []).filter((t) => t.rating && t.slope).map((t) => t.name))];
  return names.length ? names : TEES;
}
// Courses name their tees differently, so the color on a profile can be missing at a course, or be a longer set than
// it is elsewhere. This line says which tees the app is using for you here and lets you pick others.
function teeSheet(title, c, now, pick) {
  sheet(title, c.og.tees.filter((t) => t.rating && t.slope).map((t) => ({
    label: (t === now ? '✓ ' : '') + teeName(t) + (t.yardage ? ' · ' + yds(t.yardage) + ' yds' : ''), run: () => pick(t) })));
}
const saveMyTees = (c, t) => safely(async () => { await updateDoc(gdoc('members', S.user.uid), { ['tees.' + c.id]: teeKey(t) }); S.standings = null; render(true); }, 'Saved. You play the ' + t.name + ' tees at ' + c.name + ' from now on.');
function pickTees(c) { teeSheet('Your tees at ' + c.name, c, teeFor(c, S.user.uid), (t) => saveMyTees(c, t)); }
// Once a round has scores it keeps its own tees. This changes them for that round only.
export function pickRoundTees(r, uid, played) {
  const c = S.courses[r.courseId], mine = uid === S.user.uid;
  teeSheet((mine ? 'Your tees' : firstOf(uid) + "'s tees") + ' on ' + fmtDay(r.date), c, teeFor(c, uid, played), (t) => safely(async () => {
    const b = writeBatch(db), stamp = { tee: teeKey(t), by: S.user.uid, at: serverTimestamp() };
    for (const kind of ['cards', 'scores']) if (S[kind][r.id]?.[uid]) b.set(gdoc('rounds', r.id, kind, uid), stamp, { merge: true });
    await b.commit(); S.standings = null; render(true);
  }, 'Saved for ' + fmtDay(r.date) + ' only.'));
}
// With a round and the tees saved for it, the row is about that round only.
export function myTeesRow(c, r, played) {
  if (!me() || !(c?.og?.tees || []).some((t) => t.rating && t.slope)) return null;
  const t = teeFor(c, S.user.uid, played);
  return h('div', { class: 'teeline' },
    t ? h('span', { class: 'dot', style: 'background:' + teeDot(t) }) : null,
    h('span', { class: 'grow' }, t ? [r ? 'Your tees this round: ' : 'Your tees here: ', h('b', null, teeName(t)), t.yardage ? ' · ' + yds(t.yardage) + ' yds' : '']
      : ['There are no ' + teeOf(S.user.uid).toLowerCase() + ' tees here. ', h('b', null, 'Which will you play?')]),
    h('button', { class: 'smallbtn', style: 'flex:none', onClick: () => (r ? pickRoundTees(r, S.user.uid, played) : pickTees(c)) }, t ? 'Change' : 'Pick tees'));
}
export const yds = (n) => n == null ? '–' : n.toLocaleString('en-US');
const tile = (value, label) => h('div', null, h('b', { class: String(value).length > 7 ? 'long' : null }, value), h('span', null, label));
// Holes, par and what kind of course it is.
function atAGlance(og) {
  const type = (og?.type || '').split('/')[0].trim();
  const tiles = [og?.holes && tile(og.holes, 'Holes'), og?.par && tile(og.par, 'Par'), type && tile(type[0].toUpperCase() + type.slice(1), 'Type')].filter(Boolean);
  return tiles.length ? h('div', { class: 'histline', style: 'grid-template-columns:repeat(' + tiles.length + ',minmax(0,1fr))' }, tiles) : null;
}
// The admins' notes (green fees, dress code), then the pro shop's number and what else is on file.
function goodToKnow(c) {
  const og = c.og, built = [og?.architect && 'Designed by ' + og.architect, og?.yearBuilt && (og.architect ? 'built ' : 'Built ') + og.yearBuilt].filter(Boolean).join(', ');
  const lines = [c.notes ? h('div', { style: 'white-space:pre-line' }, c.notes) : null, c.phone ? h('div', null, 'Pro shop: ', h('a', { href: 'tel:' + digits(c.phone) }, c.phone)) : null,
    og?.facilities.length ? h('div', { class: 'muted small' }, 'Has: ' + og.facilities.join(', ')) : null, built ? h('div', { class: 'muted small' }, built) : null].filter(Boolean);
  return lines.length ? [h('h2', null, 'Good to know'), h('div', { class: 'card' }, lines)] : null;
}
// A row that opens in place, and stays open when the page redraws.
function fold(key, label, sub, body) {
  return h('details', { class: 'faq', open: S.rosterOpen[key] || null, onToggle: (e) => { S.rosterOpen[key] = e.target.open; } },
    h('summary', null, h('div', { class: 'grow' }, label, h('div', { class: 'muted small' }, sub))), h('div', { class: 'fold' }, body));
}
// Which tees to look at. It starts on the ones you play here, and the course handicap and scorecard follow it.
// Looking at other tees changes nothing until you tap the button to play them from now on.
function teePicker(c, tees, t, my, n) {
  const key = teeKey(t), hcp = hcpRaw(S.user.uid), rated = t.rating && t.slope;
  const facts = [t.rating && 'Rating ' + t.rating.toFixed(1), t.slope && 'slope ' + t.slope].filter(Boolean).join(' · ');
  return h('div', { class: 'card' },
    h('label', null, 'Tees', h('select', { onChange: (e) => { S.params.tee = e.target.value; render(true); } }, tees.map((x) =>
      h('option', { value: teeKey(x), selected: x === t }, teeName(x) + (x.yardage ? ' · ' + yds(x.yardage) + ' yds' : '') + (x === my ? ' (yours)' : ''))))),
    my ? null : h('div', { class: 'muted small' }, 'There are no ' + teeOf(S.user.uid).toLowerCase() + ' tees here, so pick the ones you play.'),
    h('div', { class: 'muted small' }, facts || 'No rating and slope on file for these tees.'),
    n != null ? h('div', { style: 'display:flex;align-items:center' }, h('span', null, 'Your course handicap: ', h('b', null, n < 0 ? '+' + -n : n)), strokesInfo(c, S.user.uid, hcp, 18, 100, key))
      : rated && isNaN(parseFloat(hcp)) ? h('button', { class: 'linkbtn', onClick: () => tab('profile') }, 'Add your handicap to see your strokes here') : null,
    rated && t !== my ? h('button', { class: 'smallbtn', style: 'align-self:flex-start', onClick: () => saveMyTees(c, t) }, 'Make these my tees here') : null);
}
// The tees to look at, then rows for the scorecard and the hole maps.
function aboutTheHoles(c) {
  const tees = (c.og?.tees || []).filter((t) => t.yardage || t.rating), holes = scorecardOf(c), maps = hasMap(c.id);
  const my = teeFor(c, S.user.uid), t = tees.find((x) => teeKey(x) === S.params.tee) || my || tees[0];
  const hcp = hcpRaw(S.user.uid), n = t?.rating && t.slope && !isNaN(parseFloat(hcp)) ? strokesAt(c, S.user.uid, hcp, 18, 1, teeKey(t)) : null;
  return [h('h2', null, 'The course'),
    t ? teePicker(c, tees, t, my, n) : null,
    holes.length ? null : h('div', { class: 'card' }, h('div', { class: 'title' }, 'No scorecard yet'),
      h('div', { class: 'muted' }, "The app doesn't have this course's " + (tees.length ? 'hole-by-hole pars and yards' : 'pars, yards and tees') + ' on file.' + (ownsCourse(c) ? ' To look for them, tap Edit course and pick it from the search again.' : ''))),
    holes.length || maps ? h('div', { class: 'list' },
      holes.length ? fold('card:' + c.id, 'Scorecard', t ? 'From the ' + teeName(t) + ' tees' : 'Pars and the hardest holes', scorecard(holes, t, tees, n)) : null,
      maps ? h('button', { class: 'row hubrow', onClick: () => go('hole', { course: c.id, n: 1, round: null }) },
        h('div', { class: 'grow' }, h('div', { style: 'font-weight:600' }, 'Hole maps'), h('div', { class: 'muted small' }, 'See each hole from tee to green')), svgIcon('M9 6l6 6-6 6')) : null) : null];
}
// Which of a scorecard's yardages belong to a set of tees. They're filed under its name ("red_fairlady_1") or, when
// no other tees go by that name, its color. Undefined when the scorecard doesn't have these tees.
function yardsKey(holes, tees, t) {
  const plain = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, ''), keys = [...new Set(holes.flatMap((x) => Object.keys(x.yards)))];
  const named = (x) => keys.find((k) => plain(k) === plain(x.name));
  return named(t) || keys.find((k) => t.color && plain(k) === plain(t.color) && !tees.some((x) => named(x) === k));
}
// For each set of tees with yards on the scorecard, how long every hole is: { hole number: yards }.
export function yardsByTee(c) {
  const holes = scorecardOf(c).filter((x) => x.yards);
  return (c.og?.tees || []).map((t) => yardsKey(holes, c.og.tees, t)).filter((k, i, a) => k && a.indexOf(k) === i)
    .map((k) => Object.fromEntries(holes.map((x) => [x.n, Number(x.yards[k]) || null])));
}
// How long a hole is from the tees a golfer plays there (or played that day), from the course's scorecard:
// { yards, tee: 'White' }. Null when the scorecard doesn't have them.
export function holeYards(c, uid, n, played) {
  const t = teeFor(c, uid, played), holes = scorecardOf(c).filter((x) => x.yards), key = t && yardsKey(holes, c.og.tees, t);
  const yards = key && Number(holes.find((x) => x.n === n)?.yards[key]);
  return yards ? { yards, tee: teeName(t) } : null;
}
// Every hole, with a total after each nine. t is the tees being looked at, n your course handicap from them (null when unknown).
function scorecard(holes, t, tees, n) {
  const col = t && yardsKey(holes, tees, t);
  const ranked = holes.every((x) => x.hcp), by = n != null && ranked ? strokesByHole(n, holes) : null;
  const row = (x) => h('tr', null, h('th', { scope: 'row' }, x.n), h('td', null, x.par), col ? h('td', null, x.yards[col] || '–') : null,
    ranked ? h('td', { 'aria-label': 'Ranking ' + x.hcp + (by?.[x.n] > 0 ? ', you get ' + by[x.n] : '') }, x.hcp, h('span', { class: 'sdot' }, by?.[x.n] > 0 ? '•'.repeat(by[x.n]) : '')) : null);
  const total = (label, xs) => h('tr', { class: 'tot' }, h('th', { scope: 'row' }, label), h('td', null, xs.reduce((t, x) => t + x.par, 0)),
    col ? h('td', null, xs.every((x) => x.yards[col]) ? yds(xs.reduce((t, x) => t + x.yards[col], 0)) : '–') : null, ranked ? h('td') : null);
  const nines = []; for (let i = 0; i < holes.length; i += 9) nines.push(holes.slice(i, i + 9));
  const names = nines.length === 1 ? ['Total'] : nines.length === 2 ? ['Front 9', 'Back 9'] : nines.map((x) => x[0].n + '–' + x[8].n);
  return [h('table', { class: 'scard' },
    h('thead', null, h('tr', null, ['Hole', 'Par', col ? 'Yards' : null, ranked ? 'Ranking' : null].filter(Boolean).map((x) => h('th', { scope: 'col' }, x)))),
    h('tbody', null, nines.map((xs, i) => [xs.map(row), total(names[i], xs)]), nines.length === 2 ? total('Total', holes) : null)),
  h('div', { class: 'muted small foldnote' }, [col ? null : 'Yards for each hole aren\'t on file for these tees.', ranked ? 'Ranking 1 is the hardest hole.' : null, by && n > 0 ? 'Each dot is a stroke you get.' : null].filter(Boolean).join(' '))];
}

// Your own scores from every round at a course. Shown from memory at once, and looked up again after a minute.
const here = {}; // course id -> { at, list: [{ date, gross }] newest first }
async function loadScoresHere(id) {
  const uid = S.user.uid, old = here[id];
  if (old && old.uid === uid && Date.now() - old.at < 60e3) return;
  here[id] = { uid, at: Date.now(), list: old?.uid === uid ? old.list : [] };
  try {
    // Rounds from before they had their own login are under the id they were added with.
    const ids = [uid, ...Object.keys(S.settings.former || {}).filter((k) => nowIs(k) === uid && k !== uid)];
    const rounds = (await getDocs(query(gcol('rounds'), where('courseId', '==', id)))).docs.map((d) => ({ id: d.id, date: d.data().date })).filter((r) => r.date <= todayStr());
    const got = await Promise.all(rounds.map(async (r) => ({ date: r.date, gross: (await Promise.all(ids.map((u) => getDoc(gdoc('rounds', r.id, 'scores', u))))).find((d) => d.exists())?.data().gross })));
    here[id].list = got.filter((x) => x.gross).sort((a, b) => b.date.localeCompare(a.date));
    if (S.screen === 'course') render(true);
  } catch (e) { console.error(e); delete here[id]; }
}
function scoresHere(id) {
  setTimeout(() => loadScoresHere(id), 0);
  const list = here[id]?.uid === S.user.uid ? here[id].list : [];
  if (!list.length) return null;
  const g = list.map((x) => x.gross), last = list[0];
  return [h('h2', null, 'Your scores here'), h('div', { class: 'card' },
    h('div', { class: 'histline' }, tile(Math.min(...g), 'Best'), tile((g.reduce((a, b) => a + b, 0) / g.length).toFixed(1), 'Average'), tile(g.length, g.length === 1 ? 'Round' : 'Rounds')),
    h('div', { class: 'muted small' }, 'Last played ' + fmtDay(last.date, { month: 'short', day: 'numeric', year: 'numeric' }) + ': ' + last.gross))];
}

// ---------- Favorites ----------
// Courses a golfer starred, on their own profile. They go first on the Courses page.
const isFavorite = (id) => (me()?.favorites || []).includes(id);
function favoriteButton(c) {
  if (!me() || c.hidden) return null;
  const on = isFavorite(c.id);
  return h('button', { class: 'iconbtn', 'aria-label': 'Favorite', 'aria-pressed': String(on),
    onClick: () => safely(() => updateDoc(gdoc('members', S.user.uid), { favorites: on ? arrayRemove(c.id) : arrayUnion(c.id) }),
      on ? 'Removed from your favorites.' : 'Added to your favorites, at the top of your Courses page.') },
  svgIcon('M12 3.2l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1-5.4-3-5.4 3 1.1-6.1-4.5-4.3 6.1-.8z', on ? 'starred' : ''));
}

// ---------- Courses ----------
let finding = false;
// Nearest first needs your location, and a position for each course. Until both are in, the list stays A to Z.
async function findNearest() {
  if (finding) return;
  finding = true;
  try { await locate(); await findSpots(Object.values(S.courses).filter((c) => !c.hidden)); }
  catch (e) { console.error(e); localStorage.setItem('courseSort', 'state'); toast(locateError(e)); }
  finally { finding = false; if (S.screen === 'courses') render(true); }
}
export function screenCourses() {
  const list = Object.values(S.courses).filter((c) => !c.hidden);
  const how = courseSort(), from = lastSpot();
  if (how === 'near' && !from && list.length > 1) setTimeout(findNearest, 0);
  const row = ({ c, miles }) => h('button', { class: 'row hubrow', onClick: () => go('course', { id: c.id }) },
    h('div', { class: 'grow' }, h('div', { class: 'title' }, c.name), c.address ? h('div', { class: 'muted small' }, c.address) : null),
    isFinite(miles) ? h('span', { class: 'muted small miles' }, milesText(miles)) : null,
    svgIcon('M9 6l6 6-6 6'));
  // Favorites come first, in the same order as the rest, and aren't listed twice.
  const sorted = (cs) => (cs.length ? sortCourses(cs, list.length > 1 ? how : 'az', from) : []);
  const favs = list.filter((c) => isFavorite(c.id)), rest = sorted(list.filter((c) => !isFavorite(c.id)));
  const groups = !favs.length ? rest : [{ title: 'Favorites', items: sorted(favs).flatMap((g) => g.items) }, ...rest.map((g) => ({ ...g, title: g.title || 'Other courses' }))];
  return [header(groupSwitch(), 'Courses'), h('main', null,
    list.length > 1 ? h('div', { class: 'pills', role: 'group', 'aria-label': 'Sort courses' }, SORTS.map(([key, label]) => h('button', { class: 'pill' + (how === key ? ' on' : ''), 'aria-pressed': String(how === key),
      onClick: () => { localStorage.setItem('courseSort', key); if (key === 'near') findNearest(); render(true); } }, label))) : null,
    how === 'near' && !from && list.length > 1 ? h('div', { class: 'muted small', role: 'status' }, 'Finding you…') : null,
    list.length ? groups.map((g) => [g.title ? h('h2', null, g.title) : null, h('div', { class: 'list' }, g.items.map(row))])
      : h('div', { class: 'card' }, h('div', { class: 'muted' }, canPost() ? 'Add the courses your group plays.' : 'No courses added yet.')),
    canPost() ? h('button', { class: 'btn dashed', onClick: () => go('editCourse', {}) }, '+ Add a course') : null), navBar('courses')];
}
export const mapUrl = (c) => (isIOS() ? 'https://maps.apple.com/?q=' : 'https://www.google.com/maps/search/?api=1&query=') + encodeURIComponent(c.address || c.name);
export function screenCourse() {
  const c = S.courses[S.params.id];
  if (!c) return [header('Course', 'Not found', true), h('main', null)];
  const site = c.website && /^https?:\/\//i.test(c.website) ? c.website : (c.website ? 'https://' + c.website : '');
  if (!fullCard(c.og)) setTimeout(() => autoMatchCourse(c), 0);
  const link = (label, href, out) => h('a', { class: 'smallbtn', style: 'display:flex;align-items:center;justify-content:center;text-decoration:none', href, target: out ? '_blank' : null, rel: out ? 'noopener' : null }, label);
  return [header('Course', c.name, true, favoriteButton(c)), h('main', null,
    h('div', { class: 'card' },
      coursePhoto(c),
      atAGlance(c.og),
      c.address ? h('div', null, c.address) : null,
      h('div', { class: 'btns' }, link('Directions', mapUrl(c), true), c.phone ? link('Call', 'tel:' + digits(c.phone)) : null, site ? link('Website', site, true) : null)),
    upcomingAt(c.id),
    scoresHere(c.id),
    aboutTheHoles(c),
    goodToKnow(c),
    isAdmin() || ownsCourse(c) ? h('button', { class: 'btn quiet', onClick: () => go('editCourse', { id: c.id }) }, 'Edit course') : null,
    c.og ? h('div', { class: 'muted small' }, OG_CREDIT + '. Community data, so it may be incomplete.') : null)];
}
function upcomingAt(courseId) {
  const list = S.rounds.filter((r) => r.courseId === courseId);
  if (!list.length) return h('div', { class: 'muted small' }, 'No upcoming rounds here.');
  return [h('h2', null, 'Upcoming rounds here'), h('div', { class: 'list' }, list.map((r) => {
    const st = roundState(r);
    const t = st.inRound ? myTime(r, st) : null;
    return h('button', { class: 'row hubrow', onClick: () => go('round', { id: r.id }) },
      h('div', { class: 'grow' }, h('div', { style: 'font-weight:600' }, fmtDay(r.date, { weekday: 'long', month: 'short', day: 'numeric' })),
        h('div', { class: 'muted small' }, st.inRound ? "You're in" + (t ? ' · ' + fmtTime(t) : '') : st.onWait ? "You're on the waitlist" : st.playing.length + ' of ' + st.spots + ' playing')),
      svgIcon('M9 6l6 6-6 6'));
  }))];
}
export function screenEditCourse() {
  const c = S.params.id ? S.courses[S.params.id] : null, mine = !c || ownsCourse(c);
  const f = (ph, v, type) => h('input', { placeholder: ph, value: v || '', type: type || 'text' });
  const name = f('Start typing to search', c?.name), address = f('Street, city', c?.address), phone = f('Pro shop phone', c?.phone, 'tel'), website = f('Website', c?.website, 'url');
  const notes = h('textarea', { placeholder: 'Green fees, cart rules, dress code' }, c?.notes || '');
  const geo = { lat: c?.lat ?? null, lng: c?.lng ?? null, address: c?.address || '' }; // map position, for the weather
  let og = c?.og || null, placeId = c?.placeId || ''; // placeId is Google's id, for the photo
  const ogNote = h('div', { class: 'muted small' });
  const drawOg = () => {
    ogNote.textContent = og ? (fullCard(og) ? 'Scorecard and tees' : 'Tees') + ' saved from the open course database: ' + og.name + (og.tees.length ? ' (' + og.tees.length + ' tees)' : '') + '.' : '';
  };
  const err = h('div', { class: 'err' });
  drawOg();
  // Picking a search result fills in the form. A second pick replaces what the first one filled in, but on a course
  // that's already saved, only Google's details replace what's there.
  const filled = {};
  const fill = (key, input, v, sure) => {
    if (input.value && input.value !== filled[key] && !(sure && v)) return;
    input.value = filled[key] = v;
  };
  const onPick = (d) => {
    name.value = d.name;
    const sure = d.google || !c;
    fill('address', address, d.address, sure); fill('phone', phone, d.phone, sure); fill('website', website, d.website, sure);
    placeId = d.placeId;
    Object.assign(geo, { lat: d.lat, lng: d.lng, address: address.value.trim() });
    // No scorecard for this one: keep the old card only if it's the same course.
    if (d.og) og = d.og; else if (og && courseWords(og.name).join(' ') !== courseWords(d.name).join(' ')) og = null;
    drawOg();
    toast((fullCard(d.og) ? 'Filled in, with the scorecard' + (og.tees.length ? ' and ' + og.tees.length + ' tees' : '') : "Filled in. This course's hole-by-hole scorecard isn't on file") + '. Check it over, then tap Save course.');
  };
  const save = h('button', { class: 'btn' }, 'Save course');
  save.addEventListener('click', () => {
    if (!name.value.trim()) { err.textContent = 'Give the course a name.'; return; }
    const moved = address.value.trim() !== geo.address; // typed a new address by hand: look the position up again later
    const data = { name: name.value.trim(), address: address.value.trim(), phone: phone.value.trim(), website: website.value.trim(),
      lat: moved ? null : geo.lat, lng: moved ? null : geo.lng, og, placeId: moved ? '' : placeId };
    safely(async () => {
      const shared = c ? doc(db, 'courseLibrary', c.id) : doc(collection(db, 'courseLibrary')), id = shared.id, b = writeBatch(db);
      if (!c) b.set(shared, { ...data, group: S.groupId }); else if (mine) b.update(shared, data);
      b.set(gdoc('courses', id), { notes: notes.value.trim(), ...(c ? {} : { by: S.user.uid }) }, { merge: true }); // the group's notes stay in the group
      await b.commit();
      if (mine) {
        const saved = { id, ...data, group: S.groupId, by: c ? c.by : S.user.uid };
        if (!data.og) autoMatchCourse(saved);
        if (!S.maps[id]) findHoleMaps(saved, true);
      }
      back();
    }, 'Course saved.');
  });
  const finder = courseFinder(name, { nearby: !c, onPick, busy: (on) => { save.disabled = on; } });
  return [header(c ? 'Edit course' : 'New course', c ? c.name : 'Add a course', true), h('main', null,
    h('div', { class: 'card' },
      mine ? [h('label', null, 'Name', name), finder, h('label', null, 'Address', address), h('label', null, 'Phone', phone), h('label', null, 'Website', website)]
        : h('div', { class: 'muted small' }, "Another group added this course, so only its admins can change its details. Your group's notes are your own."),
      h('label', null, 'Notes', notes),
      ogNote,
      err,
      save,
      c && isAdmin() ? h('button', { class: 'btn danger', onClick: () => { if (confirm('Delete ' + c.name + '?')) safely(() => removeCourse(c)); } }, 'Delete course') : null),
    c && mine ? holeMapsCard(c) : null)];
}
// This only changes the group's own list; the shared facts stay for other groups. A course that has rounds is only taken off the list, because those rounds need its name, pars and tees.
async function removeCourse(c) {
  const used = !(await getDocs(query(gcol('rounds'), where('courseId', '==', c.id), limit(1)))).empty;
  if (used) await updateDoc(gdoc('courses', c.id), { hidden: true }); else await deleteDoc(gdoc('courses', c.id));
  tab('courses');
  toast(used ? 'Taken off your list. Rounds played there keep their details.' : 'Course deleted.');
}
// Looks the course's hole maps up again. This page doesn't redraw itself, so the button updates in place.
function holeMapsCard(c) {
  hasMap(c.id); // starts loading them, if this page was opened first
  const btn = h('button', { class: 'smallbtn', style: 'align-self:flex-start', onClick: async () => {
    btn.disabled = true; btn.textContent = 'Looking…';
    await findHoleMaps(c);
    btn.disabled = false; btn.textContent = 'Look for hole maps';
  } }, 'Look for hole maps');
  return h('div', { class: 'card' }, h('div', { class: 'title' }, 'Hole maps'),
    h('div', { class: 'muted small' }, (S.maps[c.id] ? S.maps[c.id].holes.length + ' holes saved. ' : '') + 'They come from OpenStreetMap, where volunteers draw them. Look again to pick up changes.'), btn);
}

// Satellite photos for hole maps come from Mapbox. Its public key (starts with pk.) is safe to keep in the
// database; it should be limited to this site in the Mapbox account.
export function mapboxKeyCard() {
  const key = h('input', { autocomplete: 'off', placeholder: 'pk.…', value: S.settings.mapboxKey || '' });
  const err = h('div', { class: 'err' });
  return [h('h2', null, 'Satellite hole maps'),
    h('div', { class: 'card' },
      h('div', { class: 'muted small' }, 'Paste a Mapbox public token (it starts with pk.) to show hole maps on satellite photos with zoom and GPS yardage. Without one, holes are drawn as simple maps.'),
      h('label', null, 'Mapbox token', key), err,
      h('button', { class: 'btn ghost', onClick: () => {
        const v = key.value.trim();
        if (v && !/^pk\.[A-Za-z0-9._-]{20,300}$/.test(v)) { err.textContent = 'That doesn\'t look like a public token. It should start with pk.'; return; }
        err.textContent = '';
        safely(() => updateDoc(gdoc(), { mapboxKey: v }), v ? 'Saved. Open any hole map to see it.' : 'Satellite maps turned off.');
      } }, 'Save token'))];
}
export function placesKeyCard() {
  const key = h('input', { autocomplete: 'off', placeholder: 'Paste the Google API key', value: S.settings.placesKey || '' });
  return [h('h2', null, 'Course search'),
    h('div', { class: 'card' },
      h('div', { class: 'muted small' }, 'Searching for a course works without a key. With a Google Places API key it also finds places the open course database misses, fills in the street address, phone and website, and puts a photo on each course page.'),
      h('label', null, 'Google API key', key),
      h('button', { class: 'btn ghost', onClick: () => safely(() => updateDoc(gdoc(), { placesKey: key.value.trim() }), key.value.trim() ? 'Saved. Try it under Courses › Add a course.' : 'Google results turned off.') }, 'Save key'))];
}
