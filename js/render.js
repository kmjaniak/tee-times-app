// Drawing the current screen: routing, the header and the tab bar.
import { app, arrival, h, hideToast, isFormScreen, isAdmin, me, S, svgIcon, inviteQuery } from './core.js';
import { screenAuth, screenInstall, screenLinkEmail } from './signin.js';
import { screenPending } from './invites.js';
import { openGroup, screenCreateGroup, screenJoinGroup } from './groups.js';
import { screenGuest, screenRound, screenRounds } from './rounds.js';
import { screenCourse, screenCourses, screenEditCourse } from './courses.js';
import { screenHelp } from './help.js';
import { screenEditRound, screenFoursomes } from './pairings.js';
import { screenHistory, screenPastRound, screenScores, screenStandings } from './scores.js';
import { screenFeedback, screenProfile } from './profile.js';
import { autoMergeRoster, screenOrganizers } from './organizer.js';
import { screenEditGolfer, screenGroup } from './group.js';
import { screenHole } from './holes.js';
import { screenCard, screenLive } from './live.js';
import { screenStats } from './stats.js';
import { screenExport } from './export.js';
import { screenTrophies } from './trophies.js';
import { cheerWinner } from './celebrate.js';
import { resumeGps } from './satellite.js';

// Tapping a phone alert opens ...?round=ID&group=ID, which goes straight to that round once everything has loaded.
let openRound = arrival.round;
// The same, when the app was already open or iPhone opened it at its start page: the service worker
// saves the tapped alert's address and also sends it to an open window.
function openFromAlert(url) {
  const q = new URL(url, location.href).searchParams, id = q.get('round'), group = q.get('group');
  if (!id) return;
  if (group && S.gate.started && group !== S.groupId) { openGroup(group, null, id); return; }
  if (group && !S.gate.started) arrival.group = group; // still opening: data.js goes to this group
  openRound = id;
  if (S.user && S.roundsLoaded) { render(true); window.scrollTo(0, 0); }
}
async function checkAlertTap() {
  if (!('caches' in window)) return;
  try {
    const box = await caches.open('alert-tap');
    const res = await box.match('./alert-tap');
    if (!res) return;
    await box.delete('./alert-tap');
    const { url, at } = await res.json();
    if (Date.now() - at < 5 * 60e3) openFromAlert(url);
  } catch (e) { console.error(e); }
}
checkAlertTap();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkAlertTap(); });
navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.type === 'alert-tap') { caches.open('alert-tap').then((b) => b.delete('./alert-tap')).catch(() => {}); openFromAlert(e.data.url); } });

// The phone's own Back (or a swipe from the edge) goes back one screen, like the arrow in the header. The browser's
// history is kept exactly as deep as S.history, so whatever changes S.history only has to call render.
let depth = 0;
history.replaceState({ depth: 0 }, '');
function matchHistory() {
  const want = S.history.length;
  if (want < depth) { const by = want - depth; depth = want; history.go(by); }
  else while (depth < want) history.pushState({ depth: ++depth }, '');
}
window.addEventListener('popstate', (e) => {
  const at = e.state?.depth || 0;
  if (at === depth) return; // our own history.go above, already drawn
  depth = at;
  // With a menu open, Back closes just the menu.
  if (document.querySelector('.sheet-bg')) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); matchHistory(); return; }
  if (at >= S.history.length) { matchHistory(); return; }
  S.history.length = at + 1;
  back();
});

export function go(screen, params = {}) {
  S.history.push({ screen: S.screen, params: S.params });
  S.screen = screen; S.params = params; S.pick = null;
  render(true); window.scrollTo(0, 0);
}
export function back() {
  const prev = S.history.pop() || { screen: 'rounds', params: {} };
  S.screen = prev.screen; S.params = prev.params; S.pick = null;
  render(true); window.scrollTo(0, 0);
}
// Between a hole's map and its scores. Going back and forth doesn't pile up screens: if the other page is the one you
// came from, this goes back to it. On the scoring page, followHole keeps the map behind it on the same hole for the Back
// arrow. Not the other way: looking ahead on the map leaves the scoring page on the hole you were scoring.
const PAIR = { card: 'hole', hole: 'card' };
export const behind = () => { const p = S.history[S.history.length - 1]; return p && p.screen === PAIR[S.screen] && (S.screen === 'card' ? p.params.round === S.params.id : p.params.id === S.params.round) ? p : null; };
export function followHole(n) { const p = behind(); if (p) p.params = { ...p.params, n }; }
export function switchTo(screen, params) {
  const p = behind();
  if (p) { p.params = { ...p.params, n: params.n }; back(); } else go(screen, params);
}
// From another tab, the phone's Back goes to Rounds before it leaves the app.
export function tab(screen) { S.history = screen === 'rounds' ? [] : [{ screen: 'rounds', params: {} }]; S.screen = screen; S.params = {}; S.pick = null; render(true); window.scrollTo(0, 0); }

// ---------- Render ----------
let lastScreenKey = '';
// "Tees off in 2 days, 4 hours": counted from the round's date and tee time, refreshed every 30 seconds.
export function countdownText(date, time) {
  const [y, m, d] = date.split('-').map(Number), [hh, mm] = (time || '08:00').split(':').map(Number);
  const mins = Math.round((new Date(y, m - 1, d, hh, mm) - Date.now()) / 60000);
  if (mins <= 0) return mins > -300 ? 'On the course now' : '';
  const days = Math.floor(mins / 1440), hrs = Math.floor((mins % 1440) / 60), min = mins % 60;
  const part = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  return 'Tees off in ' + (days ? part(days, 'day') + (hrs ? ', ' + part(hrs, 'hour') : '') : hrs ? part(hrs, 'hour') + (min ? ', ' + part(min, 'minute') : '') : part(min, 'minute'));
}
function tickCountdowns() { document.querySelectorAll('[data-countdown]').forEach((el) => { const [d, t] = el.dataset.countdown.split(' '); el.textContent = countdownText(d, t); }); }
setInterval(tickCountdowns, 30000);
// Screen readers (VoiceOver, TalkBack) lose their place when the page is swapped out under them. So a refresh
// that changes nothing on screen leaves the page alone, a refresh that does change it keeps focus on the same
// button, and moving to a new screen puts focus on its title so the new page is read out.
const focusSig = (el) => el.tagName + '|' + (el.getAttribute('aria-label') || el.textContent.trim().slice(0, 60));
function focusKey() {
  const el = document.activeElement;
  if (!el || el === document.body || !app.contains(el)) return null;
  const sig = focusSig(el);
  return { sig, n: [...app.querySelectorAll(el.tagName)].filter((x) => focusSig(x) === sig).indexOf(el) };
}
function restoreFocus(k) {
  if (!k) return;
  const el = [...app.querySelectorAll(k.sig.split('|')[0])].filter((x) => focusSig(x) === k.sig)[k.n];
  el?.focus({ preventScroll: true });
}
// The slim bar that replaces the header once it has scrolled away (its look is in index.html). Its buttons press the
// header's own, so screen readers and keyboards skip the bar and use those.
const bar = document.getElementById('bar');
function drawBar() {
  const head = app.querySelector('header'), h1 = head?.querySelector('h1');
  if (!head) { bar.replaceChildren(); showBar(); return; }
  const copy = (btn, cls) => btn && h('button', { class: cls, tabindex: '-1', onClick: () => btn.click() }, [...btn.childNodes].map((n) => n.cloneNode(true)));
  const btns = [...head.querySelectorAll('button:not(.switch):not(.logobtn)')], back = btns.find((b) => b.getAttribute('aria-label') === 'Back'), right = btns.find((b) => b !== back);
  // Home's title is a greeting, so there the bar shows the group's name.
  const title = (head.classList.contains('home') ? head.querySelector('.kicker') : h1).textContent;
  bar.replaceChildren(h('div', { class: 'inner' }, copy(back, 'l'), h('div', { class: 't' }, title), copy(right, 'r')));
  showBar();
}
function showBar() {
  const t = app.querySelector('header h1');
  bar.classList.toggle('on', !!t && t.getBoundingClientRect().bottom < 40);
  // Green above the header, but not below the page: past halfway down, the background goes back to off-white.
  const page = document.documentElement;
  page.classList.toggle('greentop', !!t && window.scrollY <= (page.scrollHeight - window.innerHeight) / 2);
}
window.addEventListener('scroll', showBar, { passive: true });
window.addEventListener('resize', showBar);
export function render(force) {
  if (!force && isFormScreen()) return; // don't wipe what someone is typing
  let view = route().flat(Infinity).filter(Boolean);
  matchHistory();
  setTimeout(cheerWinner, 0);
  if (S.screen === 'card') resumeGps(); // so yards are ready when they open the map
  const key = S.screen + '|' + (S.params?.id || S.params?.section || S.params?.topic || '');
  if (key === lastScreenKey) {
    const probe = document.createElement('div');
    probe.append(...view);
    probe.querySelector('h1')?.setAttribute('tabindex', '-1');
    app.querySelector('main')?.classList.remove('enter'); // its slide-in finished long ago
    if (probe.innerHTML === app.innerHTML) { tickCountdowns(); return; }
    const k = focusKey();
    app.replaceChildren(...probe.childNodes);
    restoreFocus(k);
  } else {
    const moved = lastScreenKey !== '';
    lastScreenKey = key;
    app.replaceChildren(...view);
    app.querySelector('h1')?.setAttribute('tabindex', '-1');
    // Slide the cards in when you move to another screen.
    app.querySelector('main')?.classList.add('enter');
    if (moved) {
      hideToast();
      app.querySelector('h1')?.focus({ preventScroll: true });
    }
  }
  tickCountdowns();
  drawBar();
  setTimeout(autoMergeRoster, 0);
}

function route() {
  if (!S.user && S.linkSignIn === 'working') return [h('div', { class: 'center' }, 'Signing you in…')];
  if (!S.user && S.linkSignIn === 'needEmail') return screenLinkEmail();
  if (!S.user) return S.screen === 'install' ? screenInstall(true) : screenAuth();
  if (S.claiming) return [h('div', { class: 'center' }, 'Setting things up…')];
  if (!S.gate.started) {
    const g = S.gate;
    if (g.access === undefined || g.self === undefined || (S.settings === undefined && !g.settingsDenied) || S.myInvite === undefined) return [h('div', { class: 'center' }, 'Loading…')];
    if (S.screen === 'createGroup') return screenCreateGroup();
    S.screen = 'pending'; return screenPending();
  }
  if (!S.settings || !S.membersLoaded) return [h('div', { class: 'center' }, 'Loading…')];
  if (!me() && S.screen !== 'install') { S.screen = 'profile'; return screenProfile(true); }
  if (openRound && S.roundsLoaded) {
    if (S.rounds.some((x) => x.id === openRound)) { S.history = [{ screen: 'rounds', params: {} }]; S.screen = 'round'; S.params = { id: openRound }; }
    openRound = null;
  }
  switch (S.screen) {
    case 'round': return screenRound();
    case 'foursomes': return screenFoursomes();
    case 'editRound': return screenEditRound();
    case 'courses': return screenCourses();
    case 'group': return screenGroup();
    case 'course': return screenCourse();
    case 'editCourse': return screenEditCourse();
    case 'profile': return screenProfile(false);
    case 'organizers': return screenOrganizers();
    case 'guest': return screenGuest();
    case 'editGolfer': return screenEditGolfer();
    case 'pending': return screenRounds();
    case 'joinGroup': return screenJoinGroup();
    case 'createGroup': return screenCreateGroup();
    case 'install': return screenInstall();
    case 'history': return screenHistory();
    case 'pastRound': return screenPastRound();
    case 'feedback': return screenFeedback();
    case 'help': return screenHelp();
    case 'scores': return screenScores();
    case 'card': return screenCard();
    case 'live': return screenLive();
    case 'standings': return screenStandings();
    case 'stats': return screenStats();
    case 'export': return screenExport();
    case 'trophies': return screenTrophies();
    case 'hole': return screenHole();
    default: return screenRounds();
  }
}

export function header(kicker, title, withBack, right, cls) {
  return h('header', cls ? { class: cls } : null,
    withBack ? h('button', { class: 'iconbtn', 'aria-label': 'Back', onClick: back }, svgIcon('M15 6l-6 6 6 6')) : null,
    h('div', { class: 'titles' }, h('div', { class: 'kicker' }, kicker), h('h1', null, title)), right || null);
}
// Admins see a red count on the Group tab while there's new feedback.
export function navBar(active) {
  const pending = isAdmin() ? S.feedback.filter((f) => !f.done).length : 0;
  const icons = { rounds: 'M6 21V4M6 4h11l-2.5 4L17 12H6', courses: 'M12 21s-7-6.2-7-11a7 7 0 0114 0c0 4.8-7 11-7 11zM12 12.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z', profile: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4.5 21a7.5 7.5 0 0115 0', group: 'M16 20v-1.5a3.5 3.5 0 00-3.5-3.5h-5A3.5 3.5 0 004 18.5V20M10 11.5a3.25 3.25 0 100-6.5 3.25 3.25 0 000 6.5zM20 20v-1.5a3.5 3.5 0 00-2.6-3.38M15.5 5.13a3.25 3.25 0 010 6.24' };
  const item = (key, label) => h('button', { class: active === key ? 'on' : '', onClick: () => tab(key), 'aria-current': active === key ? 'page' : null },
    h('span', { class: 'ind' }, svgIcon(icons[key])), h('span', { class: 'lbl' }, label),
    key === 'group' && pending ? h('span', { class: 'count', 'aria-label': pending + ' need your attention' }, pending) : null);
  return h('nav', null, h('div', { class: 'inner' }, item('rounds', 'Rounds'), item('courses', 'Courses'), item('group', 'Group'), item('profile', 'Profile')));
}

// Emails from Firebase (password reset, confirm email) get a "Continue" button back to this app.
// If Firebase refuses the return address (site not on its allowed list), send the email without it.
export async function sendWithReturn(send) {
  try { await send({ url: location.origin + location.pathname + inviteQuery() }); }
  catch (e) { if (/continue-uri|unauthorized-domain|invalid-continue/i.test(e?.code || '')) await send(undefined); else throw e; }
}
