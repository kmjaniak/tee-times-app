// Tee Times: a golf group app. Plain JavaScript, no build step.
import { firebaseConfig } from './config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  sendPasswordResetEmail, signOut, sendEmailVerification, reload,
  sendSignInLinkToEmail, isSignInWithEmailLink, signInWithEmailLink
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, collection, doc, onSnapshot, setDoc, updateDoc, deleteDoc, addDoc, getDocs,
  serverTimestamp, query, where, orderBy, limit, Timestamp, writeBatch, deleteField, getDoc
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { balancedGroups, keepPartnersTogether, splitSignups, computeGroups, partnerPairsFor } from './logic.js';

// ---------- Setup check ----------
const app = document.getElementById('app');
if (!firebaseConfig.apiKey || firebaseConfig.apiKey.includes('PASTE')) {
  app.replaceChildren(h('main', null,
    h('div', { class: 'brand' }, h('img', { src: 'icons/icon-192.png', alt: '' }), h('h1', null, 'Almost there')),
    h('div', { class: 'card' }, h('div', null, 'This app is not connected to Firebase yet. Open config.js and paste your Firebase settings (Step 3 in the setup guide).'))));
  throw new Error('Firebase config missing');
}

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);

// Invite links look like ...?invite=CODE. Keep the code until this person signs up, then tidy the address bar.
{
  const code = new URLSearchParams(location.search).get('invite');
  if (code && /^[A-Za-z0-9_-]{16,64}$/.test(code)) localStorage.setItem('inviteCode', code);
  if (code) history.replaceState(null, '', location.pathname);
}
const inviteCode = () => localStorage.getItem('inviteCode');
// Tapping a phone alert opens ...?round=ID, which goes straight to that round once everything has loaded.
let openRound = new URLSearchParams(location.search).get('round');
if (openRound) history.replaceState(null, '', location.pathname);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- Tiny DOM helper (never uses innerHTML, so names can't inject code) ----------
function h(tag, props, ...kids) {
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
const svgIcon = (d, cls) => {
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
const TEES = ['Black', 'Blue', 'White', 'Gold', 'Red'];
const TEE_COLOR = { Black: '#1B1B1B', Blue: '#2B5FAA', White: '#FFFFFF', Gold: '#C9A227', Red: '#B3261E' };
const S = {
  user: null, settings: undefined, members: {}, membersLoaded: false, courses: {}, rounds: [], signups: {}, maybes: {}, scores: {}, standings: null, guests: {}, past: null, gate: {}, requests: [], myRequest: undefined, invites: [], linkInvites: [], feedback: [], myInvite: undefined, claiming: false,
  screen: 'rounds', params: {}, history: [], pick: null, installPrompt: null,
  maps: {}, mapLoading: {}, mapBusy: {}, mine: {}, mineLoading: {}, satState: {},
  gps: { watch: null, on: false, pos: null, listeners: new Set() }
};
let unsubs = [], signupUnsubs = {}, maybeUnsubs = {};
const FORM_SCREENS = new Set(['scores', 'feedback', 'editGolfer', 'profile', 'editRound', 'editCourse', 'setup', 'guest', 'pending', 'hole']);
// Organizer tools pages with text boxes are protected too; the menu, requests and golfer list update live.
const isFormScreen = () => FORM_SCREENS.has(S.screen) || (S.screen === 'organizers' && ['invites', 'organizers', 'settings'].includes(S.params.section));

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installPrompt = e; });

// ---------- Helpers ----------
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const me = () => S.members[S.user?.uid];
// Listed as an organizer by email. The powers also need that email confirmed (the database rules check both).
const listedOrganizer = () => !!(S.user && S.settings && (S.settings.organizers || []).includes((S.user.email || '').toLowerCase()));
const isOrganizer = () => listedOrganizer() && !!S.user.emailVerified;
// Guests are sign-ups whose id starts with "guest_"; their name and handicap live on the sign-up itself.
const isGuest = (uid) => String(uid).startsWith('guest_');
// Golfers an organizer added by hand (no login yet) have ids starting with "m_".
const isRoster = (uid) => String(uid).startsWith('m_');
const nameOf = (uid) => S.members[uid]?.name || S.guests[uid]?.name || 'Someone';
const firstOf = (uid) => nameOf(uid).split(' ')[0];
const hcpRaw = (uid) => (isGuest(uid) ? S.guests[uid]?.handicap : S.members[uid]?.handicap) ?? '';
const hcpOf = (uid) => { const v = parseFloat(hcpRaw(uid)); return isNaN(v) ? 20 : v; };
// Handicaps always show with one decimal (14.0, 9.5), or a dash when nobody entered one.
const fmtNum = (v) => { const n = parseFloat(v); return isNaN(n) ? '–' : n.toFixed(1); };
const fmtHcp = (uid) => fmtNum(hcpRaw(uid));
const initialsOf = (uid) => nameOf(uid).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
// Soft background + darker text pairs, so each golfer's initials get their own steady color.
const AVATAR_COLORS = [['#DCEBE0', '#1F5A3E'], ['#E8E1F2', '#4F3B7A'], ['#FCE6D4', '#8A4512'], ['#DDE9F6', '#234E7A'], ['#F6DEDF', '#8A2C33'], ['#EFE7CF', '#6B5410'], ['#D9EEEC', '#1D5E58']];
// Up to four faces in an overlapping row, then "+N".
const faces = (uids) => h('span', { class: 'faces', 'aria-hidden': 'true' }, uids.slice(0, 4).map((u) => avatar(u, 'sm')), uids.length > 4 ? h('span', { class: 'avatar sm more' }, '+' + (uids.length - 4)) : null);
// A member's photo, or their initials in a circle. Photos are small JPEG thumbnails stored on the member's profile.
function avatar(uid, size) {
  const cls = 'avatar' + (size ? ' ' + size : '');
  const photo = S.members[uid]?.photo;
  if (photo) return h('img', { class: cls, src: photo, alt: '' });
  const [bg, fg] = AVATAR_COLORS[[...String(uid)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7) % AVATAR_COLORS.length];
  return h('span', { class: cls, style: 'background:' + bg + ';color:' + fg, 'aria-hidden': 'true' }, initialsOf(uid));
}
// Shrink a picked photo to a 160x160 center-cropped JPEG (about 10 KB) so it fits on the profile for free.
function shrinkPhoto(file) {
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
const teeOf = (uid) => S.members[uid]?.tee || S.guests[uid]?.tee || 'White';
const todayStr = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDay = (s, opts) => parseDay(s).toLocaleDateString('en-US', opts || { weekday: 'short', month: 'short', day: 'numeric' });
// One time style everywhere: "8:20 am", "6:00 pm".
const fmtTime = (t) => { const [hh, mm] = t.split(':').map(Number); const ap = hh >= 12 ? 'pm' : 'am'; return ((hh + 11) % 12 + 1) + ':' + String(mm).padStart(2, '0') + ' ' + ap; };
const fmtClock = (d) => fmtTime(d.getHours() + ':' + d.getMinutes());
// "Monday at 6:00 pm (in 2 days)". Dates more than a week away also get the month and day.
function fmtDeadline(ts) {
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
const isClosed = (r) => r.deadline && r.deadline.toDate() <= new Date();
const courseName = (id) => S.courses[id]?.name || 'Course TBD';
const digits = (p) => (p || '').replace(/[^\d+]/g, '');

// Messages stay up long enough to read (longer ones longer), and a tap anywhere on them closes them.
// An optional action button (like Undo) runs once and closes the message.
function toast(msg, action) {
  const t = document.getElementById('toast');
  const hide = () => { t.style.display = 'none'; clearTimeout(toast._t); };
  t.replaceChildren(h('span', { class: 'msg' }, msg));
  if (action) t.append(h('button', { onClick: (e) => { e.stopPropagation(); hide(); action.run(); } }, action.label));
  t.onclick = hide;
  t.style.display = 'flex';
  clearTimeout(toast._t); toast._t = setTimeout(hide, Math.min(10000, Math.max(5500, msg.length * 70)) + (action ? 3000 : 0));
}
// A simple menu that slides up from the bottom. items: [{ label, run, cls }] or null for a gap.
function sheet(title, items) {
  const close = () => bg.remove();
  const bg = h('div', { class: 'sheet-bg', onClick: (e) => { if (e.target === bg) close(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-label': title },
      h('div', { class: 'title' }, title),
      items.map((it) => it ? h('button', { class: 'btn ' + (it.cls || 'ghost'), onClick: () => { close(); it.run(); } }, it.label) : h('div', { style: 'height:10px' })),
      h('button', { class: 'btn quiet', onClick: close }, 'Cancel')));
  document.body.append(bg);
}
async function safely(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); }
  catch (e) { console.error(e); toast(friendlyError(e)); }
}
function friendlyError(e) {
  const c = e?.code || '';
  if (c.includes('permission-denied')) return "That isn't allowed. Sign-ups may be closed, or only organizers can do this.";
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

function go(screen, params = {}) {
  S.history.push({ screen: S.screen, params: S.params });
  S.screen = screen; S.params = params; S.pick = null;
  render(true); window.scrollTo(0, 0);
}
function back() {
  const prev = S.history.pop() || { screen: 'rounds', params: {} };
  S.screen = prev.screen; S.params = prev.params; S.pick = null;
  render(true); window.scrollTo(0, 0);
}
function tab(screen) { S.history = []; S.screen = screen; S.params = {}; S.pick = null; render(true); window.scrollTo(0, 0); }

// ---------- Data subscriptions ----------
// New accounts can't see the group (members, phone numbers, rounds) until an organizer approves them.
// Approved = an organizer, or has an access/{uid} doc (approved by an organizer), or already had a
// member profile before invites existed. The Firestore rules enforce the same thing.
const denied = (e) => String(e?.code).includes('permission-denied');
onAuthStateChanged(auth, (user) => {
  unsubs.forEach((u) => u()); unsubs = [];
  Object.values(signupUnsubs).forEach((u) => u()); signupUnsubs = {};
  Object.values(maybeUnsubs).forEach((u) => u()); maybeUnsubs = {};
  Object.assign(S, { user, settings: undefined, members: {}, membersLoaded: false, courses: {}, rounds: [], roundsLoaded: false, signups: {}, maybes: {}, scores: {}, standings: null, guests: {}, past: null, history: [], screen: 'rounds', params: {},
    gate: { access: undefined, self: undefined, settingsDenied: false, started: false }, requests: [], myRequest: undefined, invites: [], linkInvites: [], feedback: [], myInvite: undefined, claiming: false });
  if (!user) { render(true); return; }
  render(true);
  watchSettings();
  // Wait for the server to confirm a new approval before loading the group, or those reads get refused.
  unsubs.push(onSnapshot(doc(db, 'access', user.uid), { includeMetadataChanges: true }, (snap) => { if (snap.metadata.hasPendingWrites) return; S.gate.access = snap.exists(); checkGate(); }, () => { S.gate.access = false; checkGate(); }));
  unsubs.push(onSnapshot(doc(db, 'members', user.uid), (snap) => { S.gate.self = snap.exists(); checkGate(); }, () => { S.gate.self = false; checkGate(); }));
  unsubs.push(onSnapshot(doc(db, 'requests', user.uid), (snap) => { S.myRequest = snap.exists() ? snap.data() : null; render(); }, () => { S.myRequest = null; render(); }));
  if (user.email) unsubs.push(onSnapshot(doc(db, 'invites', user.email.toLowerCase()), (snap) => { S.myInvite = snap.exists() ? snap.data() : null; checkGate(); }, () => { S.myInvite = null; checkGate(); }));
  else S.myInvite = null;
});
// An organizer invited this email: once the email is verified, the app approves itself (the rules check both).
let inviteClaimed = false;
async function claimInvite() {
  const u = auth.currentUser;
  if (!u || !S.myInvite || S.gate.started) return;
  if (!u.emailVerified) {
    const k = 'verifySent:' + u.uid;
    if (!sessionStorage.getItem(k)) { sessionStorage.setItem(k, '1'); try { await sendWithReturn((o) => sendEmailVerification(u, o)); } catch (e) { console.error(e); } }
    return;
  }
  if (inviteClaimed) return;
  inviteClaimed = true;
  try { await setDoc(doc(db, 'access', u.uid), { via: 'invite', at: serverTimestamp() }); }
  catch (e) { inviteClaimed = false; console.error(e); toast(friendlyError(e)); }
}
// Someone opened an invite link: mark that invite used and approve this account in one go (the rules check both).
async function claimLinkInvite() {
  const u = auth.currentUser, code = inviteCode();
  if (!u || !code || S.claiming || S.gate.started) return;
  S.claiming = true; render(true);
  try {
    const b = writeBatch(db);
    b.update(doc(db, 'linkInvites', code), { usedBy: u.uid, usedAt: serverTimestamp() });
    b.set(doc(db, 'access', u.uid), { via: 'link', code, at: serverTimestamp() });
    await b.commit();
    localStorage.removeItem('inviteCode');
  } catch (e) {
    console.error(e);
    localStorage.removeItem('inviteCode');
    S.claiming = false; render(true);
    toast('That invite link was already used or removed. Ask the organizer for a new one, or ask to join below.');
  }
}
// An organizer whose email isn't confirmed yet (a password account) confirms it once to unlock organizer tools.
function confirmOrganizerCard(maybe) {
  return h('div', { class: 'notice', style: 'display:flex;flex-direction:column;gap:10px' },
    maybe ? h('div', null, h('b', null, 'Are you an organizer? '), 'Organizers need to confirm their email first. Tap a link we email to ' + S.user.email + ', then come back.')
      : h('div', null, h('b', null, 'Confirm your email to use organizer tools. '), "You're listed as an organizer. To keep anyone else from using your email, we need you to tap a link we email to " + S.user.email + '.'),
    h('div', { class: 'btns' },
      h('button', { class: 'smallbtn', onClick: () => safely(() => sendWithReturn((o) => sendEmailVerification(auth.currentUser, o)), 'Sent. Check your email (and spam).') }, 'Email me the link'),
      h('button', { class: 'smallbtn solid', onClick: async () => {
        const u = auth.currentUser; await reload(u); await u.getIdToken(true);
        if (u.emailVerified) location.reload(); else toast('Not confirmed yet. Tap the link in the email first.');
      } }, 'I tapped it')));
}
async function recheckVerified() {
  const u = auth.currentUser; if (!u) return;
  await reload(u); await u.getIdToken(true);
  if (!u.emailVerified) { toast("Not verified yet. Tap the link in the email first, then try again."); return; }
  claimInvite();
}
function watchSettings() {
  S.gate.settingsDenied = false;
  // Skip the gate check while our own first save is still on its way, so data loads only once the server has it.
  unsubs.push(onSnapshot(doc(db, 'settings', 'app'), (snap) => {
    S.settings = snap.exists() ? snap.data() : null;
    if (!snap.metadata.hasPendingWrites) checkGate(); else render();
    // The alerts job sends day-before reminders in the group's time zone; an organizer's phone tells it which one.
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (S.settings && !S.settings.timeZone && tz && isOrganizer()) updateDoc(doc(db, 'settings', 'app'), { timeZone: tz }).catch(() => {});
  },
    (e) => { if (denied(e)) { S.gate.settingsDenied = true; checkGate(); } else onErr(e); }));
}
function checkGate() {
  const g = S.gate;
  if (g.started) {
    // An organizer removed this golfer from the group: start over at "Ask to join".
    if (g.access === false && g.self === false && S.settings && !isOrganizer()) { location.reload(); return; }
    render(); return;
  }
  if (g.access === undefined || g.self === undefined || (S.settings === undefined && !g.settingsDenied)) { render(); return; }
  if (S.settings === null) { render(true); return; } // brand-new group: set it up first, then load data
  if (!(g.access || g.self || isOrganizer())) { if (inviteCode()) claimLinkInvite(); else if (S.myInvite) claimInvite(); render(true); return; }
  g.started = true;
  localStorage.removeItem('inviteCode'); // already in the group, so a leftover invite link isn't needed
  if (S.screen === 'pending') S.screen = 'rounds';
  if (g.settingsDenied) watchSettings(); // just approved: settings are readable now
  startData();
  render(true);
}
// "Last opened" on the Group tab: the app notes when you open it, at most every few hours.
function stampSeen() {
  const m = me(); if (!m) return;
  const at = m.seen?.toMillis ? m.seen.toMillis() : 0;
  if (Date.now() - at < 3 * 3600e3) return;
  updateDoc(doc(db, 'members', S.user.uid), { seen: serverTimestamp() }).catch(() => {});
}
function startData() {
  unsubs.push(onSnapshot(collection(db, 'members'), (snap) => {
    const first = !S.membersLoaded; // the first load replaces the "Loading…" screen, even on a form screen
    S.members = {}; snap.forEach((d) => { S.members[d.id] = d.data(); }); S.membersLoaded = true; render(first);
    if (first) stampSeen();
  }, onErr));
  unsubs.push(onSnapshot(collection(db, 'courses'), (snap) => {
    S.courses = {}; snap.forEach((d) => { S.courses[d.id] = { id: d.id, ...d.data() }; }); render();
    Object.values(S.courses).forEach((c) => { if (!c.og) autoMatchCourse(c); }); // fill in tees for courses added before
  }, onErr));
  unsubs.push(onSnapshot(collection(db, 'invites'), (snap) => {
    S.invites = snap.docs.map((d) => ({ email: d.id, ...d.data() })); render();
  }, () => { S.invites = []; }));
  unsubs.push(onSnapshot(collection(db, 'linkInvites'), (snap) => {
    S.linkInvites = snap.docs.map((d) => ({ code: d.id, ...d.data() })); render();
  }, () => { S.linkInvites = []; }));
  unsubs.push(onSnapshot(query(collection(db, 'feedback'), orderBy('at', 'desc')), (snap) => {
    S.feedback = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) })); render();
  }, () => { S.feedback = []; }));
  // Only organizers can read join requests and invites; for everyone else these listeners are refused and ignored.
  unsubs.push(onSnapshot(query(collection(db, 'requests'), orderBy('createdAt')), (snap) => {
    S.requests = snap.docs.map((d) => ({ uid: d.id, ...d.data() })); render();
  }, () => { S.requests = []; }));
  unsubs.push(onSnapshot(query(collection(db, 'rounds'), where('date', '>=', todayStr()), orderBy('date')), (snap) => {
    S.rounds = snap.docs.map((d) => ({ id: d.id, ...d.data() })); S.roundsLoaded = true;
    const ids = new Set(S.rounds.map((r) => r.id));
    for (const id of Object.keys(signupUnsubs)) if (!ids.has(id)) { signupUnsubs[id](); delete signupUnsubs[id]; delete S.signups[id]; }
    for (const id of Object.keys(maybeUnsubs)) if (!ids.has(id)) { maybeUnsubs[id](); delete maybeUnsubs[id]; delete S.maybes[id]; }
    for (const r of S.rounds) if (!maybeUnsubs[r.id]) {
      maybeUnsubs[r.id] = onSnapshot(collection(db, 'rounds', r.id, 'maybes'), (s2) => { S.maybes[r.id] = s2.docs.map((d) => d.id); render(); }, () => { S.maybes[r.id] = []; });
    }
    for (const r of S.rounds) if (!signupUnsubs[r.id]) {
      signupUnsubs[r.id] = onSnapshot(query(collection(db, 'rounds', r.id, 'signups'), orderBy('createdAt')), (s2) => {
        S.signups[r.id] = s2.docs.map((d) => {
          const data = d.data({ serverTimestamps: 'estimate' });
          if (isGuest(d.id)) S.guests[d.id] = { name: data.name, handicap: data.handicap, tee: data.tee, host: data.host, phone: data.phone || '' };
          const t = data.createdAt;
          return { uid: d.id, at: t ? t.toMillis() : Date.now() };
        });
        render();
      }, onErr);
    }
    render();
  }, onErr));
}
function onErr(e) { console.error(e); if (String(e.code).includes('permission-denied')) toast('Check that the Firestore rules from the setup guide are published.'); }

function roundState(r) {
  const spots = (r.teeTimes || []).length * 4;
  const { playing, waiting } = splitSignups(S.signups[r.id] || [], spots);
  const uid = S.user.uid;
  return { spots, playing, waiting, inRound: playing.includes(uid), onWait: waiting.includes(uid), full: playing.length >= spots };
}

// ---------- Render ----------
let lastScreenKey = '';
// "Tees off in 2 days, 4 hours": counted from the round's date and tee time, refreshed every 30 seconds.
function countdownText(date, time) {
  const [y, m, d] = date.split('-').map(Number), [hh, mm] = (time || '08:00').split(':').map(Number);
  const mins = Math.round((new Date(y, m - 1, d, hh, mm) - Date.now()) / 60000);
  if (mins <= 0) return mins > -300 ? 'On the course now' : '';
  const days = Math.floor(mins / 1440), hrs = Math.floor((mins % 1440) / 60), min = mins % 60;
  const part = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  return 'Tees off in ' + (days ? part(days, 'day') + (hrs ? ', ' + part(hrs, 'hour') : '') : hrs ? part(hrs, 'hour') + (min ? ', ' + part(min, 'minute') : '') : part(min, 'minute'));
}
function tickCountdowns() { document.querySelectorAll('[data-countdown]').forEach((el) => { const [d, t] = el.dataset.countdown.split(' '); el.textContent = countdownText(d, t); }); }
setInterval(tickCountdowns, 30000);
function render(force) {
  if (!force && isFormScreen()) return; // don't wipe what someone is typing
  const view = route();
  if (S.screen !== 'hole' && S.gps.watch != null) stopGps();
  app.replaceChildren(...view.flat(Infinity).filter(Boolean));
  // Slide the cards in when you move to another screen, but not when the same screen refreshes with new data.
  const key = S.screen + '|' + (S.params?.id || S.params?.section || S.params?.topic || '');
  if (key !== lastScreenKey) { lastScreenKey = key; app.querySelector('main')?.classList.add('enter'); }
  tickCountdowns();
  setTimeout(autoMergeRoster, 0);
}

function route() {
  if (!S.user && S.linkSignIn === 'working') return [h('div', { class: 'center' }, 'Signing you in…')];
  if (!S.user && S.linkSignIn === 'needEmail') return screenLinkEmail();
  if (!S.user) return screenAuth();
  if (!S.gate.started) {
    const g = S.gate;
    if (g.access === undefined || g.self === undefined || (S.settings === undefined && !g.settingsDenied) || S.myRequest === undefined || S.myInvite === undefined) return [h('div', { class: 'center' }, 'Loading…')];
    if (S.settings === null) { S.screen = 'setup'; return screenSetup(); }
    S.screen = 'pending'; return screenPending();
  }
  if (S.settings === undefined || !S.membersLoaded) return [h('div', { class: 'center' }, 'Loading…')];
  if (S.settings === null) { S.screen = 'setup'; return screenSetup(); }
  if (!me() && S.screen !== 'install') { S.screen = 'profile'; return screenProfile(true); }
  if (openRound && S.roundsLoaded) {
    if (S.rounds.some((x) => x.id === openRound)) { S.history = [{ screen: 'rounds', params: {} }]; S.screen = 'round'; S.params = { id: openRound }; }
    openRound = null;
  }
  switch (S.screen) {
    case 'round': return screenRound();
    case 'editRound': return screenEditRound();
    case 'courses': return screenCourses();
    case 'group': return screenGroup();
    case 'course': return screenCourse();
    case 'editCourse': return screenEditCourse();
    case 'profile': return screenProfile(false);
    case 'organizers': return screenOrganizers();
    case 'guest': return screenGuest();
    case 'editGolfer': return screenEditGolfer();
    case 'pending': return screenRounds();
    case 'install': return screenInstall();
    case 'history': return screenHistory();
    case 'feedback': return screenFeedback();
    case 'help': return screenHelp();
    case 'scores': return screenScores();
    case 'standings': return screenStandings();
    case 'hole': return screenHole();
    default: return screenRounds();
  }
}

function header(kicker, title, withBack, right, cls) {
  return h('header', cls ? { class: cls } : null,
    withBack ? h('button', { class: 'iconbtn', 'aria-label': 'Back', onClick: back }, svgIcon('M15 6l-6 6 6 6')) : null,
    h('div', { class: 'titles' }, h('div', { class: 'kicker' }, kicker), h('h1', null, title)), right || null);
}
// Organizers see a red count on the Profile tab while someone is waiting to be approved or there's new feedback.
function navBar(active) {
  const pending = isOrganizer() ? S.requests.length + S.feedback.filter((f) => !f.done).length : 0;
  const icons = { rounds: 'M6 21V4M6 4h11l-2.5 4L17 12H6', courses: 'M12 21s-7-6.2-7-11a7 7 0 0114 0c0 4.8-7 11-7 11zM12 12.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z', profile: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4.5 21a7.5 7.5 0 0115 0', group: 'M16 20v-1.5a3.5 3.5 0 00-3.5-3.5h-5A3.5 3.5 0 004 18.5V20M10 11.5a3.25 3.25 0 100-6.5 3.25 3.25 0 000 6.5zM20 20v-1.5a3.5 3.5 0 00-2.6-3.38M15.5 5.13a3.25 3.25 0 010 6.24' };
  const item = (key, label) => h('button', { class: active === key ? 'on' : '', onClick: () => tab(key), 'aria-current': active === key ? 'page' : null },
    h('span', { class: 'ind' }, svgIcon(icons[key])), label,
    key === 'profile' && pending ? h('span', { class: 'count', 'aria-label': pending + ' need your attention' }, pending) : null);
  return h('nav', null, h('div', { class: 'inner' }, item('rounds', 'Rounds'), item('courses', 'Courses'), item('group', 'Group'), item('profile', 'Profile')));
}

// Emails from Firebase (password reset, confirm email) get a "Continue" button back to this app.
// If Firebase refuses the return address (site not on its allowed list), send the email without it.
async function sendWithReturn(send) {
  try { await send({ url: location.origin + location.pathname }); }
  catch (e) { if (/continue-uri|unauthorized-domain|invalid-continue/i.test(e?.code || '')) await send(undefined); else throw e; }
}

// ---------- Sign in ----------
// The main way in is "Email me a sign-in link": no password to remember, and you stay signed in.
// Passwords still work. On an iPhone Home Screen app the emailed link opens in Safari instead of the
// app, so there the password form comes first.
const iosHomeScreen = () => isIOS() && isStandalone();
async function sendLink(email) {
  await sendSignInLinkToEmail(auth, email, { url: appUrl(), handleCodeInApp: true });
  localStorage.setItem('signinEmail', email);
}
// Someone tapped the link in their email and landed back here.
async function finishEmailLink(typed) {
  const email = typed || localStorage.getItem('signinEmail');
  if (!email) { S.linkSignIn = 'needEmail'; render(true); return; }
  S.linkSignIn = 'working'; render(true);
  try {
    await signInWithEmailLink(auth, email, location.href);
    localStorage.removeItem('signinEmail');
  } catch (e) { console.error(e); toast(friendlyError(e)); }
  S.linkSignIn = null;
  history.replaceState(null, '', location.pathname);
  if (!auth.currentUser) render(true);
}
setTimeout(() => { if (isSignInWithEmailLink(auth, location.href)) finishEmailLink(); }, 0);
function screenLinkEmail() {
  const email = h('input', { type: 'email', autocomplete: 'email', inputmode: 'email', placeholder: 'you@example.com' });
  return [h('main', { style: 'padding-top: calc(env(safe-area-inset-top) + 24px)' },
    h('div', { class: 'brand' }, h('img', { src: 'icons/icon-192.png', alt: '' }), h('h1', null, 'One more step')),
    h('form', { class: 'card', onSubmit: (e) => { e.preventDefault(); if (email.value.trim()) finishEmailLink(email.value.trim()); } },
      h('div', null, 'You opened the sign-in link on a different phone or browser. Type your email again to finish signing in.'),
      h('label', null, 'Email', email),
      h('button', { class: 'btn', type: 'submit' }, 'Sign in'),
      h('button', { class: 'linkbtn', type: 'button', onClick: () => { S.linkSignIn = null; history.replaceState(null, '', location.pathname); render(true); } }, 'Cancel')))];
}
function screenAuth() {
  const invited = !!inviteCode();
  let mode = iosHomeScreen() ? (invited ? 'signup' : 'signin') : 'link';
  const email = h('input', { type: 'email', autocomplete: 'email', inputmode: 'email', placeholder: 'you@example.com' });
  const pass = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'At least 6 characters' });
  const err = h('div', { class: 'err', role: 'alert' });
  const form = h('form', { class: 'card' });
  const draw = () => {
    err.textContent = '';
    if (mode === 'sent') {
      form.replaceChildren(
        h('div', { class: 'title' }, 'Check your email'),
        h('div', null, 'We sent a sign-in link to ' + email.value.trim() + '. Open the email on this phone and tap the link. It may take a minute, and it can land in spam.'),
        h('button', { class: 'linkbtn', type: 'button', onClick: () => { mode = 'link'; draw(); } }, 'Use a different email'));
      return;
    }
    const submit = h('button', { class: 'btn', type: 'submit' }, mode === 'link' ? 'Email me a sign-in link' : mode === 'signin' ? 'Sign in' : 'Create account');
    pass.autocomplete = mode === 'signin' ? 'current-password' : 'new-password';
    const linkBtn = (label, m) => h('button', { class: 'linkbtn', type: 'button', onClick: () => { mode = m; draw(); } }, label);
    form.replaceChildren(...[
      invited ? h('div', { style: 'font-weight:600' }, "You're invited! Sign in with your email to join.") : null,
      h('label', null, 'Email', email),
      mode === 'link' ? h('div', { class: 'muted small' }, iosHomeScreen()
        ? 'The link opens in Safari, not in this Home Screen app. To sign in here, use a password instead.'
        : "No password needed. We'll email you a link, and you stay signed in after you tap it.") : h('label', null, 'Password', pass),
      err, submit,
      mode === 'link' ? linkBtn('Use a password instead', 'signin') : null,
      mode === 'signin' ? linkBtn('New here? Create account', 'signup') : null,
      mode === 'signup' ? linkBtn('Already have an account? Sign in', 'signin') : null,
      mode === 'signin' ? h('button', { class: 'linkbtn', type: 'button', onClick: forgot }, 'Forgot password?') : null,
      mode !== 'link' ? linkBtn('Email me a sign-in link instead', 'link') : null].filter(Boolean));
    form.onsubmit = async (e) => {
      e.preventDefault(); err.textContent = ''; submit.disabled = true;
      const em = email.value.trim();
      if (!em) { err.textContent = 'Type your email first.'; submit.disabled = false; return; }
      try {
        if (mode === 'link') { await sendLink(em); mode = 'sent'; draw(); return; }
        if (mode === 'signin') await signInWithEmailAndPassword(auth, em, pass.value);
        else await createUserWithEmailAndPassword(auth, em, pass.value);
      } catch (e2) {
        err.textContent = friendlyError(e2); submit.disabled = false;
        if (String(e2?.code).includes('operation-not-allowed') && mode === 'link') { mode = 'signin'; const keep = err.textContent; draw(); err.textContent = keep; }
      }
    };
  };
  async function forgot() {
    if (!email.value) { err.textContent = 'Type your email first, then tap "Forgot password?"'; return; }
    try { await sendWithReturn((o) => sendPasswordResetEmail(auth, email.value.trim(), o)); toast('If there\'s an account for that email, a reset link is on its way. Check spam too.'); }
    catch (e) { err.textContent = friendlyError(e); }
  }
  draw();
  return [h('main', { style: 'padding-top: calc(env(safe-area-inset-top) + 24px)' },
    h('div', { class: 'brand' }, h('img', { src: 'icons/icon-192.png', alt: '' }), h('h1', null, 'Tee Times'),
      h('div', { class: 'muted' }, "See who's playing, sign up in one tap, and get your foursome.")),
    form,
    !isStandalone() ? h('button', { class: 'btn ghost', onClick: () => { S.screen = 'install'; app.replaceChildren(...screenInstall(true)); } }, 'How to add this app to your Home Screen') : null)];
}

// ---------- First-time group setup ----------
function screenSetup() {
  const name = h('input', { placeholder: 'The Saturday Group', value: '' });
  return [header('Welcome', 'Set up your group'), h('main', null,
    h('div', { class: 'card' },
      h('div', null, "You're the first one here, so you'll be the group's organizer. You can add more organizers later."),
      h('label', null, 'Group name', name),
      h('button', { class: 'btn', onClick: () => safely(async () => {
        await setDoc(doc(db, 'settings', 'app'), { groupName: name.value.trim() || 'Our golf group', organizers: [S.user.email.toLowerCase()] });
        S.screen = 'profile'; checkGate(); render(true);
      }) }, 'Create group')))];
}

// ---------- Waiting to join ----------
function screenPending() {
  if (S.claiming) return [header("You're invited", 'Setting things up…'), h('main', null,
    h('div', { class: 'card' }, h('div', null, 'One moment while we open the group for you.')))];
  if (S.myInvite) {
    const verified = auth.currentUser?.emailVerified;
    return [header("You're invited", verified ? 'Setting things up…' : 'Check your email'), h('main', null,
      h('div', { class: 'card' },
        verified ? h('div', null, 'One moment while we open the group for you.')
          : h('div', null, 'An organizer invited ' + (S.user.email || 'you') + '. We sent a link to that address. Tap it to confirm it\'s yours, then come back here.'),
        verified ? null : h('button', { class: 'btn', onClick: () => recheckVerified() }, "I've tapped the link"),
        verified ? null : h('button', { class: 'linkbtn', onClick: () => safely(() => sendWithReturn((o) => sendEmailVerification(auth.currentUser, o)), 'Sent another link.') }, 'Send the link again')),
      h('button', { class: 'btn quiet', onClick: () => signOut(auth) }, 'Sign out'))];
  }
  if (S.myRequest) return [header('Almost there', 'Waiting for approval'), h('main', null,
    h('div', { class: 'card' },
      h('div', null, 'Thanks, ' + (S.myRequest.name || 'golfer') + '! An organizer needs to approve you before you can see the group. This page opens up by itself once they do.'),
      h('div', { class: 'muted small' }, 'Signed in as ' + (S.user.email || ''))),
    h('button', { class: 'btn quiet', onClick: () => signOut(auth) }, 'Sign out'))];
  const name = h('input', { autocomplete: 'name', placeholder: 'First and last name' });
  return [header('Welcome', 'Ask to join the group'), h('main', null,
    h('div', { class: 'card' },
      h('div', null, "To keep everyone's phone numbers private, an organizer approves each new golfer. Tell them who you are."),
      h('label', null, 'Your name', name),
      h('button', { class: 'btn', onClick: () => {
        const n = name.value.trim();
        if (!n) { toast('Type your name so the organizer knows who you are.'); return; }
        safely(async () => {
          await setDoc(doc(db, 'requests', S.user.uid), { name: n, email: (S.user.email || '').toLowerCase(), createdAt: serverTimestamp() });
          render(true);
        }, 'Sent. An organizer will approve you soon.');
      } }, 'Ask to join'),
      h('div', { class: 'muted small' }, 'Signed in as ' + (S.user.email || ''))),
    // An organizer on a password account that isn't confirmed yet lands here until they confirm their email.
    S.user.emailVerified ? null : confirmOrganizerCard(true),
    h('button', { class: 'btn quiet', onClick: () => signOut(auth) }, 'Sign out'))];
}
async function approveRequest(rq) {
  await safely(async () => {
    const b = writeBatch(db);
    b.set(doc(db, 'access', rq.uid), { approvedBy: S.user.uid, approvedAt: serverTimestamp() });
    b.delete(doc(db, 'requests', rq.uid));
    await b.commit();
    render(true);
  }, (rq.name || 'They') + ' can now sign in and see the group.');
}
async function declineRequest(rq) {
  if (!confirm('Decline ' + (rq.name || 'this request') + '? They won\'t see anything in the app.')) return;
  await safely(async () => { await deleteDoc(doc(db, 'requests', rq.uid)); render(true); }, 'Request declined.');
}
function requestsSection() {
  if (!isOrganizer()) return null;
  if (!S.requests.length) return h('div', { class: 'card' }, h('div', { class: 'muted' }, "Nobody is waiting. When someone without an invite asks to join, they'll show up here."));
  return h('div', { class: 'list' }, S.requests.map((rq) => h('div', { class: 'row', style: 'flex-wrap:wrap' },
    h('div', { class: 'grow', style: 'min-width:60%' }, h('div', { style: 'font-weight:600' }, rq.name || 'Someone'), h('div', { class: 'muted small' }, rq.email || '')),
    h('div', { style: 'display:flex;gap:16px' },
      h('button', { class: 'smallbtn solid', onClick: () => approveRequest(rq) }, 'Approve'),
      h('button', { class: 'smallbtn red', onClick: () => declineRequest(rq) }, 'Decline')))));
}

// Organizers invite people ahead of time, by email or by cell number.
//  - Email: they get straight in after signing up with that email and confirming it.
//  - Cell: the app makes a one-time invite link to text them; they sign up with any email.
// Phone numbers here are only readable by organizers.
const appUrl = () => location.origin + location.pathname;
const groupName = () => S.settings.groupName || 'our golf group';
function inviteText(email) {
  return "You're invited to " + groupName() + ' on Tee Times. Create an account with ' + email + ' here: ' + appUrl();
}
function linkText(code) {
  return "You're invited to " + groupName() + ' on Tee Times. Tap this link and create an account (it only works once): ' + appUrl() + '?invite=' + code;
}
async function shareText(text) {
  try {
    if (navigator.share) { await navigator.share({ text }); return; }
    await navigator.clipboard.writeText(text); toast('Invite copied. Paste it into a text or email.');
  } catch (e) { if (e?.name !== 'AbortError') toast("Couldn't share on this phone."); }
}
const shareInvite = (email) => shareText(inviteText(email));
function textInvite(iv) {
  const num = (iv.phone || '').replace(/[^\d+]/g, '');
  const body = encodeURIComponent(linkText(iv.code));
  if (!num) { shareText(linkText(iv.code)); return; }
  location.href = isIOS() ? 'sms:/open?addresses=' + num + '&body=' + body : 'sms:' + num + '?body=' + body;
}
function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
// One email to everyone invited by email who hasn't joined, with them in BCC so addresses stay private.
function emailInvites(emails) {
  const subject = encodeURIComponent("You're invited to " + groupName() + ' on Tee Times');
  const body = encodeURIComponent("You're invited to " + groupName() + ' on Tee Times, where we sign up for rounds and get our foursomes.\n\n'
    + 'Open this link and tap "Create account", using the email address this message was sent to:\n' + appUrl()
    + '\n\nYou\'ll get an email to confirm your address. Tap the link in it, go back to the app, and you\'re in.');
  location.href = 'mailto:?bcc=' + emails.map(encodeURIComponent).join(',') + '&subject=' + subject + '&body=' + body;
}
// Paste a list: one person per line, like "Bob Smith bob@x.com" or just "bob@x.com".
function bulkInviteCard() {
  const box = h('textarea', { rows: 4, autocomplete: 'off', placeholder: 'Bob Smith bob@example.com\nmary@example.com' });
  return h('details', { class: 'card' },
    h('summary', { style: 'font-weight:600' }, 'Add a list of emails'),
    h('div', { class: 'muted small' }, 'Paste one person per line. A name before the email is optional.'),
    box,
    h('button', { class: 'btn', onClick: () => {
      const found = new Map();
      for (const line of box.value.split(/[\n;]+/)) {
        const m = line.match(/[^\s<>,;"']+@[^\s<>,;"']+\.[^\s<>,;"']+/);
        if (!m) continue;
        const e = m[0].toLowerCase();
        const n = line.replace(m[0], '').replace(/[<>,;"()]/g, ' ').replace(/\s+/g, ' ').trim();
        if (!found.has(e)) found.set(e, n);
      }
      if (!found.size) { toast('No email addresses found. Put one per line.'); return; }
      safely(async () => {
        const b = writeBatch(db);
        for (const [e, n] of found) b.set(doc(db, 'invites', e), { ...(n ? { name: n } : {}), invitedBy: S.user.uid, at: serverTimestamp() }, { merge: true });
        await b.commit();
        render(true);
      }, 'Invited ' + found.size + (found.size === 1 ? ' person' : ' people') + '. Now tap "Email everyone not signed up yet" to let them know.');
    } }, 'Add these invites'));
}
function invitesSection() {
  if (!isOrganizer()) return null;
  const name = h('input', { autocomplete: 'off', placeholder: 'First and last name' });
  const contact = h('input', { autocomplete: 'off', placeholder: 'their@email.com or 555-123-4567' });
  const joined = (e) => Object.values(S.members).some((m) => (m.email || '') === e);
  const memberName = (uid) => S.members[uid]?.name;
  const rows = [
    ...S.invites.map((iv) => ({ key: iv.email, name: iv.name, sub: iv.email, done: joined(iv.email), send: () => shareInvite(iv.email), sendLabel: 'Send', del: () => deleteDoc(doc(db, 'invites', iv.email)) })),
    ...S.linkInvites.map((iv) => ({ key: iv.code, name: iv.name, sub: iv.phone + (iv.usedBy && memberName(iv.usedBy) && memberName(iv.usedBy) !== iv.name ? ' · signed up as ' + memberName(iv.usedBy) : ''), done: !!iv.usedBy, send: () => textInvite(iv), sendLabel: 'Text', del: () => deleteDoc(doc(db, 'linkInvites', iv.code)) })),
  ].sort((a, b) => (a.name || a.sub).localeCompare(b.name || b.sub));
  const pendingEmails = S.invites.map((iv) => iv.email).filter((e) => !joined(e));
  return [
    h('div', { class: 'card' },
      h('div', { class: 'muted small' }, "Add someone's email or cell number. With an email, they get straight in when they sign up with that email (the app doesn't email them, so you send them the link). With a cell number, you text them a one-time link. No approval needed either way."),
      h('label', null, 'Name', name),
      h('label', null, 'Email or cell number', contact),
      h('button', { class: 'btn', onClick: () => {
        const v = contact.value.trim(), n = name.value.trim();
        if (v.includes('@')) {
          const e = v.toLowerCase();
          if (!/^[^\s@\/]+@[^\s@\/]+\.[^\s@\/]+$/.test(e)) { toast("That email doesn't look right."); return; }
          safely(async () => {
            await setDoc(doc(db, 'invites', e), { name: n, invitedBy: S.user.uid, at: serverTimestamp() });
            render(true);
          }, "Invite saved. The app doesn't email them: tap Send next to their name to text or email them the link.");
          return;
        }
        if (v.replace(/\D/g, '').length < 7) { toast('Type their email or cell number.'); return; }
        if (!n) { toast('Add their name so you can tell invites apart.'); return; }
        const iv = { code: newCode(), name: n, phone: v };
        safely(async () => {
          await setDoc(doc(db, 'linkInvites', iv.code), { name: n, phone: v, invitedBy: S.user.uid, at: serverTimestamp() });
          render(true);
        }, 'Invite saved. Tap Text next to their name to send them their one-time link.');
      } }, 'Add invite')),
    bulkInviteCard(),
    pendingEmails.length ? h('button', { class: 'btn ghost', onClick: () => emailInvites(pendingEmails) }, 'Email everyone not signed up yet (' + pendingEmails.length + ')') : null,
    rows.length ? h('div', { class: 'list' }, rows.map((r) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('div', { style: 'font-weight:600' }, r.name || r.sub), h('div', { class: 'muted small' }, (r.name ? r.sub + ' · ' : '') + (r.done ? 'Joined' : 'Not signed up yet'))),
      r.done ? null : h('button', { class: 'linkbtn', onClick: r.send }, r.sendLabel),
      h('button', { class: 'linkbtn', style: 'color:#B3261E', 'aria-label': 'Remove invite for ' + (r.name || r.sub), onClick: () => { if (confirm('Remove the invite for ' + (r.name || r.sub) + '?' + (r.done ? " They'll stay in the group." : ''))) safely(async () => { await r.del(); render(true); }, 'Invite removed.'); } }, 'Remove')))) : null];
}

// ---------- Rounds ----------
// "What changed since you last looked": compares each round with what this phone saw last time.
// No server needed; it's worked out when the app opens. Stored per golfer on this phone only.
const seenKey = () => 'seen:' + S.user.uid;
function roundSnapshot() {
  const out = {};
  for (const r of S.rounds) {
    const st = roundState(r);
    out[r.id] = { s: st.inRound ? 'in' : st.onWait ? 'wait' : 'none', t: st.inRound ? myTime(r, st) : null };
  }
  return out;
}
function allSignupsLoaded() { return S.roundsLoaded && S.rounds.every((r) => S.signups[r.id]); }
function whatsNew() {
  if (!allSignupsLoaded()) return [];
  const now = roundSnapshot();
  let seen;
  try { seen = JSON.parse(localStorage.getItem(seenKey()) || 'null'); } catch { seen = null; }
  if (!seen) { localStorage.setItem(seenKey(), JSON.stringify(now)); return []; } // first visit on this phone: nothing is "new"
  const news = [];
  for (const r of S.rounds) {
    const a = seen[r.id], b = now[r.id];
    const when = fmtDay(r.date) + ' at ' + courseName(r.courseId);
    if (!a) news.push({ id: r.id, text: 'New round: ' + when + '.' });
    else if (a.s === 'wait' && b.s === 'in') news.push({ id: r.id, text: 'Good news: you moved off the waitlist for ' + when + '. Your tee time is ' + fmtTime(b.t) + '.' });
    else if (a.s === 'in' && b.s === 'none') news.push({ id: r.id, text: "You're no longer signed up for " + when + '.' });
    else if (a.s === 'in' && b.s === 'in' && a.t && b.t && a.t !== b.t) news.push({ id: r.id, text: 'Your tee time for ' + when + ' changed to ' + fmtTime(b.t) + '.' });
  }
  return news;
}
function markSeen(roundId) {
  if (!allSignupsLoaded()) return;
  const now = roundSnapshot();
  let seen; try { seen = JSON.parse(localStorage.getItem(seenKey()) || '{}'); } catch { seen = {}; }
  if (roundId) seen[roundId] = now[roundId]; else seen = now;
  localStorage.setItem(seenKey(), JSON.stringify(seen));
}

// Which tee time a golfer has, from the foursomes (null if they're not playing).
function myTime(r, st, uid = S.user.uid) {
  const g = currentGroups(r, st).find((x) => x.players.includes(uid));
  return g ? g.time : null;
}
const listNames = (names) => names.length <= 1 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];

function screenRounds() {
  const banner = (!isStandalone() && localStorage.getItem('hideInstall') !== '1')
    ? h('div', { class: 'install' },
        h('div', { class: 'grow' }, h('div', { style: 'font-weight:700' }, 'Put this app on your phone'), h('div', { class: 'small' }, 'Two taps, then it opens like any app.')),
        h('button', { onClick: () => go('install') }, 'Show me'),
        h('button', { class: 'x', 'aria-label': 'Hide', onClick: () => { localStorage.setItem('hideInstall', '1'); render(true); } }, '×'))
    : null;
  const news = whatsNew();
  const newsBox = news.length ? h('div', { class: 'news', role: 'status' },
    h('div', { class: 'grow' }, news.map((n) => h('div', null, n.text))),
    h('button', { class: 'smallbtn', onClick: () => { markSeen(); render(true); } }, 'Got it')) : null;
  const waiting = isOrganizer() && S.requests.length ? h('div', { class: 'news', style: 'background:var(--warn-bg)' },
    h('div', { class: 'grow' }, S.requests.length === 1 ? (S.requests[0].name || 'Someone') + ' is asking to join.' : S.requests.length + ' people are asking to join.'),
    h('button', { class: 'smallbtn', onClick: () => go('organizers', { section: 'requests' }) }, 'Review')) : null;
  const chev = () => svgIcon('M9 6l6 6-6 6', 'chev');
  const dateCol = (date, past) => {
    const d = parseDay(date);
    return h('div', { class: 'datebox' + (past ? ' past' : ''), 'aria-hidden': 'true' },
      h('div', { class: 'm' }, d.toLocaleDateString('en-US', { month: 'short' }).toUpperCase()),
      h('div', { class: 'n' }, d.getDate()),
      h('div', { class: 'd' }, d.toLocaleDateString('en-US', { weekday: 'short' })));
  };
  const cards = S.rounds.map((r) => {
    const st = roundState(r);
    let status, tone = '';
    if (st.inRound) { const t = myTime(r, st); status = "You're in" + (t ? ' · ' + fmtTime(t) : ''); }
    else if (st.onWait) { status = "You're #" + (st.waiting.indexOf(S.user.uid) + 1) + ' on the waitlist'; tone = ' warn'; }
    else if (isClosed(r)) { status = 'Sign-ups closed'; tone = ' closed'; }
    else if (isMaybe(r)) status = 'You said maybe';
    else if (st.full) { status = 'Full · ' + st.waiting.length + ' waiting'; tone = ' warn'; }
    else { const left = st.spots - st.playing.length; status = left + (left === 1 ? ' spot' : ' spots') + ' left'; tone = ' warn'; }
    const d = parseDay(r.date);
    const times = r.teeTimes || [];
    return h('button', { class: 'round', onClick: () => go('round', { id: r.id }) },
      h('span', { class: 'sr' }, d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }) + '. '),
      dateCol(r.date),
      h('div', { style: 'flex:1;min-width:0' },
        h('div', { class: 'title' }, courseName(r.courseId)),
        h('div', { class: 'muted small', style: 'margin-top:2px' }, times.length + ' tee time' + (times.length === 1 ? '' : 's') + ' · ' + st.playing.length + ' of ' + st.spots + ' playing'),
        h('div', { class: 'rstat' + tone }, status)),
      chev());
  });
  // Top of the home screen: the group (and its logo), a greeting, and a white card floating over the
  // header with your next tee time, or the next round you could sign up for, or a note that nothing is posted.
  const mine = S.rounds.find((r) => roundState(r).inRound);
  const next = mine || S.rounds[0];
  let nextCard;
  if (next) {
    const st = roundState(next), t = mine ? myTime(next, st) : (next.teeTimes || [])[0], d = parseDay(next.date);
    const g = mine ? currentGroups(next, st).find((x) => x.players.includes(S.user.uid)) : null;
    const mates = g ? g.players.filter((u) => u !== S.user.uid) : [];
    const [hh, mm] = (t || '').split(':').map(Number);
    const clock = t ? ((hh % 12) || 12) + ':' + String(mm).padStart(2, '0') : '';
    const left = st.spots - st.playing.length;
    nextCard = h('button', { class: 'nextcard', onClick: () => go('round', { id: next.id }) },
      h('div', { class: 'top' }, h('span', null, mine ? 'Next tee time' : 'Next round'),
        h('span', { class: 'countdown', 'data-countdown': next.date + ' ' + (t || '08:00') }, countdownText(next.date, t))),
      h('div', { class: 'when' }, clock ? h('b', null, clock) : null, clock ? h('span', null, hh < 12 ? 'am' : 'pm') : null,
        h('span', { class: clock ? 'day' : '' }, d.toLocaleDateString('en-US', { weekday: 'long' }) + (mine ? '' : ', ' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })))),
      h('div', { class: 'where' }, courseName(next.courseId)),
      h('div', { class: 'foot' },
        h('span', { style: 'display:contents' }, mine ? (mates.length ? [faces(mates), h('span', null, listNames(mates.map(firstOf)))] : h('span', null, st.playing.length + ' of ' + st.spots + ' playing'))
          : h('span', { style: 'color:var(--green);font-weight:600' }, isClosed(next) ? 'Sign-ups closed' : st.full ? 'Full · join the waitlist' : left + (left === 1 ? ' spot' : ' spots') + ' left · tap to sign up')),
        wxChip(next, t)));
  } else nextCard = S.roundsLoaded ? emptyNextCard() : h('div', { class: 'nextcard empty', style: 'min-height:200px' });
  const hr = new Date().getHours();
  const hello = (hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening') + (me()?.name ? ', ' + firstOf(S.user.uid) : '');
  const logo = S.settings.logo ? h('img', { class: 'grouplogo', src: S.settings.logo, alt: (S.settings.groupName || 'Group') + ' logo' }) : null;
  if (!next && S.lastRound === undefined) setTimeout(loadLastRound, 0);
  const last = !next && S.lastRound ? S.lastRound : null;
  return [header(S.settings.groupName || 'Our golf group', hello, false, logo, 'overlap'), h('main', null,
    nextCard,
    banner,
    waiting,
    newsBox,
    cards.length ? h('h2', null, 'Upcoming') : null,
    cards.length ? h('div', { class: 'rounds' }, cards) : null,
    last ? h('h2', null, 'Last time out') : null,
    last ? h('div', { class: 'rounds' }, h('button', { class: 'round', onClick: () => { S.past = null; go('history'); } },
      h('span', { class: 'sr' }, 'Last round: ' + fmtDay(last.date, { weekday: 'long', month: 'short', day: 'numeric' }) + '. '),
      dateCol(last.date, true),
      h('div', { style: 'flex:1;min-width:0' }, h('div', { class: 'title' }, courseName(last.courseId)), h('div', { class: 'muted small', style: 'margin-top:2px' }, 'See who played and the scores')),
      chev())) : null,
    isOrganizer() && next ? h('button', { class: 'btn dashed', onClick: () => go('editRound', {}) }, '+ New round') : null,
    h('div', { style: 'display:flex;justify-content:center;gap:28px' },
      h('button', { class: 'linkbtn', onClick: () => { S.past = null; go('history'); } }, 'Past rounds'),
      h('button', { class: 'linkbtn', onClick: () => { S.standings = null; go('standings'); } }, 'Standings'),
      h('button', { class: 'linkbtn', onClick: () => go('help') }, 'Help'))), navBar('rounds')];
}

// Nothing posted yet: say so, and offer what helps. Organizers get "Add a round"; golfers can turn on
// an alert for new rounds (or, on an iPhone, learn to put the app on the Home Screen first).
function emptyNextCard() {
  const body = [h('div', { class: 'caltile', 'aria-hidden': 'true' }, h('div', null, 'TEE'), h('div', null, '?')),
    h('div', { class: 'big' }, 'Nothing on the calendar')];
  const can = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const on = can && localStorage.getItem(pushKey()) === '1' && Notification.permission === 'granted';
  const bell = svgIcon('M6 8a6 6 0 0112 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 003.4 0');
  if (isOrganizer()) body.push(h('div', { class: 'muted', style: 'margin-top:6px' }, 'Add the next round once you have tee times booked.'),
    h('button', { class: 'btn', onClick: () => go('editRound', {}) }, '+ Add a round'));
  else {
    body.push(h('div', { class: 'muted', style: 'margin-top:6px' }, 'When the organizer posts the next round, it shows up right here.'));
    if (on && me()?.alerts?.newRound !== false) body.push(h('div', { class: 'small', style: 'margin-top:14px;font-weight:600;color:var(--green)' }, "You'll get an alert when it's posted."));
    else if (on) body.push(h('button', { class: 'btn', onClick: () => safely(() => updateDoc(doc(db, 'members', S.user.uid), { 'alerts.newRound': true }), "You'll get an alert when the next round is posted.") }, bell, "Notify me when it's posted"));
    else if (can && S.settings.vapidPublicKey && Notification.permission !== 'denied') body.push(h('button', { class: 'btn', onClick: () => safely(async () => {
      if (await turnOnAlerts()) { if (me()?.alerts?.newRound === false) await updateDoc(doc(db, 'members', S.user.uid), { 'alerts.newRound': true }); render(true); }
    }) }, bell, "Notify me when it's posted"));
    else if (isIOS() && !isStandalone()) body.push(h('button', { class: 'btn', onClick: () => go('install') }, bell, 'Get alerts on my phone'));
  }
  return h('div', { class: 'nextcard empty' }, body);
}
// The most recent past round, for the empty home screen. Loaded once, only when nothing is upcoming.
async function loadLastRound() {
  S.lastRound = null;
  try {
    const snap = await getDocs(query(collection(db, 'rounds'), where('date', '<', todayStr()), orderBy('date', 'desc'), limit(1)));
    S.lastRound = snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
  } catch (e) { console.error(e); }
  if (S.screen === 'rounds' || !S.screen) render();
}

// The organizer to contact about a round: whoever posted it if they have a phone, otherwise any organizer with one.
function organizerContact(r) {
  const orgs = S.settings.organizers || [];
  const withPhone = (u) => S.members[u]?.phone && orgs.includes(S.members[u].email) ? u : null;
  const u = withPhone(r.createdBy) || Object.keys(S.members).find(withPhone);
  return u ? { name: firstOf(u), phone: digits(S.members[u].phone) } : null;
}
const isMaybe = (r, uid = S.user.uid) => (S.maybes[r.id] || []).includes(uid);
const smsHref = (nums, body) => isIOS() ? 'sms:/open?addresses=' + nums.join(',') + (body ? '&body=' + encodeURIComponent(body) : '') : 'sms:' + nums.join(',') + (body ? '?body=' + encodeURIComponent(body) : '');

function screenRound() {
  const r = S.rounds.find((x) => x.id === S.params.id);
  if (!r) return [header('Round', 'Not found', true), h('main', null, h('div', { class: 'card' }, 'This round was removed or is in the past.'))];
  const st = roundState(r);
  const closed = isClosed(r);
  const org = isOrganizer();
  const uid = S.user.uid;
  const pct = st.spots ? Math.round(st.playing.length / st.spots * 100) : 0;
  setTimeout(() => markSeen(r.id), 0);

  // 1. Where you stand, right at the top, with the one button you most likely need.
  let status;
  if (st.inRound) {
    const g = currentGroups(r, st).find((x) => x.players.includes(uid));
    const mates = g ? g.players.filter((u) => u !== uid).map(firstOf) : [];
    status = h('div', { class: 'status', role: 'status' },
      h('div', { class: 'big' }, h('span', { class: 'sicon' }, svgIcon('M5 12.5l4.5 4.5L19 7.5')), "You're in" + (g ? ': ' + fmtTime(g.time) : '')),
      mates.length ? h('div', null, 'With ' + listNames(mates) + '.') : h('div', null, 'Your foursome fills in as people sign up.'),
      SHOW_CALENDAR ? h('div', { class: 'btns' }, h('button', { class: 'smallbtn', onClick: () => addToCalendar(r, st) }, 'Add to calendar')) : null);
  } else if (st.onWait) {
    status = h('div', { class: 'status wait', role: 'status' },
      h('div', { class: 'big' }, h('span', { class: 'sicon' }, svgIcon('M12 7v5l3 2M12 21a9 9 0 100-18 9 9 0 000 18z')), "You're #" + (st.waiting.indexOf(uid) + 1) + ' on the waitlist'),
      h('div', null, "You'll move up automatically if someone drops out."));
  } else if (closed) {
    status = h('div', { class: 'status open', role: 'status' }, h('div', { class: 'big' }, 'Sign-ups are closed'),
      h('div', { class: 'muted' }, 'They closed ' + fmtDeadline(r.deadline) + '.'),
      org ? h('div', { class: 'muted small' }, 'As an organizer you can still add golfers from the ••• menu.') : null);
  } else {
    const left = st.spots - st.playing.length;
    status = h('div', { class: 'status open', role: 'status' },
      h('div', { class: 'big' }, isMaybe(r) ? 'You said maybe' : st.full ? 'This round is full' : left + (left === 1 ? ' spot left' : ' spots left')),
      h('div', { class: 'muted' }, 'Sign-ups close ' + fmtDeadline(r.deadline) + '.'),
      h('button', { class: 'btn', onClick: () => join(r, uid) }, st.full ? 'Join the waitlist' : "I'm in"),
      isMaybe(r)
        ? h('button', { class: 'linkbtn', style: 'text-align:center', onClick: () => setMaybe(r, false) }, 'Take back my maybe')
        : h('button', { class: 'linkbtn', style: 'text-align:center', onClick: () => setMaybe(r, true) }, "Maybe: I'm not sure yet"));
  }

  // After the deadline, golfers can't drop out themselves, so say why and who to text.
  const oc = organizerContact(r);
  const closedNote = closed && !org && (st.inRound || st.onWait) ? h('div', { class: 'notice', style: 'display:flex;flex-direction:column;gap:10px' },
    h('div', null, 'Sign-ups are closed, so you can\'t drop out in the app. To drop out, text ' + (oc ? oc.name : 'the organizer') + '.'),
    oc ? h('div', { class: 'btns' },
      h('a', { class: 'smallbtn', style: 'display:flex;align-items:center;justify-content:center;text-decoration:none', href: smsHref([oc.phone], "I can't make it on " + fmtDay(r.date) + ' at ' + courseName(r.courseId) + '.') }, 'Text ' + oc.name),
      h('a', { class: 'smallbtn', style: 'display:flex;align-items:center;justify-content:center;text-decoration:none', href: 'tel:' + oc.phone }, 'Call')) : null) : null;

  const personRow = (u, extra) => h('div', { class: 'row' },
    avatar(u),
    h('span', { class: 'dot', style: 'background:' + TEE_COLOR[teeOf(u)] }),
    h('span', { class: 'grow', style: u === uid ? 'font-weight:700' : '' }, extra ? extra + ' ' : '', nameOf(u),
      isGuest(u) ? h('span', { class: 'muted small' }, ' · guest of ' + firstOf(S.guests[u]?.host)) : null),
    h('span', { class: 'muted small' }, 'Hcp ' + fmtHcp(u) + ' · ' + teeOf(u)),
    isGuest(u) && (org || S.guests[u]?.host === uid) ? h('button', { class: 'linkbtn', 'aria-label': 'Edit ' + nameOf(u), onClick: () => go('guest', { id: r.id, gid: u }) }, 'Edit') : null,
    org || (isGuest(u) && S.guests[u]?.host === uid && !closed) ? h('button', { class: 'iconbtn', 'aria-label': 'Remove ' + nameOf(u), onClick: () => { if (confirm('Remove ' + nameOf(u) + ' from this round?')) leave(r, u); } }, svgIcon('M6 6l12 12M18 6L6 18')) : null);

  const c = S.courses[r.courseId];
  const maybes = (S.maybes[r.id] || []).filter((u) => !st.playing.includes(u) && !st.waiting.includes(u));
  const menu = org ? h('button', { class: 'iconbtn', 'aria-label': 'Organizer menu', style: 'font-size:1.3rem;font-weight:700;letter-spacing:1px;color:var(--green)', onClick: () => roundMenu(r, st) }, '•••') : null;
  let leaveBtn = null;
  if ((st.inRound || st.onWait) && (!closed || org)) leaveBtn = h('button', { class: 'smallbtn red', style: 'align-self:center', onClick: () => {
    const msg = st.inRound
      ? 'Drop out of ' + fmtDay(r.date) + ' at ' + courseName(r.courseId) + '?' + (st.waiting.length ? ' The next person on the waitlist gets your spot, so if you change your mind you\'ll go to the back of the line.' : '')
      : 'Leave the waitlist for ' + fmtDay(r.date) + '? If you change your mind you\'ll go to the back of the line.';
    if (confirm(msg)) leave(r, uid);
  } }, st.inRound ? 'Drop out of this round' : 'Leave the waitlist');

  // Organizers: a long waitlist means it may be worth booking another tee time.
  const nudge = org && st.waiting.length >= 3 ? h('div', { class: 'notice', style: 'display:flex;gap:10px;align-items:center' },
    h('div', { class: 'grow' }, st.waiting.length + ' people are on the waitlist. Book another tee time?'),
    h('button', { class: 'smallbtn', onClick: () => go('editRound', { id: r.id }) }, 'Add a tee time')) : null;
  return [header(fmtDay(r.date, { weekday: 'long', month: 'short', day: 'numeric' }), courseName(r.courseId), true, menu), h('main', null,
    status,
    nudge,
    closedNote,
    pairingsSection(r, st),
    weatherCard(r, myTime(r, st) || (r.teeTimes || [])[0] || '08:00'),
    holeMapsButton(r.courseId, st.inRound && canScore(r) ? r.id : null, st.inRound && canScore(r) ? 'Hole maps and scorecard' : 'Hole maps'),
    h('h2', null, 'Details'),
    h('div', { class: 'card' },
      h('div', null, 'Tee times: ' + (r.teeTimes || []).map(fmtTime).join(', ')),
      h('div', { class: 'muted' }, (closed ? 'Sign-ups closed ' : 'Sign-ups close ') + fmtDeadline(r.deadline)),
      r.notes ? h('div', { style: 'white-space:pre-line' }, r.notes) : null,
      h('div', { class: 'bar', style: 'margin-top:6px' }, h('div', { style: 'width:' + pct + '%' })),
      h('div', { style: 'font-weight:600' }, st.playing.length + ' of ' + st.spots + ' playing' + (st.waiting.length ? ' · ' + st.waiting.length + ' waiting' : '') + (maybes.length ? ' · ' + maybes.length + ' maybe' : '')),
      h('div', { class: 'btns', style: 'flex-wrap:wrap' },
        c ? h('button', { class: 'smallbtn', onClick: () => go('course', { id: c.id }) }, 'Course info and directions') : null,
        st.inRound || !SHOW_CALENDAR ? null : h('button', { class: 'smallbtn', onClick: () => addToCalendar(r, st) }, 'Add to calendar'))),
    st.playing.length ? h('details', { class: 'everyone', open: S.everyoneOpen, onToggle: (e) => { S.everyoneOpen = e.target.open; } },
      h('summary', null, 'See everyone playing (' + st.playing.length + ')'),
      h('div', { class: 'list' }, st.playing.map((u) => personRow(u)))) : null,
    st.waiting.length ? [h('h2', null, 'Waitlist (moves up automatically)', infoBtn('waitlist')), h('div', { class: 'list' }, st.waiting.map((u, i) => personRow(u, '#' + (i + 1))))] : null,
    maybes.length ? [h('h2', null, 'Maybe', infoBtn('maybe')), h('div', { class: 'list' }, maybes.map((u) => h('div', { class: 'row' }, avatar(u), h('span', { class: 'grow', style: u === uid ? 'font-weight:700' : '' }, nameOf(u)))))] : null,
    !closed || org ? h('button', { class: 'btn ghost', onClick: () => go('guest', { id: r.id }) }, '+ Bring a guest') : null,
    canScore(r) && (st.inRound || org) && st.playing.length ? h('button', { class: 'btn', onClick: () => go('scores', { id: r.id }) }, org ? 'Enter scores' : 'Enter my score') : null,
    leaveBtn,
    org ? h('button', { class: 'btn quiet', onClick: () => roundMenu(r, st) }, 'Organizer menu: edit, add a golfer, delete') : null,
    S.pick ? swapBar(r, st) : null)];
}

// The ••• menu on a round, for organizers. Delete sits apart at the bottom.
function roundMenu(r, st) {
  sheet('Organizer menu', [
    { label: 'Edit round', run: () => go('editRound', { id: r.id }) },
    { label: 'Add a golfer to this round', run: () => addGolferSheet(r, st) },
    { label: 'Text everyone playing', run: () => textPlayers(r, st, '') },
    null,
    { label: 'Delete round', cls: 'danger', run: async () => {
      if (!confirm('Delete this round and all its sign-ups? This cannot be undone.')) return;
      await safely(async () => {
        const b = writeBatch(db);
        for (const sub of ['signups', 'maybes', 'scores']) (await getDocs(collection(db, 'rounds', r.id, sub))).forEach((d) => b.delete(d.ref));
        b.delete(doc(db, 'rounds', r.id)); await b.commit();
        tab('rounds');
      }, 'Round deleted.');
    } },
  ]);
}
function addGolferSheet(r, st) {
  const others = Object.entries(S.members).filter(([u]) => !st.playing.includes(u) && !st.waiting.includes(u))
    .sort((a, b) => (a[1].name || '').localeCompare(b[1].name || ''));
  if (!others.length) { toast('Everyone in the group is already in this round.'); return; }
  sheet('Add a golfer', others.map(([u, m]) => ({ label: m.name || 'Someone', run: () => join(r, u) })));
}

async function join(r, uid) {
  const b = writeBatch(db);
  b.set(doc(db, 'rounds', r.id, 'signups', uid), { createdAt: serverTimestamp() });
  if (isMaybe(r, uid)) b.delete(doc(db, 'rounds', r.id, 'maybes', uid));
  const who = uid === S.user.uid ? null : nameOf(uid);
  await safely(() => b.commit(), roundState(r).full
    ? (who ? who + ' is on the waitlist.' : "You're on the waitlist. You'll move up if someone drops.")
    : (who ? who + ' is in.' : "You're in!"));
}
async function leave(r, uid) {
  await safely(() => deleteDoc(doc(db, 'rounds', r.id, 'signups', uid)), uid === S.user.uid ? "You're out. The next person on the waitlist moves up." : 'Removed from the round.');
}
// "Maybe" doesn't hold a spot; it just lets the organizer know who might come.
async function setMaybe(r, on) {
  const ref = doc(db, 'rounds', r.id, 'maybes', S.user.uid);
  await safely(() => on ? setDoc(ref, { createdAt: serverTimestamp() }) : deleteDoc(ref), on ? "Marked as maybe. This doesn't hold a spot: tap I'm in when you know." : 'Maybe removed.');
}

// ---------- Course details from OpenGolfAPI ----------
// OpenGolfAPI is a free, open database of US golf courses (OpenStreetMap data, ODbL license), no key
// needed. When adding or editing a course, an organizer can look the course up and the app saves its
// tees (rating, slope, yardage), par, hole-by-hole scorecard and a few facts on the course.
const OG = 'https://api.opengolfapi.org';
const OG_CREDIT = 'Course data © OpenStreetMap contributors (ODbL) via OpenGolfAPI';
const ogSearch = async (q) => (await (await fetch(OG + '/v1/courses/search?q=' + encodeURIComponent(q))).json()).courses || [];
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
        try { const det = await ogDetail(x.id); onPick(det); }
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
const ogTried = new Set();
async function autoMatchCourse(c) {
  if (!c?.id || c.og || ogTried.has(c.id) || !isOrganizer() || !c.name) return;
  ogTried.add(c.id);
  try {
    const list = await ogSearch(c.name.replace(/\b(golf|country|club|course|resort|cc|the)\b/gi, ' ').replace(/\s+/g, ' ').trim() || c.name);
    const st = ((c.address || '').match(/\b([A-Z]{2})\b(?:\s+\d{5})?\s*$/) || [])[1];
    const km = (x) => c.lat == null ? Infinity : Math.hypot((x.latitude - c.lat) * 111, (x.longitude - c.lng) * 111 * Math.cos(c.lat * Math.PI / 180));
    const near = list.filter((x) => km(x) < 3).sort((a, b) => km(a) - km(b));
    const inState = st ? list.filter((x) => x.state === st) : [];
    const pick = near[0] || (inState.length === 1 ? inState[0] : null) || (list.length === 1 && !st ? list[0] : null);
    if (!pick) return;
    const det = await ogDetail(pick.id);
    const upd = { og: det.og };
    if (c.lat == null && det.lat != null) Object.assign(upd, { lat: det.lat, lng: det.lng });
    await updateDoc(doc(db, 'courses', c.id), upd);
  } catch (e) { console.error(e); }
}
// The tee set that best matches a golfer's tee color (men's ratings first), if the course has tee data.
function teeFor(c, uid) {
  const tees = c?.og?.tees || [];
  const want = teeOf(uid).toLowerCase();
  const ok = (t) => t.rating && t.slope;
  return tees.find((t) => ok(t) && t.color === want && /^m/i.test(t.gender)) || tees.find((t) => ok(t) && t.color === want) || null;
}
const yds = (n) => n == null ? '–' : n.toLocaleString('en-US');
function courseFacts(c) {
  const og = c.og;
  if (!og) return null;
  const facts = [og.holes && og.holes + ' holes', og.par && 'par ' + og.par, og.yardage && yds(og.yardage) + ' yards', og.type, og.architect && 'designed by ' + og.architect, og.yearBuilt && 'built ' + og.yearBuilt].filter(Boolean);
  const tees = og.tees.filter((t) => t.yardage || t.rating);
  const holes = og.scorecard.filter((x) => x.par);
  const colors = [...new Set(holes.flatMap((x) => Object.keys(x.yards)))];
  const mine = teeFor(c, S.user.uid)?.color || teeOf(S.user.uid).toLowerCase();
  const col = colors.includes(mine) ? mine : colors[0];
  return [
    facts.length ? h('div', { class: 'card' }, h('div', null, facts.join(' · ')),
      og.facilities.length ? h('div', { class: 'muted small' }, 'Has: ' + og.facilities.join(', ')) : null) : null,
    tees.length ? [h('h2', null, 'Tees'), h('div', { class: 'list' }, tees.map((t) => h('div', { class: 'row' },
      h('span', { class: 'dot', style: 'background:' + (TEE_COLOR[t.name] || TEE_COLOR[t.color.charAt(0).toUpperCase() + t.color.slice(1)] || '#ccc') }),
      h('span', { class: 'grow', style: t.color === mine ? 'font-weight:700' : '' }, t.name + (t.gender && !/^m/i.test(t.gender) ? ' (' + t.gender.toLowerCase() + ')' : '')),
      h('span', { class: 'muted small' }, yds(t.yardage) + ' yds' + (t.rating ? ' · ' + t.rating.toFixed(1) + ' / ' + (t.slope ?? '–') : '')))))] : null,
    holes.length ? h('details', { class: 'everyone' }, h('summary', null, 'Scorecard' + (col ? ' (' + col + ' tees)' : '')),
      h('div', { class: 'list' }, holes.map((x) => h('div', { class: 'row', style: 'min-height:40px;padding:8px 14px' },
        h('b', { style: 'width:28px' }, x.n), h('span', { class: 'grow' }, 'Par ' + x.par + (x.hcp ? ' · hcp ' + x.hcp : '')), h('span', { class: 'muted small' }, col && x.yards[col] ? x.yards[col] + ' yds' : ''))))) : null,
    h('div', { class: 'muted small' }, OG_CREDIT + '. Community data, so it may be incomplete.')];
}

// ---------- Weather ----------
// The forecast for the tee time, from Open-Meteo (free, no key). Forecasts go about 16 days ahead.
// A course's map position comes from Google when it was picked in course search; otherwise the town in
// its address is looked up once (and an organizer's phone saves the result on the course).
const STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', DC: 'District of Columbia' };
const WX = [[0, '☀️', 'Clear'], [2, '⛅', 'Partly cloudy'], [3, '☁️', 'Cloudy'], [48, '🌫️', 'Fog'], [57, '🌦️', 'Drizzle'], [67, '🌧️', 'Rain'], [77, '🌨️', 'Snow'], [82, '🌧️', 'Showers'], [86, '🌨️', 'Snow showers'], [99, '⛈️', 'Thunderstorms']];
const wxLabel = (code) => WX.find(([max]) => code <= max) || WX[WX.length - 1];
const weatherCache = {}, weatherInflight = new Set();
async function coursePosition(c) {
  if (c.lat != null && c.lng != null) return { lat: c.lat, lng: c.lng };
  const parts = (c.address || '').split(',').map((x) => x.trim()).filter(Boolean);
  const st = parts.length >= 2 ? (parts[parts.length - 1].match(/\b([A-Z]{2})\b/) || [])[1] : null;
  const town = st ? parts[parts.length - 2] : parts[parts.length - 1];
  if (!town) return null;
  const res = await (await fetch('https://geocoding-api.open-meteo.com/v1/search?count=10&language=en&format=json&countryCode=US&name=' + encodeURIComponent(town))).json();
  const hit = (res.results || []).find((x) => !st || x.admin1 === STATES[st]) || (res.results || [])[0];
  if (!hit) return null;
  if (isOrganizer()) updateDoc(doc(db, 'courses', c.id), { lat: hit.latitude, lng: hit.longitude }).catch(() => {});
  return { lat: hit.latitude, lng: hit.longitude };
}
// Fetch the hourly forecast for a round's day once, then call done. Does nothing if it's cached or on its way.
const weatherWaiting = {};
function loadWeather(r, c, done) {
  const key = r.courseId + '|' + r.date;
  if (key in weatherCache) return;
  (weatherWaiting[key] = weatherWaiting[key] || []).push(done);
  if (weatherInflight.has(key)) return;
  weatherInflight.add(key);
  (async () => {
    try {
      const pos = await coursePosition(c);
      if (!pos) { weatherCache[key] = null; return; }
      const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + pos.lat + '&longitude=' + pos.lng
        + '&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&start_date=' + r.date + '&end_date=' + r.date;
      const d = await (await fetch(url)).json();
      weatherCache[key] = d.hourly?.time ? { time: d.hourly.time, temp: d.hourly.temperature_2m, rain: d.hourly.precipitation_probability, code: d.hourly.weather_code, wind: d.hourly.wind_speed_10m } : null;
    } catch (e) { console.error(e); weatherCache[key] = null; } finally {
      weatherInflight.delete(key);
      const waiting = weatherWaiting[key] || []; delete weatherWaiting[key];
      waiting.forEach((f) => f());
    }
  })();
}
// A small "☀️ 72°" on the home screen's next-round card, for that tee time. Empty until the forecast is in.
function wxChip(r, time) {
  const c = S.courses[r.courseId];
  const days = (parseDay(r.date) - parseDay(todayStr())) / 864e5;
  if (!c || days < 0 || days > 15) return null;
  const key = r.courseId + '|' + r.date;
  const box = h('span', { class: 'wxchip' });
  const show = () => {
    const d = weatherCache[key];
    const i = d ? d.time.indexOf(r.date + 'T' + (time || '08:00').slice(0, 2) + ':00') : -1;
    if (i < 0) { box.replaceChildren(); return; }
    const [, icon, label] = wxLabel(d.code[i]);
    box.setAttribute('aria-label', label + ', ' + Math.round(d.temp[i]) + ' degrees');
    box.replaceChildren(h('span', { 'aria-hidden': 'true' }, icon), h('span', { 'aria-hidden': 'true' }, Math.round(d.temp[i]) + '°'));
  };
  if (key in weatherCache) show(); else loadWeather(r, c, () => { if (box.isConnected) show(); });
  return box;
}
// The weather card on a round: big icon and temperature at your tee time, rain and wind, and the
// next few hours of the round. Its colors follow the sky.
const wxSky = (code) => code <= 1 ? 'clear' : code <= 3 ? 'cloudy' : code <= 48 ? 'fog' : code >= 95 ? 'storm' : (code >= 71 && code <= 77) || code === 85 || code === 86 ? 'snow' : 'rain';
const hourLabel = (hh) => ((hh + 11) % 12 + 1) + (hh >= 12 ? 'pm' : 'am');
function weatherCard(r, time) {
  const c = S.courses[r.courseId];
  const days = (parseDay(r.date) - parseDay(todayStr())) / 864e5;
  if (!c || days < 0 || days > 15) return null;
  const key = r.courseId + '|' + r.date;
  const box = h('div', { 'aria-live': 'polite' });
  const show = (d) => {
    if (!d) { box.replaceChildren(); return; }
    const start = Number(time.slice(0, 2));
    const at = (hh) => d.time.indexOf(r.date + 'T' + String(hh).padStart(2, '0') + ':00');
    const i = at(start);
    if (i < 0) { box.replaceChildren(); return; }
    const [, icon, label] = wxLabel(d.code[i]);
    const hours = [0, 1, 2, 3, 4].map((k) => start + k).filter((hh) => hh < 24 && at(hh) >= 0).map((hh) => {
      const j = at(hh);
      return h('div', { class: 'wx-hour' }, h('div', { class: 'small' }, hourLabel(hh)), h('div', { class: 'wx-hicon', 'aria-hidden': 'true' }, wxLabel(d.code[j])[1]),
        h('div', { style: 'font-weight:700' }, Math.round(d.temp[j]) + '°'), h('div', { class: 'small' }, (d.rain[j] ?? 0) + '%'));
    });
    box.replaceChildren(h('div', { class: 'wx sky-' + wxSky(d.code[i]), role: 'group', 'aria-label': 'Weather at your tee time' },
      h('div', { class: 'wx-top' },
        h('div', { class: 'wx-icon', 'aria-hidden': 'true' }, icon),
        h('div', null, h('div', { class: 'wx-temp' }, Math.round(d.temp[i]) + '°F'), h('div', null, label + ' at ' + fmtTime(time)))),
      h('div', { class: 'wx-chips' },
        h('span', null, '💧 ' + (d.rain[i] ?? 0) + '% chance of rain'),
        h('span', null, '💨 Wind ' + Math.round(d.wind[i]) + ' mph')),
      hours.length > 1 ? h('div', { class: 'wx-hours' }, hours) : null));
  };
  loadWeather(r, c, () => { if (box.isConnected) show(weatherCache[key]); else if (S.screen === 'round') render(); });
  if (key in weatherCache) show(weatherCache[key]);
  return box;
}

// ---------- Add to calendar ----------
// A calendar file with the tee time, the course address, your foursome, and reminders the day before and 90 minutes before.
function icsText(r, st) {
  const time = myTime(r, st) || (r.teeTimes || [])[0] || '08:00';
  const [y, m, d] = r.date.split('-'), [hh, mm] = time.split(':');
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/[,;]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const c = S.courses[r.courseId];
  const g = currentGroups(r, st).find((x) => x.players.includes(S.user.uid));
  const desc = (g ? 'Your group: ' + g.players.map(nameOf).join(', ') + '\n' : '') + (r.notes ? r.notes + '\n' : '') + 'Details: ' + appUrl();
  const alarm = (trig, text) => ['BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:' + trig, 'DESCRIPTION:' + esc(text), 'END:VALARM'];
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Tee Times//EN', 'BEGIN:VEVENT',
    'UID:round-' + r.id + '@tee-times', 'DTSTAMP:' + stamp,
    'DTSTART:' + y + m + d + 'T' + hh.padStart(2, '0') + mm.padStart(2, '0') + '00', 'DURATION:PT4H30M',
    'SUMMARY:' + esc('Golf at ' + courseName(r.courseId)),
    c?.address ? 'LOCATION:' + esc(c.address) : null,
    'DESCRIPTION:' + esc(desc),
    ...alarm('-P1D', 'Golf tomorrow at ' + fmtTime(time) + ', ' + courseName(r.courseId)),
    ...alarm('-PT90M', 'Tee time at ' + fmtTime(time)),
    'END:VEVENT', 'END:VCALENDAR'].filter(Boolean).join('\r\n');
}
// Hidden for now: the Apple Calendar button doesn't work from the Home Screen app on iPhone.
const SHOW_CALENDAR = false;
function addToCalendar(r, st) {
  const ics = icsText(r, st);
  // iPhone ignores calendar files made inside the app (especially the Home Screen app), so open a small page
  // that makes them in Safari, with Apple and Google Calendar buttons. The details ride after "#", so they
  // stay on the phone and never reach a server.
  if (isIOS()) {
    const c = S.courses[r.courseId];
    const g = currentGroups(r, st).find((x) => x.players.includes(S.user.uid));
    const notes = (g ? 'Your group: ' + g.players.map(nameOf).join(', ') + '\n' : '') + (r.notes ? r.notes + '\n' : '') + 'Details: ' + appUrl();
    const q = new URLSearchParams({ id: r.id, date: r.date, time: (myTime(r, st) || (r.teeTimes || [])[0] || '08:00').padStart(5, '0'), course: courseName(r.courseId), addr: c?.address || '', notes });
    window.open(new URL('calendar.html#' + q, location.href).href, '_blank');
    return;
  }
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  const a = h('a', { href: url, download: 'tee-time-' + r.date + '.ics' }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast('Calendar file downloaded. Open it to add the round to your calendar.');
}

// Group photo or logo: organizers pick a picture; it's shrunk to a small square and shown at the top of the home screen.
function logoCard() {
  const picker = h('input', { type: 'file', accept: 'image/*', style: 'display:none' });
  picker.addEventListener('change', async () => {
    const f = picker.files[0]; if (!f) return;
    try { const logo = await shrinkPhoto(f); await safely(() => updateDoc(doc(db, 'settings', 'app'), { logo }), 'Group picture updated.'); render(true); }
    catch (e) { toast(e.message); }
  });
  const cur = S.settings.logo;
  return h('div', { class: 'card' },
    h('div', { class: 'title' }, 'Group photo or logo'),
    h('div', { style: 'display:flex;align-items:center;gap:14px' },
      cur ? h('img', { src: cur, alt: 'Current group picture', style: 'width:72px;height:72px;object-fit:cover;border-radius:50%' })
        : h('div', { class: 'muted small', style: 'width:72px;height:72px;border-radius:50%;border:1.5px dashed #B9C2BC;display:flex;align-items:center;justify-content:center;text-align:center' }, 'None'),
      h('div', { style: 'display:flex;flex-direction:column;gap:6px;flex:1' },
        h('button', { class: 'btn ghost', type: 'button', onClick: () => picker.click() }, cur ? 'Change picture' : 'Add a picture'),
        cur ? h('button', { class: 'linkbtn', type: 'button', onClick: () => safely(async () => { await updateDoc(doc(db, 'settings', 'app'), { logo: deleteField() }); render(true); }, 'Removed.') }, 'Remove picture') : null)),
    h('div', { class: 'muted small' }, 'Shows at the top of the home screen for everyone in the group. It\'s cropped to a square.'),
    picker);
}

// ---------- Help ----------
// Short answers to what people ask. The small ⓘ buttons around the app open this page at one answer.
const HELP = [
  ['signup', 'How do I sign up for a round?', "Open the round and tap \"I'm in.\" You can drop out yourself until sign-ups close. After that, text the organizer (the round shows a button for it)."],
  ['waitlist', 'How does the waitlist work?', 'Once every spot is taken, new sign-ups go on the waitlist in the order they signed up. If someone drops out, the first person on the waitlist moves into the spot automatically, and gets a phone alert if alerts are on.'],
  ['maybe', 'What does "Maybe" do?', "It tells the organizer you might come. It doesn't hold a spot, so tap \"I'm in\" once you're sure."],
  ['guests', 'Can I bring a guest?', 'Yes. Open the round and tap "Bring a guest" before sign-ups close. Your guest takes a spot like anyone else, or goes on the waitlist if the round is full. You can edit or remove them.'],
  ['foursomes', 'How are the foursomes picked?', 'The app spreads players across the tee times so each group has a similar average handicap, and keeps guests with whoever brought them. Organizers can tap two names to swap them, or tap Shuffle for a new mix (with Undo).'],
  ['partner', 'Can I always play with the same person?', 'Yes. On Profile, pick them under "Like to play with." When you are both in a round, you go in the same group.'],
  SHOW_CALENDAR && ['calendar', 'How do I add a round to my calendar?', 'Tap "Add to calendar" on the round. On iPhone a page opens with Apple Calendar and Google Calendar buttons. The event has reminders the evening before and 90 minutes ahead.'],
  ['alerts', 'What phone alerts can I get?', 'Moving up from the waitlist, foursomes being set or changed, a new round, and a reminder the evening before. Turn each one on or off on Profile under Phone alerts. On iPhone, alerts only work once the app is on your Home Screen.'],
  ['holes', 'Where do the hole maps come from?', "From OpenStreetMap, a free map that volunteers draw. When an organizer adds a course, the app looks it up there. If its holes are mapped, you get a map of each hole with the tees, green, bunkers and water. Swipe the map to change holes. You can keep private notes on each hole, and if you enter your score hole by hole, the app shows your average and best on every hole and adds up your total for Standings."],
  ['scores', 'How do I enter my score?', 'On the day of the round, open it and tap "Enter my score." For an earlier round, go to Past rounds. Organizers can enter anyone\'s score.'],
  ['handicap', 'How is my handicap estimate worked out?', "The official way: each score is compared with the course rating and slope for your tees (the app looks those up for each course by itself), and your best recent rounds are averaged. It only sees rounds entered here, so your handicap app may show a different number. If you like the estimate, tap \"Use it on my profile\" so the foursomes balance with it."],
  ['privacy', 'Who can see my phone number?', 'Only approved members of the group. New people see nothing until an organizer lets them in, and phone numbers on invites stay with the organizers.'],
  ['install', 'How do I put the app on my phone?', 'On Profile, tap "Add this app to your Home Screen" for two quick steps. Then it opens like any other app.'],
  ['feedback', 'Something is wrong, or I have an idea', 'On Profile, tap "Send feedback or report a problem." The organizers see it.'],
];
// A small round ⓘ button that opens Help at one answer.
const infoBtn = (topic) => h('button', { class: 'info', type: 'button', 'aria-label': 'What is this?', onClick: (e) => { e.stopPropagation(); go('help', { topic }); } }, 'i');
function screenHelp() {
  const topic = S.params.topic;
  if (topic) setTimeout(() => document.getElementById('help-' + topic)?.scrollIntoView({ block: 'center' }), 0);
  return [header('Help', 'How it works', true), h('main', null,
    h('div', { class: 'list' }, HELP.filter(Boolean).map(([id, q, a]) => h('details', { class: 'faq', id: 'help-' + id, open: id === topic },
      h('summary', null, q), h('div', { class: 'ans' }, a)))),
    h('button', { class: 'btn ghost', onClick: () => go('feedback') }, "Didn't find it? Ask the organizers"))];
}

// ---------- Guests ----------
// A guest takes a spot like anyone else, in sign-up order, and is listed as "guest of" whoever added them.
function screenGuest() {
  const r = S.rounds.find((x) => x.id === S.params.id);
  if (!r) return [header('Guest', 'Not found', true), h('main', null, h('div', { class: 'card' }, 'This round was removed or is in the past.'))];
  const gid = S.params.gid;
  const g = gid ? S.guests[gid] : null;
  if (gid && !g) return [header('Guest', 'Not found', true), h('main', null, h('div', { class: 'card' }, 'This guest was removed.'))];
  const st = roundState(r);
  const name = h('input', { autocomplete: 'off', placeholder: 'First and last name', value: g?.name || '' });
  const hcp = h('input', { inputmode: 'decimal', placeholder: 'Optional', value: g?.handicap ?? '' });
  const phone = h('input', { type: 'tel', autocomplete: 'off', placeholder: 'Optional', value: g?.phone || '' });
  const tee = h('select', null, TEES.map((t) => h('option', { value: t, selected: t === (g?.tee || teeOf(S.user.uid)) ? true : null }, t)));
  return [header(g ? 'Edit guest' : 'Bring a guest', fmtDay(r.date) + ' · ' + courseName(r.courseId), true), h('main', null,
    h('div', { class: 'card' },
      h('label', null, "Guest's name", name),
      h('label', null, 'Handicap', hcp),
      h('label', null, 'Tees', tee),
      h('label', null, 'Mobile number', phone),
      h('div', { class: 'muted small', style: 'margin-top:-2px' }, 'So they get the foursomes in the group text.'),
      g ? null : h('div', { class: 'muted small' }, st.full ? 'This round is full, so your guest goes on the waitlist.' : 'Your guest takes one of the open spots.'),
      h('button', { class: 'btn', onClick: () => {
        const n = name.value.trim();
        if (!n) { toast("Type your guest's name."); return; }
        const v = hcp.value.toString().trim();
        if (v && isNaN(parseFloat(v))) { toast('Handicap should be a number, or leave it blank.'); return; }
        const data = { name: n, handicap: v, tee: tee.value, phone: phone.value.trim() };
        if (g) {
          safely(async () => { await updateDoc(doc(db, 'rounds', r.id, 'signups', gid), data); back(); }, 'Guest updated.');
          return;
        }
        const id = 'guest_' + S.user.uid.slice(0, 8) + '_' + Date.now().toString(36);
        const full = st.full;
        safely(async () => {
          await setDoc(doc(db, 'rounds', r.id, 'signups', id), { createdAt: serverTimestamp(), guest: true, ...data, host: S.user.uid });
          back();
        }, full ? n + ' is on the waitlist.' : n + ' is in!');
      } }, g ? 'Save guest' : 'Add guest')))];
}

// ---------- Pairings ----------
// Foursomes fill in automatically as people sign up, balanced by handicap (and keeping guests and
// requested partners together). Until an organizer shuffles or moves someone, the groups are worked out
// fresh from the sign-ups with a fixed random seed per round, so every phone shows the same groups.
// Once an organizer saves an arrangement it's kept: dropouts are taken out, and each later sign-up joins
// their guest/partner if there's room, otherwise the smallest group whose average handicap it evens out best.
function currentGroups(r, st) {
  return computeGroups(r, st.playing, hcpOf, partnerPairs(st.playing));
}
function pairingsSection(r, st) {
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
    h('button', { class: 'btn ghost', onClick: () => copyPairings(r, st) }, 'Copy foursomes'));
  if (org) out.push(h('button', { class: 'btn quiet', onClick: () => shuffle(r, st) }, 'Shuffle for a different mix'));
  return out;
}
// While moving someone, a bar at the bottom says what's happening and offers Cancel.
function swapBar(r, st) {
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
function textPlayers(r, st, text) {
  const nums = [...new Set(st.playing.filter((u) => u !== S.user.uid).map((u) => digits(S.members[u]?.phone || S.guests[u]?.phone)).filter(Boolean))];
  // On a computer there's usually no texting app to open, so copy the message instead.
  if (!isIOS() && !/android/i.test(navigator.userAgent)) {
    if (text === '') { navigator.clipboard.writeText(nums.join(', ')).then(() => toast('Copied everyone\'s numbers.'), () => toast("Couldn't copy on this computer.")); return; }
    copyPairings(r, st); return;
  }
  if (!nums.length) { toast('No phone numbers saved yet. Golfers add theirs on the Profile tab.'); return; }
  location.href = smsHref(nums, text === undefined ? pairingsText(r, st) : text);
}

function screenEditRound() {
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

// ---------- Courses ----------
function screenCourses() {
  const list = Object.values(S.courses).sort((a, b) => a.name.localeCompare(b.name));
  return [header('Where we play', 'Courses'), h('main', null,
    list.length ? h('div', { class: 'list' }, list.map((c) => h('button', { class: 'row', style: 'width:100%;background:none;border-left:0;border-right:0;border-bottom:0;text-align:left', onClick: () => go('course', { id: c.id }) },
      h('div', { class: 'grow' }, h('div', { class: 'title' }, c.name), c.address ? h('div', { class: 'muted small' }, c.address) : null),
      svgIcon('M9 6l6 6-6 6'))))
      : h('div', { class: 'card' }, h('div', { class: 'muted' }, isOrganizer() ? 'Add the courses your group plays.' : 'No courses added yet.')),
    isOrganizer() ? h('button', { class: 'btn dashed', onClick: () => go('editCourse', {}) }, '+ Add a course') : null), navBar('courses')];
}
function screenCourse() {
  const c = S.courses[S.params.id];
  if (!c) return [header('Course', 'Not found', true), h('main', null)];
  const mapUrl = (isIOS() ? 'https://maps.apple.com/?q=' : 'https://www.google.com/maps/search/?api=1&query=') + encodeURIComponent(c.address || c.name);
  const site = c.website && /^https?:\/\//i.test(c.website) ? c.website : (c.website ? 'https://' + c.website : '');
  if (!c.og) setTimeout(() => autoMatchCourse(c), 0);
  return [header('Course', c.name, true), h('main', null,
    h('div', { class: 'card' },
      c.address ? h('div', null, c.address) : null,
      c.phone ? h('div', { class: 'muted' }, c.phone) : null,
      c.notes ? h('div', { style: 'white-space:pre-line' }, c.notes) : null),
    courseFacts(c),
    h('div', { class: 'btns' },
      h('a', { class: 'btn ghost', style: 'display:flex;align-items:center;justify-content:center;text-decoration:none', href: mapUrl, target: '_blank', rel: 'noopener' }, 'Directions'),
      c.phone ? h('a', { class: 'btn ghost', style: 'display:flex;align-items:center;justify-content:center;text-decoration:none', href: 'tel:' + digits(c.phone) }, 'Call') : null,
      site ? h('a', { class: 'btn ghost', style: 'display:flex;align-items:center;justify-content:center;text-decoration:none', href: site, target: '_blank', rel: 'noopener' }, 'Website') : null),
    holeMapsButton(c.id),
    upcomingAt(c.id),
    isOrganizer() ? h('div', { class: 'card' },
      h('div', { class: 'title' }, 'Hole maps'),
      h('div', { class: 'muted small' }, S.maps[c.id] ? S.maps[c.id].holes.length + ' holes from OpenStreetMap. Refresh to pick up changes people have made there.'
        : S.maps[c.id] === null ? 'Look this course up in OpenStreetMap. If volunteers have mapped its holes, everyone gets a map of each one.' : 'Checking…'),
      h('button', { class: 'smallbtn', style: 'align-self:flex-start', disabled: !!S.mapBusy[c.id] || S.maps[c.id] === undefined, onClick: () => findHoleMaps(c) },
        S.mapBusy[c.id] ? 'Looking…' : S.maps[c.id] ? 'Refresh hole maps' : 'Find hole maps')) : null,
    isOrganizer() ? h('button', { class: 'btn quiet', onClick: () => go('editCourse', { id: c.id }) }, 'Edit course') : null)];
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

// ---------- Scores and standings ----------
// After a round, golfers enter their own score (organizers can enter anyone's). Scores are kept per round
// in rounds/{id}/scores/{uid}, with the golfer's handicap at the time, so standings can show net scores.
// The app also estimates a handicap from recent scores, using each course's tee ratings from the open
// course database (looked up automatically) and the World Handicap System's "best of your last 20" table.
const scoresOf = (rid) => S.scores[rid] || {};
async function loadScores(rid) {
  const ss = await getDocs(collection(db, 'rounds', rid, 'scores'));
  const out = {}; ss.forEach((d) => { out[d.id] = d.data(); });
  S.scores[rid] = out;
  return out;
}
// The round and who played, whether it's an upcoming (today's) round or a past one.
function roundForScores(id) {
  const live = S.rounds.find((x) => x.id === id);
  if (live) { const st = roundState(live); return { r: live, playing: st.playing, st }; }
  const p = S.past?.rounds.find((x) => x.r.id === id);
  if (!p) return null;
  const spots = (p.r.teeTimes || []).length * 4;
  const { playing, waiting } = splitSignups(p.signups, spots);
  return { r: p.r, playing, st: { spots, playing, waiting, inRound: playing.includes(S.user.uid), onWait: false, full: playing.length >= spots } };
}
const canScore = (r) => r.date <= todayStr();
function screenScores() {
  const info = roundForScores(S.params.id);
  if (!info) return [header('Scores', 'Not found', true), h('main', null, h('div', { class: 'card' }, 'This round was removed.'))];
  const { r, playing, st } = info;
  if (!S.scores[r.id]) { loadScores(r.id).then(() => { if (S.screen === 'scores') render(true); }, (e) => { console.error(e); toast(friendlyError(e)); }); return [header('Scores', courseName(r.courseId), true), h('main', null, h('div', { class: 'center' }, 'Loading…'))]; }
  const org = isOrganizer(), uid = S.user.uid, have = scoresOf(r.id);
  const order = currentGroups(r, st).flatMap((g) => g.players);
  const people = order.filter((u) => org || u === uid);
  const inputs = {};
  const rows = people.map((u) => {
    const inp = h('input', { type: 'number', inputmode: 'numeric', min: 18, max: 200, step: 1, placeholder: '–', value: have[u]?.gross ?? '', 'aria-label': 'Score for ' + nameOf(u), style: 'width:96px;flex-shrink:0;text-align:center' });
    inputs[u] = inp;
    return h('div', { class: 'row' }, avatar(u), h('span', { class: 'grow', style: u === uid ? 'font-weight:700' : '' }, nameOf(u), isGuest(u) ? h('span', { class: 'muted small' }, ' (guest)') : null), inp);
  });
  const others = org ? [] : order.filter((u) => u !== uid && have[u]);
  return [header('Scores', fmtDay(r.date) + ' · ' + courseName(r.courseId), true), h('main', null,
    !playing.includes(uid) && !org ? h('div', { class: 'card' }, h('div', { class: 'muted' }, "You weren't in this round, so there's no score to enter.")) : null,
    people.length ? [h('div', { class: 'muted small' }, org ? 'Enter 18-hole scores (the total strokes). Leave a box empty if you don\'t know it.' : 'Your 18-hole score: the total strokes.'),
      h('div', { class: 'list' }, rows),
      playing.includes(uid) ? holeMapsButton(r.courseId, r.id, 'Enter my score hole by hole') : null,
      h('button', { class: 'btn', onClick: () => {
        const b = writeBatch(db); let n = 0, bad = '';
        for (const [u, inp] of Object.entries(inputs)) {
          const v = inp.value.trim();
          if (v === '') { if (have[u]) { b.delete(doc(db, 'rounds', r.id, 'scores', u)); n++; } continue; }
          const g = Number(v);
          if (!Number.isInteger(g) || g < 18 || g > 200) { bad = nameOf(u); break; }
          if (have[u]?.gross === g) continue;
          const hv = parseFloat(hcpRaw(u));
          b.set(doc(db, 'rounds', r.id, 'scores', u), { gross: g, hcp: isNaN(hv) ? null : hv, by: uid, at: serverTimestamp() }); n++;
        }
        if (bad) { toast('Check the score for ' + bad + ': it should be a whole number between 18 and 200.'); return; }
        if (!n) { back(); return; }
        safely(async () => { await b.commit(); await loadScores(r.id); S.standings = null; back(); }, n === 1 ? 'Score saved.' : 'Scores saved.');
      } }, 'Save')] : null,
    others.length ? [h('h2', null, 'Other scores'), h('div', { class: 'list' }, others.map((u) => h('div', { class: 'row' }, avatar(u), h('span', { class: 'grow' }, nameOf(u)), h('b', null, have[u].gross))))] : null)];
}
// A one-line summary of a round's scores, lowest first.
function scoresSummary(rid) {
  const sc = Object.entries(scoresOf(rid)).sort((a, b) => a[1].gross - b[1].gross);
  return sc.length ? sc.map(([u, x]) => firstOf(u) + ' ' + x.gross).join(', ') : '';
}

// Score differential for one round, if the course has a rating and slope.
// Score differential, using the course database's rating and slope for the tees the golfer plays
// (the tee color on their profile). Null if the course has no tee data.
function differential(r, gross, uid) {
  const t = teeFor(S.courses[r.courseId], uid);
  return t ? Math.round((113 / t.slope) * (gross - t.rating) * 10) / 10 : null;
}
// World Handicap System: average of the best differentials from the most recent 20, with the
// adjustments it uses for fewer than 20 scores. Needs at least 3.
const WHS = { 3: [1, -2], 4: [1, -1], 5: [1, 0], 6: [2, -1], 7: [2, 0], 8: [2, 0], 9: [3, 0], 10: [3, 0], 11: [3, 0], 12: [4, 0], 13: [4, 0], 14: [4, 0], 15: [5, 0], 16: [5, 0], 17: [6, 0], 18: [6, 0], 19: [7, 0], 20: [8, 0] };
function handicapEstimate(diffs) {
  const recent = diffs.slice(0, 20);
  const rule = WHS[recent.length];
  if (!rule) return null;
  const best = recent.slice().sort((a, b) => a - b).slice(0, rule[0]);
  return Math.round((best.reduce((a, b) => a + b, 0) / best.length + rule[1]) * 10) / 10;
}
// Loads a year of rounds and their scores for the standings page.
async function loadStandings() {
  S.standings = { loading: true }; render(true);
  try {
    const d = new Date(); d.setFullYear(d.getFullYear() - 1);
    const from = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const snap = await getDocs(query(collection(db, 'rounds'), where('date', '>=', from), where('date', '<=', todayStr()), orderBy('date', 'desc')));
    const rounds = await Promise.all(snap.docs.map(async (x) => { const r = { id: x.id, ...x.data() }; return { r, scores: await loadScores(r.id) }; }));
    S.standings = { loading: false, rounds };
  } catch (e) { console.error(e); S.standings = { loading: false, rounds: [], error: true }; }
  if (S.screen === 'standings') render(true);
}
function screenStandings() {
  if (!S.standings) { setTimeout(loadStandings, 0); return [header('This year', 'Standings', true), h('main', null, h('div', { class: 'center' }, 'Loading…'))]; }
  if (S.standings.loading) return [header('This year', 'Standings', true), h('main', null, h('div', { class: 'center' }, 'Loading…'))];
  const year = String(new Date().getFullYear());
  const per = {}; // uid -> { gross: [], net: [], diffs: [] (newest first) }
  for (const { r, scores } of S.standings.rounds) for (const [u, x] of Object.entries(scores)) {
    if (isGuest(u) || !S.members[u]) continue;
    const p = per[u] ||= { gross: [], net: [], diffs: [] };
    const dv = differential(r, x.gross, u); if (dv != null) p.diffs.push(dv);
    if (r.date.startsWith(year)) { p.gross.push(x.gross); if (x.hcp != null) p.net.push(x.gross - x.hcp); }
  }
  const avg = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  const table = Object.entries(per).filter(([, p]) => p.gross.length).map(([u, p]) => ({ u, n: p.gross.length, best: Math.min(...p.gross), avgGross: avg(p.gross), avgNet: avg(p.net), est: handicapEstimate(p.diffs) }))
    .sort((a, b) => (a.avgNet ?? a.avgGross + 100) - (b.avgNet ?? b.avgGross + 100));
  const mine = per[S.user.uid], myEst = mine ? handicapEstimate(mine.diffs) : null;
  return [header(year, 'Standings', true), h('main', null,
    S.standings.error ? h('div', { class: 'card' }, "Couldn't load scores. Check your connection and try again.") : null,
    table.length ? [
      h('div', { class: 'muted small' }, 'Ranked by average net score this year (score minus handicap at the time). Enter scores from Past rounds.'),
      h('div', { class: 'list' }, table.map((t, i) => h('div', { class: 'row' },
        h('b', { style: 'width:24px;text-align:right;flex-shrink:0' }, i + 1),
        avatar(t.u),
        h('div', { class: 'grow' }, h('div', { style: 'font-weight:' + (t.u === S.user.uid ? 700 : 600) }, nameOf(t.u)),
          h('div', { class: 'muted small' }, t.n + (t.n === 1 ? ' round' : ' rounds') + ' · best ' + t.best + ' · avg ' + t.avgGross.toFixed(1) + (t.est != null ? ' · est. hcp ' + t.est.toFixed(1) : ''))),
        h('div', { style: 'text-align:right' }, h('div', { style: 'font-weight:700' }, t.avgNet != null ? t.avgNet.toFixed(1) : '–'), h('div', { class: 'muted small' }, 'net')))))]
      : h('div', { class: 'card' }, h('div', { class: 'muted' }, 'No scores yet this year. After a round, enter scores from Past rounds.')),
    myEst != null ? h('div', { class: 'card' },
      h('div', { class: 'title', style: 'display:flex;align-items:center;gap:6px' }, 'Your estimated handicap: ' + myEst.toFixed(1), infoBtn('handicap')),
      h('div', { class: 'muted small' }, 'Worked out from your last ' + Math.min(20, mine.diffs.length) + ' scores here, the official way, using each course\'s rating and slope for your ' + teeOf(S.user.uid).toLowerCase() + ' tees. Your handicap app may differ, since it sees rounds you play elsewhere. Your profile says ' + fmtHcp(S.user.uid) + '.'),
      h('button', { class: 'linkbtn', onClick: () => safely(() => updateDoc(doc(db, 'members', S.user.uid), { handicap: myEst }), 'Handicap updated to ' + myEst.toFixed(1) + '.') }, 'Use ' + myEst.toFixed(1) + ' on my profile'))
      : (mine && mine.gross.length ? h('div', { class: 'muted small' }, 'Handicap estimates appear after 3 scores at courses the open course database has tee ratings for.') : null),
    h('button', { class: 'btn quiet', onClick: () => loadStandings() }, 'Refresh'))];
}

// ---------- Past rounds ----------
// Loaded when opened (not kept live): the last 20 rounds, who played, and the foursomes.
async function loadPast() {
  S.past = { loading: true, rounds: [] }; render(true);
  try {
    const snap = await getDocs(query(collection(db, 'rounds'), where('date', '<', todayStr()), orderBy('date', 'desc'), limit(20)));
    const rounds = await Promise.all(snap.docs.map(async (d) => {
      const r = { id: d.id, ...d.data() };
      const ss = await getDocs(query(collection(db, 'rounds', d.id, 'signups'), orderBy('createdAt')));
      const signups = ss.docs.map((x) => {
        const data = x.data();
        if (isGuest(x.id)) S.guests[x.id] = { name: data.name, handicap: data.handicap, tee: data.tee, host: data.host, phone: data.phone || '' };
        return { uid: x.id, at: data.createdAt ? data.createdAt.toMillis() : 0 };
      });
      await loadScores(d.id).catch(() => {});
      return { r, signups };
    }));
    S.past = { loading: false, rounds };
  } catch (e) { console.error(e); S.past = { loading: false, rounds: [], error: true }; }
  if (S.screen === 'history') render(true);
}
function screenHistory() {
  if (!S.past) { setTimeout(loadPast, 0); return [header('History', 'Past rounds', true), h('main', null, h('div', { class: 'center' }, 'Loading…'))]; }
  const p = S.past;
  if (p.loading) return [header('History', 'Past rounds', true), h('main', null, h('div', { class: 'center' }, 'Loading…'))];
  const cards = p.rounds.map(({ r, signups }) => {
    const spots = (r.teeTimes || []).length * 4;
    const { playing, waiting } = splitSignups(signups, spots);
    const st = { spots, playing, waiting, inRound: playing.includes(S.user.uid), onWait: false, full: playing.length >= spots };
    const groups = currentGroups(r, st).filter((g) => g.players.length);
    return h('div', { class: 'card' },
      h('div', { class: 'title' }, fmtDay(r.date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + courseName(r.courseId)),
      st.inRound ? h('div', null, h('span', { class: 'badge in' }, 'You played')) : null,
      groups.length ? groups.map((g) => h('div', { class: 'muted' }, h('b', { style: 'color:var(--ink)' }, fmtTime(g.time) + ': '), g.players.map(nameOf).join(', ')))
        : h('div', { class: 'muted' }, 'Nobody signed up.'),
      scoresSummary(r.id) ? h('div', null, h('b', null, 'Scores: '), scoresSummary(r.id)) : null,
      (st.inRound || isOrganizer()) && playing.length ? h('button', { class: 'smallbtn', style: 'align-self:flex-start', onClick: () => go('scores', { id: r.id }) },
        isOrganizer() ? 'Enter scores' : (scoresOf(r.id)[S.user.uid] ? 'Change my score' : 'Enter my score')) : null,
      st.inRound && hasMap(r.courseId) ? h('button', { class: 'smallbtn', style: 'align-self:flex-start', onClick: () => go('hole', { course: r.courseId, n: 1, round: r.id }) }, 'Hole by hole') : null);
  });
  return [header('History', 'Past rounds', true), h('main', null,
    p.error ? h('div', { class: 'card' }, "Couldn't load past rounds. Check your connection and try again.") : null,
    cards.length ? cards : (p.error ? null : h('div', { class: 'card' }, h('div', { class: 'muted' }, 'No past rounds yet.'))),
    h('button', { class: 'btn quiet', onClick: () => loadPast() }, 'Refresh'))];
}
function screenEditCourse() {
  const c = S.params.id ? S.courses[S.params.id] : null;
  const f = (ph, v, type) => h('input', { placeholder: ph, value: v || '', type: type || 'text' });
  const name = f(S.settings?.placesKey ? 'Start typing to search Google' : 'Oak Ridge Country Club', c?.name), address = f('Street, city', c?.address), phone = f('Pro shop phone', c?.phone, 'tel'), website = f('Website', c?.website, 'url');
  const notes = h('textarea', { placeholder: 'Green fees, cart rules, dress code' }, c?.notes || '');
  const geo = { lat: c?.lat ?? null, lng: c?.lng ?? null, address: c?.address || '' }; // map position, for the weather
  let og = c?.og || null;
  const ogNote = h('div', { class: 'muted small' });
  const drawOg = () => {
    ogNote.textContent = og ? 'Scorecard and tees saved from the open course database: ' + og.name + (og.tees.length ? ' (' + og.tees.length + ' tees)' : '') + '.' : '';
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
        toast('Got the scorecard' + (og.tees.length ? ' and ' + og.tees.length + ' tees' : '') + '. Tap Save course to keep it.');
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
      c ? h('button', { class: 'btn danger', onClick: () => { if (confirm('Delete ' + c.name + '?')) safely(async () => { await deleteDoc(doc(db, 'courses', c.id)); tab('courses'); }, 'Course deleted.'); } }, 'Delete course') : null))];
}

// Course search: suggestions from Google Places as you type a name; picking one fills in the details.
// The key is pasted by an organizer in Organizer tools (kept in the database, not in the code), and only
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
function mapboxKeyCard() {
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
function placesKeyCard() {
  const key = h('input', { autocomplete: 'off', placeholder: 'Paste the Google API key', value: S.settings.placesKey || '' });
  return [h('h2', null, 'Course search'),
    h('div', { class: 'card' },
      h('div', { class: 'muted small' }, 'With a Google Places API key, typing a course name when adding a course suggests matches and fills in the address, phone and website.'),
      h('label', null, 'Google API key', key),
      h('button', { class: 'btn ghost', onClick: () => safely(() => updateDoc(doc(db, 'settings', 'app'), { placesKey: key.value.trim() }), key.value.trim() ? 'Saved. Try it under Courses › Add a course.' : 'Course search turned off.') }, 'Save key'))];
}

// ---------- Profile ----------
function screenProfile(firstTime) {
  // First time in: if an organizer already added this person by hand with this email, start from that.
  const myEmail = (S.user.email || '').toLowerCase();
  const seed = !me() && myEmail ? Object.entries(S.members).find(([u, r]) => isRoster(u) && r.email === myEmail)?.[1] : null;
  const m = me() || seed || {};
  const name = h('input', { autocomplete: 'name', placeholder: 'First and last name', value: m.name || '' });
  const phone = h('input', { type: 'tel', autocomplete: 'tel', placeholder: '(555) 555-1234', value: m.phone || '' });
  const hcp = h('input', { type: 'number', inputmode: 'decimal', step: '0.1', placeholder: 'e.g. 14.2', value: m.handicap ?? '' });
  let tee = m.tee || 'White';
  const teeWrap = h('div', { class: 'pills', role: 'radiogroup', 'aria-label': 'Tee box' });
  const drawTees = () => teeWrap.replaceChildren(...TEES.map((t) => h('button', { class: 'pill' + (tee === t ? ' on' : ''), type: 'button', role: 'radio', 'aria-checked': tee === t ? 'true' : 'false', onClick: () => { tee = t; drawTees(); } },
    h('span', { class: 'dot', style: 'background:' + TEE_COLOR[t] }), t)));
  drawTees();
  const others = Object.entries(S.members).filter(([u]) => u !== S.user.uid).sort((a, b) => (a[1].name || '').localeCompare(b[1].name || ''));
  const partner = h('select', { 'aria-label': 'Usual playing partner' }, h('option', { value: '' }, 'No preference'),
    others.map(([u, o]) => h('option', { value: u, selected: m.partner === u ? true : null }, o.name || 'Someone')));
  let photo = m.photo || null;
  const photoBox = h('div', { style: 'display:flex;align-items:center;gap:14px' });
  const picker = h('input', { type: 'file', accept: 'image/*', style: 'display:none' });
  picker.addEventListener('change', async () => {
    const f = picker.files && picker.files[0]; picker.value = '';
    if (!f) return;
    try { photo = await shrinkPhoto(f); drawPhoto(); toast('Looks good. Tap Save to keep it.'); } catch (e) { toast(e.message); }
  });
  const drawPhoto = () => photoBox.replaceChildren(
    photo ? h('img', { class: 'avatar lg', src: photo, alt: 'Your photo' }) : h('span', { class: 'avatar lg', 'aria-hidden': 'true' }, initialsOf(S.user.uid)),
    h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
      h('button', { class: 'btn ghost', type: 'button', onClick: () => picker.click() }, photo ? 'Change photo' : 'Add a photo'),
      photo ? h('button', { class: 'linkbtn', type: 'button', onClick: () => { photo = null; drawPhoto(); } }, 'Remove photo') : null));
  drawPhoto();
  const err = h('div', { class: 'err' });
  const save = () => {
    if (!name.value.trim()) { err.textContent = 'Please add your name so the group knows who you are.'; return; }
    const v = hcp.value === '' ? null : Math.round(parseFloat(hcp.value) * 10) / 10;
    safely(async () => {
      await setDoc(doc(db, 'members', S.user.uid), { name: name.value.trim(), phone: phone.value.trim(), handicap: v, tee, partner: partner.value || null, photo, ...(S.user.emailVerified ? { email: (S.user.email || '').toLowerCase() } : {}) }, { merge: true });
      if (firstTime) tab('rounds');
    }, firstTime ? 'Welcome! Here are the upcoming rounds.' : 'Profile saved.');
  };
  return [header(firstTime ? 'One last step' : 'Profile', firstTime ? 'About you' : (m.name || 'You')), h('main', null,
    h('div', { class: 'card' },
      photoBox, picker,
      h('label', null, 'Name', name),
      h('label', null, 'Mobile number', phone),
      h('div', { class: 'muted small', style: 'margin-top:-2px' }, 'Organizers use this to text the foursomes.'),
      h('label', null, 'Handicap', hcp),
      h('div', { style: 'font-size:14px;font-weight:600' }, 'Tee box you play from'), teeWrap,
      firstTime ? null : h('label', null, 'Like to play with', partner),
      firstTime ? null : h('div', { class: 'muted small', style: 'margin-top:-2px' }, "When you're both in a round, Shuffle puts you in the same group."),
      err,
      h('button', { class: 'btn', onClick: save }, firstTime ? 'Save and continue' : 'Save profile')),
    firstTime ? null : alertsCard(),
    firstTime ? null : h('button', { class: 'btn ghost', onClick: () => go('help') }, 'How it works'),
    firstTime ? null : h('button', { class: 'btn ghost', onClick: () => go('feedback') }, 'Send feedback or report a problem'),
    !firstTime && !isStandalone() ? h('button', { class: 'btn ghost', onClick: () => go('install') }, 'Add this app to your Home Screen') : null,
    !firstTime && isOrganizer() ? h('button', { class: 'btn ghost', onClick: () => go('organizers') }, 'Organizer tools') : null,
    !firstTime && listedOrganizer() && !isOrganizer() ? confirmOrganizerCard() : null,
    !firstTime ? h('div', { class: 'muted small', style: 'text-align:center' }, 'Signed in as ' + (S.user.email || '')) : null,
    h('button', { class: 'btn quiet', onClick: () => signOut(auth) }, 'Sign out')), firstTime ? null : navBar('profile')];
}

// Organizer tools: a short menu, and each part on its own page so nothing is buried.
const ORG_SECTIONS = [
  ['requests', 'Join requests'],
  ['feedback', 'Feedback'],
  ['invites', 'Invite golfers'],
  ['organizers', 'Organizers'],
  ['settings', 'Group settings'],
];
// ---------- Feedback ----------
// Anyone in the group can send an idea, a problem or anything else. Organizers read them in Organizer tools.
const FEEDBACK_KINDS = [['bug', 'Something is broken'], ['idea', 'An idea or request'], ['other', 'Something else']];
function screenFeedback() {
  let kind = 'bug';
  const kinds = h('div', { class: 'pills', role: 'radiogroup', 'aria-label': 'What kind of feedback' });
  const drawKinds = () => kinds.replaceChildren(...FEEDBACK_KINDS.map(([k, label]) => h('button', { class: 'pill' + (kind === k ? ' on' : ''), type: 'button', role: 'radio', 'aria-checked': kind === k ? 'true' : 'false', onClick: () => { kind = k; drawKinds(); } }, label)));
  drawKinds();
  const text = h('textarea', { rows: 6, maxlength: 2000, placeholder: 'What happened, or what would you like? For a problem, say what you tapped and what you expected.' });
  return [header('Profile', 'Send feedback', true), h('main', null,
    h('div', { class: 'card' },
      h('div', { class: 'muted small' }, "The organizers see your message and your name, so they can follow up. Your message (without your name) is also posted on the app's public GitHub page so it can be fixed, so please leave out anything private."),
      kinds,
      h('label', null, 'Your message', text),
      h('button', { class: 'btn', onClick: () => {
        const t = text.value.trim();
        if (!t) { toast('Type a message first.'); return; }
        safely(async () => {
          await addDoc(collection(db, 'feedback'), { uid: S.user.uid, name: me()?.name || '', kind, text: t, at: serverTimestamp(),
            device: (isIOS() ? 'iPhone' : /android/i.test(navigator.userAgent) ? 'Android' : 'Computer') + (isStandalone() ? ', Home Screen app' : ', browser') });
          back();
        }, 'Thanks! The organizers will see it.');
      } }, 'Send'))) ];
}
function feedbackSection() {
  if (!S.feedback.length) return h('div', { class: 'card' }, h('div', { class: 'muted' }, 'No feedback yet. Golfers send it from the Profile tab.'));
  const label = Object.fromEntries(FEEDBACK_KINDS.map(([k, l]) => [k, { bug: 'Problem', idea: 'Idea', other: 'Other' }[k]]));
  return S.feedback.map((f) => h('div', { class: 'card', style: f.done ? 'opacity:.65' : '' },
    h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
      h('span', { class: 'badge' + (f.kind === 'bug' ? ' warn' : '') }, label[f.kind] || 'Other'),
      f.done ? h('span', { class: 'badge closed' }, 'Done') : null,
      h('span', { class: 'muted small' }, (f.name || 'Someone') + (f.at ? ' · ' + f.at.toDate().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''))),
    h('div', { style: 'white-space:pre-line' }, f.text),
    f.device ? h('div', { class: 'muted small' }, f.device) : null,
    f.issue ? h('a', { class: 'small', href: 'https://github.com/kmjaniak/tee-times-app/issues/' + f.issue, target: '_blank', rel: 'noopener' }, 'GitHub issue #' + f.issue) : null,
    h('div', { style: 'display:flex;gap:16px' },
      h('button', { class: 'smallbtn', onClick: () => safely(() => updateDoc(doc(db, 'feedback', f.id), { done: !f.done })) }, f.done ? 'Mark not done' : 'Mark done'),
      h('button', { class: 'smallbtn red', onClick: () => { if (confirm('Delete this feedback?')) safely(() => deleteDoc(doc(db, 'feedback', f.id)), 'Deleted.'); } }, 'Delete'))));
}

// ---------- Phone alerts ----------
// A golfer turns alerts on for each phone. The phone gives us a private push address, saved under their
// account; a scheduled job on GitHub checks the rounds every 15 minutes and sends alerts when:
// you move off the waitlist, the foursomes are set or change, a new round is posted, and the evening before you play.
const pushKey = () => 'pushOn:' + S.user.uid;
const b64ToBytes = (b64) => { const s = atob((b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, (c) => c.charCodeAt(0)); };
async function deviceId(endpoint) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function turnOnAlerts() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast(perm === 'denied' ? 'Alerts are blocked. Turn them on for Tee Times in your phone\'s Settings, then try again.' : 'Alerts are still off.'); return false; }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(S.settings.vapidPublicKey) });
  const json = sub.toJSON();
  await setDoc(doc(db, 'pushDevices', await deviceId(json.endpoint)), { uid: S.user.uid, sub: { endpoint: json.endpoint, keys: json.keys }, at: serverTimestamp() });
  localStorage.setItem(pushKey(), '1');
  toast("Alerts are on. You'll hear about waitlist spots, foursomes, new rounds, and the day before you play.");
  return true;
}
async function turnOffAlerts() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) { await deleteDoc(doc(db, 'pushDevices', await deviceId(sub.endpoint))).catch(() => {}); await sub.unsubscribe(); }
  localStorage.removeItem(pushKey());
  toast('Alerts are off for this phone.');
}
// Which alerts a golfer wants. Saved on their profile (for all their phones); all on unless turned off.
const ALERT_TYPES = [
  ['waitlist', 'A spot opens up for me'],
  ['foursomes', 'Foursomes are set or changed'],
  ['newRound', 'A new round is posted'],
  ['reminder', 'The evening before I play'],
  ['nudge', 'The waitlist reaches 3 (organizers only)'],
];
function alertChoices() {
  const prefs = me()?.alerts || {};
  return h('div', { class: 'list' }, ALERT_TYPES.filter(([key]) => key !== 'nudge' || isOrganizer()).map(([key, label]) => {
    const box = h('input', { type: 'checkbox', style: 'width:24px;min-height:24px;height:24px;flex-shrink:0;accent-color:var(--green)', checked: prefs[key] !== false });
    box.addEventListener('change', () => safely(() => updateDoc(doc(db, 'members', S.user.uid), { ['alerts.' + key]: box.checked })));
    return h('label', { class: 'row', style: 'flex-direction:row;font-weight:500;cursor:pointer' }, box, h('span', { class: 'grow' }, label));
  }));
}
function alertsCard() {
  const box = h('div', { class: 'card' });
  const draw = () => {
    const can = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    let body;
    if (!can && isIOS() && !isStandalone()) body = [h('div', null, 'To get alerts on an iPhone, add this app to your Home Screen first, open it from there, and turn alerts on here.')];
    else if (!can) body = [h('div', { class: 'muted' }, "This browser can't show alerts. Try the app on your phone.")];
    else if (!S.settings.vapidPublicKey) body = [h('div', { class: 'muted' }, 'Alerts are still being set up. Check back soon.')];
    else if (Notification.permission === 'denied') body = [h('div', { class: 'muted' }, "Alerts are blocked for this app. Turn them on in your phone's Settings, under Notifications.")];
    else if (localStorage.getItem(pushKey()) === '1' && Notification.permission === 'granted') body = [
      h('div', null, 'Alerts are on for this phone. Tell me when:'),
      alertChoices(),
      h('button', { class: 'smallbtn', type: 'button', onClick: () => safely(async () => { await turnOffAlerts(); draw(); }) }, 'Turn off alerts')];
    else body = [
      h('div', { class: 'muted small' }, 'Get an alert when you move off the waitlist, when the foursomes are set, when a new round is posted, and the evening before you play.'),
      h('button', { class: 'btn ghost', type: 'button', onClick: () => safely(async () => { await turnOnAlerts(); draw(); }) }, 'Turn on alerts')];
    box.replaceChildren(h('div', { class: 'title' }, 'Phone alerts'), ...body);
  };
  draw();
  return box;
}

function screenOrganizers() {
  const section = S.params.section;
  const orgs = S.settings.organizers || [];
  if (!section) {
    const notJoined = S.invites.filter((iv) => !Object.values(S.members).some((m) => m.email === iv.email)).length + S.linkInvites.filter((iv) => !iv.usedBy).length;
    const golfers = Object.keys(S.members).length;
    const sub = {
      requests: S.requests.length ? S.requests.length + ' waiting for you' : 'Nobody waiting',
      invites: notJoined ? notJoined + ' not signed up yet' : 'Add people by email or cell number',
      golfers: golfers + (golfers === 1 ? ' golfer' : ' golfers') + ', including people without the app',
      organizers: orgs.length + (orgs.length === 1 ? ' organizer' : ' organizers'),
      settings: 'Group name and course search',
      feedback: (() => { const n = S.feedback.filter((f) => !f.done).length; return n ? n + ' new' : 'Ideas and problems golfers sent'; })(),
    };
    return [header('Organizer tools', 'Manage the group', true), h('main', null,
      h('div', { class: 'list' }, ORG_SECTIONS.map(([key, label]) => h('button', { class: 'row hubrow', onClick: () => go('organizers', { section: key }) },
        h('div', { class: 'grow' }, h('div', { class: 'title' }, label), h('div', { class: 'muted small' }, sub[key])),
        key === 'requests' && S.requests.length ? h('span', { class: 'count' }, S.requests.length) : null,
        key === 'feedback' && S.feedback.some((f) => !f.done) ? h('span', { class: 'count' }, S.feedback.filter((f) => !f.done).length) : null,
        svgIcon('M9 6l6 6-6 6')))))];
  }
  const title = (ORG_SECTIONS.find(([k]) => k === section) || [, 'Organizer tools'])[1];
  let body;
  if (section === 'requests') body = [h('div', { class: 'muted small' }, 'People who asked to join without an invite. Approve only people you know: they will see everyone\'s phone numbers.'), requestsSection()];
  else if (section === 'invites') body = invitesSection();
  else if (section === 'feedback') body = feedbackSection();
  else if (section === 'settings') {
    const groupName = h('input', { value: S.settings.groupName || '' });
    body = [h('div', { class: 'card' },
      h('label', null, 'Group name', groupName),
      h('button', { class: 'btn ghost', onClick: () => safely(() => updateDoc(doc(db, 'settings', 'app'), { groupName: groupName.value.trim() || 'Our golf group' }), 'Saved.') }, 'Save name')),
      logoCard(),
      mapboxKeyCard(),
      placesKeyCard()];
  } else {
    const email = h('input', { type: 'email', placeholder: 'their@email.com' });
    const memberEmails = Object.values(S.members).filter((m) => m.email && !orgs.includes(m.email)).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    const sel = h('select', { 'aria-label': 'Pick a member' }, h('option', { value: '' }, 'Or pick a member…'), memberEmails.map((m) => h('option', { value: m.email }, m.name + ' (' + m.email + ')')));
    sel.addEventListener('change', () => { email.value = sel.value; });
    const who = (e) => Object.values(S.members).find((m) => m.email === e)?.name;
    body = [h('div', { class: 'muted small' }, 'Organizers can post rounds, change foursomes, and manage golfers and invites.'),
      h('div', { class: 'list' }, orgs.map((e) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('div', { style: 'font-weight:600' }, who(e) || e), who(e) ? h('div', { class: 'muted small' }, e) : null),
        orgs.length > 1 ? h('button', { class: 'smallbtn red', onClick: () => { if (confirm('Remove ' + (who(e) || e) + ' as an organizer?')) safely(async () => { await updateDoc(doc(db, 'settings', 'app'), { organizers: orgs.filter((x) => x !== e) }); render(true); }, 'Removed.'); } }, 'Remove') : null))),
      h('div', { class: 'card' },
        h('label', null, 'Add an organizer by email', email), sel,
        h('button', { class: 'btn', onClick: () => {
          const e = email.value.trim().toLowerCase();
          if (!e.includes('@')) { toast('Type their email address.'); return; }
          safely(async () => { await updateDoc(doc(db, 'settings', 'app'), { organizers: [...new Set([...orgs, e])] }); render(true); }, 'Added. They can now manage rounds.');
        } }, 'Add organizer'))];
  }
  return [header('Organizer tools', title, true), h('main', null, body)];
}

// A hand-added golfer who has since joined with their own login: same email, or they used an invite made from their entry.
function rosterTwin(rid) {
  const rm = S.members[rid]; if (!rm) return null;
  if (rm.email) { const u = Object.keys(S.members).find((u) => !isRoster(u) && S.members[u].email === rm.email); if (u) return u; }
  const iv = S.linkInvites.find((x) => x.memberId === rid && x.usedBy && S.members[x.usedBy]);
  return iv ? iv.usedBy : null;
}
// Move a hand-added golfer's upcoming rounds and details onto their real login, then drop the hand-added entry.
async function mergeRoster(rid, uid, quiet) {
  const rm = S.members[rid], real = S.members[uid];
  if (!rm || !real) return;
  const b = writeBatch(db);
  for (const r of S.rounds) {
    const ids = (S.signups[r.id] || []).map((x) => x.uid);
    if (!ids.includes(rid)) continue;
    if (!ids.includes(uid)) b.set(doc(db, 'rounds', r.id, 'signups', uid), { createdAt: serverTimestamp() });
    b.delete(doc(db, 'rounds', r.id, 'signups', rid));
    if (r.pairings?.groups?.some((g) => g.players.includes(rid))) {
      b.update(doc(db, 'rounds', r.id), { pairings: { ...r.pairings, groups: r.pairings.groups.map((g) => ({ ...g, players: g.players.map((p) => (p === rid ? uid : p)) })) } });
    }
  }
  for (const [u, m] of Object.entries(S.members)) if (m.partner === rid && u !== rid) b.update(doc(db, 'members', u), { partner: uid });
  const fill = {};
  for (const k of ['phone', 'handicap', 'tee', 'partner']) if ((real[k] == null || real[k] === '') && rm[k] != null && rm[k] !== '') fill[k] = rm[k];
  if (Object.keys(fill).length) b.update(doc(db, 'members', uid), fill);
  b.delete(doc(db, 'members', rid));
  try { await b.commit(); toast((real.name || rm.name || 'A golfer') + ' joined the app, so their hand-added entry was linked to their login.'); }
  catch (e) { console.error(e); if (!quiet) toast(friendlyError(e)); }
}
// Runs in an organizer's app: links hand-added golfers to their real login automatically once everything has loaded.
const autoMerged = new Set();
function autoMergeRoster() {
  if (!S.gate.started || !isOrganizer() || !S.membersLoaded) return;
  if (!S.roundsLoaded || S.rounds.some((r) => !S.signups[r.id])) return; // wait until every round's sign-ups have loaded
  for (const rid of Object.keys(S.members)) {
    if (!isRoster(rid) || autoMerged.has(rid)) continue;
    const uid = rosterTwin(rid);
    if (uid) { autoMerged.add(rid); mergeRoster(rid, uid, true); }
  }
}

// Golfers list in Organizer tools.
//  - "Add a golfer" puts someone on the roster without them needing the app. Organizers can then
//    add them to rounds and they're included in pairings like anyone else.
//  - Invite turns a hand-added golfer into an invite (by email or cell) when the organizer is ready.
//  - Merge: once that person joins with their own login, move their upcoming rounds over and drop the hand-added entry.
//  - Remove: they lose access, their profile and upcoming sign-ups go, and any invite for them is
//    deleted so they can't get straight back in. Their login stays, but only shows "Ask to join".
// ---------- Group ----------
// Everyone in the group. Organizers also see who is on the app and when they last opened it, and can add
// people (without inviting them), invite them, sign them in or out of rounds, edit and remove them.
const agoText = (ms) => {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 60) return 'just now';
  const hrs = Math.round(m / 60); if (hrs < 24) return hrs + (hrs === 1 ? ' hour ago' : ' hours ago');
  const d = Math.round(hrs / 24); if (d < 14) return d === 1 ? 'yesterday' : d + ' days ago';
  return 'on ' + new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};
function memberStatus(uid, m) {
  if (isRoster(uid)) return rosterTwin(uid) ? { text: 'Joined the app: merge to combine', tone: 'warn' } : isInvited(m) ? { text: 'Invited, not on the app yet', tone: 'warn' } : { text: 'Not on the app', tone: 'off' };
  const at = m.seen?.toMillis ? m.seen.toMillis() : 0;
  return { text: at ? 'Opened the app ' + agoText(at) : 'On the app', tone: 'on' };
}
// Sign someone in or out of the upcoming rounds, for golfers who don't use the app.
function roundsSheet(uid, m) {
  if (!S.rounds.length) { toast('No upcoming rounds yet.'); return; }
  sheet((m.name || 'Golfer') + ': rounds', S.rounds.map((r) => {
    const st = roundState(r), inIt = st.playing.includes(uid) || st.waiting.includes(uid);
    const label = fmtDay(r.date) + ' · ' + courseName(r.courseId) + (inIt ? (st.waiting.includes(uid) ? ' (waitlist): take out' : ' (in): take out') : ': sign up');
    return { label, cls: inIt ? 'danger' : 'ghost', run: () => inIt ? leave(r, uid) : join(r, uid) };
  }));
}
function memberSheet(uid, m) {
  const roster = isRoster(uid), twin = roster ? rosterTwin(uid) : null;
  sheet(m.name || 'Golfer', [
    { label: 'Sign up for rounds', run: () => roundsSheet(uid, m) },
    roster && twin ? { label: 'Merge with their new login', run: () => { if (confirm('Move ' + (m.name || 'this golfer') + "'s upcoming rounds to their new login and remove the hand-added entry?")) mergeRoster(uid, twin); } } : null,
    roster && !twin && !isInvited(m) ? { label: 'Invite to the app', run: () => inviteGolfer(uid, m) } : null,
    { label: 'Edit', run: () => go(roster ? 'editGolfer' : 'editGolfer', { id: uid }) },
    uid !== S.user.uid ? { label: 'Remove from the group', cls: 'danger', run: () => removeGolfer(uid, m) } : null,
  ].filter(Boolean));
}
function screenGroup() {
  const org = isOrganizer();
  const orgs = S.settings.organizers || [];
  const list = Object.entries(S.members).sort((a, b) => (a[1].name || '').localeCompare(b[1].name || ''));
  const counts = org ? { on: list.filter(([u]) => !isRoster(u)).length, off: list.filter(([u]) => isRoster(u)).length } : null;
  const rows = list.map(([uid, m]) => {
    const st = org ? memberStatus(uid, m) : null;
    const isOrg = !isRoster(uid) && m.email && orgs.includes(m.email);
    const facts = [m.handicap != null && m.handicap !== '' ? 'Hcp ' + m.handicap : null, m.tee ? m.tee + ' tees' : null].filter(Boolean).join(' · ');
    const inner = [avatar(uid, 'sm'),
      h('div', { class: 'grow' },
        h('div', { style: 'font-weight:600' }, m.name || 'Golfer', uid === S.user.uid ? h('span', { class: 'muted small' }, ' (you)') : null, isOrg ? h('span', { class: 'orgtag' }, 'Organizer') : null),
        facts ? h('div', { class: 'muted small' }, facts) : null,
        st ? h('div', { class: 'mstat ' + st.tone }, st.text) : null),
      org ? svgIcon('M9 6l6 6-6 6') : null];
    return org ? h('button', { class: 'row hubrow', onClick: () => memberSheet(uid, m) }, inner) : h('div', { class: 'row' }, inner);
  });
  return [header(S.settings.groupName || 'Our golf group', 'Group'), h('main', null,
    org && S.requests.length ? h('div', { class: 'news', style: 'background:var(--warn-bg)' },
      h('div', { class: 'grow' }, S.requests.length === 1 ? (S.requests[0].name || 'Someone') + ' is asking to join.' : S.requests.length + ' people are asking to join.'),
      h('button', { class: 'smallbtn', onClick: () => go('organizers', { section: 'requests' }) }, 'Review')) : null,
    org ? h('div', { class: 'btns' },
      h('button', { class: 'btn', onClick: () => go('editGolfer', {}) }, '+ Add someone'),
      h('button', { class: 'btn ghost', onClick: () => go('organizers', { section: 'invites' }) }, 'Invites')) : null,
    org ? h('div', { class: 'muted small' }, 'Adding someone puts them on the roster so you can sign them up for rounds. It doesn\'t send anything. Invite them to the app separately, any time.') : null,
    h('h2', null, list.length + (list.length === 1 ? ' golfer' : ' golfers') + (counts ? ' · ' + counts.on + ' on the app' : '')),
    h('div', { class: 'list' }, rows)), navBar('group')];
}

// Golfer actions, shared by the Group tab and Organizer tools.
const isInvited = (m) => (m.email && S.invites.some((iv) => iv.email === m.email)) || S.linkInvites.some((iv) => iv.memberId && S.members[iv.memberId] === m);
function removeGolfer(uid, m) {
    if (!confirm('Remove ' + (m.name || 'this golfer') + ' from the group?' + (isRoster(uid) ? '' : " They won't be able to see anything until you invite or approve them again."))) return;
    safely(async () => {
      const b = writeBatch(db);
      b.delete(doc(db, 'members', uid));
      b.delete(doc(db, 'access', uid));
      if (m.email) b.delete(doc(db, 'invites', m.email));
      S.linkInvites.filter((iv) => iv.usedBy === uid).forEach((iv) => b.delete(doc(db, 'linkInvites', iv.code)));
      for (const r of S.rounds) for (const su of S.signups[r.id] || []) {
        if (su.uid === uid || S.guests[su.uid]?.host === uid) b.delete(doc(db, 'rounds', r.id, 'signups', su.uid));
      }
      for (const r of S.rounds) if ((S.maybes[r.id] || []).includes(uid)) b.delete(doc(db, 'rounds', r.id, 'maybes', uid));
      await b.commit();
      render(true);
    }, (m.name || 'They') + ' was removed from the group.');
}
function inviteGolfer(uid, m) {
    if (m.email) {
      safely(async () => { await setDoc(doc(db, 'invites', m.email), { name: m.name || '', invitedBy: S.user.uid, at: serverTimestamp() }); render(true); },
        'Invited. Tap Send next to ' + (m.name || 'them') + ' in the invite list to let them know.');
    } else if (m.phone) {
      const iv = { code: newCode(), name: m.name || '', phone: m.phone };
      safely(async () => { await setDoc(doc(db, 'linkInvites', iv.code), { name: iv.name, phone: iv.phone, memberId: uid, invitedBy: S.user.uid, at: serverTimestamp() }); render(true); },
        'Invited. Tap Text next to ' + (m.name || 'them') + ' in the invite list to send their link.');
    } else toast('Add their email or cell number first (tap Edit).');
}

// Add or edit a golfer by hand. They don't need the app; organizers sign them up for rounds.
function screenEditGolfer() {
  const id = S.params.id;
  const m = (id && S.members[id]) || {};
  const name = h('input', { autocomplete: 'off', placeholder: 'First and last name', value: m.name || '' });
  const hcp = h('input', { type: 'number', inputmode: 'decimal', step: '0.1', placeholder: 'Optional', value: m.handicap ?? '' });
  const tee = h('select', { 'aria-label': 'Tees' }, TEES.map((t) => h('option', { value: t, selected: t === (m.tee || 'White') ? true : null }, t)));
  const phone = h('input', { type: 'tel', autocomplete: 'off', placeholder: 'Optional', value: m.phone || '' });
  const email = h('input', { type: 'email', inputmode: 'email', autocomplete: 'off', placeholder: 'Optional', value: m.email || '' });
  const roster = !id || isRoster(id); // people on the app keep their own login email
  return [header('Group', id ? 'Edit golfer' : 'Add someone', true), h('main', null,
    h('div', { class: 'card' },
      roster ? h('div', { class: 'muted small' }, "They don't need the app, and nothing is sent to them. You can sign them up for rounds and they'll be in the pairings. Invite them later if you like.") : null,
      h('label', null, 'Name', name),
      h('label', null, 'Handicap', hcp),
      h('label', null, 'Tees', tee),
      h('label', null, 'Mobile number', phone),
      h('div', { class: 'muted small', style: 'margin-top:-2px' }, 'Used for the group text.'),
      roster ? h('label', null, 'Email', email) : null,
      roster ? h('div', { class: 'muted small', style: 'margin-top:-2px' }, 'Only needed if you invite them later.') : null,
      h('button', { class: 'btn', onClick: () => {
        const n = name.value.trim();
        if (!n) { toast('Type their name.'); return; }
        const v = hcp.value.trim();
        if (v && isNaN(parseFloat(v))) { toast('Handicap should be a number, or leave it blank.'); return; }
        const e = email.value.trim().toLowerCase();
        if (e && !/^[^\s@\/]+@[^\s@\/]+\.[^\s@\/]+$/.test(e)) { toast("That email doesn't look right."); return; }
        const docId = id || 'm_' + newCode().slice(0, 16);
        safely(async () => {
          const data = { name: n, handicap: v === '' ? null : Math.round(parseFloat(v) * 10) / 10, tee: tee.value, phone: phone.value.trim() };
          await setDoc(doc(db, 'members', docId), roster ? { ...data, email: e, addedBy: S.user.uid } : data, { merge: true });
          back();
        }, id ? 'Saved.' : n + ' added. Tap their name to sign them up for rounds.');
      } }, id ? 'Save' : 'Add to the group')))];
}

// ---------- Add to Home Screen ----------
function screenInstall(fromAuth) {
  const ios = isIOS();
  const share = h('span', { class: 'glyph', 'aria-label': 'Share button' }, svgIcon('M12 3v12M7 8l5-5 5 5M5 13v7h14v-7'));
  const dots = h('span', { class: 'glyph', 'aria-label': 'Menu button' }, svgIcon('M12 5v.5M12 12v.5M12 19v.5'));
  const step = (n, ...txt) => h('div', { class: 'step' }, h('div', { class: 'num' }, n), h('div', { class: 'txt' }, ...txt));
  const backBtn = fromAuth ? h('button', { class: 'iconbtn', 'aria-label': 'Back', onClick: () => { S.screen = 'rounds'; render(true); } }, svgIcon('M15 6l-6 6 6 6')) : null;
  const iosSteps = [
    step(1, 'Open this page in ', h('b', null, 'Safari'), ' (the blue compass app).'),
    step(2, 'Tap the ', h('b', null, 'Share'), ' button ', share, '. If you don\'t see it, tap ', h('b', null, '•••'), ' first.'),
    step(3, 'Scroll down and tap ', h('b', null, 'Add to Home Screen'), '.'),
    step(4, 'Tap ', h('b', null, 'Add'), '. Done! Open ', h('b', null, 'Tee Times'), ' from your Home Screen.')];
  const androidSteps = S.installPrompt
    ? [h('button', { class: 'btn', onClick: async () => { S.installPrompt.prompt(); await S.installPrompt.userChoice; S.installPrompt = null; toast('Look for Tee Times on your Home Screen.'); } }, 'Install the app'),
       h('div', { class: 'muted small' }, 'One tap. Then open Tee Times from your Home Screen.')]
    : [step(1, 'Open this page in ', h('b', null, 'Chrome'), '.'),
       step(2, 'Tap the ', h('b', null, 'menu'), ' button ', dots, ' in the top right corner.'),
       step(3, 'Tap ', h('b', null, 'Add to Home screen'), ' (it may say ', h('b', null, 'Install app'), ').'),
       step(4, 'Tap ', h('b', null, 'Install'), ' or ', h('b', null, 'Add'), '. Done!')];
  return [
    fromAuth ? h('header', null, backBtn, h('div', { class: 'titles' }, h('div', { class: 'kicker' }, 'Two taps'), h('h1', null, 'Add to Home Screen'))) : header('Two taps', 'Add to Home Screen', true),
    h('main', null,
      isStandalone() ? h('div', { class: 'card' }, "You're already using the Home Screen app. Nice!") : null,
      h('h2', null, ios ? 'On your iPhone' : 'On your Android phone'),
      h('div', { class: 'card', style: 'gap:16px' }, ios ? iosSteps : androidSteps),
      h('h2', null, ios ? 'Have an Android phone?' : 'Have an iPhone?'),
      h('div', { class: 'card', style: 'gap:16px' }, ios
        ? [step(1, 'In Chrome, tap the ', h('b', null, 'menu'), ' ', dots, ', then ', h('b', null, 'Add to Home screen'), '.')]
        : [step(1, 'In Safari, tap ', h('b', null, 'Share'), ' ', share, ', then ', h('b', null, 'Add to Home Screen'), '.')]))];
}

// ---------- Hole maps ----------
// Hole-by-hole maps come from OpenStreetMap, where volunteers map golf courses: each hole's line from tee
// to green (with its number and par), and the tees, greens, bunkers, fairways and water around it.
// An organizer's phone looks the course up and saves what it finds in courseMaps/{courseId} as one JSON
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
const courseWords = (s) => (s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && !COURSE_FILLER.has(w));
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
// Organizers: look the course up and save its hole maps. quiet = after saving a course, say nothing if none are found.
async function findHoleMaps(c, quiet) {
  if (!isOrganizer() || S.mapBusy[c.id]) return;
  S.mapBusy[c.id] = true; if (!quiet) render(true);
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
const hasMap = (courseId) => { ensureMap(courseId); return !!S.maps[courseId]?.holes?.length; };

// Your own notes and hole-by-hole scores at a course, in myHoles/{uid}_{courseId}. Only you can read them.
// scores: { roundId: [strokes on hole 1, hole 2, ...] }, dates: { roundId: 'YYYY-MM-DD' }, notes: { '7': 'text' }.
function ensureMine(courseId) {
  if (S.mine[courseId] !== undefined || S.mineLoading[courseId]) return;
  S.mineLoading[courseId] = true;
  getDoc(doc(db, 'myHoles', S.user.uid + '_' + courseId)).then((d) => {
    S.mine[courseId] = d.exists() ? d.data() : { uid: S.user.uid, courseId, notes: {}, scores: {}, dates: {} };
  }, (e) => { console.error(e); S.mine[courseId] = { uid: S.user.uid, courseId, notes: {}, scores: {}, dates: {} }; })
    .finally(() => { S.mineLoading[courseId] = false; if (S.screen === 'hole') render(true); });
}
let mineTimer = null;
function saveMine(courseId, after) {
  clearTimeout(mineTimer);
  mineTimer = setTimeout(() => safely(async () => { await setDoc(doc(db, 'myHoles', S.user.uid + '_' + courseId), S.mine[courseId]); if (after) await after(); }), 700);
}

// Draw one hole, turned so you look from the tee toward the green, like a yardage book.
const svgEl = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
function holeLength(hole) {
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

function screenHole() {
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
  if (r && canScore(r.r) && r.playing.includes(S.user.uid) && mine) {
    const rid = r.r.id;
    const arr = mine.scores[rid] || [];
    let cur = arr[hole.n - 1];
    const total = holes.reduce((t, x) => t + (arr[x.n - 1] || 0), 0), done = holes.filter((x) => arr[x.n - 1]).length;
    const sum = h('div', { class: 'muted small' }, done ? done + ' of ' + holes.length + ' holes · ' + total + ' so far' : 'Tap + or − to start at par');
    const num = h('span', { 'aria-live': 'polite', 'aria-label': cur ? cur + ' strokes' : 'No score yet' }, cur || '–');
    const set = (v) => {
      const a = (mine.scores[rid] || []).slice();
      while (a.length < holes.length) a.push(null);
      a[hole.n - 1] = Math.max(1, Math.min(15, v));
      mine.scores[rid] = a; mine.dates[rid] = r.r.date;
      cur = a[hole.n - 1]; num.textContent = cur; num.setAttribute('aria-label', cur + ' strokes');
      const t2 = holes.reduce((t, x) => t + (a[x.n - 1] || 0), 0), d2 = holes.filter((x) => a[x.n - 1]).length;
      sum.textContent = d2 + ' of ' + holes.length + ' holes · ' + t2 + ' so far';
      const full = holes.every((x) => a[x.n - 1]) && holes.length >= 18;
      saveMine(c.id, full ? async () => {
        const gross = holes.reduce((t, x) => t + a[x.n - 1], 0);
        const hv = parseFloat(me()?.handicap);
        await setDoc(doc(db, 'rounds', rid, 'scores', S.user.uid), { gross, hcp: isNaN(hv) ? null : hv, by: S.user.uid, at: serverTimestamp() });
        if (S.scores[rid]) S.scores[rid][S.user.uid] = { gross };
        toast('All ' + holes.length + ' holes in. Your ' + gross + ' is saved to Standings.');
      } : null);
    };
    scoreCard = h('div', { class: 'card' },
      h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:12px' },
        h('div', null, h('div', { class: 'title' }, 'Your score'), sum),
        h('div', { class: 'stepper' },
          h('button', { 'aria-label': 'One less', onClick: () => set(cur ? cur - 1 : (hole.par || 4)) }, '−'),
          num,
          h('button', { 'aria-label': 'One more', onClick: () => set(cur ? cur + 1 : (hole.par || 4)) }, '+'))));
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
function holeMapsButton(courseId, round, label) {
  if (!hasMap(courseId)) return null;
  return h('button', { class: 'btn ghost', onClick: () => go('hole', { course: courseId, n: 1, round: round || null }) }, label || 'Hole maps');
}

// ---------- Satellite hole view ----------
// With a Mapbox key (pasted by an organizer in Organizer tools, kept in the database), each hole is shown
// on satellite photos, turned so the tee is at the bottom and the green at the top, with pinch zoom and drag.
// Our OpenStreetMap hole data is drawn on top. With GPS on and you near the hole, it shows yards from where
// you stand to the front, middle and back of the green. Elevation (free, from Open-Meteo) says if it plays uphill.
const TILE_Z = 17;
const mercX = (lng, z) => (lng + 180) / 360 * 256 * 2 ** z;
const mercY = (lat, z) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 * 2 ** z; };
const metersBetween = ([a1, o1], [a2, o2]) => { const r = Math.PI / 180; return 6371000 * Math.hypot((a2 - a1) * r, (o2 - o1) * r * Math.cos(((a1 + a2) / 2) * r)); };
const YDS = 1.09361;
// The middle of the green: the green mapped nearest the end of the hole line, or the end of the line.
function greenOf(map, hole) {
  const end = hole.p[hole.p.length - 1];
  let best = null, bd = 60;
  for (const f of map.f) if (f.t === 'green') { const d = Math.min(...f.p.map((q) => metersBetween(q, end))); if (d < bd) { bd = d; best = f.p; } }
  const mid = best ? [best.reduce((t, q) => t + q[0], 0) / best.length, best.reduce((t, q) => t + q[1], 0) / best.length] : end;
  return { mid, poly: best };
}
// Front and back of the green, as seen from a spot: the green's nearest and farthest edge along the line of play.
function greenYards(from, g) {
  const mid = metersBetween(from, g.mid) * YDS;
  if (!g.poly) return { front: null, mid, back: null };
  const kx = Math.cos(from[0] * Math.PI / 180);
  const v = [(g.mid[1] - from[1]) * kx, g.mid[0] - from[0]], L = Math.hypot(v[0], v[1]) || 1;
  const along = g.poly.map((q) => (((q[1] - from[1]) * kx) * v[0] + (q[0] - from[0]) * v[1]) / L);
  const m = 111320 * YDS;
  return { front: Math.min(...along) * m, mid, back: Math.max(...along) * m };
}
// Uphill or downhill, tee to green, in yards. Looked up once per hole.
const elevCache = {};
function holeElevation(key, tee, green, done) {
  if (key in elevCache) return elevCache[key];
  elevCache[key] = undefined;
  fetch('https://api.open-meteo.com/v1/elevation?latitude=' + tee[0] + ',' + green[0] + '&longitude=' + tee[1] + ',' + green[1])
    .then((r) => r.json()).then((d) => { elevCache[key] = Array.isArray(d.elevation) ? (d.elevation[1] - d.elevation[0]) * YDS : null; done(); })
    .catch(() => { elevCache[key] = null; });
  return undefined;
}
const elevText = (dy) => dy == null ? '' : Math.abs(dy) < 2 ? 'Plays flat' : 'Plays ' + Math.round(Math.abs(dy)) + ' yds ' + (dy > 0 ? 'uphill' : 'downhill');
// GPS: one watch while the hole screen is open.
function startGps() {
  if (S.gps.watch != null || !navigator.geolocation) return;
  S.gps.on = true;
  S.gps.watch = navigator.geolocation.watchPosition((p) => {
    S.gps.pos = [p.coords.latitude, p.coords.longitude]; S.gps.acc = p.coords.accuracy;
    S.gps.listeners.forEach((f) => f());
  }, (e) => { stopGps(); toast(e.code === 1 ? 'Location is off for this app. Turn it on in Settings to see yards from where you are.' : "Couldn't get your location."); render(true); },
  { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
}
function stopGps() { if (S.gps.watch != null) navigator.geolocation.clearWatch(S.gps.watch); S.gps.watch = null; S.gps.on = false; S.gps.pos = null; }

function satMap(map, hole, key, courseId) {
  const Z = TILE_Z;
  const g = greenOf(map, hole);
  const tee = hole.p[0];
  const ox = Math.floor(mercX(tee[1], Z) / 256) * 256 - 256 * 4, oy = Math.floor(mercY(tee[0], Z) / 256) * 256 - 256 * 4;
  const W = ([la, lo]) => [mercX(lo, Z) - ox, mercY(la, Z) - oy];
  const line = hole.p.map(W), gw = W(g.mid);
  const ang = -Math.atan2(gw[0] - line[0][0], -(gw[1] - line[0][1]));
  const cs = Math.cos(ang), sn = Math.sin(ang);
  const box = h('div', { class: 'satmap', role: 'img', 'aria-label': 'Satellite map of hole ' + hole.n });
  const world = h('div', { class: 'satworld' });
  const pins = h('div', { class: 'satpins' });
  box.append(world, pins);
  // Tiles around the hole (about 250 m beyond it on every side).
  const xs = line.map((q) => q[0]), ys = line.map((q) => q[1]);
  const pad = 256 * 1.2;
  const tx0 = Math.floor((Math.min(...xs) - pad) / 256), tx1 = Math.floor((Math.max(...xs) + pad) / 256);
  const ty0 = Math.floor((Math.min(...ys) - pad) / 256), ty1 = Math.floor((Math.max(...ys) + pad) / 256);
  // Mapbox's style tiles first (what a default public token is made for), then its older tile address.
  const tok = encodeURIComponent(key);
  const tileUrls = (x, y) => ['https://api.mapbox.com/styles/v1/mapbox/satellite-v9/tiles/256/' + Z + '/' + x + '/' + y + '@2x?access_token=' + tok,
    'https://api.mapbox.com/v4/mapbox.satellite/' + Z + '/' + x + '/' + y + '@2x.jpg90?access_token=' + tok];
  let loaded = 0, failed = 0, noted = false;
  const satNote = () => {
    if (noted || loaded) return; noted = true;
    const note = h('div', { class: 'satnote' }, "Satellite photos didn't load. Check the Mapbox token in Organizer tools, Settings.");
    box.append(note);
    // Ask Mapbox why, so the message says what to fix.
    fetch(tileUrls(tx0 + ox / 256, ty0 + oy / 256)[0]).then(async (r) => {
      if (r.ok) return;
      let why = ''; try { why = (await r.json()).message || ''; } catch { /* not JSON */ }
      note.textContent = "Satellite photos didn't load" + (why ? ' (Mapbox says: ' + why + ')' : ' (error ' + r.status + ')') + '. Check the Mapbox token in Organizer tools, Settings.';
    }).catch(() => { note.textContent = "Satellite photos didn't load. Check your connection, or the Mapbox token in Organizer tools, Settings."; });
  };
  for (let tx = tx0; tx <= tx1; tx++) for (let ty = ty0; ty <= ty1; ty++) {
    const urls = tileUrls(tx + ox / 256, ty + oy / 256);
    let k = 0;
    const img = h('img', { class: 'sattile', alt: '', draggable: 'false', style: 'left:' + tx * 256 + 'px;top:' + ty * 256 + 'px', src: urls[0] });
    img.addEventListener('load', () => { img.style.visibility = ''; loaded++; const n = box.querySelector('.satnote'); if (n) n.remove(); });
    // Phones sometimes drop a few of the many photo requests at once, so retry each a few times, more slowly each time.
    let tries = 0;
    img.addEventListener('error', () => {
      if (++k < urls.length) { img.src = urls[k]; return; }
      if (tries < 3 && (loaded || tries < 1)) { tries++; k = 0; setTimeout(() => { if (img.isConnected) img.src = urls[0] + '&retry=' + tries; }, 800 * tries * tries); return; }
      img.style.visibility = 'hidden';
      if (++failed >= 3) satNote();
    });
    world.append(img);
  }
  // Outlines of greens, tees and bunkers, and the hole's line, drawn in the same coordinates.
  const svg = svgEl('svg', { class: 'satsvg', width: (tx1 + 1) * 256, height: (ty1 + 1) * 256 });
  for (const f of map.f) {
    if (!['green', 'tee', 'bunker'].includes(f.t)) continue;
    const pts = f.p.map(W);
    if (!pts.some(([x, y]) => x > tx0 * 256 && x < (tx1 + 1) * 256 && y > ty0 * 256 && y < (ty1 + 1) * 256)) continue;
    svg.append(svgEl('path', { d: 'M' + pts.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L') + 'Z', class: 'so-' + f.t }));
  }
  const holeLine = svgEl('polyline', { class: 'so-line', points: line.map(([x, y]) => x.toFixed(1) + ',' + y.toFixed(1)).join(' ') });
  const shot = svgEl('line', { class: 'so-shot' }), walked = svgEl('line', { class: 'so-walked' });
  svg.append(holeLine, walked, shot);
  world.append(svg);
  // View: screen = translate + rotate(ang) * scale * world.
  const st = { s: 1, tx: 0, ty: 0 };
  const toScreen = ([x, y]) => [st.tx + st.s * (x * cs - y * sn), st.ty + st.s * (x * sn + y * cs)];
  const pin = (cls, html) => { const e = h('div', { class: 'satpin ' + cls }); if (html != null) e.textContent = html; pins.append(e); return e; };
  const teePin = pin('tee'), flagPin = pin('flag'), youPin = pin('you'), shotPill = pin('pill');
  const markers = [100, 150, 200, 250].map((yd) => ({ yd, el: pin('mark', String(yd)), at: null }));
  const bendPill = pin('pill dark');
  // Points along the line at a given distance back from the green.
  const backAlong = (m) => {
    const pts = hole.p.slice().reverse(); let acc = metersBetween(g.mid, pts[0]);
    if (acc > m) return null;
    for (let k = 1; k < pts.length; k++) {
      const d = metersBetween(pts[k - 1], pts[k]);
      if (acc + d >= m) { const t = (m - acc) / d; return [pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * t, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * t]; }
      acc += d;
    }
    return null;
  };
  markers.forEach((mk) => { const q = backAlong(mk.yd / YDS); mk.at = q && metersBetween(q, tee) > 40 ? W(q) : null; });
  const bend = hole.p.length > 2 ? hole.p[Math.floor(hole.p.length / 2)] : null;
  if (bend) { let m = 0; for (let k = 1; k <= Math.floor(hole.p.length / 2); k++) m += metersBetween(hole.p[k - 1], hole.p[k]); bendPill.textContent = Math.round(m * YDS); }
  // "On this hole": within about 70 m of its tee-to-green line, or near its green.
  const offLine = (q) => {
    const kx = Math.cos(q[0] * Math.PI / 180) * 111320, ky = 110540;
    let best = Infinity;
    for (let k = 1; k < hole.p.length; k++) {
      const ax = (hole.p[k - 1][1] - q[1]) * kx, ay = (hole.p[k - 1][0] - q[0]) * ky, bx = (hole.p[k][1] - q[1]) * kx, by = (hole.p[k][0] - q[0]) * ky;
      const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / ((dx * dx + dy * dy) || 1)));
      best = Math.min(best, Math.hypot(ax + dx * t, ay + dy * t));
    }
    return best;
  };
  const near = () => !!S.gps.pos && (offLine(S.gps.pos) < 70 || metersBetween(S.gps.pos, g.mid) < 60);
  const place = (el, p, show = true) => { if (!p || !show) { el.style.display = 'none'; return; } const [x, y] = toScreen(p); el.style.display = ''; el.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)'; };
  const draw = () => {
    world.style.transform = 'translate(' + st.tx + 'px,' + st.ty + 'px) rotate(' + ang + 'rad) scale(' + st.s + ')';
    const gpsHere = near();
    const you = gpsHere ? W(S.gps.pos) : null;
    place(teePin, line[0]); place(flagPin, gw);
    place(youPin, you);
    holeLine.style.display = gpsHere ? 'none' : '';
    markers.forEach((mk) => place(mk.el, mk.at, !gpsHere));
    place(bendPill, bend ? W(bend) : null, !gpsHere && !!bend);
    if (you) {
      shot.setAttribute('x1', you[0]); shot.setAttribute('y1', you[1]); shot.setAttribute('x2', gw[0]); shot.setAttribute('y2', gw[1]);
      walked.setAttribute('x1', line[0][0]); walked.setAttribute('y1', line[0][1]); walked.setAttribute('x2', you[0]); walked.setAttribute('y2', you[1]);
      shotPill.textContent = Math.round(metersBetween(S.gps.pos, g.mid) * YDS);
      place(shotPill, [(you[0] + gw[0]) / 2, (you[1] + gw[1]) / 2]);
    } else { shot.removeAttribute('x1'); walked.removeAttribute('x1'); place(shotPill, null); }
    shot.style.display = walked.style.display = you ? '' : 'none';
  };
  // Fit the hole (tee to green) in the box, with room for the markers.
  const fit = () => {
    const bw = box.clientWidth || 360, bh = box.clientHeight || 480;
    const rot = line.concat([gw]).map(([x, y]) => [x * cs - y * sn, x * sn + y * cs]);
    const rx = rot.map((q) => q[0]), ry = rot.map((q) => q[1]);
    const w = Math.max(...rx) - Math.min(...rx), hh = Math.max(...ry) - Math.min(...ry);
    st.s = Math.min((bw - 110) / Math.max(w, 1), (bh - 110) / Math.max(hh, 1), 4);
    st.tx = bw / 2 - st.s * (Math.min(...rx) + Math.max(...rx)) / 2;
    st.ty = bh / 2 - st.s * (Math.min(...ry) + Math.max(...ry)) / 2 + 8;
    draw();
  };
  const zoomAt = (k, cx, cy) => {
    const ns = Math.max(0.25, Math.min(8, st.s * k)); k = ns / st.s;
    st.tx = cx - (cx - st.tx) * k; st.ty = cy - (cy - st.ty) * k; st.s = ns; draw();
  };
  // Drag with one finger, pinch with two; mouse wheel on a computer.
  const ptrs = new Map(); let last = null;
  box.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; box.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]); last = null; });
  box.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return;
    const prev = ptrs.get(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptrs.size === 1) { st.tx += e.clientX - prev[0]; st.ty += e.clientY - prev[1]; draw(); return; }
    const [a, b] = [...ptrs.values()]; const r = box.getBoundingClientRect();
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]), c = [(a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top];
    if (last) { st.tx += c[0] - last.c[0]; st.ty += c[1] - last.c[1]; zoomAt(d / last.d, c[0], c[1]); }
    last = { d, c };
  });
  const up = (e) => { ptrs.delete(e.pointerId); last = null; };
  box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
  box.addEventListener('wheel', (e) => { e.preventDefault(); const r = box.getBoundingClientRect(); zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  box.append(h('div', { class: 'satctl' },
    h('button', { 'aria-label': 'Zoom in', onClick: () => zoomAt(1.4, box.clientWidth / 2, box.clientHeight / 2) }, '+'),
    h('button', { 'aria-label': 'Zoom out', onClick: () => zoomAt(1 / 1.4, box.clientWidth / 2, box.clientHeight / 2) }, '−'),
    h('button', { 'aria-label': 'Show the whole hole', onClick: fit }, svgIcon('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'))));
  const gpsBtn = h('button', { class: 'satgps' + (S.gps.on ? ' on' : ''), onClick: () => { if (S.gps.on) { stopGps(); } else startGps(); gpsBtn.classList.toggle('on', S.gps.on); gpsBtn.lastChild.textContent = S.gps.on ? 'GPS on' : 'Use my location'; draw(); info.update(); } },
    h('span', { class: 'gdot' }), S.gps.on ? 'GPS on' : 'Use my location');
  box.append(gpsBtn, h('div', { class: 'satcredit' }, '© Mapbox © OpenStreetMap'));
  // The card under the map: yards to the green from where you are (with GPS), or the hole's facts.
  const info = h('div', { class: 'card satinfo' });
  const ekey = courseId + '|' + hole.n;
  info.update = () => {
    const dy = holeElevation(ekey, tee, g.mid, () => { if (info.isConnected) info.update(); });
    const chips = h('div', { class: 'satchips' }, dy != null && dy !== undefined ? h('span', { class: dy > 2 ? 'up' : '' }, (dy > 2 ? '↗ ' : dy < -2 ? '↘ ' : '') + elevText(dy)) : null);
    if (near()) {
      const gy = greenYards(S.gps.pos, g);
      info.replaceChildren(
        h('div', { class: 'satbig' }, h('div', null, h('div', { class: 'muted small' }, 'To the middle of the green'), h('b', null, Math.round(gy.mid)), h('span', null, ' yds')),
          gy.front != null ? h('div', { class: 'fb' }, h('div', null, h('small', null, 'FRONT'), h('b', null, Math.round(gy.front))), h('div', null, h('small', null, 'BACK'), h('b', null, Math.round(gy.back)))) : null),
        chips);
    } else {
      const gy = greenYards(tee, g);
      info.replaceChildren(h('div', { class: 'satfacts' },
        h('div', null, h('b', null, holeLength(hole)), h('span', null, 'yards')),
        hole.par ? h('div', null, h('b', null, hole.par), h('span', null, 'par')) : null,
        gy.front != null ? h('div', null, h('b', null, Math.max(0, Math.round(gy.back - gy.front))), h('span', null, 'yds deep green')) : null),
        chips,
        S.gps.on && S.gps.pos ? h('div', { class: 'muted small' }, "You're not on this hole, so yards are from the tee.") : null);
    }
  };
  info.update();
  const onPos = () => { if (!box.isConnected) { S.gps.listeners.delete(onPos); return; } draw(); info.update(); };
  S.gps.listeners.add(onPos);
  requestAnimationFrame(fit);
  return [box, info];
}
