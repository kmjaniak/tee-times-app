// The organizers' group pages (from ••• on the Group tab), and merging roster entries with app accounts.
import {
  doc, serverTimestamp, updateDoc, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { db, friendlyError, h, isOrganizer, isRoster, S, safely, sheet, toast, todayStr } from './core.js';
import { bestBallPct, setBestBallPct } from '../logic.js';
import { infoBtn } from './help.js';
import { go, header, render } from './render.js';
import { invitesSection, requestsSection } from './invites.js';
import { logoCard } from './rounds.js';
import { mapboxKeyCard, placesKeyCard } from './courses.js';
import { feedbackSection } from './profile.js';

// Best ball strokes: full, or the official 75%. Applies from today on; earlier rounds keep what they had.
function ballCard() {
  const now = bestBallPct(S.settings.bestBall, todayStr());
  const pick = (pct, label) => h('button', { class: 'pill' + (now === pct ? ' on' : ''), 'aria-pressed': now === pct ? 'true' : 'false', onClick: () => { if (now !== pct) safely(async () => {
    const bestBall = setBestBallPct(S.settings.bestBall, todayStr(), pct);
    await updateDoc(doc(db, 'settings', 'app'), { bestBall }); S.settings = { ...S.settings, bestBall }; render(true);
  }, 'Saved. Best ball uses ' + (pct === 100 ? 'full strokes' : pct + '% of strokes') + ' from today on.'); } }, label);
  return h('div', { class: 'card' }, h('div', { class: 'title', style: 'display:flex;align-items:center' }, 'Handicap strokes in best ball', infoBtn('bestball')),
    h('div', { class: 'pills' }, pick(75, '75% (official)'), pick(100, 'Full strokes')),
    h('div', { class: 'muted small' }, 'Changes count from today on. Earlier rounds keep their results.'));
}

// The ••• menu on the Group tab. Each part opens on its own page.
const SECTIONS = { requests: 'Join requests', feedback: 'Feedback', invites: 'Invites', organizers: 'Organizers', group: 'Name and photo', settings: 'Settings' };
export function groupMenu() {
  const open = (section) => () => go('organizers', { section });
  const fresh = S.feedback.filter((f) => !f.done).length;
  sheet('Manage the group', [
    { label: 'Group name and photo', run: open('group') },
    { label: 'Organizers', run: open('organizers') },
    { label: 'Feedback from golfers' + (fresh ? ' (' + fresh + ' new)' : ''), run: open('feedback') },
    { label: 'Settings', run: open('settings') },
  ]);
}

export function screenOrganizers() {
  const section = S.params.section;
  const orgs = S.settings.organizers || [];
  const title = SECTIONS[section];
  let body;
  if (section === 'requests') body = [h('div', { class: 'muted small' }, 'People who asked to join without an invite. Approve only people you know: they will see everyone\'s phone numbers.'), requestsSection()];
  else if (section === 'invites') body = invitesSection();
  else if (section === 'feedback') body = feedbackSection();
  else if (section === 'settings') body = [ballCard(), mapboxKeyCard(), placesKeyCard()];
  else if (section === 'group') {
    const groupName = h('input', { value: S.settings.groupName || '' });
    body = [h('div', { class: 'card' },
      h('label', null, 'Group name', groupName),
      h('button', { class: 'btn ghost', onClick: () => safely(() => updateDoc(doc(db, 'settings', 'app'), { groupName: groupName.value.trim() || 'Our golf group' }), 'Saved.') }, 'Save name')),
      logoCard()];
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
    if (!ids.includes(uid)) b.set(doc(db, 'rounds', r.id, 'signups', uid), { createdAt: serverTimestamp() });
    b.delete(doc(db, 'rounds', r.id, 'signups', rid));
    // Joined mid-round: their scorecard comes along.
    const card = S.cards[r.id]?.[rid];
    if (card && !S.cards[r.id][uid]) {
      b.set(doc(db, 'rounds', r.id, 'cards', uid), { holes: card.holes, hcp: card.hcp ?? null, ...(card.tee ? { tee: card.tee } : {}), by: S.user.uid, at: serverTimestamp() });
      b.delete(doc(db, 'rounds', r.id, 'cards', rid));
    }
    if (r.pairings?.groups?.some((g) => g.players.includes(rid))) {
      b.update(doc(db, 'rounds', r.id), { pairings: { ...r.pairings, groups: r.pairings.groups.map((g) => ({ ...g, players: g.players.map((p) => (p === rid ? uid : p)) })) } });
    }
  }
  for (const [u, m] of Object.entries(S.members)) {
    if (u === rid) continue;
    if (m.partner === rid) b.update(doc(db, 'members', u), { partner: uid });
    if (Array.isArray(m.partners) && m.partners.includes(rid)) b.update(doc(db, 'members', u), { partners: m.partners.map((p) => (p === rid ? uid : p)) });
  }
  const fill = {};
  for (const k of ['phone', 'handicap', 'tee', 'partner', 'partners']) if ((real[k] == null || real[k] === '') && rm[k] != null && rm[k] !== '') fill[k] = rm[k];
  if (Object.keys(fill).length) b.update(doc(db, 'members', uid), fill);
  b.delete(doc(db, 'members', rid));
  b.update(doc(db, 'settings', 'app'), { ['former.' + rid]: { name: real.name || rm.name || '', now: uid } }); // their past rounds and scores count as theirs
  try { await b.commit(); toast((real.name || rm.name || 'A golfer') + ' joined the app, so their hand-added entry was linked to their login.'); }
  catch (e) { console.error(e); if (!quiet) toast(friendlyError(e)); }
}
// Runs in an organizer's app: links hand-added golfers to their real login automatically once everything has loaded.
const autoMerged = new Set();
export function autoMergeRoster() {
  if (!S.gate.started || !isOrganizer() || !S.membersLoaded) return;
  if (!S.roundsLoaded || S.rounds.some((r) => !S.signups[r.id])) return; // wait until every round's sign-ups have loaded
  for (const rid of Object.keys(S.members)) {
    if (!isRoster(rid) || autoMerged.has(rid)) continue;
    const uid = rosterTwin(rid);
    if (uid) { autoMerged.add(rid); mergeRoster(rid, uid, true); }
  }
}
