// Finding courses: one search box that asks Google Places and OpenGolfAPI together, distance from your phone, and states.
import { h, S, STATES, toast } from './core.js';
import { fullCard, fullerEntry, ogDetail, ogSearch } from './courses.js';
import { courseWords } from './holes.js';
import { newCode } from './invites.js';
import { coursePosition } from './weather.js';

// ---------- Where you are ----------
// Asked for only when someone taps a "near me" button. After that first yes, this phone looks it up by itself.
// It's rounded to about half a mile before anything leaves the phone, which is close enough to sort courses.
let here = null, asking = null;
export const lastSpot = () => (here && Date.now() - here.at < 10 * 60e3 ? here : null);
export const locationOk = () => localStorage.getItem('nearMe') === '1';
export function locate() {
  if (lastSpot()) return Promise.resolve(here);
  asking ||= new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('no geolocation')); return; }
    navigator.geolocation.getCurrentPosition((p) => {
      const r = (x) => Math.round(x * 100) / 100;
      here = { lat: r(p.coords.latitude), lng: r(p.coords.longitude), at: Date.now() };
      localStorage.setItem('nearMe', '1');
      resolve(here);
    }, (e) => { if (e.code === 1) localStorage.removeItem('nearMe'); reject(e); }, { timeout: 10000, maximumAge: 10 * 60e3 });
  }).finally(() => { asking = null; });
  return asking;
}
export const locateError = (e) => (e?.code === 1 ? "Location is off for this app. Turn it on in your phone's settings to sort by distance." : "Couldn't get your location. Try again in a moment.");
export function milesBetween(a, b) {
  if (a?.lat == null || b?.lat == null) return Infinity;
  const rad = Math.PI / 180, s = Math.sin((b.lat - a.lat) * rad / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 7917.5 * Math.asin(Math.sqrt(s));
}
export const milesText = (m) => (!isFinite(m) ? '' : m < 1 ? 'Under 1 mi' : Math.round(m).toLocaleString('en-US') + ' mi');

// ---------- States ----------
const STATE_CODE = Object.fromEntries(Object.entries(STATES).map(([code, name]) => [name.toLowerCase(), code]));
const STATE_AT_END = new RegExp('(?:^|[\\s,])(' + Object.values(STATES).sort((a, b) => b.length - a.length).join('|') + ')$', 'i');
// "Miramar Beach, FL 32550" and "Destin, Florida" are both FL; '' when an address doesn't end in a state.
// Two letters count only in capitals or after a comma, so "12 Palmer Ct" isn't Connecticut.
export function stateIn(address) {
  const s = (address || '').trim().replace(/,?\s*(USA|United States)\.?$/i, '').replace(/[\s,]+\d{5}(-\d{4})?$/, '').trim();
  const two = s.match(/(^|,\s*|\s)([A-Za-z]{2})$/);
  if (two && STATES[two[2].toUpperCase()] && (two[1].startsWith(',') || two[2] === two[2].toUpperCase())) return two[2].toUpperCase();
  const full = s.match(STATE_AT_END);
  return full ? STATE_CODE[full[1].toLowerCase()] : '';
}
export const stateOf = (c) => stateIn(c.address) || (STATES[c.og?.state] ? c.og.state : '');
// "raven fl" and "raven florida" search for raven in Florida.
function splitState(q) {
  const m = q.match(STATE_AT_END) || q.match(/\s([a-z]{2})$/i);
  const st = m && (STATE_CODE[m[1].toLowerCase()] || (STATES[m[1].toUpperCase()] ? m[1].toUpperCase() : ''));
  const rest = m ? q.slice(0, m.index).replace(/[\s,]+$/, '') : '';
  return st && rest.length >= 3 ? { q: rest, state: st } : null;
}

// ---------- Your group's list: by state, nearest first, or A to Z ----------
export const SORTS = [['state', 'By state'], ['near', 'Nearest'], ['az', 'A to Z']];
export const courseSort = () => { const v = localStorage.getItem('courseSort'); return SORTS.some(([k]) => k === v) ? v : 'state'; };
const byName = (a, b) => a.name.localeCompare(b.name);
const spots = {}; // positions looked up from the address, for courses saved without one
const spotOf = (c) => (c.lat != null ? c : spots[c.id]);
export async function findSpots(list) {
  await Promise.all(list.filter((c) => !spotOf(c)).map(async (c) => { try { spots[c.id] = await coursePosition(c); } catch (e) { console.error(e); } }));
}
// [{ title, items: [{ c, miles }] }]. Courses with no known state or position go last.
export function sortCourses(list, how, from) {
  const items = list.slice().sort(byName).map((c) => ({ c, miles: how === 'near' ? milesBetween(from, spotOf(c)) : Infinity }));
  if (how === 'near') return [{ title: '', items: items.sort((a, b) => (a.miles === b.miles ? 0 : a.miles - b.miles)) }];
  if (how !== 'state') return [{ title: '', items }];
  const groups = new Map();
  for (const it of items) { const t = STATES[stateOf(it.c)] || ''; if (!groups.has(t)) groups.set(t, []); groups.get(t).push(it); }
  return [...groups].sort(([a], [b]) => !a - !b || a.localeCompare(b)).map(([t, its]) => ({ title: t || 'State not listed', items: its }));
}

// ---------- The two databases ----------
// Google knows addresses, phones and websites; OpenGolfAPI knows scorecards and tees. Both become the same kind of
// result: { name, where, state, miles, place (Google's), og (OpenGolfAPI's) }.
const notACourse = /driving range|mini.?golf|miniature golf|\bputt/i;
function fromOg(x, from) {
  const spot = { lat: x.latitude, lng: x.longitude }, state = STATES[x.state] ? x.state : '';
  return { name: x.course_name || x.name || '', where: [x.city, x.state].filter(Boolean).join(', '), city: x.city || '', state, miles: from ? milesBetween(from, spot) : Infinity, spot, golf: true, og: x };
}
async function searchOg(q, from) {
  const inState = splitState(q);
  if (inState) {
    const list = await ogSearch(inState.q, null, { state: inState.state, limit: 100 });
    if (list.length) return list;
  }
  if (!from) return ogSearch(q, null, { limit: 100 });
  // The database cuts long lists before it sorts them by distance, so look close by first.
  const near = await ogSearch(q, from, { radius_mi: 75, limit: 100 });
  return near.length >= 5 ? near : ogSearch(q, from, { radius_mi: 3000, limit: 100 });
}
async function nearbyCourses(from) {
  let list = [];
  for (const radius of [10, 25, 60]) {
    list = (await ogSearch('', from, { radius_mi: radius, limit: 100 })).filter((x) => !notACourse.test(x.course_name || x.name || ''));
    if (list.length >= 8) break;
  }
  return tidy(list.map((x) => fromOg(x, from)));
}
// The Google key is pasted by an admin in the group's Settings (kept in the database, not in the code), and only
// works from this site. Google bills per request, so searches wait for a pause in typing and need 3+ letters.
const PLACES = 'https://places.googleapis.com/v1/';
export async function placesFetch(path, opts = {}) {
  const r = await fetch(PLACES + path, { ...opts, headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': S.settings.placesKey, ...(opts.headers || {}) } });
  if (!r.ok) throw new Error('places ' + r.status);
  return r.json();
}
async function searchPlaces(q, from, session) {
  const at = from && { latitude: from.lat, longitude: from.lng };
  const res = await placesFetch('places:autocomplete', { method: 'POST', body: JSON.stringify({ input: q, includedRegionCodes: ['us'], sessionToken: session,
    ...(at ? { origin: at, locationBias: { circle: { center: at, radius: 50000 } } } : {}) }) });
  return (res.suggestions || []).map((x) => x.placePrediction).filter(Boolean).map((p) => {
    const where = (p.structuredFormat?.secondaryText?.text || '').replace(/, (USA|United States)$/, '');
    return { name: p.structuredFormat?.mainText?.text || p.text?.text || '', where, city: where.split(',').slice(-2)[0]?.trim() || '', state: stateIn(where),
      miles: p.distanceMeters != null ? p.distanceMeters / 1609.34 : Infinity, place: p,
      // Any matching place counts (many country clubs aren't filed as golf courses), but golf-related ones go first.
      golf: (p.types || []).some((t) => /golf|country_club|sports_club/.test(t)) || /golf|country club|\bcc\b|links/i.test(p.text?.text || '') };
  });
}

// Google's suggestions come without a map position, which is what shows that two names are one course. Asking for just
// the position is Google's cheapest lookup, and each place is asked about once. No session token here: it would end the session.
const placeSpots = new Map();
async function addSpots(rows, from) {
  await Promise.all(rows.filter((x) => x.golf).map(async (x) => {
    const id = x.place.placeId;
    if (!placeSpots.has(id)) placeSpots.set(id, placesFetch('places/' + encodeURIComponent(id), { headers: { 'X-Goog-FieldMask': 'location' } })
      .then((d) => (d.location ? { lat: d.location.latitude, lng: d.location.longitude } : null))
      .catch((e) => { console.error(e); placeSpots.delete(id); return null; }));
    x.spot = await placeSpots.get(id) || undefined;
    if (from && x.spot) x.miles = milesBetween(from, x.spot);
  }));
}

// ---------- One list from both, each course once ----------
// The databases often name a course differently: "Raven Golf Club" is also "Raven At Sandestin Golf And Beach Resort".
// Two results are one course when they're at the same place and one's own name is within the other's. "Raven at
// Sandestin" goes by "Raven", so it isn't mixed up with "Baytowne at Sandestin" next door.
const ownWords = (name) => { const first = courseWords(name.split(/\s+at\s+/i)[0]); return first.length ? first : courseWords(name); };
const names = (big, small) => { const own = ownWords(small), all = new Set(courseWords(big)); return own.length > 0 && own.every((w) => all.has(w)); };
// "Pines Course" and "River Course" are two courses, whatever else the names share. "BlackWolf" and "Black Wolf" are one.
const courseTag = (name) => courseWords((name.match(/(\S+)\s+course\s*$/i) || [])[1]).join('');
const squash = (name) => courseWords(name).join('');
export function related(a, b) {
  const ta = courseTag(a), tb = courseTag(b);
  if (ta && tb && ta !== tb) return false;
  return names(a, b) || names(b, a) || (!!squash(a) && squash(a) === squash(b));
}
// A full course and the short course beside it can share a name, but not a par.
const parsFit = (a, b) => !a.og?.par || !b.og?.par || Math.abs(a.og.par - b.og.par) <= 6;
const sameEntry = (a, b) => related(a.name, b.name) && milesBetween(a.spot, b.spot) < 1 && parsFit(a, b);
// The open database's own doubles become one result; alts are the other entries, in case only one has the full scorecard.
// An entry for a whole club is dropped when its separate courses are listed.
function tidy(list) {
  const real = list.filter((x) => !notACourse.test(x.name)), kept = [];
  const isClub = (x) => { const r = real.filter((y) => y !== x && names(y.name, x.name) && sameEntry(x, y)); return r.some((y) => r.some((z) => !related(y.name, z.name))); };
  for (const x of real.filter((y) => !isClub(y))) {
    const twin = kept.find((y) => sameEntry(x, y));
    if (twin) twin.alts.push(x.og); else kept.push({ ...x, alts: [] });
  }
  return kept;
}
function samePlace(g, o, all) {
  if (g.state && o.state && g.state !== o.state) return false;
  if (g.spot && o.spot) return milesBetween(g.spot, o.spot) < 2;
  if (isFinite(g.miles) && isFinite(o.miles)) return Math.abs(g.miles - o.miles) < 2;
  if (g.city && g.city.toLowerCase() === o.city.toLowerCase()) return true;
  return !!g.state && g.state === o.state && all.filter((x) => x.state === o.state && related(x.name, g.name)).length === 1;
}
export function mergeResults(places, ogs) {
  const courses = tidy(ogs);
  const spots = places.filter((g, i) => !places.slice(0, i).some((p) => p.golf && g.golf && related(p.name, g.name) && milesBetween(p.spot, g.spot) < 0.5));
  // ownName: Google only has the club, so the course keeps its own name and takes the club's address and phone.
  const join = (o, g, ownName) => { if (!o.place) Object.assign(o, { place: g.place, where: g.where || o.where, state: g.state || o.state, ownName }, ownName ? {} : { name: g.name }); };
  let left = spots.filter((g) => {
    const own = g.name, hits = courses.filter((o) => related(own, o.name) && (names(own, o.name) || squash(own) === squash(o.name)) && samePlace(g, o, courses));
    if (!hits.length) return true;
    join(hits.sort((a, b) => ownWords(b.name).length - ownWords(a.name).length || Math.abs(a.miles - g.miles) - Math.abs(b.miles - g.miles))[0], g, false);
    return false;
  });
  left = left.filter((g) => {
    const hits = courses.filter((o) => related(o.name, g.name) && samePlace(g, o, courses));
    hits.forEach((o) => join(o, g, true));
    return !hits.length;
  });
  // Nothing alike in the names, but one course from each at the same spot: a course that changed its name.
  const at = (x, list) => list.filter((y) => y.golf && milesBetween(x.spot, y.spot) < 0.3);
  left = left.filter((g) => {
    if (!g.golf || !g.spot) return true;
    const os = at(g, courses);
    if (os.length !== 1 || os[0].place || at(os[0], left).length !== 1) return true;
    join(os[0], g, false);
    return false;
  });
  const rank = (x) => (x.golf ? 0 : 2) + (x.state ? 0 : 1);
  return [...courses.filter((x) => x.place), ...left, ...courses.filter((x) => !x.place)].map((x, i) => ({ x, i }))
    .sort((a, b) => rank(a.x) - rank(b.x) || (a.x.miles === b.x.miles ? a.i - b.i : a.x.miles - b.x.miles)).map(({ x }) => x).slice(0, 8);
}
const onList = (x) => Object.values(S.courses).some((c) => !c.hidden && ((x.og && c.og && [x.og, ...(x.alts || [])].some((o) => o.id === c.og.id))
  || (related(c.name, x.name) && (milesBetween(c, x.spot) < 1 || (!x.spot && !!x.state && stateOf(c) === x.state)))));
// The first of a course's entries with a full scorecard, or just the first.
async function cardOf(x) {
  const first = await ogDetail(x.og.id).then(fullerEntry);
  if (fullCard(first.og)) return first;
  for (const o of (x.alts || []).slice(0, 3)) { const other = await ogDetail(o.id).catch(() => null); if (fullCard(other?.og)) return other; }
  return first;
}

// Everything both databases have on one result.
async function detailsOf(x, session) {
  const out = { name: x.name, address: x.where, phone: '', website: '', lat: x.spot?.lat ?? null, lng: x.spot?.lng ?? null, og: null, google: false, placeId: x.place?.placeId || '' };
  const [d, det] = await Promise.all([
    x.place ? placesFetch('places/' + encodeURIComponent(x.place.placeId) + '?sessionToken=' + session, { headers: { 'X-Goog-FieldMask': 'displayName,formattedAddress,nationalPhoneNumber,websiteUri,location' } }).catch((e) => { console.error(e); return null; }) : null,
    x.og ? cardOf(x).catch((e) => { console.error(e); return null; }) : null]);
  if (d) {
    out.google = true;
    if (d.displayName?.text && !x.ownName) out.name = d.displayName.text;
    if (d.formattedAddress) out.address = d.formattedAddress.replace(/, (USA|United States)$/, '');
    if (d.location) Object.assign(out, { lat: d.location.latitude, lng: d.location.longitude });
  }
  let card = det;
  // Picked a Google result that wasn't paired up in the list: now its exact spot is known, look for its scorecard there.
  if (!x.og && d?.location) {
    try {
      const from = { lat: out.lat, lng: out.lng };
      const hit = (await ogSearch('', from, { radius_mi: 3, limit: 100 })).map((o) => fromOg(o, from)).filter((o) => o.miles < 2 && names(out.name, o.name))
        .sort((a, b) => courseWords(b.name).length - courseWords(a.name).length || a.miles - b.miles)[0];
      if (hit) card = await fullerEntry(await ogDetail(hit.og.id));
    } catch (e) { console.error(e); }
  }
  out.og = card?.og || null;
  out.phone = d?.nationalPhoneNumber || card?.phone || '';
  out.website = d?.websiteUri || card?.website || '';
  return out;
}

// ---------- The search box on the course form ----------
// Suggestions under the name box as you type, nearest first once the phone knows where you are.
// onPick gets what detailsOf returns; busy(true/false) says when that's being fetched.
export function courseFinder(input, { nearby, onPick, busy }) {
  const list = h('div', { class: 'list finder' }); list.hidden = true;
  const said = h('div', { class: 'sr', role: 'status' });
  const nearBtn = h('button', { class: 'smallbtn', type: 'button', style: 'align-self:flex-start' }, 'Find courses near me');
  let timer = 0, seq = 0, session = newCode();
  const note = (text) => h('div', { class: 'row muted small' }, text);
  const clear = () => { list.replaceChildren(); list.hidden = true; };
  const say = (text) => { list.replaceChildren(note(text)); list.hidden = false; said.textContent = text; };
  const show = (rows, hint) => {
    list.replaceChildren(...rows.map((x) => h('button', { type: 'button', class: 'row hubrow', onClick: () => pick(x) },
      h('div', { class: 'grow' }, h('div', { style: 'font-weight:600' }, x.name),
        h('div', { class: 'muted small' }, [x.where, onList(x) ? 'already on your list' : ''].filter(Boolean).join(' · '))),
      isFinite(x.miles) ? h('span', { class: 'muted small miles' }, milesText(x.miles)) : null)),
    note(hint + (rows.some((x) => x.place) ? ' Results from Google Maps and © OpenStreetMap contributors.' : ' Results © OpenStreetMap contributors.')));
    list.hidden = false;
    said.textContent = rows.length + (rows.length === 1 ? ' course found' : ' courses found');
  };
  const pick = async (x) => {
    clearTimeout(timer); const mine = ++seq;
    input.value = x.name; say('Getting the address and scorecard…'); busy(true);
    try {
      const d = await detailsOf(x, session);
      if (mine === seq) { clear(); said.textContent = ''; onPick(d); }
    } finally { session = newCode(); if (mine === seq) busy(false); } // a new Google search session after each pick
  };
  const search = async () => {
    const q = input.value.trim(), mine = ++seq;
    if (q.length < 3) { clear(); return; }
    const from = lastSpot() || (locationOk() ? await locate().catch(() => null) : null);
    if (mine !== seq) return;
    const key = S.settings?.placesKey;
    const [g, o] = await Promise.allSettled([key ? searchPlaces(q, from, session) : [], searchOg(q, from)]);
    if (mine !== seq || !list.isConnected) return;
    [g, o].forEach((r) => { if (r.status === 'rejected') console.error(r.reason); });
    if (o.status === 'rejected' && (!key || g.status === 'rejected')) { say("Course search isn't working right now. You can type the details in instead."); return; }
    if (g.value?.length) { await addSpots(g.value, from); if (mine !== seq || !list.isConnected) return; }
    const rows = mergeResults(g.value || [], (o.value || []).map((x) => fromOg(x, from)));
    if (rows.length) show(rows, "Don't see it? Add the state, like \"raven fl\".");
    else say('No match. Try a shorter name, like just "Baytowne", or type the details in below.');
  };
  input.addEventListener('input', () => { clearTimeout(timer); seq++; busy(false); if (input.value.trim().length < 3) clear(); else timer = setTimeout(search, 400); });
  nearBtn.addEventListener('click', async () => {
    clearTimeout(timer); const mine = ++seq;
    nearBtn.disabled = true; nearBtn.textContent = 'Finding you…';
    try {
      const from = await locate();
      if (mine !== seq) return;
      if (input.value.trim().length >= 3) { await search(); return; } // they'd already typed a name: sort those instead
      const rows = await nearbyCourses(from).catch((e) => { console.error(e); return null; });
      if (mine !== seq) return;
      if (rows?.length) show(rows.sort((a, b) => a.miles - b.miles).slice(0, 12), 'Type a name to look farther away.');
      else say(rows ? 'No courses found within 60 miles. Try typing a name.' : "Course search isn't working right now. You can type the details in instead.");
    } catch (e) { console.error(e); toast(locateError(e)); }
    finally { nearBtn.disabled = false; nearBtn.textContent = 'Find courses near me'; }
  });
  return [nearby ? nearBtn : null, list, said];
}
