// Getting into a group, and the admins' invites.
import { sendEmailVerification, signOut } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  deleteDoc, serverTimestamp, setDoc, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { auth, db, gdoc, h, isIOS, isAdmin, S, safely, toast } from './core.js';
import { recheckVerified, tryNextGroup } from './data.js';
import { inviteCodeCard, screenWelcome } from './groups.js';
import { header, render, sendWithReturn } from './render.js';

// ---------- Signed in, not in the group yet ----------
export function screenPending() {
  if (S.myInvite) {
    const verified = auth.currentUser?.emailVerified;
    return [header("You're invited", verified ? 'Setting things up…' : 'Check your email'), h('main', null,
      h('div', { class: 'card' },
        verified ? h('div', null, 'One moment while we open the group for you.')
          : h('div', null, 'An admin invited ' + (S.user.email || 'you') + '. We sent a link to that address. Tap it to confirm it\'s yours, then come back here.'),
        verified ? null : h('button', { class: 'btn', onClick: () => recheckVerified() }, "I've tapped the link"),
        verified ? null : h('button', { class: 'linkbtn', onClick: () => safely(() => sendWithReturn((o) => sendEmailVerification(auth.currentUser, o)), 'Sent another link.') }, 'Send the link again')),
      S.person?.groups?.length ? h('button', { class: 'btn ghost', onClick: tryNextGroup }, 'Not now') : null,
      h('button', { class: 'btn quiet', onClick: () => signOut(auth) }, 'Sign out'))];
  }
  return screenWelcome();
}

// Admins invite people ahead of time, by email or by cell number.
//  - Email: they get straight in after signing up with that email and confirming it.
//  - Cell: the app makes a one-time invite link to text them; they sign up with any email.
// Phone numbers here are only readable by admins.
export const appUrl = () => location.origin + location.pathname;
const groupUrl = () => appUrl() + '?group=' + S.groupId; // so the app knows which group an invite is for
export const groupName = () => S.settings.groupName || 'our golf group';
function inviteText(email) {
  return "You're invited to " + groupName() + ' on Tee Times. Create an account with ' + email + ' here: ' + groupUrl();
}
function linkText(code) {
  return "You're invited to " + groupName() + ' on Tee Times. Tap this link and create an account (it only works once): ' + groupUrl() + '&invite=' + code;
}
export async function shareText(text) {
  try {
    if (navigator.share) { await navigator.share({ text }); return; }
    await navigator.clipboard.writeText(text); toast('Invite copied. Paste it into a text or email.');
  } catch (e) { if (e?.name !== 'AbortError') toast("Couldn't share on this phone."); }
}
export const shareInvite = (email) => shareText(inviteText(email));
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
    + 'Open this link and tap "Create account", using the email address this message was sent to:\n' + groupUrl()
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
        for (const [e, n] of found) b.set(gdoc('invites', e), { ...(n ? { name: n } : {}), invitedBy: S.user.uid, at: serverTimestamp() }, { merge: true });
        await b.commit();
        render(true);
      }, 'Invited ' + found.size + (found.size === 1 ? ' person' : ' people') + '. Now tap "Email everyone not signed up yet" to let them know.');
    } }, 'Add these invites'));
}
export function invitesSection() {
  if (!isAdmin()) return null;
  const name = h('input', { autocomplete: 'off', placeholder: 'First and last name' });
  const contact = h('input', { autocomplete: 'off', placeholder: 'their@email.com or 555-123-4567' });
  const joined = (e) => Object.values(S.members).some((m) => (m.email || '') === e);
  const memberName = (uid) => S.members[uid]?.name;
  const rows = [
    ...S.invites.map((iv) => ({ key: iv.email, name: iv.name, sub: iv.email, done: joined(iv.email), send: () => shareInvite(iv.email), sendLabel: 'Send', del: () => deleteDoc(gdoc('invites', iv.email)) })),
    ...S.linkInvites.map((iv) => ({ key: iv.code, name: iv.name, sub: iv.phone + (iv.usedBy && memberName(iv.usedBy) && memberName(iv.usedBy) !== iv.name ? ' · signed up as ' + memberName(iv.usedBy) : ''), done: !!iv.usedBy, send: () => textInvite(iv), sendLabel: 'Text', del: () => deleteDoc(gdoc('linkInvites', iv.code)) })),
  ].sort((a, b) => (a.name || a.sub).localeCompare(b.name || b.sub));
  const pendingEmails = S.invites.map((iv) => iv.email).filter((e) => !joined(e));
  return [
    inviteCodeCard(),
    h('div', { class: 'card' },
      h('div', { class: 'title' }, 'Invite one person'),
      h('div', { class: 'muted small' }, "Add someone's email or cell number. With an email, they get straight in when they sign up with that email (the app doesn't email them, so you send them the link). With a cell number, you text them a one-time link. No approval needed either way."),
      h('label', null, 'Name', name),
      h('label', null, 'Email or cell number', contact),
      h('button', { class: 'btn', onClick: () => {
        const v = contact.value.trim(), n = name.value.trim();
        if (v.includes('@')) {
          const e = v.toLowerCase();
          if (!/^[^\s@\/]+@[^\s@\/]+\.[^\s@\/]+$/.test(e)) { toast("That email doesn't look right."); return; }
          safely(async () => {
            await setDoc(gdoc('invites', e), { name: n, invitedBy: S.user.uid, at: serverTimestamp() });
            render(true);
          }, "Invite saved. The app doesn't email them: tap Send next to their name to text or email them the link.");
          return;
        }
        if (v.replace(/\D/g, '').length < 7) { toast('Type their email or cell number.'); return; }
        if (!n) { toast('Add their name so you can tell invites apart.'); return; }
        const iv = { code: newCode(), name: n, phone: v };
        safely(async () => {
          await setDoc(gdoc('linkInvites', iv.code), { name: n, phone: v, invitedBy: S.user.uid, at: serverTimestamp() });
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
