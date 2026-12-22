// Courses: the list, a course page, editing, and course details from OpenGolfAPI.
import {
  addDoc, collection, deleteDoc, doc, getDocs, limit, query, serverTimestamp, updateDoc, where, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import {
  db, digits, firstOf, fmtDay, fmtTime, h, hcpRaw, isIOS, isOrganizer, me, S, safely, sheet, svgIcon, TEE_COLOR, teeOf, TEES, toast
} from './core.js';
import { roundState } from './data.js';
import { courseHandicap, strokesByHole } from '../logic.js';
import { back, go, header, navBar, render, tab } from './render.js';
import { infoIcon } from './help.js';
import { newCode } from './invites.js';
import { myTime } from './rounds.js';
import { courseWords, findHoleMaps, hasMap, holeMapsButton } from './holes.js';

// ---------- Course details from OpenGolfAPI ----------
// OpenGolfAPI is a free, open database of US golf courses (OpenStreetMap data, ODbL license), no key
// needed. When adding or editing a course, an organizer can look the course up and the app saves its
// tees (rating, slope, yardage), par, hole-by-hole scorecard and a few facts on the course.
const OG = 'https://api.opengolfapi.org';
const OG_CREDIT = 'Course data © OpenStreetMap contributors (ODbL) via OpenGolfAPI';
const ogSearch = async (q, near) => (await (await fetch(OG + '/v1/courses/search?q=' + encodeURIComponent(q) + (near ? '&lat=' + near.lat + '&lng=' + near.lng : ''))).json()).courses || [];
// Keep just what the app shows, without empty values.
function ogTrim(d) {
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  return {
    id: d.id, name: d.course_name || d.club_name || '', par: num(d.par), holes: num(d.holes), yardage: num(d.yardage),
    type: d.type || null, architect: d.architect || null, yearBuilt: num(d.year_built),
    tees: (d.tees || []).filter((t) => t.tee_name).map((t) => ({ name: t.tee_name, color: (t.tee_color || '').toLowerCase(), gender: t.gender || '', rating: num(t.course_rating), slope: num(t.slope), par: num(t.par), yardage: num(t.yardage) })),
    scorecard: (d.holes_data || []).map((x) => ({ n: x.number, par: num(x.par), hcp: num(x.handicap_index), yards: x.yardages || {} })),
    facilities: Object.entries(d.facilities || {}).filter(([, v]) => v === true).map(([k]) => k.replace(/_/g, ' ')),
  };
}
async function ogDetail(id) {
  const d = await (await fetch(OG + '/api/v1/courses/' + encodeURIComponent(id))).json();
  return { og: ogTrim(d), lat: d.lat ?? null, lng: d.lng ?? null, phone: d.phone || '', website: d.website || '', city: d.city || '', state: d.state || '' };
}
// The database has some half-filled courses: missing holes, or every hole down as par 4. Those cards are worse
// than none, so the app only uses one that covers 9, 18 or 27 holes with a believable mix of pars.
const fullCard = (og) => { const x = og?.scorecard || []; return x.length > 0 && x.length % 9 === 0 && x.every((q) => q.par) && new Set(x.map((q) => q.par)).size > 1; };
export const scorecardOf = (c) => (fullCard(c?.og) ? c.og.scorecard : []);
const kmApart = (a, b) => Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 111 * Math.cos(a.lat * Math.PI / 180));
// Some courses are listed twice, once half-filled. When this entry has no usable scorecard, look for the other one:
// within 3 km, with the same words in its name.
async function fullerEntry(det) {
  const words = courseWords(det.og.name);
  if (fullCard(det.og) || det.lat == null || !words.length) return det;
  const list = (await ogSearch(words.join(' '), det)).filter((x) => x.id !== det.og.id && kmApart(det, { lat: x.latitude, lng: x.longitude }) < 3
    && words.every((w) => courseWords(x.course_name || x.name).includes(w)));
  for (const x of list.slice(0, 3)) { const other = await ogDetail(x.id); if (fullCard(other.og)) return other; }
  return det;
}
// The lookup box on the course form. onPick gets the saved details.
function ogLookup(nameInput, onPick) {
  const box = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });
  const results = h('div', { class: 'list' }); results.hidden = true;
  const btn = h('button', { class: 'btn ghost', type: 'button', onClick: async () => {
    const q = nameInput.value.trim();
    if (q.length < 3) { toast('Type the course name first.'); return; }
    btn.disabled = true; btn.textContent = 'Looking…';
    try {
      const list = await ogSearch(q);
      results.replaceChildren(...(list.length ? list.slice(0, 6).map((x) => h('button', { type: 'button', class: 'row hubrow', onClick: async () => {
        results.hidden = true;
        try { const det = await fullerEntry(await ogDetail(x.id)); onPick(det); }
        catch (e) { console.error(e); toast("Couldn't get that course's scorecard. Try again later."); }
      } }, h('div', { class: 'grow' }, h('div', { style: 'font-weight:600' }, x.course_name || x.name), h('div', { class: 'muted small' }, [x.city, x.state].filter(Boolean).join(', ') + (x.par ? ' · par ' + x.par : ''))))) 
        : [h('div', { class: 'row muted small' }, 'No match in the open course database. Try a shorter name, like just "Baytowne".')]));
      results.hidden = false;
    } catch (e) { console.error(e); toast("The course database isn't answering right now. Try again later."); }
    btn.disabled = false; btn.textContent = 'Get scorecard and tees';
  } }, 'Get scorecard and tees');
  box.append(btn, results);
  return box;
}
// Looks a course up in the course database by itself (organizers' phones, once per course) and saves the
// match when it's clearly the same course: close to its map position, or the only result in its state.
// A course saved with a half-filled scorecard is looked up again, and replaced if there's a full one.
const ogTried = new Set();
export async function autoMatchCourse(c) {
  if (!c?.id || fullCard(c.og) || ogTried.has(c.id) || !isOrganizer() || !c.name) return;
  ogTried.add(c.id);
  try {
    if (c.og) {
      const det = await fullerEntry(await ogDetail(c.og.id));
      if (fullCard(det.og)) await updateDoc(doc(db, 'courses', c.id), { og: det.og });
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
    await updateDoc(doc(db, 'courses', c.id), upd);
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
function pickTees(c) {
  teeSheet('Your tees at ' + c.name, c, teeFor(c, S.user.uid), (t) => safely(async () => { await updateDoc(doc(db, 'members', S.user.uid), { ['tees.' + c.id]: teeKey(t) }); S.standings = null; render(true); }, 'Saved. You play the ' + t.name + ' tees at ' + c.name + ' from now on.'));
}
// Once a round has scores it keeps its own tees. This changes them for that round only.
export function pickRoundTees(r, uid, played) {
  const c = S.courses[r.courseId], mine = uid === S.user.uid;
  teeSheet((mine ? 'Your tees' : firstOf(uid) + "'s tees") + ' on ' + fmtDay(r.date), c, teeFor(c, uid, played), (t) => safely(async () => {
    const b = writeBatch(db), stamp = { tee: teeKey(t), by: S.user.uid, at: serverTimestamp() };
    for (const kind of ['cards', 'scores']) if (S[kind][r.id]?.[uid]) b.set(doc(db, 'rounds', r.id, kind, uid), stamp, { merge: true });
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
function courseFacts(c) {
  const og = c.og;
  if (!og) return null;
  const facts = [og.holes && og.holes + ' holes', og.par && 'par ' + og.par, og.yardage && yds(og.yardage) + ' yards', og.type, og.architect && 'designed by ' + og.architect, og.yearBuilt && 'built ' + og.yearBuilt].filter(Boolean);
  if (!facts.length) return null;
  return h('div', { class: 'card' }, h('div', null, facts.join(' · ')),
    og.facilities.length ? h('div', { class: 'muted small' }, 'Has: ' + og.facilities.join(', ')) : null);
}
// Your tees and course handicap, then the scorecard with each hole's ranking, then every set of tees.
function teesAndScorecard(c) {
  const og = c.og;
  if (!og) return null;
  const tees = og.tees.filter((t) => t.yardage || t.rating);
  const holes = scorecardOf(c);
  const colors = [...new Set(holes.flatMap((x) => Object.keys(x.yards)))];
  const my = teeFor(c, S.user.uid), mine = my ? teeColorKey(my) : '';
  const col = colors.includes(mine) ? mine : colors[0];
  const hcp = hcpRaw(S.user.uid), n = my && !isNaN(parseFloat(hcp)) ? strokesAt(c, S.user.uid, hcp) : null;
  const ranked = holes.length > 0 && holes.every((x) => x.hcp), by = n != null && ranked ? strokesByHole(n, holes) : null;
  const strokes = n != null ? h('div', { style: 'display:flex;align-items:center' }, h('span', null, 'Your course handicap: ', h('b', null, n < 0 ? '+' + -n : n)), strokesInfo(c, S.user.uid, hcp))
    : my ? h('button', { class: 'linkbtn', onClick: () => tab('profile') }, 'Add your handicap to see your strokes here') : null;
  const teesRow = myTeesRow(c);
  return [teesRow || strokes ? [h('h2', null, 'Your tees and handicap'), h('div', { class: 'card' }, teesRow, strokes)] : null,
    holes.length ? h('details', { class: 'everyone', open: S.rosterOpen['card:' + c.id] || null, onToggle: (e) => { S.rosterOpen['card:' + c.id] = e.target.open; } }, h('summary', null, ranked ? 'Scorecard and hole rankings' : 'Scorecard'),
      h('table', { class: 'scard' },
        h('thead', null, h('tr', null, ['Hole', 'Par', col ? 'Yards' : null, ranked ? 'Ranking' : null].filter(Boolean).map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', null, holes.map((x) => h('tr', null, h('th', { scope: 'row' }, x.n), h('td', null, x.par), col ? h('td', null, x.yards[col] || '–') : null,
          ranked ? h('td', { 'aria-label': 'Ranking ' + x.hcp + (by?.[x.n] > 0 ? ', you get ' + by[x.n] : '') }, x.hcp, h('span', { class: 'sdot' }, by?.[x.n] > 0 ? '•'.repeat(by[x.n]) : '')) : null)))),
      h('div', { class: 'muted small', style: 'margin-top:8px' }, [col ? 'Yards are from the ' + (col === mine ? teeName(my) : col) + ' tees.' : null, ranked ? 'Ranking 1 is the hardest hole.' : null, by && n > 0 ? 'Each dot is a stroke you get.' : null].filter(Boolean).join(' ')))
      : h('div', { class: 'muted small' }, "This course's hole-by-hole scorecard isn't on file."),
    tees.length ? h('details', { class: 'everyone' }, h('summary', null, 'All tees'),
      h('div', { class: 'list' }, tees.map((t) => h('div', { class: 'row' },
        h('span', { class: 'dot', style: 'background:' + teeDot(t) }),
        h('span', { class: 'grow', style: t === my ? 'font-weight:700' : '' }, teeName(t)),
        h('span', { class: 'muted small' }, yds(t.yardage) + ' yds' + (t.rating ? ' · ' + t.rating.toFixed(1) + ' / ' + (t.slope ?? '–') : '')))))) : null];
}

// ---------- Courses ----------
export function screenCourses() {
  const list = Object.values(S.courses).filter((c) => !c.hidden).sort((a, b) => a.name.localeCompare(b.name));
  return [header('Where we play', 'Courses'), h('main', null,
    list.length ? h('div', { class: 'list' }, list.map((c) => h('button', { class: 'row', style: 'width:100%;background:none;border-left:0;border-right:0;border-bottom:0;text-align:left', onClick: () => go('course', { id: c.id }) },
      h('div', { class: 'grow' }, h('div', { class: 'title' }, c.name), c.address ? h('div', { class: 'muted small' }, c.address) : null),
      svgIcon('M9 6l6 6-6 6'))))
      : h('div', { class: 'card' }, h('div', { class: 'muted' }, isOrganizer() ? 'Add the courses your group plays.' : 'No courses added yet.')),
    isOrganizer() ? h('button', { class: 'btn dashed', onClick: () => go('editCourse', {}) }, '+ Add a course') : null), navBar('courses')];
}
export const mapUrl = (c) => (isIOS() ? 'https://maps.apple.com/?q=' : 'https://www.google.com/maps/search/?api=1&query=') + encodeURIComponent(c.address || c.name);
export function screenCourse() {
  const c = S.courses[S.params.id];
  if (!c) return [header('Course', 'Not found', true), h('main', null)];
  const site = c.website && /^https?:\/\//i.test(c.website) ? c.website : (c.website ? 'https://' + c.website : '');
  if (!fullCard(c.og)) setTimeout(() => autoMatchCourse(c), 0);
  const link = (label, href, out) => h('a', { class: 'smallbtn', style: 'display:flex;align-items:center;justify-content:center;text-decoration:none', href, target: out ? '_blank' : null, rel: out ? 'noopener' : null }, label);
  return [header('Course', c.name, true), h('main', null,
    h('div', { class: 'card' },
      c.address ? h('div', null, c.address) : null,
      c.phone ? h('div', { class: 'muted' }, c.phone) : null,
      c.notes ? h('div', { style: 'white-space:pre-line' }, c.notes) : null,
      h('div', { class: 'btns' }, link('Directions', mapUrl(c), true), c.phone ? link('Call', 'tel:' + digits(c.phone)) : null, site ? link('Website', site, true) : null)),
    holeMapsButton(c.id),
    teesAndScorecard(c),
    upcomingAt(c.id),
    courseFacts(c),
    isOrganizer() ? h('button', { class: 'btn quiet', onClick: () => go('editCourse', { id: c.id }) }, 'Edit course') : null,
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
  const c = S.params.id ? S.courses[S.params.id] : null;
  const f = (ph, v, type) => h('input', { placeholder: ph, value: v || '', type: type || 'text' });
  const name = f(S.settings?.placesKey ? 'Start typing to search Google' : 'Oak Ridge Country Club', c?.name), address = f('Street, city', c?.address), phone = f('Pro shop phone', c?.phone, 'tel'), website = f('Website', c?.website, 'url');
  const notes = h('textarea', { placeholder: 'Green fees, cart rules, dress code' }, c?.notes || '');
  const geo = { lat: c?.lat ?? null, lng: c?.lng ?? null, address: c?.address || '' }; // map position, for the weather
  let og = c?.og || null;
  const ogNote = h('div', { class: 'muted small' });
  const drawOg = () => {
    ogNote.textContent = og ? (fullCard(og) ? 'Scorecard and tees' : 'Tees') + ' saved from the open course database: ' + og.name + (og.tees.length ? ' (' + og.tees.length + ' tees)' : '') + '.' : '';
  };
  const err = h('div', { class: 'err' });
  drawOg();
  return [header(c ? 'Edit course' : 'New course', c ? c.name : 'Add a course', true), h('main', null,
    h('div', { class: 'card' },
      h('label', null, 'Name', name), S.settings?.placesKey ? courseSearch(name, { name, address, phone, website, geo }) : null, h('label', null, 'Address', address), h('label', null, 'Phone', phone), h('label', null, 'Website', website), h('label', null, 'Notes', notes),
      ogLookup(name, (det) => {
        og = det.og;
        if (!phone.value && det.phone) phone.value = det.phone;
        if (!website.value && det.website) website.value = det.website;
        if (!address.value && det.city) address.value = [det.city, det.state].filter(Boolean).join(', ');
        if (geo.lat == null && det.lat != null) Object.assign(geo, { lat: det.lat, lng: det.lng, address: address.value });
        drawOg();
        toast((fullCard(og) ? 'Got the scorecard' + (og.tees.length ? ' and ' + og.tees.length + ' tees' : '') : 'Got the course, but its hole-by-hole scorecard isn\'t in the database') + '. Tap Save course to keep it.');
      }),
      ogNote,

      err,
      h('button', { class: 'btn', onClick: () => {
        if (!name.value.trim()) { err.textContent = 'Give the course a name.'; return; }
        const moved = address.value.trim() !== geo.address; // typed a new address by hand: look the position up again later
        const data = { name: name.value.trim(), address: address.value.trim(), phone: phone.value.trim(), website: website.value.trim(), notes: notes.value.trim(),
          lat: moved ? null : geo.lat, lng: moved ? null : geo.lng, og };
        safely(async () => {
          let id = c?.id;
          if (c) await updateDoc(doc(db, 'courses', c.id), data); else id = (await addDoc(collection(db, 'courses'), data)).id;
          if (!data.og) autoMatchCourse({ id, ...data });
          if (!S.maps[id]) findHoleMaps({ id, ...data }, true);
          back();
        }, 'Course saved.');
      } }, 'Save course'),
      c ? h('button', { class: 'btn danger', onClick: () => { if (confirm('Delete ' + c.name + '?')) safely(() => removeCourse(c)); } }, 'Delete course') : null),
    c ? holeMapsCard(c) : null)];
}
// A course that has rounds is only taken off the list, because those rounds need its name, pars and tees.
async function removeCourse(c) {
  const used = !(await getDocs(query(collection(db, 'rounds'), where('courseId', '==', c.id), limit(1)))).empty;
  if (used) await updateDoc(doc(db, 'courses', c.id), { hidden: true }); else await deleteDoc(doc(db, 'courses', c.id));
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

// Course search: suggestions from Google Places as you type a name; picking one fills in the details.
// The key is pasted by an organizer in the group's Settings (kept in the database, not in the code), and only
// works from this site. Google bills per request, so searches wait for a pause in typing and need 3+ letters.
const PLACES = 'https://places.googleapis.com/v1/';
function courseSearch(input, fields) {
  const box = h('div', { class: 'list', style: 'margin-top:-6px' });
  box.hidden = true;
  let timer = 0, seq = 0, session = newCode(), picked = false;
  const placesFetch = async (path, opts = {}) => {
    const r = await fetch(PLACES + path, { ...opts, headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': S.settings.placesKey, ...(opts.headers || {}) } });
    if (!r.ok) throw new Error('places ' + r.status);
    return r.json();
  };
  const show = (rows) => { box.replaceChildren(...rows); box.hidden = !rows.length; };
  const pick = async (p) => {
    show([]); picked = true; input.value = p.structuredFormat?.mainText?.text || p.text?.text || input.value;
    try {
      const d = await placesFetch('places/' + encodeURIComponent(p.placeId) + '?sessionToken=' + session, { headers: { 'X-Goog-FieldMask': 'displayName,formattedAddress,nationalPhoneNumber,websiteUri,location' } });
      if (d.displayName?.text) fields.name.value = d.displayName.text;
      if (d.formattedAddress) fields.address.value = d.formattedAddress.replace(/, (USA|United States)$/, '');
      if (d.nationalPhoneNumber) fields.phone.value = d.nationalPhoneNumber;
      if (d.websiteUri) fields.website.value = d.websiteUri;
      if (d.location && fields.geo) Object.assign(fields.geo, { lat: d.location.latitude, lng: d.location.longitude, address: fields.address.value });
      toast('Filled in from Google. Check it over, then tap Save course.');
    } catch (e) { console.error(e); toast("Couldn't get that course's details. You can type them in."); }
    session = newCode(); // a new search session after each pick
  };
  input.addEventListener('input', () => {
    clearTimeout(timer); picked = false;
    const q = input.value.trim();
    if (q.length < 3) { show([]); return; }
    timer = setTimeout(async () => {
      const mine = ++seq;
      try {
        const res = await placesFetch('places:autocomplete', { method: 'POST', body: JSON.stringify({ input: q, includedRegionCodes: ['us'], sessionToken: session }) });
        if (mine !== seq || picked) return;
        // Any matching place (many country clubs aren't filed as golf courses), golf-related ones first.
        const golfy = (p) => (p.types || []).some((t) => /golf|country_club|sports_club/.test(t)) || /golf|country club|\bcc\b|links/i.test(p.text?.text || '');
        const list = (res.suggestions || []).map((x) => x.placePrediction).filter(Boolean)
          .sort((a, b) => golfy(b) - golfy(a)).slice(0, 5);
        show(list.map((p) => h('button', { type: 'button', class: 'row', style: 'width:100%;background:none;border-left:0;border-right:0;border-bottom:0;text-align:left', onClick: () => pick(p) },
          h('div', { class: 'grow' }, h('div', { style: 'font-weight:600' }, p.structuredFormat?.mainText?.text || p.text?.text || ''),
            p.structuredFormat?.secondaryText?.text ? h('div', { class: 'muted small' }, p.structuredFormat.secondaryText.text) : null))));
      } catch (e) {
        console.error(e);
        if (mine === seq) show([h('div', { class: 'row muted small' }, "Course search isn't working right now (it may have hit today's limit). Type the details in instead.")]);
      }
    }, 400);
  });
  return box;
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
        safely(() => updateDoc(doc(db, 'settings', 'app'), { mapboxKey: v }), v ? 'Saved. Open any hole map to see it.' : 'Satellite maps turned off.');
      } }, 'Save token'))];
}
export function placesKeyCard() {
  const key = h('input', { autocomplete: 'off', placeholder: 'Paste the Google API key', value: S.settings.placesKey || '' });
  return [h('h2', null, 'Course search'),
    h('div', { class: 'card' },
      h('div', { class: 'muted small' }, 'With a Google Places API key, typing a course name when adding a course suggests matches and fills in the address, phone and website.'),
      h('label', null, 'Google API key', key),
      h('button', { class: 'btn ghost', onClick: () => safely(() => updateDoc(doc(db, 'settings', 'app'), { placesKey: key.value.trim() }), key.value.trim() ? 'Saved. Try it under Courses › Add a course.' : 'Course search turned off.') }, 'Save key'))];
}
