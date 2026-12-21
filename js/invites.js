// Waiting to join, join requests and invites.
import { sendEmailVerification, signOut } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  deleteDoc, doc, serverTimestamp, setDoc, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { auth, db, h, isIOS, isOrganizer, S, safely, toast } from './core.js';
import { confirmOrganizerCard, recheckVerified } from './data.js';
import { header, render, sendWithReturn } from './render.js';

// ---------- Waiting to join ----------
export function screenPending() {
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
export function requestsSection() {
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
export const appUrl = () => location.origin + location.pathname;
export const groupName = () => S.settings.groupName || 'our golf group';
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
export function newCode() {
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
export function invitesSection() {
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
