// Sign-in state and live data from Firestore.
import {
  onAuthStateChanged, reload, sendEmailVerification
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  collection, doc, documentId, getDoc, onSnapshot, orderBy, query, serverTimestamp, setDoc, updateDoc, where, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firstGroup } from '../config.js';
import { splitSignups } from '../logic.js';
import {
  arrival, auth, db, dropInvite, friendlyError, gcol, gdoc, h, isGuest, isAdmin, me, S, safely, toast, todayStr, waitingInvite
} from './core.js';
import { render, sendWithReturn } from './render.js';
import { autoMatchCourse } from './courses.js';
import { hasMap } from './holes.js';
import { fillAllHills } from './hills.js';
import { recheckAlerts } from './profile.js';
import { stopCards, watchCards } from './live.js';
import { bringProfile, groupKey, isIn, joinWithCode, personDoc, rememberGroup, sayLater, takeMessage } from './groups.js';

let unsubs = [], signupUnsubs = {}, maybeUnsubs = {}, outUnsubs = {};

// ---------- Data subscriptions ----------
// New accounts can't see a group (members, phone numbers, rounds) until they're let in: by its invite code, by an invited
// email, or by a one-time link. Let in = an admin, or has an access/{uid} doc, or already had a member profile before
// invites existed. The Firestore rules enforce the same thing.
const denied = (e) => String(e?.code).includes('permission-denied');
let turn = 0; // goes up with each sign-in and each group opened, so answers that come late are ignored
const tried = new Set(); // groups that didn't let this login in
let invitedTo = null; // the group an emailed invite is for
function closeGroup() {
  unsubs.forEach((u) => u()); unsubs = [];
  Object.values(signupUnsubs).forEach((u) => u()); signupUnsubs = {};
  Object.values(maybeUnsubs).forEach((u) => u()); maybeUnsubs = {};
  Object.values(outUnsubs).forEach((u) => u()); outUnsubs = {};
  stopCards(); stopCourses();
  Object.assign(S, { groupId: null, settings: undefined, members: {}, membersLoaded: false, courses: {}, rounds: [], roundsLoaded: false, signups: {}, maybes: {}, outs: {}, scores: {}, standings: null, allRounds: null, guests: {}, past: null, lastRound: undefined, pastPairings: undefined, history: [], screen: 'rounds', params: {},
    gate: { access: undefined, self: undefined, settingsDenied: false, started: false }, joinCode: undefined, invites: [], linkInvites: [], feedback: [], myInvite: undefined, claiming: false });
}
onAuthStateChanged(auth, async (user) => {
  closeGroup();
  Object.assign(S, { user, person: null, groupNames: {}, deleted: {}, why: null });
  tried.clear(); invitedTo = null;
  const mine = ++turn;
  render(true);
  if (!user) return;
  try { S.person = (await getDoc(personDoc(user.uid))).data() || null; } catch (e) { console.error(e); }
  if (turn !== mine) return;
  const id = await useInvite(user) || arrival.group || localStorage.getItem(groupKey(user.uid)) || S.person?.group || firstGroup;
  if (turn === mine) watchGroup(id);
});
// The group this login was just let into by a link or a code, or the one an emailed invite is for.
async function useInvite(user) {
  const iv = waitingInvite();
  if (!iv) return null;
  if (iv.group && !iv.invite) return (invitedTo = iv.group);
  S.claiming = true; render(true);
  try {
    const id = iv.join ? await joinWithCode(iv.join) : await useOneTimeInvite(user, iv.group || firstGroup, iv.invite);
    dropInvite();
    return id;
  } catch (e) {
    console.error(e);
    if (!e.code || denied(e)) dropInvite(); // it won't work next time either; without signal it might
    sayLater(!e.code ? e.message : denied(e) ? 'That invite link was already used or removed. Ask whoever sent it for a new one.' : friendlyError(e));
    return null;
  } finally { S.claiming = false; }
}
// Mark a one-time invite used and approve this account in one go (the rules check both).
async function useOneTimeInvite(user, group, code) {
  if (await isIn(group, user.uid)) return group;
  const b = writeBatch(db);
  b.update(doc(db, 'groups', group, 'linkInvites', code), { usedBy: user.uid, usedAt: serverTimestamp() });
  b.set(doc(db, 'groups', group, 'access', user.uid), { via: 'link', code, at: serverTimestamp() });
  await b.commit();
  return group;
}
// Listen to one group's door: its settings, and whether this login has been let in. checkGate decides what's next.
function watchGroup(id) {
  closeGroup();
  const { user } = S, mine = ++turn, on = (f) => (snap) => { if (turn === mine) f(snap); };
  S.groupId = id; inviteClaimed = false;
  render(true);
  watchSettings();
  // Wait for the server to confirm a new approval before loading the group, or those reads get refused.
  unsubs.push(onSnapshot(gdoc('access', user.uid), { includeMetadataChanges: true }, on((snap) => { if (snap.metadata.hasPendingWrites) return; S.gate.access = snap.exists(); checkGate(); }), on(() => { S.gate.access = false; checkGate(); })));
  unsubs.push(onSnapshot(gdoc('members', user.uid), on((snap) => { S.gate.self = snap.exists(); checkGate(); }), on(() => { S.gate.self = false; checkGate(); })));
  if (user.email) unsubs.push(onSnapshot(gdoc('invites', user.email.toLowerCase()), on((snap) => { S.myInvite = snap.exists() ? snap.data() : null; checkGate(); }), on(() => { S.myInvite = null; checkGate(); })));
  else S.myInvite = null;
}
// Not in this group: open another one they're in. With none left, stay at the first group's door, which shows "Join
// your group", and where an admin inviting their email lets them in on the spot.
export function tryNextGroup() {
  tried.add(S.groupId);
  if (invitedTo === S.groupId) {
    sayLater(S.myInvite ? 'You can use the invite later: open the link again.' : "That invite isn't for " + (S.user.email || 'this account') + '. Sign in with the email it was sent to, or ask for a new one.');
    dropInvite(); invitedTo = null;
  }
  const next = [localStorage.getItem(groupKey(S.user.uid)), S.person?.group, ...(S.person?.groups || []), firstGroup].find((id) => id && !tried.has(id));
  if (next) { watchGroup(next); return; }
  S.why = takeMessage() || S.why;
  if (S.groupId !== firstGroup) watchGroup(firstGroup);
  else render(true);
}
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
  catch (e) {
    console.error(e);
    if (!denied(e)) { inviteClaimed = false; toast(friendlyError(e)); return; }
    // Refused with an invite in hand: the group has been deleted.
    if (invitedTo === S.groupId) { sayLater('That invite no longer works. Ask whoever sent it.'); dropInvite(); invitedTo = null; }
    S.myInvite = null; checkGate();
  }
}
// This golfer was removed, or the group was deleted, while they had it open: start over, in another of their groups if
// they have one. S.leaving is when they did it themselves, and groups.js takes it from there.
function putOut(why) {
  if (S.leaving) return;
  S.leaving = true; sayLater(why); location.reload();
}
const notIn = () => "You're no longer in " + (S.settings.groupName || 'that group') + '.';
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
    if (S.gate.started && S.settings?.deletedAt && !snap.metadata.hasPendingWrites) { putOut((S.settings.groupName || 'The group') + ' was deleted.'); return; }
    if (!snap.metadata.hasPendingWrites) checkGate(); else render();
    // The alerts job sends day-before reminders in the group's time zone; an admin's phone tells it which one.
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (S.settings && !S.settings.timeZone && tz && isAdmin()) updateDoc(gdoc(), { timeZone: tz }).catch(() => {});
  },
    (e) => {
      if (!denied(e)) { onErr(e); return; }
      // Refused after it was working: they were just removed, or the group was deleted. Their approval's own listener can
      // miss that.
      if (S.gate.started && S.settings) { putOut(notIn()); return; }
      S.gate.settingsDenied = true; checkGate();
    }));
}
export function checkGate() {
  const g = S.gate;
  if (g.started) {
    if (g.access === false && g.self === false && S.settings && !isAdmin()) { putOut(notIn()); return; }
    render(); return;
  }
  if (g.access === undefined || g.self === undefined || S.myInvite === undefined || (S.settings === undefined && !g.settingsDenied)) { render(); return; }
  const shut = () => { if (!tried.has(S.groupId)) tryNextGroup(); else render(); }; // already on "Join your group": don't wipe what they're typing
  // Deleted, but this admin can still bring it back.
  if (S.settings?.deletedAt) { S.deleted[S.groupId] = S.settings; shut(); return; }
  if ((g.access || g.self) && g.settingsDenied) {
    // Just let in, so the settings can be read now. Refused again, the group has been deleted.
    if (g.retried) shut(); else { g.retried = true; watchSettings(); }
    return;
  }
  if (!(g.access || g.self || isAdmin())) {
    if (S.myInvite) { claimInvite(); render(true); }
    else shut();
    return;
  }
  g.started = true;
  dropInvite(); // already in the group, so a leftover invite isn't needed
  if (S.screen !== 'rounds') { S.screen = 'rounds'; S.params = {}; S.history = []; }
  const { user } = S, mine = turn;
  // Which group is open has to be saved before anything else loads: the rules look there before showing shared courses.
  (async () => {
    try { await rememberGroup(user.uid, S.groupId); } catch (e) { console.error(e); }
    if (turn === mine && !g.self) await bringProfile();
    if (turn === mine) { startData(); const say = takeMessage(); if (say) toast(say); }
  })();
  render(true);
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
  fillAllHills(hasMap); // and look up uphill and downhill for the ones that don't have it yet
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
  // Only admins can read invites and the invite code; for everyone else these listeners are refused and ignored.
  unsubs.push(onSnapshot(gdoc('joinCode', 'current'), (snap) => { S.joinCode = snap.data()?.code || null; render(); }, () => {}));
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
function onErr(e) { if (S.leaving) return; console.error(e); if (String(e.code).includes('permission-denied')) toast('Check that the Firestore rules from the setup guide are published.'); }

export function roundState(r) {
  const spots = (r.teeTimes || []).length * 4;
  const { playing, waiting } = splitSignups(S.signups[r.id] || [], spots);
  const uid = S.user.uid;
  return { spots, playing, waiting, inRound: playing.includes(uid), onWait: waiting.includes(uid), full: playing.length >= spots };
}
