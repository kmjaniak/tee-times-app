// Shared setup: Firebase, the DOM helper, app state and small helpers used by every screen.
import { firebaseConfig } from '../config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import { collection, doc, getFirestore } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';

// ---------- Setup check ----------
export const app = document.getElementById('app');
if (!firebaseConfig.apiKey || firebaseConfig.apiKey.includes('PASTE')) {
  app.replaceChildren(h('main', null,
    h('div', { class: 'brand' }, h('img', { src: 'icons/icon-192.png', alt: '' }), h('h1', null, 'Almost there')),
    h('div', { class: 'card' }, h('div', null, 'This app is not connected to Firebase yet. Open config.js and paste your Firebase settings (Step 3 in the setup guide).'))));
  throw new Error('Firebase config missing');
}

const fb = initializeApp(firebaseConfig);
export const auth = getAuth(fb);
export const db = getFirestore(fb);
// Everything that belongs to one group is under groups/{id}: gdoc() is the group itself (its name, roles and
// settings), gdoc('rounds', id) one of its rounds, and gcol('members') its golfers.
export const gdoc = (...path) => doc(db, 'groups', S.groupId, ...path);
export const gcol = (...path) => collection(db, 'groups', S.groupId, ...path);

// What the link that opened the app was for. An invite waits on this phone until its owner has signed in:
//   ?join=CODE               a group's invite code (from its QR code)
//   ?invite=CODE&group=ID    a one-time invite (without a group, it's from before there could be more than one)
//   ?group=ID                an email address was invited to this group
// An alert opens ?round=ID&group=ID. Then the address bar is tidied up.
export const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0, O, 1, I or L, which look alike
// An invite code as people type it: any case, with or without the dash, or the whole link.
export const readCode = (text) => {
  const s = (String(text).match(/[?&]join=([^&\s]+)/)?.[1] || String(text)).toUpperCase().replace(/[\s-]/g, '');
  return s.length === 8 && [...s].every((c) => CODE_LETTERS.includes(c)) ? s : null;
};
export const arrival = { round: null, group: null };
{
  const q = new URLSearchParams(location.search), ok = (k, re) => { const v = q.get(k); return v && re.test(v) ? v : null; };
  const join = readCode(q.get('join') || ''), invite = ok('invite', /^[A-Za-z0-9_-]{16,64}$/), group = ok('group', /^[A-Za-z0-9_-]{1,40}$/);
  if (q.get('round')) Object.assign(arrival, { round: q.get('round'), group });
  else if (join || invite || group) localStorage.setItem('invite', JSON.stringify(join ? { join } : { invite, group }));
  const mine = ['round', 'join', 'invite', 'group'].filter((k) => q.has(k));
  mine.forEach((k) => q.delete(k)); // anything else is Firebase's, from an emailed sign-in link
  if (mine.length) history.replaceState(null, '', location.pathname + (q.size ? '?' + q : ''));
}
export const waitingInvite = () => { try { return JSON.parse(localStorage.getItem('invite')); } catch { return null; } };
export const dropInvite = () => localStorage.removeItem('invite');
// For the links in emails we send, which may open in a different browser than the one the invite is waiting in.
export const inviteQuery = () => { const v = Object.entries(waitingInvite() || {}).filter((x) => x[1]); return v.length ? '?' + new URLSearchParams(v) : ''; };

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- Tiny DOM helper (never uses innerHTML, so names can't inject code) ----------
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}
export const svgIcon = (d, cls) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  if (cls) s.setAttribute('class', cls);
  s.setAttribute('width', '18'); s.setAttribute('height', '18'); s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2');
  s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); s.append(p);
  return s;
};

// ---------- State ----------
export const TEES = ['Black', 'Blue', 'White', 'Gold', 'Red'];
export const TEE_COLOR = { Black: '#1B1B1B', Blue: '#2B5FAA', White: '#FFFFFF', Gold: '#C9A227', Red: '#B3261E', Silver: '#B4BAC0', Ivory: '#EFE6CC', Green: '#2E7D4F', Yellow: '#E3C53A', Orange: '#D9772B' };
export const STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', DC: 'District of Columbia' };
export const S = {
  user: null, groupId: null, settings: undefined, members: {}, membersLoaded: false, courses: {}, rounds: [], signups: {}, maybes: {}, outs: {}, scores: {}, cards: {}, standings: null, allRounds: null, guests: {}, past: null, gate: {}, person: null, groupNames: {}, deleted: {}, leaving: false, joinCode: undefined, invites: [], linkInvites: [], feedback: [], myInvite: undefined, claiming: false,
  screen: 'rounds', params: {}, history: [], pick: null, rosterOpen: {}, installPrompt: null,
  maps: {}, mapLoading: {}, mapBusy: {}, mine: {}, mineLoading: {}, satState: {},
  gps: { watch: null, on: false, pos: null, listeners: new Set() }
};
const FORM_SCREENS = new Set(['scores', 'feedback', 'editGolfer', 'profile', 'editRound', 'editCourse', 'guest', 'pending', 'joinGroup', 'createGroup', 'hole']);
// The admins' group pages with text boxes are protected too; feedback updates live.
export const isFormScreen = () => FORM_SCREENS.has(S.screen) || (S.screen === 'organizers' && ['invites', 'roles', 'settings', 'group', 'delete'].includes(S.params.section));

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installPrompt = e; });

// ---------- Helpers ----------
export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
export const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const me = () => S.members[S.user?.uid];
// Three roles, which admins set on the Group tab:
//  - Admins run the group (golfers, invites, courses, settings) and every round. They're listed by email in
//    organizers on the group (S.settings; the name is from before there were roles), and need that email confirmed.
//  - Organizers (settings.roundOrganizers) can post rounds, and run the rounds they post or are added to. They're
//    listed by uid, or by email when they were given the role before they joined (it needs that email confirmed).
//  - Members are everyone else. The database rules check all of this too.
export const listedAdmin = () => !!(S.user && S.settings && (S.settings.organizers || []).includes((S.user.email || '').toLowerCase()));
export const isAdmin = () => listedAdmin() && !!S.user.emailVerified;
// Course facts are shared by every group in courseLibrary, but only the group that added one can change it:
// its admins, or the organizer who added it (by).
export const ownsCourse = (c) => c.group === S.groupId && (isAdmin() || (canPost() && c.by === S.user.uid));
export const roleOf = (uid) => {
  const m = S.members[uid];
  if (!m) return 'member';
  const orgs = S.settings?.roundOrganizers || [];
  return m.email && (S.settings?.organizers || []).includes(m.email) ? 'admin' : orgs.includes(uid) || (m.email && orgs.includes(m.email)) ? 'organizer' : 'member';
};
export const canPost = () => {
  const orgs = S.settings?.roundOrganizers || [], u = S.user;
  return isAdmin() || !!u && (orgs.includes(u.uid) || (!!u.emailVerified && !!u.email && orgs.includes(u.email.toLowerCase())));
};
// Who runs a round: whoever posted it, unless others were added or it was handed over.
export const organizersOf = (r) => r.organizers || (r.createdBy ? [r.createdBy] : []);
export const runsRound = (r) => isAdmin() || (canPost() && organizersOf(r).includes(S.user.uid));
// Guests are sign-ups whose id starts with "guest_"; their name and handicap live on the sign-up itself.
export const isGuest = (uid) => String(uid).startsWith('guest_');
// Golfers an organizer added by hand (no login yet) have ids starting with "m_".
export const isRoster = (uid) => String(uid).startsWith('m_');
// Past rounds outlive the people in them. settings.former remembers golfers who left ({ name }) and hand-added
// golfers who now have their own login ({ name, now: their login }).
export const nowIs = (uid) => (S.members[uid] ? uid : S.settings?.former?.[uid]?.now || uid);
export const nameOf = (uid) => S.members[nowIs(uid)]?.name || S.guests[uid]?.name || S.settings?.former?.[nowIs(uid)]?.name || S.settings?.former?.[uid]?.name || 'Someone';
export const firstOf = (uid) => nameOf(uid).split(' ')[0];
export const hcpRaw = (uid) => (isGuest(uid) ? S.guests[uid]?.handicap : S.members[uid]?.handicap) ?? '';
export const hcpOf = (uid) => { const v = parseFloat(hcpRaw(uid)); return isNaN(v) ? 20 : v; };
// Handicaps always show with one decimal (14.0, 9.5), or a dash when nobody entered one.
const fmtNum = (v) => { const n = parseFloat(v); return isNaN(n) ? '–' : n.toFixed(1); };
export const fmtHcp = (uid) => fmtNum(hcpRaw(uid));
// Who a golfer likes to play with: up to 3 people (older profiles saved just one, as partner).
export const partnersOf = (m) => (Array.isArray(m?.partners) ? m.partners : m?.partner ? [m.partner] : []);
export const initialsOf = (uid) => nameOf(uid).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
// Soft background + darker text pairs, so each golfer's initials get their own steady color.
const AVATAR_COLORS = [['#DCEBE0', '#1F5A3E'], ['#E8E1F2', '#4F3B7A'], ['#FCE6D4', '#8A4512'], ['#DDE9F6', '#234E7A'], ['#F6DEDF', '#8A2C33'], ['#EFE7CF', '#6B5410'], ['#D9EEEC', '#1D5E58']];
// Up to four faces in an overlapping row, then "+N".
export const faces = (uids) => h('span', { class: 'faces', 'aria-hidden': 'true' }, uids.slice(0, 4).map((u) => avatar(u, 'sm')), uids.length > 4 ? h('span', { class: 'avatar sm more' }, '+' + (uids.length - 4)) : null);
// A member's photo, or their initials in a circle. Photos are small JPEG thumbnails stored on the member's profile.
export function avatar(uid, size) {
  const cls = 'avatar' + (size ? ' ' + size : '');
  uid = nowIs(uid);
  const photo = S.members[uid]?.photo;
  if (photo) return h('img', { class: cls, src: photo, alt: '' });
  const [bg, fg] = AVATAR_COLORS[[...String(uid)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7) % AVATAR_COLORS.length];
  return h('span', { class: cls, style: 'background:' + bg + ';color:' + fg, 'aria-hidden': 'true' }, initialsOf(uid));
}
// Shrink a picked photo to a 160x160 center-cropped JPEG (about 10 KB) so it fits on the profile for free.
export function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const n = 160, c = document.createElement('canvas'); c.width = n; c.height = n;
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, n, n);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Couldn't read that photo. Try a different one.")); };
    img.src = url;
  });
}
export const teeOf = (uid) => S.members[uid]?.tee || S.guests[uid]?.tee || 'White';
export const todayStr = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
export const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const fmtDay = (s, opts) => parseDay(s).toLocaleDateString('en-US', opts || { weekday: 'short', month: 'short', day: 'numeric' });
// One time style everywhere: "8:20 am", "6:00 pm".
export const fmtTime = (t) => { const [hh, mm] = t.split(':').map(Number); const ap = hh >= 12 ? 'pm' : 'am'; return ((hh + 11) % 12 + 1) + ':' + String(mm).padStart(2, '0') + ' ' + ap; };
const fmtClock = (d) => fmtTime(d.getHours() + ':' + d.getMinutes());
// "Monday at 6:00 pm (in 2 days)". Dates more than a week away also get the month and day.
export function fmtDeadline(ts) {
  if (!ts) return '';
  const d = ts.toDate(), now = new Date();
  const midnight = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(d) - midnight(now)) / 864e5);
  const day = days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday'
    : d.toLocaleDateString('en-US', Math.abs(days) < 7 ? { weekday: 'long' } : { weekday: 'long', month: 'short', day: 'numeric' });
  let when = day + ' at ' + fmtClock(d);
  if (d > now) {
    const hrs = (d - now) / 36e5;
    const rel = hrs < 1 ? 'in ' + Math.max(1, Math.round(hrs * 60)) + ' min' : hrs < 24 ? 'in ' + Math.round(hrs) + (Math.round(hrs) === 1 ? ' hour' : ' hours') : days >= 2 ? 'in ' + days + ' days' : '';
    if (rel) when += ' (' + rel + ')';
  }
  return when;
}
export const isClosed = (r) => r.deadline && r.deadline.toDate() <= new Date();
export const courseName = (id) => S.courses[id]?.name || 'Course TBD';
export const digits = (p) => (p || '').replace(/[^\d+]/g, '');

// Messages stay up long enough to read (longer ones longer), and a tap anywhere on them closes them.
// An optional action button (like Undo) runs once and closes the message.
export function hideToast() { document.getElementById('toast').style.display = 'none'; clearTimeout(toast._t); }
export function toast(msg, action) {
  const t = document.getElementById('toast');
  const hide = hideToast;
  t.replaceChildren(h('span', { class: 'msg' }, msg));
  if (action) t.append(h('button', { onClick: (e) => { e.stopPropagation(); hide(); action.run(); } }, action.label));
  t.onclick = hide;
  t.style.display = 'flex';
  clearTimeout(toast._t); toast._t = setTimeout(hide, Math.min(10000, Math.max(5500, msg.length * 70)) + (action ? 3000 : 0));
}
// A simple menu that slides up from the bottom. items: [{ label, run, cls }] or null for a gap.
// body (optional) is text to read instead of, or above, the buttons.
export function sheet(title, items, body) {
  const opener = document.activeElement;
  const close = () => { bg.remove(); document.removeEventListener('keydown', onKey); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const bg = h('div', { class: 'sheet-bg', onClick: (e) => { if (e.target === bg) close(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'title', tabindex: '-1' }, title),
      body ? h('div', { class: 'card' }, body) : null,
      items.map((it) => it ? h('button', { class: 'btn ' + (it.cls || 'ghost'), onClick: () => { close(); it.run(); } }, it.label) : h('div', { style: 'height:10px' })),
      h('button', { class: 'btn quiet', onClick: close }, body ? 'Close' : 'Cancel')));
  document.body.append(bg);
  document.addEventListener('keydown', onKey);
  // Move screen reader focus into the menu, so it reads the menu's title first.
  bg.querySelector('.title').focus({ preventScroll: true });
}
export async function safely(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); }
  catch (e) { console.error(e); toast(friendlyError(e)); }
}
export function friendlyError(e) {
  const c = e?.code || '';
  if (c.includes('permission-denied')) return "That isn't allowed. Sign-ups may be closed, or only the organizer or an admin can do this.";
  if (c.includes('wrong-password') || c.includes('invalid-credential')) return 'That email and password don\'t match.';
  if (c.includes('user-not-found')) return 'No account with that email. Tap "Create account".';
  if (c.includes('email-already-in-use')) return 'That email already has an account. Tap "Sign in" instead.';
  if (c.includes('weak-password')) return 'Use a password with at least 6 characters.';
  if (c.includes('invalid-email')) return 'That email doesn\'t look right.';
  if (c.includes('operation-not-allowed')) return "Email sign-in links aren't turned on yet. Use a password for now.";
  if (c.includes('invalid-action-code') || c.includes('expired-action-code')) return 'That sign-in link expired or was already used. Send yourself a new one.';
  if (c.includes('network')) return 'No connection. Try again in a moment.';
  return 'Something went wrong. Please try again.';
}
// Hidden for now: the Apple Calendar button doesn't work from the Home Screen app on iPhone.
export const SHOW_CALENDAR = false;
