// Signing in, first-time group setup, and adding the app to the Home Screen.
import {
  createUserWithEmailAndPassword, isSignInWithEmailLink, sendPasswordResetEmail, sendSignInLinkToEmail,
  signInWithEmailAndPassword, signInWithEmailLink
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import { doc, setDoc } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { app, auth, db, friendlyError, h, inviteCode, isIOS, isStandalone, S, safely, svgIcon, toast } from './core.js';
import { checkGate } from './data.js';
import { header, render, sendWithReturn } from './render.js';
import { appUrl } from './invites.js';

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
export function screenLinkEmail() {
  const email = h('input', { type: 'email', autocomplete: 'email', inputmode: 'email', placeholder: 'you@example.com' });
  return [h('main', { style: 'padding-top: calc(env(safe-area-inset-top) + 24px)' },
    h('div', { class: 'brand' }, h('img', { src: 'icons/icon-192.png', alt: '' }), h('h1', null, 'One more step')),
    h('form', { class: 'card', onSubmit: (e) => { e.preventDefault(); if (email.value.trim()) finishEmailLink(email.value.trim()); } },
      h('div', null, 'You opened the sign-in link on a different phone or browser. Type your email again to finish signing in.'),
      h('label', null, 'Email', email),
      h('button', { class: 'btn', type: 'submit' }, 'Sign in'),
      h('button', { class: 'linkbtn', type: 'button', onClick: () => { S.linkSignIn = null; history.replaceState(null, '', location.pathname); render(true); } }, 'Cancel')))];
}
export function screenAuth() {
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
      mode === 'signin' ? h('button', { class: 'linkbtn', type: 'button', onClick: () => forgot(false) }, 'Forgot password?') : null,
      // The Home Screen app on iPhone keeps its own sign-in, apart from Safari. Someone who only ever used an
      // emailed link has no password yet, so give them a plain way to make one.
      iosHomeScreen() && mode !== 'link' ? h('div', { class: 'notice', style: 'display:flex;flex-direction:column;gap:10px' },
        h('div', null, h('b', null, 'First time in this app? '), 'If you signed in before with an emailed link, you need a password here. We\'ll email you a link to set one.'),
        h('button', { class: 'smallbtn', type: 'button', onClick: () => forgot(true) }, 'Set a password')) : null,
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
        if (String(e2?.code).includes('email-already-in-use') && iosHomeScreen()) { mode = 'signin'; draw(); err.textContent = 'That email already has an account. If you\'ve never made a password, tap "Set a password" below.'; return; }
        if (String(e2?.code).includes('operation-not-allowed') && mode === 'link') { mode = 'signin'; const keep = err.textContent; draw(); err.textContent = keep; }
      }
    };
  };
  async function forgot(firstTime) {
    if (!email.value.trim()) { err.textContent = 'Type your email first, then tap "' + (firstTime ? 'Set a password' : 'Forgot password?') + '"'; email.focus(); return; }
    err.textContent = '';
    try {
      await sendWithReturn((o) => sendPasswordResetEmail(auth, email.value.trim(), o));
      toast(firstTime ? 'Check your email for a link to set your password. Pick one, then come back here and sign in with it.' : 'If there\'s an account for that email, a reset link is on its way. Check spam too.');
    }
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
export function screenSetup() {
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

// ---------- Add to Home Screen ----------
export function screenInstall(fromAuth) {
  const ios = isIOS();
  const share = h('span', { class: 'glyph', role: 'img', 'aria-label': 'Share button' }, svgIcon('M12 3v12M7 8l5-5 5 5M5 13v7h14v-7'));
  const dots = h('span', { class: 'glyph', role: 'img', 'aria-label': 'Menu button' }, svgIcon('M12 5v.5M12 12v.5M12 19v.5'));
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
