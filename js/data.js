// Sign-in state and live data from Firestore.
import {
  onAuthStateChanged, reload, sendEmailVerification
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  arrayUnion, collection, doc, documentId, getDoc, onSnapshot, orderBy, query, serverTimestamp, setDoc, updateDoc, where, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firstGroup } from '../config.js';
import { splitSignups } from '../logic.js';
import {
  auth, db, friendlyError, gcol, gdoc, h, inviteCode, isGuest, isAdmin, me, S, safely, toast, todayStr
} from './core.js';
import { render, sendWithReturn } from './render.js';
import { autoMatchCourse } from './courses.js';
import { recheckAlerts } from './profile.js';
import { stopCards, watchCards } from './live.js';

let unsubs = [], signupUnsubs = {}, maybeUnsubs = {}, outUnsubs = {};

// ---------- Data subscriptions ----------
// New accounts can't see the group (members, phone numbers, rounds) until an admin approves them.
// Approved = an admin, or has an access/{uid} doc (approved by an admin), or already had a
// member profile before invites existed. The Firestore rules enforce the same thing.
const denied = (e) => String(e?.code).includes('permission-denied');
// Which group to open: the one this phone had open last, or the one saved on their login, or else the first group.
const groupKey = (uid) => 'group:' + uid;
async function groupFor(uid) {
  const saved = localStorage.getItem(groupKey(uid));
  if (saved) return saved;
  try { const id = (await getDoc(doc(db, 'people', uid))).data()?.group; if (id) { localStorage.setItem(groupKey(uid), id); return id; } }
  catch (e) { console.error(e); }
  return firstGroup;
}
onAuthStateChanged(auth, async (user) => {
  unsubs.forEach((u) => u()); unsubs = [];
  Object.values(signupUnsubs).forEach((u) => u()); signupUnsubs = {};
  Object.values(maybeUnsubs).forEach((u) => u()); maybeUnsubs = {};
  Object.values(outUnsubs).forEach((u) => u()); outUnsubs = {};
  stopCards(); stopCourses();
  Object.assign(S, { user, groupId: null, settings: undefined, members: {}, membersLoaded: false, courses: {}, rounds: [], roundsLoaded: false, signups: {}, maybes: {}, outs: {}, scores: {}, standings: null, allRounds: null, guests: {}, past: null, pastPairings: undefined, history: [], screen: 'rounds', params: {},
    gate: { access: undefined, self: undefined, settingsDenied: false, started: false }, requests: [], myRequest: undefined, invites: [], linkInvites: [], feedback: [], myInvite: undefined, claiming: false });
  if (!user) { render(true); return; }
  render(true);
  const groupId = await groupFor(user.uid);
  if (S.user !== user || S.groupId) return; // signed out, or in again, meanwhile
  S.groupId = groupId;
  watchSettings();
  // Wait for the server to confirm a new approval before loading the group, or those reads get refused.
  unsubs.push(onSnapshot(gdoc('access', user.uid), { includeMetadataChanges: true }, (snap) => { if (snap.metadata.hasPendingWrites) return; S.gate.access = snap.exists(); checkGate(); }, () => { S.gate.access = false; checkGate(); }));
  unsubs.push(onSnapshot(gdoc('members', user.uid), (snap) => { S.gate.self = snap.exists(); checkGate(); }, () => { S.gate.self = false; checkGate(); }));
  unsubs.push(onSnapshot(gdoc('requests', user.uid), (snap) => { S.myRequest = snap.exists() ? snap.data() : null; render(); }, () => { S.myRequest = null; render(); }));
  if (user.email) unsubs.push(onSnapshot(gdoc('invites', user.email.toLowerCase()), (snap) => { S.myInvite = snap.exists() ? snap.data() : null; checkGate(); }, () => { S.myInvite = null; checkGate(); }));
  else S.myInvite = null;
});
// An admin invited this email: once the email is verified, the app approves itself (the rules check both).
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
  try { await setDoc(gdoc('access', u.uid), { via: 'invite', at: serverTimestamp() }); }
  catch (e) { inviteClaimed = false; console.error(e); toast(friendlyError(e)); }
}
// Someone opened an invite link: mark that invite used and approve this account in one go (the rules check both).
async function claimLinkInvite() {
  const u = auth.currentUser, code = inviteCode();
  if (!u || !code || S.claiming || S.gate.started) return;
  S.claiming = true; render(true);
  try {
    const b = writeBatch(db);
    b.update(gdoc('linkInvites', code), { usedBy: u.uid, usedAt: serverTimestamp() });
    b.set(gdoc('access', u.uid), { via: 'link', code, at: serverTimestamp() });
    await b.commit();
    localStorage.removeItem('inviteCode');
  } catch (e) {
    console.error(e);
    localStorage.removeItem('inviteCode');
    S.claiming = false; render(true);
    toast('That invite link was already used or removed. Ask whoever sent it for a new one, or ask to join below.');
  }
}
// An admin whose email isn't confirmed yet (a password account) confirms it once to unlock admin tools.
export function confirmAdminCard(maybe) {
  return h('div', { class: 'notice', style: 'display:flex;flex-direction:column;gap:10px' },
    maybe ? h('div', null, h('b', null, 'Are you an admin? '), 'Admins need to confirm their email first. Tap a link we email to ' + S.user.email + ', then come back.')
      : h('div', null, h('b', null, 'Confirm your email to use admin tools. '), "You're listed as an admin. To keep anyone else from using your email, we need you to tap a link we email to " + S.user.email + '.'),
    h('div', { class: 'btns' },
      h('button', { class: 'smallbtn', onClick: () => safely(() => sendWithReturn((o) => sendEmailVerification(auth.currentUser, o)), 'Sent. Check your email (and spam).') }, 'Email me the link'),
      h('button', { class: 'smallbtn solid', onClick: async () => {
        const u = auth.currentUser; await reload(u); await u.getIdToken(true);
        if (u.emailVerified) location.reload(); else toast('Not confirmed yet. Tap the link in the email first.');
      } }, 'I tapped it')));
}
export async function recheckVerified() {
  const u = auth.currentUser; if (!u) return;
  await reload(u); await u.getIdToken(true);
  if (!u.emailVerified) { toast("Not verified yet. Tap the link in the email first, then try again."); return; }
  claimInvite();
}
function watchSettings() {
  S.gate.settingsDenied = false;
  // Skip the gate check while our own first save is still on its way, so data loads only once the server has it.
  unsubs.push(onSnapshot(gdoc(), (snap) => {
    S.settings = snap.exists() ? snap.data() : null;
    if (!snap.metadata.hasPendingWrites) checkGate(); else render();
    // The alerts job sends day-before reminders in the group's time zone; an admin's phone tells it which one.
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (S.settings && !S.settings.timeZone && tz && isAdmin()) updateDoc(gdoc(), { timeZone: tz }).catch(() => {});
  },
    (e) => { if (denied(e)) { S.gate.settingsDenied = true; checkGate(); } else onErr(e); }));
}
export function checkGate() {
  const g = S.gate;
  if (g.started) {
    // An admin removed this golfer from the group: start over at "Ask to join".
    if (g.access === false && g.self === false && S.settings && !isAdmin()) { location.reload(); return; }
    render(); return;
  }
  if (g.access === undefined || g.self === undefined || (S.settings === undefined && !g.settingsDenied)) { render(); return; }
  if (!(g.access || g.self || isAdmin())) { if (inviteCode()) claimLinkInvite(); else if (S.myInvite) claimInvite(); render(true); return; }
  g.started = true;
  localStorage.removeItem('inviteCode'); // already in the group, so a leftover invite link isn't needed
  if (S.screen === 'pending') S.screen = 'rounds';
  if (g.settingsDenied) watchSettings(); // just approved: settings are readable now
  const { user, groupId } = S;
  rememberGroup(user.uid, groupId).then(() => { if (S.user === user && S.groupId === groupId) startData(); });
  render(true);
}
// people/{uid} says which groups a login is in and which one it has open. The rules look there before showing the shared
// courses, so it has to be saved before anything else loads. It gives no access: that's checked in the group itself.
async function rememberGroup(uid, id) {
  if (localStorage.getItem(groupKey(uid)) === id) return;
  try { await setDoc(doc(db, 'people', uid), { group: id, groups: arrayUnion(id) }, { merge: true }); localStorage.setItem(groupKey(uid), id); }
  catch (e) { console.error(e); }
}
// The group's own list of courses (with its notes) is in the group; the facts about each one are in courseLibrary.
let libUnsubs = [], libIds = '', library = {}, courseList = {};
function stopCourses() { libUnsubs.forEach((u) => u()); libUnsubs = []; libIds = ''; library = {}; courseList = {}; }
function watchCourses() {
  unsubs.push(onSnapshot(gcol('courses'), (snap) => {
    courseList = {}; snap.forEach((d) => { courseList[d.id] = d.data(); });
    const ids = Object.keys(courseList).sort();
    if (ids.join() === libIds) { fillCourses(); return; }
    libUnsubs.forEach((u) => u()); libUnsubs = []; libIds = ids.join();
    const waiting = new Set();
    for (let i = 0; i < ids.length; i += 30) { // Firestore looks up at most 30 ids at a time
      const part = ids.slice(i, i + 30);
      waiting.add(i);
      libUnsubs.push(onSnapshot(query(collection(db, 'courseLibrary'), where(documentId(), 'in', part)), (found) => {
        part.forEach((id) => { delete library[id]; });
        found.forEach((d) => { library[d.id] = d.data(); });
        waiting.delete(i);
        if (!waiting.size) fillCourses();
      }, onErr));
    }
    if (!ids.length) fillCourses();
  }, onErr));
}
function fillCourses() {
  S.courses = {};
  for (const [id, own] of Object.entries(courseList)) if (library[id]) S.courses[id] = { id, ...library[id], ...own };
  render();
  Object.values(S.courses).forEach((c) => { autoMatchCourse(c); }); // fill in tees for courses added before, and fix half-filled ones
}
// "Last opened" on the Group tab: the app notes when you open it, at most every few hours.
function stampSeen() {
  const m = me(); if (!m) return;
  const at = m.seen?.toMillis ? m.seen.toMillis() : 0;
  if (Date.now() - at < 3 * 3600e3) return;
  updateDoc(gdoc('members', S.user.uid), { seen: serverTimestamp() }).catch(() => {});
}
function startData() {
  unsubs.push(onSnapshot(gcol('members'), (snap) => {
    const first = !S.membersLoaded; // the first load replaces the "Loading…" screen, even on a form screen
    S.members = {}; snap.forEach((d) => { S.members[d.id] = d.data(); }); S.membersLoaded = true; render(first);
    if (first) { stampSeen(); recheckAlerts(); }
  }, onErr));
  watchCourses();
  unsubs.push(onSnapshot(gcol('invites'), (snap) => {
    S.invites = snap.docs.map((d) => ({ email: d.id, ...d.data() })); render();
  }, () => { S.invites = []; }));
  unsubs.push(onSnapshot(gcol('linkInvites'), (snap) => {
    S.linkInvites = snap.docs.map((d) => ({ code: d.id, ...d.data() })); render();
  }, () => { S.linkInvites = []; }));
  unsubs.push(onSnapshot(query(gcol('feedback'), orderBy('at', 'desc')), (snap) => {
    S.feedback = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) })); render();
  }, () => { S.feedback = []; }));
  // Only admins can read join requests and invites; for everyone else these listeners are refused and ignored.
  unsubs.push(onSnapshot(query(gcol('requests'), orderBy('createdAt')), (snap) => {
    S.requests = snap.docs.map((d) => ({ uid: d.id, ...d.data() })); render();
  }, () => { S.requests = []; }));
  unsubs.push(onSnapshot(query(gcol('rounds'), where('date', '>=', todayStr()), orderBy('date')), (snap) => {
    S.rounds = snap.docs.map((d) => ({ id: d.id, ...d.data() })); S.roundsLoaded = true;
    const ids = new Set(S.rounds.map((r) => r.id));
    for (const id of Object.keys(signupUnsubs)) if (!ids.has(id)) { signupUnsubs[id](); delete signupUnsubs[id]; delete S.signups[id]; }
    for (const id of Object.keys(maybeUnsubs)) if (!ids.has(id)) { maybeUnsubs[id](); delete maybeUnsubs[id]; delete S.maybes[id]; }
    for (const id of Object.keys(outUnsubs)) if (!ids.has(id)) { outUnsubs[id](); delete outUnsubs[id]; delete S.outs[id]; }
    for (const r of S.rounds) if (r.date === todayStr()) watchCards(r.id); // the live leaderboard
    for (const r of S.rounds) if (!outUnsubs[r.id]) {
      outUnsubs[r.id] = onSnapshot(gcol('rounds', r.id, 'outs'), (s2) => { S.outs[r.id] = s2.docs.map((d) => d.id); render(); }, () => { S.outs[r.id] = []; });
    }
    for (const r of S.rounds) if (!maybeUnsubs[r.id]) {
      maybeUnsubs[r.id] = onSnapshot(gcol('rounds', r.id, 'maybes'), (s2) => { S.maybes[r.id] = s2.docs.map((d) => d.id); render(); }, () => { S.maybes[r.id] = []; });
    }
    for (const r of S.rounds) if (!signupUnsubs[r.id]) {
      signupUnsubs[r.id] = onSnapshot(query(gcol('rounds', r.id, 'signups'), orderBy('createdAt')), (s2) => {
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

export function roundState(r) {
  const spots = (r.teeTimes || []).length * 4;
  const { playing, waiting } = splitSignups(S.signups[r.id] || [], spots);
  const uid = S.user.uid;
  return { spots, playing, waiting, inRound: playing.includes(uid), onWait: waiting.includes(uid), full: playing.length >= spots };
}
