// Finding courses: one search box that asks Google Places and OpenGolfAPI together, distance from your phone, and states.
import { h, S, STATES, toast } from './core.js';
import { fullerEntry, ogDetail, ogSearch } from './courses.js';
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
async function placesFetch(path, opts = {}) {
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

// ---------- One list from both ----------
// The same course: every telling word of the scorecard entry's name is in Google's name. The other way round isn't
// enough, or "Sandestin Golf Resort" would get the card of just one of its four courses.
const wordsWithin = (small, big) => { const a = courseWords(small), b = new Set(courseWords(big)); return a.length > 0 && a.every((w) => b.has(w)); };
const sameWords = (a, b) => wordsWithin(a, b) && wordsWithin(b, a);
function sameCourse(g, o, others) {
  if (!wordsWithin(o.name, g.name) || (g.state && o.state && g.state !== o.state)) return false;
  if (isFinite(g.miles) && isFinite(o.miles)) return Math.abs(g.miles - o.miles) < 2;
  if (g.city && g.city.toLowerCase() === o.city.toLowerCase()) return true;
  return !!g.state && g.state === o.state && others.filter((x) => x.state === o.state && wordsWithin(x.name, g.name)).length === 1;
}
// Some courses are in the open database twice, at the same spot under the same name.
const tidy = (list) => list.filter((x, i) => !notACourse.test(x.name) && !list.slice(0, i).some((y) => sameWords(x.name, y.name) && milesBetween(x.spot, y.spot) < 1));
export function mergeResults(places, ogs) {
  let left = tidy(ogs);
  const merged = places.map((g) => {
    const match = left.filter((o) => sameCourse(g, o, left)).sort((a, b) => courseWords(b.name).length - courseWords(a.name).length)[0];
    if (!match) return g;
    left = left.filter((o) => o !== match);
    return { ...g, golf: true, og: match.og, spot: match.spot, miles: Math.min(g.miles, match.miles) };
  });
  const rank = (x) => (x.golf ? 0 : 2) + (x.state ? 0 : 1);
  return [...merged, ...left].map((x, i) => ({ x, i }))
    .sort((a, b) => rank(a.x) - rank(b.x) || (a.x.miles === b.x.miles ? a.i - b.i : a.x.miles - b.x.miles)).map(({ x }) => x).slice(0, 8);
}
const onList = (x) => Object.values(S.courses).some((c) => !c.hidden && ((x.og && c.og?.id === x.og.id) || (sameWords(c.name, x.name) && (milesBetween(c, x.spot) < 2 || (!!x.state && stateOf(c) === x.state && !x.spot)))));

// Everything both databases have on one result.
async function detailsOf(x, session) {
  const out = { name: x.name, address: x.where, phone: '', website: '', lat: x.spot?.lat ?? null, lng: x.spot?.lng ?? null, og: null, google: false };
  const [d, det] = await Promise.all([
    x.place ? placesFetch('places/' + encodeURIComponent(x.place.placeId) + '?sessionToken=' + session, { headers: { 'X-Goog-FieldMask': 'displayName,formattedAddress,nationalPhoneNumber,websiteUri,location' } }).catch((e) => { console.error(e); return null; }) : null,
    x.og ? ogDetail(x.og.id).then(fullerEntry).catch((e) => { console.error(e); return null; }) : null]);
  if (d) {
    out.google = true;
    if (d.displayName?.text) out.name = d.displayName.text;
    if (d.formattedAddress) out.address = d.formattedAddress.replace(/, (USA|United States)$/, '');
    if (d.location) Object.assign(out, { lat: d.location.latitude, lng: d.location.longitude });
  }
  let card = det;
  // Picked a Google result that wasn't paired up in the list: now its exact spot is known, look for its scorecard there.
  if (!x.og && d?.location) {
    try {
      const from = { lat: out.lat, lng: out.lng };
      const hit = (await ogSearch('', from, { radius_mi: 3, limit: 100 })).map((o) => fromOg(o, from)).filter((o) => o.miles < 2 && wordsWithin(o.name, out.name))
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
