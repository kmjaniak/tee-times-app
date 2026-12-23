// More than one group: which one is open, switching, starting one, and joining with an invite code.
// Switching reloads the app, so nothing from the last group can be left on screen or still listening.
import { sendEmailVerification, signOut } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import { arrayUnion, doc, getDoc, serverTimestamp, setDoc, writeBatch } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { auth, CODE_LETTERS, db, friendlyError, gdoc, h, isAdmin, readCode, S, safely, sheet, svgIcon, toast } from './core.js';
import { confirmAdminCard } from './data.js';
import { appUrl, groupName, newCode, shareText } from './invites.js';
import { qrSvg } from './qr.js';
import { go, header, render, sendWithReturn } from './render.js';

const MAX_CREATED = 3; // the database rules check this too

// ---------- Which group is open ----------
// people/{uid} says which groups a login is in and which one it has open. It gives no access: that's checked in the group.
export const personDoc = (uid) => doc(db, 'people', uid);
export const groupKey = (uid) => 'group:' + uid; // the one this phone had open last
export async function rememberGroup(uid, id) {
  if (S.person?.group !== id || !S.person.groups?.includes(id)) {
    await setDoc(personDoc(uid), { group: id, groups: arrayUnion(id) }, { merge: true });
    S.person = { ...S.person, group: id, groups: [...new Set([...(S.person?.groups || []), id])] };
  }
  localStorage.setItem(groupKey(uid), id);
}
// say is a message to show once the app is back.
export function openGroup(id, say, round) {
  localStorage.setItem(groupKey(S.user.uid), id);
  if (say) sayLater(say);
  if (round) location.replace(location.pathname + '?' + new URLSearchParams({ round, group: id })); else location.reload();
}
// The same without reloading: the message waits until a group is open, or "Join your group" shows it.
export const sayLater = (msg) => sessionStorage.setItem('say', msg);
export function takeMessage() {
  const say = sessionStorage.getItem('say'); sessionStorage.removeItem('say');
  return say;
}

// ---------- One profile for every group ----------
// Each group keeps its own copy of these, since golfers in one group can't read another. Saving your profile changes
// them all. Roles, partners, favorites and scores belong to one group.
const SHARED = ['name', 'phone', 'handicap', 'photo', 'tee'];
const shared = (m) => ({ ...Object.fromEntries(SHARED.filter((k) => m[k] !== undefined).map((k) => [k, m[k]])),
  ...(S.user.emailVerified ? { email: (S.user.email || '').toLowerCase() } : {}) });
const otherGroups = () => (S.person?.groups || []).filter((id) => id !== S.groupId);
const memberDoc = (group) => doc(db, 'groups', group, 'members', S.user.uid);
export function saveToOtherGroups(m) {
  // Only where they already have a profile. One they've been removed from refuses it, which is fine.
  return Promise.all(otherGroups().map(async (id) => {
    try { if ((await getDoc(memberDoc(id))).exists()) await setDoc(memberDoc(id), shared(m), { merge: true }); }
    catch (e) { if (!String(e.code).includes('permission-denied')) throw e; }
  }));
}
// First time in a new group: bring the profile along, so nobody types it twice.
export async function bringProfile() {
  for (const id of otherGroups()) {
    try {
      const m = (await getDoc(memberDoc(id))).data();
      if (!m?.name) continue;
      await setDoc(gdoc('members', S.user.uid), shared(m));
      return;
    } catch (e) { console.error(e); }
  }
}

// ---------- Switching ----------
const nameFor = (id) => (id === S.groupId && S.settings ? S.settings.groupName : S.groupNames[id]) || 'Our golf group';
// The names of your other groups. One you were removed from can't be read, so it isn't offered.
async function loadNames() {
  await Promise.all(otherGroups().filter((id) => !(id in S.groupNames)).map(async (id) => {
    try { const g = await getDoc(doc(db, 'groups', id)); if (g.exists()) S.groupNames[id] = g.data().groupName || ''; }
    catch (e) { if (!String(e.code).includes('permission-denied')) throw e; }
  }));
}
async function groupSheet() {
  try { await loadNames(); } catch (e) { console.error(e); toast(friendlyError(e)); }
  const others = otherGroups().filter((id) => id in S.groupNames).sort((a, b) => nameFor(a).localeCompare(nameFor(b)));
  sheet('Your groups', [
    ...others.map((id) => ({ label: 'Switch to ' + nameFor(id), cls: '', run: () => openGroup(id) })),
    { label: 'Join with an invite code', run: () => go('joinGroup') },
    { label: 'Create a group', run: () => go('createGroup') },
  ], h('div', null, "You're in ", h('b', null, nameFor(S.groupId)), '.'));
}
// The open group's name at the top of Home, Courses and Group. Tapping it switches.
export const groupSwitch = () => h('button', { class: 'switch', 'aria-label': groupTitle() + ', switch groups', onClick: groupSheet }, h('span', null, groupTitle()), svgIcon('M6 9l6 6 6-6'));
const groupTitle = () => S.settings.groupName || 'Our golf group';

// ---------- Joining with a code ----------
export const NO_CODE = "That invite code doesn't work. It may have been changed or turned off, so ask for a new one.";
const refused = (e) => String(e?.code).includes('permission-denied');
// In the group already? Asked before using up an invite. A login can always read its own approval and profile.
export async function isIn(group, uid) {
  const [a, m] = await Promise.all([getDoc(doc(db, 'groups', group, 'access', uid)), getDoc(doc(db, 'groups', group, 'members', uid))]);
  return a.exists() || m.exists();
}
// Lets this login into the group the code is for, and gives back that group's id. The rules check the code again.
export async function joinWithCode(code) {
  const u = auth.currentUser, found = await getDoc(doc(db, 'joinCodes', code));
  if (!found.exists()) throw new Error(NO_CODE);
  const { group } = found.data();
  if (await isIn(group, u.uid)) return group;
  try { await setDoc(doc(db, 'groups', group, 'access', u.uid), { via: 'code', code, at: serverTimestamp() }); }
  catch (e) { throw refused(e) ? new Error("That invite code won't let you in. Ask an admin of the group to invite you by email or text.") : e; }
  return group;
}
const pretty = (code) => code.slice(0, 4) + '-' + code.slice(4);

export function screenJoinGroup() {
  return [header('Groups', 'Join a group', true), h('main', null, codeCard())];
}
function codeCard() {
  const box = h('input', { class: 'codebox', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'ABCD-2345' });
  const err = h('div', { class: 'err', role: 'alert' });
  const btn = h('button', { class: 'btn', type: 'submit' }, 'Join');
  return h('form', { class: 'card', onSubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    const code = readCode(box.value);
    if (!code) { err.textContent = 'An invite code has 8 letters and numbers, like ABCD-2345.'; box.focus(); return; }
    btn.disabled = true;
    try { openGroup(await joinWithCode(code), "You're in."); }
    catch (e2) { console.error(e2); err.textContent = e2.code ? friendlyError(e2) : e2.message; btn.disabled = false; }
  } },
  h('label', null, 'Invite code', box),
  h('div', { class: 'muted small' }, "Ask an admin of the group for it. If they show you a QR code, point your phone's camera at it, or type the code under it here."),
  err, btn);
}

// ---------- Starting a group ----------
export function screenCreateGroup() {
  const made = S.person?.created?.length || 0;
  let body;
  if (!S.user.emailVerified) body = h('div', { class: 'card' },
    h('div', null, "You'll be the admin, so first we need to know your email is yours. Tap the link we send to " + S.user.email + ', then come back here.'),
    h('button', { class: 'btn', onClick: () => safely(() => sendWithReturn((o) => sendEmailVerification(auth.currentUser, o)), 'Sent. Check your email (and spam).') }, 'Email me the link'),
    h('button', { class: 'btn ghost', onClick: () => safely(async () => {
      const u = auth.currentUser; await u.reload(); await u.getIdToken(true);
      if (u.emailVerified) render(true); else toast('Not confirmed yet. Tap the link in the email first.');
    }) }, 'I tapped it'));
  else if (made >= MAX_CREATED) body = h('div', { class: 'card' }, h('div', null, "You've created " + MAX_CREATED + " groups, which is the most one person can. You can still join as many as you like."));
  else body = createCard();
  return [header('Groups', 'Create a group', true), h('main', null, body)];
}
function createCard() {
  const name = h('input', { autocomplete: 'off', maxlength: '60', placeholder: 'e.g. Saturday Regulars' });
  const err = h('div', { class: 'err', role: 'alert' });
  const btn = h('button', { class: 'btn', type: 'submit' }, 'Create group');
  return h('form', { class: 'card', onSubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    const groupName = name.value.trim();
    if (!groupName) { err.textContent = 'Give your group a name.'; name.focus(); return; }
    btn.disabled = true;
    try {
      const uid = S.user.uid, id = newCode(), tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const b = writeBatch(db);
      b.set(doc(db, 'groups', id), { groupName, organizers: [S.user.email.toLowerCase()], createdBy: uid, createdAt: serverTimestamp(), ...(tz ? { timeZone: tz } : {}) });
      b.set(personDoc(uid), { group: id, groups: arrayUnion(id), created: arrayUnion(id) }, { merge: true });
      await b.commit();
      openGroup(id, groupName + ' is ready. To invite people, go to the Group tab and tap Invites.');
    } catch (e2) { console.error(e2); err.textContent = friendlyError(e2); btn.disabled = false; }
  } },
  h('label', null, 'Group name', name),
  h('div', { class: 'muted small' }, "You'll be the admin. It starts empty, with its own golfers, rounds, courses and scores. Nobody in your other groups can see it."),
  err, btn);
}

// ---------- Signed in, but not in a group ----------
export function screenWelcome() {
  return [header('Welcome', 'Join your group'), h('main', null,
    S.why ? h('div', { class: 'notice', role: 'status' }, S.why) : null,
    codeCard(),
    h('div', { class: 'card' }, h('div', { class: 'title' }, 'Were you invited by email or text?'),
      h('div', null, 'Open the link they sent you. If it was to an email address, sign in with that same address.')),
    h('div', { class: 'card' }, h('div', { class: 'title' }, 'Starting something new?'),
      h('div', null, 'Set up a group of your own and invite your golfers.'),
      h('button', { class: 'btn ghost', onClick: () => go('createGroup') }, 'Create a group')),
    // An admin on a password account that isn't confirmed yet lands here until they confirm their email.
    S.user.emailVerified ? null : confirmAdminCard(true),
    h('div', { class: 'muted small', style: 'text-align:center' }, 'Signed in as ' + (S.user.email || '')),
    h('button', { class: 'btn quiet', onClick: () => signOut(auth) }, 'Sign out'))];
}

// ---------- The group's own code (admins, on the Invites page) ----------
const joinUrl = (code) => appUrl() + '?join=' + code;
const makeCode = () => { // even odds for each letter: 248 is the most that divides by 31
  let out = '';
  while (out.length < 8) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 248 && out.length < 8) out += CODE_LETTERS[b % 31];
  return out;
};
async function setCode(on) {
  const b = writeBatch(db), old = S.joinCode, code = on ? makeCode() : null;
  if (old) b.delete(doc(db, 'joinCodes', old));
  if (code) {
    b.set(doc(db, 'joinCodes', code), { group: S.groupId, at: serverTimestamp() });
    b.set(gdoc('joinCode', 'current'), { code, at: serverTimestamp() });
  } else b.delete(gdoc('joinCode', 'current'));
  await b.commit();
  S.joinCode = code; render(true);
}
export function inviteCodeCard() {
  if (!isAdmin() || S.joinCode === undefined) return null;
  const code = S.joinCode, title = h('div', { class: 'title' }, 'QR code and invite code');
  if (!code) return h('div', { class: 'card' }, title,
    h('div', { class: 'muted small' }, 'One code for the whole group. Anyone who scans it or types it in gets straight in, and can see everyone\'s phone numbers. You can turn it off any time.'),
    h('button', { class: 'btn', onClick: () => safely(() => setCode(true)) }, 'Make a code'));
  return h('div', { class: 'card' }, title,
    qrSvg(joinUrl(code), 'QR code to join ' + groupName()),
    h('div', { class: 'joincode', 'aria-label': 'Invite code ' + code.split('').join(' ') }, pretty(code)),
    h('div', { class: 'muted small' }, 'They scan this with their phone\'s camera, or type the code in the app. Anyone who has it gets straight in and can see everyone\'s phone numbers, so share it only with people you know. It won\'t let back in anyone you\'ve removed.'),
    h('button', { class: 'btn', onClick: () => shareText('Join ' + groupName() + ' on Tee Times: ' + joinUrl(code) + '\n\nOr type this invite code in the app: ' + pretty(code)) }, 'Send the link and code'),
    h('div', { class: 'btns' },
      h('button', { class: 'smallbtn', onClick: () => { if (confirm("Make a new code? The one you've shared stops working. Everyone who already joined stays in.")) safely(() => setCode(true), 'New code made. The old one no longer works.'); } }, 'New code'),
      h('button', { class: 'smallbtn red', onClick: () => { if (confirm('Turn the code off? Nobody can join with it until you make a new one. Everyone who already joined stays in.')) safely(() => setCode(false), 'The code is off.'); } }, 'Turn off')));
}
