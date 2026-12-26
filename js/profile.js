// Profile, feedback and phone alerts.
import { signOut } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  addDoc, deleteDoc, doc, serverTimestamp, setDoc, updateDoc
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import {
  auth, canPost, db, gcol, gdoc, h, initialsOf, isIOS, isAdmin, isRoster, isStandalone, listedAdmin, me, S, safely,
  partnersOf, shrinkPhoto, svgIcon, TEE_COLOR, TEES, toast
} from './core.js';
import { confirmAdminCard } from './data.js';
import { saveToOtherGroups } from './groups.js';
import { appUrl } from './invites.js';
import { back, go, header, navBar, tab } from './render.js';
import { estimateLine } from './scores.js';

// ---------- Profile ----------
export function screenProfile(firstTime) {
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
  // Up to 3 people you like to play with, as toggles. The foursomes keep you together when you're both in.
  let partners = partnersOf(m).filter((u) => S.members[u]);
  const partnerWrap = h('div', { class: 'pills', role: 'group', 'aria-label': 'Like to play with, up to 3' });
  const drawPartners = () => partnerWrap.replaceChildren(...others.map(([u, o]) => {
    const on = partners.includes(u);
    return h('button', { class: 'pill' + (on ? ' on' : ''), type: 'button', 'aria-pressed': on ? 'true' : 'false', onClick: () => {
      if (on) partners = partners.filter((x) => x !== u);
      else if (partners.length >= 3) { toast('You can pick up to 3. Tap one to remove it first.'); return; }
      else partners = partners.concat(u);
      drawPartners();
    } }, o.name || 'Someone');
  }));
  drawPartners();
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
      const mine = { name: name.value.trim(), phone: phone.value.trim(), handicap: v, tee, photo, ...(S.user.emailVerified ? { email: (S.user.email || '').toLowerCase() } : {}) };
      await setDoc(gdoc('members', S.user.uid), { ...mine, partners, partner: partners[0] || null }, { merge: true });
      await saveToOtherGroups(mine);
      if (firstTime) tab('rounds');
    }, firstTime ? 'Welcome! Here are the upcoming rounds.' : 'Profile saved.');
  };
  return [header(firstTime ? 'One last step' : 'Profile', firstTime ? 'About you' : (m.name || 'You')), h('main', null,
    firstTime ? null : h('div', { class: 'list' }, h('button', { class: 'row hubrow', onClick: () => { S.standings = null; go('stats'); } },
      h('div', { class: 'grow' }, h('div', { style: 'font-weight:600' }, 'My stats'), h('div', { class: 'muted small' }, 'Your average, best round and scoring')), svgIcon('M9 6l6 6-6 6')),
      h('button', { class: 'row hubrow', onClick: () => { S.allRounds = null; go('trophies', { id: S.user.uid }); } },
        h('div', { class: 'grow' }, h('div', { style: 'font-weight:600' }, 'My trophies'), h('div', { class: 'muted small' }, "What you've won, and what's left to win")), svgIcon('M9 6l6 6-6 6'))),
    h('div', { class: 'card' },
      photoBox, picker,
      S.person?.groups?.length > 1 ? h('div', { class: 'muted small' }, 'Your profile is the same in all your groups. Only who you like to play with is separate.') : null,
      h('label', null, 'Name', name),
      h('label', null, 'Mobile number', phone),
      h('div', { class: 'muted small', style: 'margin-top:-2px' }, 'Organizers use this to text the foursomes.'),
      h('label', null, 'Handicap', hcp),
      firstTime ? null : estimateLine((v) => { hcp.value = v.toFixed(1); }),
      h('div', { style: 'font-size:0.94rem;font-weight:600' }, 'Tees you usually play'), teeWrap,
      h('div', { class: 'muted small', style: 'margin-top:-4px' }, 'Courses name their tees differently. Each round shows which ones you have there, and you can change them.'),
      firstTime ? null : h('div', { style: 'font-size:0.94rem;font-weight:600' }, 'Like to play with'),
      firstTime ? null : h('div', { class: 'muted small', style: 'margin-top:-4px' }, "Pick up to 3. When you're in the same round, the foursomes keep you together if they can."),
      firstTime ? null : partnerWrap,
      err,
      h('button', { class: 'btn', onClick: save }, firstTime ? 'Save and continue' : 'Save profile')),
    firstTime ? null : alertsCard(),
    firstTime ? null : h('button', { class: 'btn ghost', onClick: () => go('help') }, 'Help'),
    firstTime ? null : h('button', { class: 'btn ghost', onClick: () => go('feedback') }, 'Send feedback or report a problem'),
    !firstTime && !isStandalone() ? h('button', { class: 'btn ghost', onClick: () => go('install') }, 'Add this app to your Home Screen') : null,
    firstTime ? null : computerCard(),
    !firstTime && listedAdmin() && !isAdmin() ? confirmAdminCard() : null,
    !firstTime ? h('div', { class: 'muted small', style: 'text-align:center' }, 'Signed in as ' + (S.user.email || '')) : null,
    h('button', { class: 'btn quiet', onClick: () => signOut(auth) }, 'Sign out')), firstTime ? null : navBar('profile')];
}

// The app's web address, for opening it on a computer.
const shortUrl = () => appUrl().replace(/^https?:\/\//, '').replace(/\/(index\.html)?$/, '');
function computerCard() {
  return h('div', { class: 'card' },
    h('div', { class: 'title' }, 'Use it on a computer'),
    h('div', null, 'Type this address into any web browser, then sign in the same way you do here.'),
    h('a', { href: appUrl(), style: 'font-weight:600;overflow-wrap:anywhere' }, shortUrl()),
    h('button', { class: 'btn ghost', type: 'button', onClick: async () => {
      try { await navigator.clipboard.writeText(appUrl()); toast('Link copied.'); }
      catch (e) { console.error(e); toast("Couldn't copy it. Press and hold the address instead."); }
    } }, 'Copy the link'));
}

// ---------- Feedback ----------
// Anyone in the group can send an idea, a problem or anything else. Admins read them from the Group tab's ••• menu.
const FEEDBACK_KINDS = [['bug', 'Something is broken'], ['idea', 'An idea or request'], ['other', 'Something else']];
export function screenFeedback() {
  let kind = 'bug';
  const kinds = h('div', { class: 'pills', role: 'radiogroup', 'aria-label': 'What kind of feedback' });
  const drawKinds = () => kinds.replaceChildren(...FEEDBACK_KINDS.map(([k, label]) => h('button', { class: 'pill' + (kind === k ? ' on' : ''), type: 'button', role: 'radio', 'aria-checked': kind === k ? 'true' : 'false', onClick: () => { kind = k; drawKinds(); } }, label)));
  drawKinds();
  const text = h('textarea', { rows: 6, maxlength: 2000, placeholder: 'What happened, or what would you like? For a problem, say what you tapped and what you expected.' });
  return [header('Profile', 'Send feedback', true), h('main', null,
    h('div', { class: 'card' },
      h('div', { class: 'muted small' }, "The admins see your message and your name, so they can follow up. Your message (without your name) is also posted on the app's public GitHub page so it can be fixed, so please leave out anything private."),
      kinds,
      h('label', null, 'Your message', text),
      h('button', { class: 'btn', onClick: () => {
        const t = text.value.trim();
        if (!t) { toast('Type a message first.'); return; }
        safely(async () => {
          await addDoc(gcol('feedback'), { uid: S.user.uid, name: me()?.name || '', kind, text: t, at: serverTimestamp(),
            device: (isIOS() ? 'iPhone' : /android/i.test(navigator.userAgent) ? 'Android' : 'Computer') + (isStandalone() ? ', Home Screen app' : ', browser') });
          back();
        }, 'Thanks! The admins will see it.');
      } }, 'Send'))) ];
}
export function feedbackSection() {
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
      h('button', { class: 'smallbtn', onClick: () => safely(() => updateDoc(gdoc('feedback', f.id), { done: !f.done })) }, f.done ? 'Mark not done' : 'Mark done'),
      h('button', { class: 'smallbtn red', onClick: () => { if (confirm('Delete this feedback?')) safely(() => deleteDoc(gdoc('feedback', f.id)), 'Deleted.'); } }, 'Delete'))));
}

// ---------- Phone alerts ----------
// A golfer turns alerts on for each phone. The phone gives us a private push address, saved under their
// account; a scheduled job on GitHub checks the rounds every 15 minutes and sends alerts when:
// you move off the waitlist, the foursomes are set or change, a new round is posted, and the evening before you play.
export const pushKey = () => 'pushOn:' + S.user.uid;
const b64ToBytes = (b64) => { const s = atob((b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, (c) => c.charCodeAt(0)); };
async function deviceId(endpoint) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function turnOnAlerts() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast(perm === 'denied' ? 'Alerts are blocked. Turn them on for Tee Times in your phone\'s Settings, then try again.' : 'Alerts are still off.'); return false; }
  await subscribeThisPhone();
  toast("Alerts are on. You'll hear about waitlist spots, foursomes, new rounds, and the day before you play.");
  return true;
}
async function subscribeThisPhone() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(S.settings.vapidPublicKey) });
  const json = sub.toJSON();
  await setDoc(doc(db, 'pushDevices', await deviceId(json.endpoint)), { uid: S.user.uid, sub: { endpoint: json.endpoint, keys: json.keys }, at: serverTimestamp() });
  localStorage.setItem(pushKey(), '1');
  localStorage.setItem(pushKey() + ':checked', String(Date.now()));
}
// Phones can drop alerts on their own (iPhone does when the app is removed and added again, for example),
// while this phone's note still says they're on. Once a day when the app opens, check with the phone and
// quietly sign up again. If that isn't possible, clear the note so Profile offers "Turn on alerts" again.
export async function recheckAlerts() {
  if (localStorage.getItem(pushKey()) !== '1') return;
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) || Notification.permission !== 'granted' || !S.settings?.vapidPublicKey) {
    localStorage.removeItem(pushKey()); return;
  }
  if (Date.now() - Number(localStorage.getItem(pushKey() + ':checked') || 0) < 864e5) return;
  try { await subscribeThisPhone(); }
  catch (e) { console.error(e); localStorage.removeItem(pushKey()); }
}
async function turnOffAlerts() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) { await deleteDoc(doc(db, 'pushDevices', await deviceId(sub.endpoint))).catch(() => {}); await sub.unsubscribe(); }
  localStorage.removeItem(pushKey()); localStorage.removeItem(pushKey() + ':checked');
  toast('Alerts are off for this phone.');
}
// Which alerts a golfer wants. Saved on their profile (for all their phones); all on unless turned off.
const ALERT_TYPES = [
  ['waitlist', 'A spot opens up for me'],
  ['foursomes', 'Foursomes are set or changed'],
  ['newRound', 'A new round is posted'],
  ['reminder', 'The evening before I play'],
  ['nudge', 'The waitlist reaches 3 (rounds you run)'],
];
function alertChoices() {
  const prefs = me()?.alerts || {};
  return h('div', { class: 'list' }, ALERT_TYPES.filter(([key]) => key !== 'nudge' || canPost()).map(([key, label]) => {
    const box = h('input', { type: 'checkbox', style: 'width:24px;min-height:24px;height:24px;flex-shrink:0;accent-color:var(--green)', checked: prefs[key] !== false });
    box.addEventListener('change', () => safely(() => updateDoc(gdoc('members', S.user.uid), { ['alerts.' + key]: box.checked })));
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
