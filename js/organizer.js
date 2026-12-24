// The admins' group pages (from ••• on the Group tab), and merging roster entries with app accounts.
import {
  arrayRemove, arrayUnion, serverTimestamp, updateDoc, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { avatar, db, friendlyError, gdoc, h, isAdmin, isRoster, nameOf, roleOf, S, safely, sheet, toast, todayStr } from './core.js';
import { bestBallPct, setBestBallPct } from '../logic.js';
import { infoBtn } from './help.js';
import { go, header, render, tab } from './render.js';
import { invitesSection } from './invites.js';
import { deleteSection } from './groups.js';
import { logoCard } from './rounds.js';
import { mapboxKeyCard, placesKeyCard } from './courses.js';
import { feedbackSection } from './profile.js';

// Best ball strokes: full, or the official 75%. Applies from today on; earlier rounds keep what they had.
function ballCard() {
  const now = bestBallPct(S.settings.bestBall, todayStr());
  const pick = (pct, label) => h('button', { class: 'pill' + (now === pct ? ' on' : ''), 'aria-pressed': now === pct ? 'true' : 'false', onClick: () => { if (now !== pct) safely(async () => {
    const bestBall = setBestBallPct(S.settings.bestBall, todayStr(), pct);
    await updateDoc(gdoc(), { bestBall }); S.settings = { ...S.settings, bestBall }; render(true);
  }, 'Saved. Best ball uses ' + (pct === 100 ? 'full strokes' : pct + '% of strokes') + ' from today on.'); } }, label);
  return h('div', { class: 'card' }, h('div', { class: 'title', style: 'display:flex;align-items:center' }, 'Handicap strokes in best ball', infoBtn('bestball')),
    h('div', { class: 'pills' }, pick(75, '75% (official)'), pick(100, 'Full strokes')),
    h('div', { class: 'muted small' }, 'Changes count from today on. Earlier rounds keep their results.'));
}

// The ••• menu on the Group tab. Each part opens on its own page.
const SECTIONS = { feedback: 'Feedback', invites: 'Invites', roles: 'Roles', group: 'Name and photo', settings: 'Settings', delete: 'Delete this group' };
export function groupMenu() {
  const open = (section) => () => go('organizers', { section });
  const fresh = S.feedback.filter((f) => !f.done).length;
  sheet('Manage the group', [
    { label: 'Group name and photo', run: open('group') },
    { label: 'Roles', run: open('roles') },
    { label: 'Feedback from golfers' + (fresh ? ' (' + fresh + ' new)' : ''), run: open('feedback') },
    { label: 'Settings', run: open('settings') },
    { label: 'Delete this group', cls: 'danger', run: open('delete') },
  ]);
}

// Everyone's role, one menu per golfer. Admins are kept by email and organizers by login (see core.js). Someone who
// hasn't joined yet can have one too: it's kept under their email, or their hand-added entry until that's merged.
export const ROLE_NAMES = { member: 'Member', organizer: 'Organizer', admin: 'Admin' };
// The settings change that gives a golfer a role. was is the role they have now.
export function roleChange(uid, m, role, was) {
  const upd = { roundOrganizers: role === 'organizer' ? arrayUnion(isRoster(uid) && m.email ? m.email : uid) : arrayRemove(uid, ...(m.email ? [m.email] : [])) };
  if (role === 'admin') upd.organizers = arrayUnion(m.email); else if (was === 'admin') upd.organizers = arrayRemove(m.email);
  return upd;
}
export const confirmAdmin = (name) => confirm('Make ' + name + ' an admin? They can manage every round, golfer and setting, and change roles, including yours.');
async function setRole(uid, role) {
  const m = S.members[uid], name = m.name || 'This golfer', was = roleOf(uid), mine = uid === S.user.uid, later = isRoster(uid);
  const admins = Object.keys(S.members).filter((u) => !isRoster(u) && roleOf(u) === 'admin');
  if (was === 'admin' && !later && admins.length < 2) { toast('The group needs at least one admin. Make someone else an admin first.'); return; }
  if (mine && was === 'admin' && !confirm("Stop being an admin? You won't be able to change this back yourself.")) return;
  if (role === 'admin' && !confirmAdmin(name)) return;
  await safely(() => updateDoc(gdoc(), roleChange(uid, m, role, was)),
    later && role !== 'member' ? name + ' will be an ' + role + ' once they join.' : name + (role === 'admin' ? ' is now an admin.' : role === 'organizer' ? ' can now post rounds and run them.' : ' is now a member.'));
  if (mine && was === 'admin') tab('group'); else render(true);
}
function rolesSection() {
  const people = Object.keys(S.members).filter((u) => !isRoster(u) || !rosterTwin(u)).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const known = new Set(people.map((u) => S.members[u].email));
  const early = (S.settings.organizers || []).filter((e) => !known.has(e)); // admins listed by an email nobody here uses
  const can = (role, text) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { style: 'font-weight:600' }, role), h('div', { class: 'muted small' }, text)));
  return [h('h2', null, 'What each role can do'),
    h('div', { class: 'list' },
      can('Member', 'Sign up for rounds, bring guests, and enter scores for themselves and their foursome.'),
      can('Organizer', "Everything a member can, plus post rounds. On their own rounds they set the foursomes, manage sign-ups and enter anyone's scores."),
      can('Admin', 'Everything an organizer can, on every round. They also manage golfers, invites, courses, settings and these roles.')),
    h('h2', null, "Everyone's role"),
    h('div', { class: 'list' }, people.map((u) => {
      const role = roleOf(u), noEmail = !S.members[u].email;
      const sel = h('select', { 'aria-label': 'Role for ' + nameOf(u), style: 'width:auto;flex-shrink:0' }, Object.entries(ROLE_NAMES).map(([k, label]) =>
        h('option', { value: k, selected: k === role ? true : null, disabled: k === 'admin' && noEmail ? true : null }, label + (k === 'admin' && noEmail ? (isRoster(u) ? ' (needs an email)' : ' (needs a confirmed email)') : ''))));
      // Cancelled or refused: the menu goes back to the role they still have.
      sel.addEventListener('change', async () => { await setRole(u, sel.value); if (sel.isConnected) sel.value = roleOf(u); });
      return h('div', { class: 'row' }, avatar(u, 'sm'), h('div', { class: 'grow', style: 'font-weight:600' }, nameOf(u), u === S.user.uid ? h('span', { class: 'muted small' }, ' (you)') : null,
        isRoster(u) ? h('div', { class: 'muted small', style: 'font-weight:400' }, 'Not on the app yet') : null), sel);
    }), early.map((e) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { style: 'font-weight:600;overflow-wrap:anywhere' }, e), h('div', { class: 'muted small' }, 'Admin, not on the app yet')),
      h('button', { class: 'smallbtn red', onClick: () => { if (confirm('Remove ' + e + ' as an admin?')) safely(async () => { await updateDoc(gdoc(), { organizers: arrayRemove(e) }); render(true); }, 'Removed.'); } }, 'Remove')))),
    people.some(isRoster) ? h('div', { class: 'muted small' }, 'For golfers who aren\'t on the app yet, a role starts once they join.') : null];
}

export function screenOrganizers() {
  const section = S.params.section;
  const title = SECTIONS[section];
  let body;
  if (section === 'invites') body = invitesSection();
  else if (section === 'feedback') body = feedbackSection();
  else if (section === 'delete') body = deleteSection();
  else if (section === 'settings') body = [ballCard(), mapboxKeyCard(), placesKeyCard()];
  else if (section === 'group') {
    const groupName = h('input', { value: S.settings.groupName || '' });
    body = [h('div', { class: 'card' },
      h('label', null, 'Group name', groupName),
      h('button', { class: 'btn ghost', onClick: () => safely(() => updateDoc(gdoc(), { groupName: groupName.value.trim() || 'Our golf group' }), 'Saved.') }, 'Save name')),
      logoCard()];
  } else body = rolesSection();
  return [header('Group', title, true), h('main', null, body)];
}

// A hand-added golfer who has since joined with their own login: same email, or they used an invite made from their entry.
export function rosterTwin(rid) {
  const rm = S.members[rid]; if (!rm) return null;
  if (rm.email) { const u = Object.keys(S.members).find((u) => !isRoster(u) && S.members[u].email === rm.email); if (u) return u; }
  const iv = S.linkInvites.find((x) => x.memberId === rid && x.usedBy && S.members[x.usedBy]);
  return iv ? iv.usedBy : null;
}
// Move a hand-added golfer's upcoming rounds and details onto their real login, then drop the hand-added entry.
export async function mergeRoster(rid, uid, quiet) {
  const rm = S.members[rid], real = S.members[uid];
  if (!rm || !real) return;
  const b = writeBatch(db);
  for (const r of S.rounds) {
    const ids = (S.signups[r.id] || []).map((x) => x.uid);
    if (!ids.includes(rid)) continue;
    if (!ids.includes(uid)) b.set(gdoc('rounds', r.id, 'signups', uid), { createdAt: serverTimestamp() });
    b.delete(gdoc('rounds', r.id, 'signups', rid));
    // Joined mid-round: their scorecard comes along.
    const card = S.cards[r.id]?.[rid];
    if (card && !S.cards[r.id][uid]) {
      b.set(gdoc('rounds', r.id, 'cards', uid), { holes: card.holes, hcp: card.hcp ?? null, ...(card.tee ? { tee: card.tee } : {}), by: S.user.uid, at: serverTimestamp() });
      b.delete(gdoc('rounds', r.id, 'cards', rid));
    }
    if (r.pairings?.groups?.some((g) => g.players.includes(rid))) {
      b.update(gdoc('rounds', r.id), { pairings: { ...r.pairings, groups: r.pairings.groups.map((g) => ({ ...g, players: g.players.map((p) => (p === rid ? uid : p)) })) } });
    }
  }
  for (const [u, m] of Object.entries(S.members)) {
    if (u === rid) continue;
    if (m.partner === rid) b.update(gdoc('members', u), { partner: uid });
    if (Array.isArray(m.partners) && m.partners.includes(rid)) b.update(gdoc('members', u), { partners: m.partners.map((p) => (p === rid ? uid : p)) });
  }
  const fill = {};
  for (const k of ['phone', 'handicap', 'tee', 'partner', 'partners']) if ((real[k] == null || real[k] === '') && rm[k] != null && rm[k] !== '') fill[k] = rm[k];
  if (Object.keys(fill).length) b.update(gdoc('members', uid), fill);
  b.delete(gdoc('members', rid));
  // A role they were given before joining moves to their login.
  const role = roleOf(rid), gone = [rid, rm.email], roles = {};
  if (role === 'organizer') roles.roundOrganizers = [...(S.settings.roundOrganizers || []).filter((x) => !gone.includes(x) && x !== uid), uid];
  if (role === 'admin' && real.email) roles.organizers = [...S.settings.organizers.filter((x) => x !== rm.email && x !== real.email), real.email];
  b.update(gdoc(), { ...roles, ['former.' + rid]: { name: real.name || rm.name || '', now: uid } }); // their past rounds and scores count as theirs
  try { await b.commit(); toast((real.name || rm.name || 'A golfer') + ' joined the app, so their hand-added entry was linked to their login.'); }
  catch (e) { console.error(e); if (!quiet) toast(friendlyError(e)); }
}
// Runs in an admin's app: links hand-added golfers to their real login automatically once everything has loaded.
const autoMerged = new Set();
export function autoMergeRoster() {
  if (!S.gate.started || !isAdmin() || !S.membersLoaded) return;
  if (!S.roundsLoaded || S.rounds.some((r) => !S.signups[r.id])) return; // wait until every round's sign-ups have loaded
  for (const rid of Object.keys(S.members)) {
    if (!isRoster(rid) || autoMerged.has(rid)) continue;
    const uid = rosterTwin(rid);
    if (uid) { autoMerged.add(rid); mergeRoster(rid, uid, true); }
  }
}
