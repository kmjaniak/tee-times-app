// Foursomes and editing a round.
import {
  addDoc, collection, deleteField, doc, serverTimestamp, Timestamp, updateDoc
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { balancedGroups, computeGroups, keepPartnersTogether, partnerPairsFor } from '../logic.js';
import {
  avatar, courseName, db, digits, fmtDay, fmtHcp, fmtTime, friendlyError, h, hcpOf, isGuest, isIOS,
  isOrganizer, nameOf, parseDay, S, safely, svgIcon, toast
} from './core.js';
import { back, header, render } from './render.js';
import { smsHref } from './rounds.js';
import { infoBtn } from './help.js';

// ---------- Pairings ----------
// Foursomes fill in automatically as people sign up, balanced by handicap (and keeping guests and
// requested partners together). Until an organizer shuffles or moves someone, the groups are worked out
// fresh from the sign-ups with a fixed random seed per round, so every phone shows the same groups.
// Once an organizer saves an arrangement it's kept: dropouts are taken out, and each later sign-up joins
// their guest/partner if there's room, otherwise the smallest group whose average handicap it evens out best.
export function currentGroups(r, st) {
  return computeGroups(r, st.playing, hcpOf, partnerPairs(st.playing));
}
export function pairingsSection(r, st) {
  const org = isOrganizer();
  if (!st.playing.length) return h('div', { class: 'muted' }, 'Foursomes fill in here as people sign up.');
  const groups = currentGroups(r, st);
  const out = [h('h2', null, 'Foursomes', infoBtn('foursomes'))];
  if (org) {
    out.push(h('div', { class: 'muted small' }, 'Groups balance handicaps by themselves as people sign up, keeping guests and partner requests together. To change them, tap a name, then tap another name to swap, or an open spot to move them.'));
  } else {
    out.push(h('div', { class: 'muted small' }, 'Balanced by handicap as people sign up. The organizer may change these before the round.'));
  }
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
        h('span', { class: 'hcp' }, fmtHcp(u)));
    });
    if (org && g.players.length < 4) rows.push(h('button', { class: 'chip slot', onClick: () => tapSlot(r, st, gi) }, S.pick ? 'Move here' : 'Open spot'));
    out.push(h('div', { class: 'group' + (gi === mineAt ? ' mine' : '') },
      h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:4px 8px;flex-wrap:wrap' },
        h('span', { class: 'tt' }, svgIcon('M6 21V4M6 4h11l-2.5 4L17 12H6'), fmtTime(g.time), gi === mineAt ? h('span', { class: 'mine-tag' }, 'Your group') : null),
        h('span', { class: 'muted small' }, g.players.length + (g.players.length === 1 ? ' player' : ' players') + (g.players.length ? ' · avg hcp ' + avg.toFixed(1) : ''))),
      h('div', { class: 'players' }, rows)));
  }
  out.push(h('button', { class: 'btn', onClick: () => textPlayers(r, st) }, 'Share in a group text'),
    h('div', { class: 'btns' }, h('button', { class: 'smallbtn', onClick: () => copyPairings(r, st) }, 'Copy foursomes'),
      org ? h('button', { class: 'smallbtn', onClick: () => shuffle(r, st) }, 'Shuffle') : null));
  return out;
}
// While moving someone, a bar at the bottom says what's happening and offers Cancel.
export function swapBar(r, st) {
  const g = currentGroups(r, st)[S.pick.g];
  const u = g && g.players[S.pick.p];
  if (!u) return null;
  return h('div', { class: 'swapbar', role: 'status' },
    h('div', { class: 'grow' }, h('b', null, 'Moving ' + nameOf(u) + '. '), 'Tap another name to swap, or an open spot to move them there.'),
    h('button', { onClick: () => { S.pick = null; render(true); } }, 'Cancel'));
}

// Saving foursomes always offers Undo, which puts back exactly what was there before.
async function savePairings(r, groups, msg) {
  const before = r.pairings?.groups ? r.pairings : null;
  const ref = doc(db, 'rounds', r.id);
  try {
    await updateDoc(ref, { pairings: { groups, published: true, updatedAt: serverTimestamp() } });
    toast(msg || 'Foursomes updated.', { label: 'Undo', run: () => safely(() => updateDoc(ref, { pairings: before ? before : deleteField() }), 'Put back the way it was.') });
  } catch (e) { console.error(e); toast(friendlyError(e)); }
}
function shuffle(r, st) {
  if (!st.playing.length) { toast('Nobody has signed up yet.'); return; }
  if (r.pairings?.groups?.length && !confirm('Shuffle everyone into new foursomes? This replaces the current groups, including any changes you made by hand. You can undo it right after.')) return;
  const groups = keepPartnersTogether(balancedGroups(st.playing, r.teeTimes, hcpOf), partnerPairs(st.playing), hcpOf);
  savePairings(r, groups, 'Shuffled into new foursomes.');
}
const partnerPairs = (playing) => partnerPairsFor(playing, (u) => isGuest(u) ? S.guests[u]?.host : null, (u) => S.members[u]?.partner);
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
async function copyPairings(r, st) {
  try { await navigator.clipboard.writeText(pairingsText(r, st)); toast('Copied. Paste it into your group text.'); }
  catch { toast('Couldn\'t copy on this phone.'); }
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
  location.href = smsHref(nums, text === undefined ? pairingsText(r, st) : text);
}

export function screenEditRound() {
  const r = S.params.id ? S.rounds.find((x) => x.id === S.params.id) : null;
  const courses = Object.values(S.courses).sort((a, b) => a.name.localeCompare(b.name));
  const date = h('input', { type: 'date', value: r?.date || '' });
  const course = h('select', null, h('option', { value: '' }, courses.length ? 'Choose a course' : 'Add a course on the Courses tab first'),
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
      else { const ref = await addDoc(collection(db, 'rounds'), { ...data, createdBy: S.user.uid, createdAt: serverTimestamp() }); S.history = [{ screen: 'rounds', params: {} }]; S.screen = 'round'; S.params = { id: ref.id }; render(true); return; }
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
