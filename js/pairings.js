// Foursomes and editing a round.
import {
  addDoc, collection, deleteField, doc, getDocs, limit, orderBy, query, serverTimestamp, Timestamp, updateDoc, where
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { computeGroups, draftGroups, pairHistory, partnerPairsFor, repeatsIn } from '../logic.js';
import {
  avatar, courseName, db, digits, fmtDay, fmtHcp, fmtTime, friendlyError, h, hcpOf, isGuest, isIOS,
  canPost, isAdmin, isClosed, nameOf, parseDay, partnersOf, runsRound, S, safely, svgIcon, toast, todayStr
} from './core.js';
import { back, go, header, render } from './render.js';
import { roundState } from './data.js';
import { smsHref } from './rounds.js';
import { infoBtn } from './help.js';

// ---------- Pairings ----------
// Foursomes fill in automatically as people sign up, balanced by handicap (and keeping guests and
// requested partners together). Until an organizer shuffles or moves someone, the groups are worked out
// fresh from the sign-ups with a fixed random seed per round, so every phone shows the same groups.
// Once an organizer saves an arrangement it's kept: dropouts are taken out, and each later sign-up joins
// their guest/partner if there's room, otherwise the smallest group whose average handicap it evens out best.
export function currentGroups(r, st) {
  return computeGroups(r, st.playing, hcpOf, partnerPairs(st.playing), recentPairs(r));
}

// Who played together lately, so drafts mix people up. Only organizers' phones need it (golfers only
// see approved foursomes, which are saved). It counts the last few past rounds' approved foursomes plus
// any approved round earlier this week, with the most recent counting most.
export function recentPairs(r) {
  if (!runsRound(r)) return null;
  if (S.pastPairings === undefined) { S.pastPairings = null; loadPastPairings(); }
  const earlier = S.rounds.filter((x) => x.date < r.date && x.pairings?.published).map((x) => ({ date: x.date, groups: x.pairings.groups }));
  return pairHistory((S.pastPairings || []).concat(earlier));
}
async function loadPastPairings() {
  try {
    const snap = await getDocs(query(collection(db, 'rounds'), where('date', '<', todayStr()), orderBy('date', 'desc'), limit(6)));
    S.pastPairings = snap.docs.map((d) => d.data()).filter((x) => x.pairings?.groups?.length).map((x) => ({ date: x.date, groups: x.pairings.groups }));
  } catch (e) { console.error(e); S.pastPairings = []; }
  render();
}
// Golfers see the foursomes (and their tee time) once an organizer approves them. Until then they're a draft
// that only organizers see. Rounds saved before approval existed have published: true, so they stay visible.
export const foursomesSet = (r) => !!r.pairings?.published;
// Your foursome, or null while the foursomes are still a draft.
export function myGroup(r, st, uid = S.user.uid) {
  return foursomesSet(r) ? currentGroups(r, st).find((x) => x.players.includes(uid)) || null : null;
}
// Whose scores you can enter: anyone's if you run the round, otherwise your own foursome's. Until foursomes
// are approved nobody knows theirs, so anyone in the round can keep score. The database rules check the same.
export function canScoreFor(r, st) {
  if (runsRound(r)) return st.playing;
  if (!st.inRound) return [];
  return foursomesSet(r) ? myGroup(r, st)?.players || [S.user.uid] : st.playing;
}
// Shared since the last change? sharedAt is null for a moment while the server stamps it, which counts as just now.
const millis = (t) => t ? t.toMillis() : Date.now();
export const foursomesShared = (r) => foursomesSet(r) && 'sharedAt' in r.pairings && millis(r.pairings.sharedAt) >= millis(r.pairings.updatedAt);

// Where a round stands for organizers: 1 sign-ups open, 2 set the foursomes, 3 share them, 4 all done.
export const roundStep = (r, closed) => !foursomesSet(r) ? (closed ? 2 : 1) : foursomesShared(r) ? 4 : 3;
export function stepTrack(step) {
  const names = ['Sign-ups', 'Foursomes', 'Share'];
  return h('ol', { class: 'steps' }, names.map((n, i) => h('li', { class: i + 1 < step ? 'done' : i + 1 === step ? 'now' : '', 'aria-current': i + 1 === step ? 'step' : null },
    h('span', { class: 'num', 'aria-hidden': 'true' }, i + 1 < step ? svgIcon('M5 12.5l4.5 4.5L19 7.5') : String(i + 1)), h('span', null, n))));
}

// The foursomes on the round page (read-only), or on the organizers' Foursomes screen (edit: true),
// where tapping names swaps them.
export function pairingsSection(r, st, edit = false) {
  const org = edit && runsRound(r);
  if (!st.playing.length) return edit ? h('div', { class: 'muted' }, 'Foursomes fill in here as people sign up.') : null;
  const groups = currentGroups(r, st);
  const seen = org ? recentPairs(r) : null;
  const pins = org ? pinnedIn(r, st) : new Set();
  const out = edit ? [] : [h('h2', null, 'Foursomes', infoBtn('foursomes'),
    runsRound(r) ? h('button', { class: 'linkbtn', style: 'margin-left:auto;font-size:0.95rem', onClick: () => go('foursomes', { id: r.id }) }, 'Edit') : null)];
  // Your own group comes first and is outlined; the rest follow in tee-time order.
  const order = groups.map((g, gi) => gi);
  const mineAt = groups.findIndex((g) => g.players.includes(S.user.uid));
  if (mineAt > 0) { order.splice(order.indexOf(mineAt), 1); order.unshift(mineAt); }
  for (const gi of order) {
    const g = groups[gi];
    const hc = g.players.map(hcpOf);
    const avg = hc.length ? hc.reduce((a, b) => a + b, 0) / hc.length : 0;
    const rows = g.players.map((u, pi) => {
      const sel = S.pick && S.pick.g === gi && S.pick.p === pi;
      return h(org ? 'button' : 'div', { class: 'chip' + (sel ? ' sel' : ''), onClick: org ? () => tapChip(r, st, gi, pi) : null, 'aria-pressed': org ? (sel ? 'true' : 'false') : null },
        avatar(u, 'sm'),
        h('span', { style: u === S.user.uid ? 'font-weight:700' : '' }, nameOf(u), isGuest(u) ? h('span', { class: 'muted small' }, ' (guest)') : null),
        org && pins.has(u) ? h('span', { class: 'pin', 'aria-label': 'Pinned' }, svgIcon('M9 4h6l-1 5 3 3H7l3-3-1-5zM12 15v5')) : null,
        h('span', { class: 'hcp' }, fmtHcp(u)));
    });
    if (org && g.players.length < 4) rows.push(h('button', { class: 'chip slot', onClick: () => tapSlot(r, st, gi) }, S.pick ? 'Move here' : 'Open spot'));
    out.push(h('div', { class: 'group' + (gi === mineAt ? ' mine' : '') },
      h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:4px 8px;flex-wrap:wrap' },
        h('span', { class: 'tt' }, svgIcon('M6 21V4M6 4h11l-2.5 4L17 12H6'), fmtTime(g.time), gi === mineAt ? h('span', { class: 'mine-tag' }, 'Your group') : null),
        h('span', { class: 'muted small' }, g.players.length + (g.players.length === 1 ? ' player' : ' players') + (g.players.length ? ' · avg hcp ' + avg.toFixed(1) : ''))),
      h('div', { class: 'players' }, rows),
      org ? repeatNote(g.players, seen) : null));
  }
  // With 2 or 3 tee times, every new foursome has to include someone from the same group as last time.
  if (org && groups.length > 1 && groups.length < 4 && groups.some((g) => repeatsIn(g.players, seen).length))
    out.push(h('div', { class: 'muted small' }, 'With ' + groups.length + ' tee times, a few repeats can\'t be avoided. These are as mixed as the handicaps allow.'));
  if (org) out.push(h('button', { class: 'btn quiet', onClick: () => shuffle(r, st) }, pins.size ? 'Shuffle everyone except pinned (' + pins.size + ')' : 'Shuffle for a different mix'));
  return out;
}

// Organizers set the foursomes here, away from the long round page: check the draft, swap or shuffle,
// approve, then share. The round page links here from its Organizer card and the Foursomes Edit link.
export function screenFoursomes() {
  const r = S.rounds.find((x) => x.id === S.params.id);
  if (!r || !runsRound(r)) return [header('Foursomes', 'Not found', true), h('main', null, h('div', { class: 'card' }, 'This round was removed or is in the past.'))];
  const st = roundState(r), closed = isClosed(r), set = foursomesSet(r);
  const intro = set
    ? h('div', { class: 'card' }, h('div', { class: 'title' }, 'Approved'),
      h('div', null, 'Golfers see these foursomes in the app. Changes you make here show right away, and anyone with alerts on hears about their new tee time.'),
      h('button', { class: 'btn', onClick: () => textPlayers(r, st) }, 'Share in a group text'),
      h('div', { class: 'btns' }, h('button', { class: 'smallbtn', onClick: () => copyPairings(r, st) }, 'Copy instead'),
        h('button', { class: 'smallbtn', onClick: () => unapproveFoursomes(r) }, 'Back to draft')))
    : h('div', { class: 'card' }, h('div', { class: 'title' }, 'Draft'),
      h('div', null, 'Balanced by handicap, mixed up so people don\'t keep playing with the same golfers, and guests and partners kept together. Golfers can\'t see it until you approve it.'),
      closed ? null : h('div', { class: 'muted small' }, 'Sign-ups are still open, so new sign-ups join the draft as they come in.'));
  return [header(fmtDay(r.date, { weekday: 'long', month: 'short', day: 'numeric' }), 'Foursomes', true), h('main', null,
    stepTrack(roundStep(r, closed)),
    intro,
    st.playing.length ? h('div', { class: 'muted small' }, 'To change them, tap a name, then another name to swap, or an open spot to move them. To keep someone in place, tap their name and choose Pin here, then Shuffle mixes up everyone else.') : null,
    pairingsSection(r, st, true),
    set ? null : h('button', { class: 'btn', disabled: st.playing.length ? null : true, onClick: () => approveFoursomes(r, st) }, 'Approve foursomes'),
    S.pick ? swapBar(r, st) : null)];
}
// Under each group on the Foursomes screen: who in it played together recently, so organizers can swap them.
function repeatNote(players, seen) {
  const reps = repeatsIn(players, seen);
  if (!reps.length) return null;
  const names = reps.slice(0, 3).map(([a, b]) => nameOf(a).split(' ')[0] + ' & ' + nameOf(b).split(' ')[0]).join(', ');
  return h('div', { class: 'muted small', style: 'margin-top:6px' }, 'Played together recently: ' + names + (reps.length > 3 ? ' and ' + (reps.length - 3) + ' more' : '') + '.');
}
// While moving someone, a bar at the bottom says what's happening and offers Cancel.
export function swapBar(r, st) {
  const g = currentGroups(r, st)[S.pick.g];
  const u = g && g.players[S.pick.p];
  if (!u) return null;
  return h('div', { class: 'swapbar', role: 'status' },
    h('div', { class: 'grow' }, h('b', null, 'Moving ' + nameOf(u) + '. '), 'Tap another name to swap, or an open spot to move them there.'),
    h('button', { onClick: () => togglePin(r, st, u) }, pinnedIn(r, st).has(u) ? 'Unpin' : 'Pin here'),
    h('button', { onClick: () => { S.pick = null; render(true); } }, 'Cancel'));
}

// Saving foursomes always offers Undo, which puts back exactly what was there before.
async function savePairings(r, groups, msg) {
  const before = r.pairings?.groups ? r.pairings : null;
  const ref = doc(db, 'rounds', r.id);
  try {
    // Changes keep the foursomes approved (or a draft) as they were. Approved changes alert golfers again.
    await updateDoc(ref, { pairings: { ...(r.pairings || {}), groups, published: foursomesSet(r), updatedAt: serverTimestamp() } });
    toast(msg || 'Foursomes updated.', { label: 'Undo', run: () => safely(() => updateDoc(ref, { pairings: before ? before : deleteField() }), 'Put back the way it was.') });
  } catch (e) { console.error(e); toast(friendlyError(e)); }
}
function shuffle(r, st) {
  if (!st.playing.length) { toast('Nobody has signed up yet.'); return; }
  if (r.pairings?.groups?.length && !pinnedIn(r, st).size && !confirm('Shuffle everyone into new foursomes? This replaces the current groups, including any changes you made by hand. Pin anyone you want to keep in place first. You can undo it right after.')) return;
  // Pinned players stay in their group; everyone else is shuffled around them.
  const pinned = pinnedIn(r, st), pins = {};
  for (const g of currentGroups(r, st)) pins[g.time] = g.players.filter((u) => pinned.has(u));
  const groups = draftGroups(st.playing, r.teeTimes, hcpOf, partnerPairs(st.playing), recentPairs(r), Math.random, pins);
  savePairings(r, groups, pinned.size ? 'Shuffled everyone except the pinned players.' : 'Shuffled into new foursomes.');
}
// Organizers pin players they placed by hand, so Shuffle leaves them where they are.
const pinnedIn = (r, st) => new Set((r.pairings?.pinned || []).filter((u) => st.playing.includes(u)));
function togglePin(r, st, u) {
  const pinned = pinnedIn(r, st);
  if (pinned.has(u)) pinned.delete(u); else pinned.add(u);
  S.pick = null;
  // Pinning doesn't change the foursomes, so keep updatedAt (which sends alerts) unless this is the first save.
  const p = r.pairings || {};
  safely(() => updateDoc(doc(db, 'rounds', r.id), { pairings: { ...p, groups: currentGroups(r, st), published: foursomesSet(r), pinned: [...pinned], updatedAt: p.updatedAt || serverTimestamp() } }),
    pinned.has(u) ? nameOf(u) + ' is pinned. Shuffle leaves them in this group.' : nameOf(u) + ' is unpinned.');
}
const partnerPairs = (playing) => partnerPairsFor(playing, (u) => isGuest(u) ? S.guests[u]?.host : null, (u) => partnersOf(S.members[u]));
function tapChip(r, st, gi, pi) {
  if (!S.pick) { S.pick = { g: gi, p: pi }; render(true); return; }
  const a = S.pick; S.pick = null;
  if (a.g === gi && a.p === pi) { render(true); return; }
  const groups = currentGroups(r, st);
  const tmp = groups[a.g].players[a.p]; groups[a.g].players[a.p] = groups[gi].players[pi]; groups[gi].players[pi] = tmp;
  savePairings(r, groups);
}
function tapSlot(r, st, gi) {
  if (!S.pick) { toast('Tap a name first, then tap here to move them.'); return; }
  const a = S.pick; S.pick = null;
  const groups = currentGroups(r, st);
  const [u] = groups[a.g].players.splice(a.p, 1);
  groups[gi].players.push(u);
  savePairings(r, groups);
}
function pairingsText(r, st) {
  const lines = [fmtDay(r.date, { weekday: 'long', month: 'short', day: 'numeric' }) + ' at ' + courseName(r.courseId)];
  for (const g of currentGroups(r, st)) if (g.players.length) lines.push(fmtTime(g.time) + ': ' + g.players.map(nameOf).join(', '));
  lines.push('', 'Details: ' + location.origin + location.pathname);
  return lines.join('\n');
}
export async function copyPairings(r, st) {
  try { await navigator.clipboard.writeText(pairingsText(r, st)); toast('Copied. Paste it into your group text.'); markShared(r); }
  catch { toast('Couldn\'t copy on this phone.'); }
}
// Approving shows the foursomes to golfers in the app, and the alerts job tells each of them their tee time.
export function approveFoursomes(r, st) {
  const groups = currentGroups(r, st);
  safely(() => updateDoc(doc(db, 'rounds', r.id), { pairings: { groups, published: true, updatedAt: serverTimestamp() } }),
    'Foursomes approved. Golfers can see them now.');
}
export function unapproveFoursomes(r) {
  if (!confirm('Hide the foursomes from golfers and go back to a draft?')) return;
  safely(() => updateDoc(doc(db, 'rounds', r.id), { 'pairings.published': false, 'pairings.sharedAt': deleteField() }), 'Back to a draft.');
}
// Remember that the organizer sent the foursomes to the group, so the steps can show it's done.
function markShared(r) {
  if (runsRound(r) && foursomesSet(r)) updateDoc(doc(db, 'rounds', r.id), { 'pairings.sharedAt': serverTimestamp() }).catch((e) => console.error(e));
}
// A group text to everyone playing. With no text given it fills in the foursomes; '' opens a blank message.
export function textPlayers(r, st, text) {
  const nums = [...new Set(st.playing.filter((u) => u !== S.user.uid).map((u) => digits(S.members[u]?.phone || S.guests[u]?.phone)).filter(Boolean))];
  // On a computer there's usually no texting app to open, so copy the message instead.
  if (!isIOS() && !/android/i.test(navigator.userAgent)) {
    if (text === '') { navigator.clipboard.writeText(nums.join(', ')).then(() => toast('Copied everyone\'s numbers.'), () => toast("Couldn't copy on this computer.")); return; }
    copyPairings(r, st); return;
  }
  if (!nums.length) { toast('No phone numbers saved yet. Golfers add theirs on the Profile tab.'); return; }
  if (text === undefined) markShared(r);
  location.href = smsHref(nums, text === undefined ? pairingsText(r, st) : text);
}

export function screenEditRound() {
  const r = S.params.id ? S.rounds.find((x) => x.id === S.params.id) : null;
  if (r ? !runsRound(r) : !canPost()) return [header('Round', 'Not allowed', true), h('main', null, h('div', { class: 'card' }, r ? 'Only the organizer of this round or an admin can change it.' : 'Only organizers can post rounds. An admin can make you one.'))];
  const courses = Object.values(S.courses).filter((c) => !c.hidden || c.id === r?.courseId).sort((a, b) => a.name.localeCompare(b.name));
  const date = h('input', { type: 'date', value: r?.date || '' });
  const course = h('select', null, h('option', { value: '' }, courses.length ? 'Choose a course' : isAdmin() ? 'Add a course on the Courses tab first' : 'Ask an admin to add a course first'),
    courses.map((c) => h('option', { value: c.id, selected: r?.courseId === c.id ? true : null }, c.name)));
  const timesBox = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });
  const addTime = (v) => {
    const inp = h('input', { type: 'time', value: v || '', 'aria-label': 'Tee time' });
    const rowEl = h('div', { style: 'display:flex;gap:8px' }, inp,
      h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Remove tee time', onClick: () => rowEl.remove() }, svgIcon('M6 6l12 12M18 6L6 18')));
    timesBox.append(rowEl);
  };
  (r?.teeTimes?.length ? r.teeTimes : ['']).forEach(addTime);
  const toLocalInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const deadline = h('input', { type: 'datetime-local', value: r?.deadline ? toLocalInput(r.deadline.toDate()) : '' });
  let deadlineTouched = !!r;
  deadline.addEventListener('input', () => { deadlineTouched = true; });
  date.addEventListener('change', () => {
    if (deadlineTouched || !date.value) return;
    const d = parseDay(date.value); d.setDate(d.getDate() - 2); d.setHours(18, 0, 0, 0);
    deadline.value = toLocalInput(d);
  });
  const notes = h('textarea', { placeholder: 'Optional: cart fee, meeting spot, anything else' }, r?.notes || '');
  const err = h('div', { class: 'err' });
  const save = async () => {
    const teeTimes = [...timesBox.querySelectorAll('input')].map((i) => i.value).filter(Boolean).sort();
    if (!date.value || !course.value || !teeTimes.length || !deadline.value) { err.textContent = 'Fill in the date, course, at least one tee time, and the deadline.'; return; }
    const data = { date: date.value, courseId: course.value, teeTimes, deadline: Timestamp.fromDate(new Date(deadline.value)), notes: notes.value.trim() };
    await safely(async () => {
      if (r) await updateDoc(doc(db, 'rounds', r.id), data);
      else { const ref = await addDoc(collection(db, 'rounds'), { ...data, createdBy: S.user.uid, organizers: [S.user.uid], createdAt: serverTimestamp() }); S.history = [{ screen: 'rounds', params: {} }]; S.screen = 'round'; S.params = { id: ref.id }; render(true); return; }
      back();
    }, r ? 'Round updated.' : 'Round posted. Everyone can sign up now.');
  };
  return [header(r ? 'Edit round' : 'New round', r ? courseName(r.courseId) : 'Post a round', true), h('main', null,
    h('div', { class: 'card' },
      h('label', null, 'Date', date),
      h('label', null, 'Course', course),
      h('div', { style: 'font-size:14px;font-weight:600' }, 'Tee times you booked'),
      timesBox,
      h('button', { class: 'btn dashed', type: 'button', onClick: () => addTime('') }, '+ Add a tee time'),
      h('div', { class: 'muted small' }, 'Each tee time holds 4 players. Extra sign-ups go on the waitlist.'),
      h('label', null, 'Sign-ups close', deadline),
      h('div', { class: 'muted small' }, 'Defaults to 6 pm two days before. Change it if you like.'),
      h('label', null, 'Notes', notes),
      err,
      h('button', { class: 'btn', onClick: save }, r ? 'Save changes' : 'Post round')))];
}
