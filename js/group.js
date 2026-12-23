// The Group tab: roster and golfer actions.
import {
  arrayRemove, doc, serverTimestamp, setDoc, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import {
  avatar, courseName, db, fmtDay, h, isAdmin, isRoster, roleOf, S, safely, sheet, svgIcon, TEES, toast
} from './core.js';
import { roundState } from './data.js';
import { back, go, header, navBar, render } from './render.js';
import { newCode, shareInvite } from './invites.js';
import { join, leave } from './rounds.js';
import { confirmAdmin, groupMenu, mergeRoster, ROLE_NAMES, roleChange, rosterTwin } from './organizer.js';

// What admins can do with golfers here.
//  - "Add a golfer" puts someone on the roster without them needing the app. Admins can then
//    add them to rounds and they're included in pairings like anyone else.
//  - Invite turns a hand-added golfer into an invite (by email or cell) when the admin is ready.
//  - Merge: once that person joins with their own login, move their upcoming rounds over and drop the hand-added entry.
//  - Remove: they lose access, their profile and upcoming sign-ups go, and any invite for them is
//    deleted so they can't get straight back in. Their login stays, but only shows "Ask to join".
// ---------- Group ----------
// Everyone in the group. Admins also see who is on the app and when they last opened it, and can add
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
const openTrophies = (uid) => { S.allRounds = null; go('trophies', { id: uid }); };
function memberSheet(uid, m) {
  const roster = isRoster(uid), twin = roster ? rosterTwin(uid) : null;
  sheet(m.name || 'Golfer', [
    { label: 'Trophy case', run: () => openTrophies(uid) },
    { label: 'Sign up for rounds', run: () => roundsSheet(uid, m) },
    roster && twin ? { label: 'Merge with their new login', run: () => { if (confirm('Move ' + (m.name || 'this golfer') + "'s upcoming rounds to their new login and remove the hand-added entry?")) mergeRoster(uid, twin); } } : null,
    roster && !twin && !isInvited(m) ? { label: 'Invite to the app', run: () => inviteGolfer(uid, m) } : null,
    twin ? null : { label: 'Change role (' + roleOf(uid) + ')', run: () => go('organizers', { section: 'roles' }) },
    { label: 'Edit', run: () => go('editGolfer', { id: uid }) },
    uid !== S.user.uid ? { label: 'Remove from the group', cls: 'danger', run: () => removeGolfer(uid, m) } : null,
  ].filter(Boolean));
}
export function screenGroup() {
  const org = isAdmin();
  const list = Object.entries(S.members).sort((a, b) => (a[1].name || '').localeCompare(b[1].name || ''));
  const counts = org ? { on: list.filter(([u]) => !isRoster(u)).length, off: list.filter(([u]) => isRoster(u)).length } : null;
  const rows = list.map(([uid, m]) => {
    const st = org ? memberStatus(uid, m) : null;
    const role = roleOf(uid);
    const facts = [m.handicap != null && m.handicap !== '' ? 'Hcp ' + m.handicap : null, m.tee ? m.tee + ' tees' : null].filter(Boolean).join(' · ');
    const inner = [avatar(uid, 'sm'),
      h('div', { class: 'grow' },
        h('div', { style: 'font-weight:600' }, m.name || 'Golfer', uid === S.user.uid ? h('span', { class: 'muted small' }, ' (you)') : null, role !== 'member' ? h('span', { class: 'orgtag' }, role === 'admin' ? 'Admin' : 'Organizer') : null),
        facts ? h('div', { class: 'muted small' }, facts) : null,
        st ? h('div', { class: 'mstat ' + st.tone }, st.text) : null),
      svgIcon('M9 6l6 6-6 6')];
    return h('button', { class: 'row hubrow', onClick: () => (org ? memberSheet(uid, m) : openTrophies(uid)) }, inner);
  });
  const logo = S.settings.logo ? h('img', { class: 'grouplogo', style: 'align-self:center', src: S.settings.logo, alt: '' }) : null;
  const fresh = S.feedback.filter((f) => !f.done).length;
  const menu = org ? h('button', { class: 'iconbtn', 'aria-label': 'Manage the group' + (fresh ? ', ' + fresh + ' new feedback' : ''), style: 'position:relative;font-size:1.3rem;font-weight:700;letter-spacing:1px', onClick: groupMenu }, '•••',
    fresh ? h('span', { class: 'count', style: 'position:absolute;top:-6px;right:-6px;letter-spacing:0' }, fresh) : null) : null;
  return [header('Group', S.settings.groupName || 'Our golf group', false, [logo, menu]), h('main', null,
    org && S.requests.length ? h('div', { class: 'news', style: 'background:var(--warn-bg)' },
      h('div', { class: 'grow' }, S.requests.length === 1 ? (S.requests[0].name || 'Someone') + ' is asking to join.' : S.requests.length + ' people are asking to join.'),
      h('button', { class: 'smallbtn', onClick: () => go('organizers', { section: 'requests' }) }, 'Review')) : null,
    org ? h('div', { class: 'btns' },
      h('button', { class: 'btn', onClick: () => go('editGolfer', {}) }, '+ Add someone'),
      h('button', { class: 'btn ghost', onClick: () => go('organizers', { section: 'invites' }) }, 'Invites')) : null,
    h('div', { class: 'list' }, h('button', { class: 'row hubrow', onClick: () => { S.standings = null; go('standings'); } },
      h('div', { class: 'grow' }, h('div', { class: 'title' }, 'Standings'), h('div', { class: 'muted small' }, "Everyone's average score this year")), svgIcon('M9 6l6 6-6 6'))),
    h('h2', null, list.length + (list.length === 1 ? ' golfer' : ' golfers') + (counts ? ' · ' + counts.on + ' on the app' : '')),
    h('div', { class: 'list' }, rows)), navBar('group')];
}

// Golfer actions.
const isInvited = (m) => (m.email && S.invites.some((iv) => iv.email === m.email)) || S.linkInvites.some((iv) => iv.memberId && S.members[iv.memberId] === m);
function removeGolfer(uid, m) {
    if (!confirm('Remove ' + (m.name || 'this golfer') + ' from the group?' + (isRoster(uid) ? '' : " They won't be able to see anything until you invite or approve them again."))) return;
    safely(async () => {
      const b = writeBatch(db);
      // A hand-added entry can share its email with a login that has joined, whose role stays.
      const shared = Object.keys(S.members).some((u) => u !== uid && m.email && S.members[u].email === m.email);
      b.delete(doc(db, 'members', uid));
      b.update(doc(db, 'settings', 'app'), { ['former.' + uid]: { name: m.name || 'Golfer' }, ...(shared ? { roundOrganizers: arrayRemove(uid) } : roleChange(uid, m, 'member', roleOf(uid))) }); // past rounds keep their name
      b.delete(doc(db, 'access', uid));
      if (m.email) b.delete(doc(db, 'invites', m.email));
      S.linkInvites.filter((iv) => iv.usedBy === uid).forEach((iv) => b.delete(doc(db, 'linkInvites', iv.code)));
      for (const r of S.rounds) for (const su of S.signups[r.id] || []) {
        if (su.uid === uid || S.guests[su.uid]?.host === uid) b.delete(doc(db, 'rounds', r.id, 'signups', su.uid));
      }
      for (const r of S.rounds) if ((S.maybes[r.id] || []).includes(uid)) b.delete(doc(db, 'rounds', r.id, 'maybes', uid));
      for (const r of S.rounds) if ((S.outs[r.id] || []).includes(uid)) b.delete(doc(db, 'rounds', r.id, 'outs', uid));
      await b.commit();
      render(true);
    }, (m.name || 'They') + ' was removed from the group.');
}
function inviteGolfer(uid, m) {
    if (m.email) {
      safely(async () => { await setDoc(doc(db, 'invites', m.email), { name: m.name || '', invitedBy: S.user.uid, at: serverTimestamp() }); go('organizers', { section: 'invites' }); },
        'Invited. Tap Send next to ' + (m.name || 'them') + ' to let them know.');
    } else if (m.phone) {
      const iv = { code: newCode(), name: m.name || '', phone: m.phone };
      safely(async () => { await setDoc(doc(db, 'linkInvites', iv.code), { name: iv.name, phone: iv.phone, memberId: uid, invitedBy: S.user.uid, at: serverTimestamp() }); go('organizers', { section: 'invites' }); },
        'Invited. Tap Text next to ' + (m.name || 'them') + ' to send their link.');
    } else toast('Add their email or cell number first (tap Edit).');
}

// Add or edit a golfer by hand. They don't need the app; admins and organizers sign them up for rounds.
export function screenEditGolfer() {
  const id = S.params.id;
  const m = (id && S.members[id]) || {};
  const name = h('input', { autocomplete: 'off', placeholder: 'First and last name', value: m.name || '' });
  const hcp = h('input', { type: 'number', inputmode: 'decimal', step: '0.1', placeholder: 'Optional', value: m.handicap ?? '' });
  const tee = h('select', { 'aria-label': 'Tees' }, TEES.map((t) => h('option', { value: t, selected: t === (m.tee || 'White') ? true : null }, t)));
  const phone = h('input', { type: 'tel', autocomplete: 'off', placeholder: 'Optional', value: m.phone || '' });
  const email = h('input', { type: 'email', inputmode: 'email', autocomplete: 'off', placeholder: 'Optional', value: m.email || '' });
  const roster = !id || isRoster(id); // people on the app keep their own login email
  const role = h('select', null, Object.entries(ROLE_NAMES).map(([k, label]) => h('option', { value: k }, label)));
  const err = h('div', { class: 'err', role: 'alert' });
  const fail = (msg, el) => { err.textContent = msg; el.focus(); };
  const save = (invite) => {
    err.textContent = '';
    const n = name.value.trim();
    if (!n) return fail('Type their name.', name);
    const v = hcp.value.trim();
    if (v && isNaN(parseFloat(v))) return fail('Handicap should be a number, or leave it blank.', hcp);
    const e = roster ? email.value.trim().toLowerCase() : m.email || '';
    if (invite && !e) return fail('Type their email to invite them.', email);
    if (roster && e && !/^[^\s@\/]+@[^\s@\/]+\.[^\s@\/]+$/.test(e)) return fail("That email doesn't look right.", email);
    const same = roster && e && e !== m.email ? Object.values(S.members).find((x) => x.email === e) : null;
    if (same) return fail((same.name || 'Someone') + ' already has that email.', email);
    const was = id ? roleOf(id) : 'member', now = id ? was : role.value;
    if (now === 'admin' && !e) return fail('An admin needs an email.', email);
    if (!id && now === 'admin' && !confirmAdmin(n)) return;
    const docId = id || 'm_' + newCode().slice(0, 16);
    const data = { name: n, handicap: v === '' ? null : Math.round(parseFloat(v) * 10) / 10, tee: tee.value, phone: phone.value.trim() };
    safely(async () => {
      const b = writeBatch(db), settings = doc(db, 'settings', 'app');
      b.set(doc(db, 'members', docId), roster ? { ...data, email: e, addedBy: S.user.uid } : data, { merge: true });
      if (!id && now !== 'member') b.update(settings, roleChange(docId, { email: e }, now, was));
      // A role waiting under their old email moves to the new one.
      if (id && roster && was !== 'member' && e !== (m.email || '')) {
        const key = was === 'admin' ? 'organizers' : 'roundOrganizers';
        b.update(settings, { [key]: [...(S.settings[key] || []).filter((x) => x !== m.email && x !== id && x !== e), e || id] });
      }
      if (invite) b.set(doc(db, 'invites', e), { name: n, invitedBy: S.user.uid, at: serverTimestamp() });
      await b.commit();
      back();
      if (invite) sheet(n + ' is added and invited', [{ label: 'Send the invite', cls: 'solid', run: () => shareInvite(e) }],
        "The app doesn't send it for you. Tap below to text or email it. They sign up with " + e + ' and get straight in.');
      else toast(id ? 'Saved.' : n + ' added. Tap their name to sign them up for rounds.');
    });
  };
  return [header('Group', id ? 'Edit golfer' : 'Add someone', true), h('main', null,
    h('div', { class: 'card' },
      roster ? h('div', { class: 'muted small' }, "They don't need the app. You can sign them up for rounds and they'll be in the pairings.") : null,
      h('label', null, 'Name', name),
      h('label', null, 'Handicap', hcp),
      h('label', null, 'Tees', tee),
      h('label', null, 'Mobile number', phone),
      h('div', { class: 'muted small', style: 'margin-top:-2px' }, 'Used for the group text.'),
      roster ? h('label', null, 'Email', email) : null,
      roster ? h('div', { class: 'muted small', style: 'margin-top:-2px' }, 'Only needed to invite them, or to make them an admin.') : null,
      id ? null : h('label', null, 'Role', role),
      id ? null : h('div', { class: 'muted small', style: 'margin-top:-2px' }, 'Organizers can post rounds and run them. Admins run everything. It starts once they join the app.'),
      err,
      h('button', { class: 'btn', onClick: () => save(false) }, id ? 'Save' : 'Add to the group'),
      id ? null : h('button', { class: 'btn ghost', onClick: () => save(true) }, 'Add and invite to the app')))];
}
