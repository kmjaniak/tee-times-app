// The rounds list, a round, signing up, guests and adding to calendar.
import {
  deleteDoc, deleteField, getDocs, limit, orderBy, query, serverTimestamp, setDoc, Timestamp, updateDoc, where,
  writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import {
  avatar, canPost, courseName, db, digits, faces, firstOf, fmtDay, fmtDeadline, fmtHcp, fmtTime, gcol, gdoc, h,
  isClosed, isGuest, isAdmin, isIOS, isRoster, isStandalone, me, nameOf, organizersOf, parseDay, roleOf, runsRound, S,
  safely, sheet, SHOW_CALENDAR, shrinkPhoto, svgIcon, TEE_COLOR, teeOf, toast, todayStr
} from './core.js';
import { firstGroup } from '../config.js';
import { roundState } from './data.js';
import { back, countdownText, go, header, navBar, render, tab } from './render.js';
import { appUrl } from './invites.js';
import { groupSwitch } from './groups.js';
import { weatherCard, wxChip } from './weather.js';
import { infoBtn } from './help.js';
import { jokeCard } from './jokes.js';
import { copyPairings, currentGroups, foursomesSet, myGroup, pairingsSection, roundStep, stepTrack, textPlayers } from './pairings.js';
import { canScore } from './scores.js';
import { homeCard, livePeek, roundResult, roundTeesRow } from './live.js';
import { mapUrl, myTeesRow, teeDot, teeFor, teeNames } from './courses.js';
import { pushKey, turnOnAlerts } from './profile.js';
import { holeMapsButton } from './holes.js';

// ---------- Rounds ----------
// "What changed since you last looked": compares each round with what this phone saw last time.
// No server needed; it's worked out when the app opens. Stored per golfer on this phone only.
const seenKey = () => 'seen:' + S.user.uid + (S.groupId === firstGroup ? '' : ':' + S.groupId); // each group has its own; the first one's key is from before there could be more
function roundSnapshot() {
  const out = {};
  for (const r of S.rounds) {
    const st = roundState(r);
    out[r.id] = { s: st.inRound ? 'in' : st.onWait ? 'wait' : 'none', t: st.inRound ? myTime(r, st) : null };
  }
  return out;
}
function allSignupsLoaded() { return S.roundsLoaded && S.rounds.every((r) => S.signups[r.id]); }
function whatsNew() {
  if (!allSignupsLoaded()) return [];
  const now = roundSnapshot();
  let seen;
  try { seen = JSON.parse(localStorage.getItem(seenKey()) || 'null'); } catch { seen = null; }
  if (!seen) { localStorage.setItem(seenKey(), JSON.stringify(now)); return []; } // first visit on this phone: nothing is "new"
  const news = [];
  for (const r of S.rounds) {
    const a = seen[r.id], b = now[r.id];
    const when = fmtDay(r.date) + ' at ' + courseName(r.courseId);
    if (!a) news.push({ id: r.id, text: 'New round: ' + when + '.' });
    else if (a.s === 'wait' && b.s === 'in') news.push({ id: r.id, text: 'Good news: you moved off the waitlist for ' + when + '. Your tee time is ' + fmtTime(b.t) + '.' });
    else if (a.s === 'in' && b.s === 'none') news.push({ id: r.id, text: "You're no longer signed up for " + when + '.' });
    else if (a.s === 'in' && b.s === 'in' && a.t && b.t && a.t !== b.t) news.push({ id: r.id, text: 'Your tee time for ' + when + ' changed to ' + fmtTime(b.t) + '.' });
  }
  return news;
}
function markSeen(roundId) {
  if (!allSignupsLoaded()) return;
  const now = roundSnapshot();
  let seen; try { seen = JSON.parse(localStorage.getItem(seenKey()) || '{}'); } catch { seen = {}; }
  if (roundId) seen[roundId] = now[roundId]; else seen = now;
  localStorage.setItem(seenKey(), JSON.stringify(seen));
}

// Which tee time a golfer has, from the foursomes (null if they're not playing).
export function myTime(r, st, uid = S.user.uid) {
  const g = myGroup(r, st, uid);
  return g ? g.time : null;
}
// The round's tee times, for golfers who don't have their own yet: "Tee times: 9:00 am and 9:10 am".
const timesLine = (r) => { const t = (r.teeTimes || []).map((x) => fmtTime(x).replace(' ', '\u00a0')); return t.length ? h('div', { style: 'font-weight:600' }, (t.length === 1 ? 'Tee time: ' : 'Tee times: ') + listNames(t)) : null; };
const listNames = (names) => names.length <= 1 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];

export function screenRounds() {
  const banner = (!isStandalone() && localStorage.getItem('hideInstall') !== '1')
    ? h('div', { class: 'install' },
        h('div', { class: 'grow' }, h('div', { style: 'font-weight:700' }, 'Put this app on your phone'), h('div', { class: 'small' }, 'Two taps, then it opens like any app.')),
        h('button', { onClick: () => go('install') }, 'Show me'),
        h('button', { class: 'x', 'aria-label': 'Hide', onClick: () => { localStorage.setItem('hideInstall', '1'); render(true); } }, '×'))
    : null;
  const news = whatsNew();
  const newsBox = news.length ? h('div', { class: 'news', role: 'status' },
    h('div', { class: 'grow' }, news.map((n) => h('div', null, n.text))),
    h('button', { class: 'smallbtn', onClick: () => { markSeen(); render(true); } }, 'Got it')) : null;
  const chev = () => svgIcon('M9 6l6 6-6 6', 'chev');
  const dateCol = (date, past) => {
    const d = parseDay(date);
    return h('div', { class: 'datebox' + (past ? ' past' : ''), 'aria-hidden': 'true' },
      h('div', { class: 'm' }, d.toLocaleDateString('en-US', { month: 'short' }).toUpperCase()),
      h('div', { class: 'n' }, d.getDate()),
      h('div', { class: 'd' }, d.toLocaleDateString('en-US', { weekday: 'short' })));
  };
  const dayCol = (date) => h('div', { class: 'dcol' }, h('span', null, fmtDay(date, { weekday: 'short' })), h('b', null, fmtDay(date, { month: 'short', day: 'numeric' })));
  const mine = S.rounds.find((r) => roundState(r).inRound), next = mine || S.rounds[0];
  const cards = S.rounds.filter((r) => r !== next).map((r) => {
    const st = roundState(r);
    let status, tone = '';
    if (st.inRound) { const t = myTime(r, st); status = "You're in" + (t ? ' · ' + fmtTime(t) : ''); }
    else if (st.onWait) { status = "You're #" + (st.waiting.indexOf(S.user.uid) + 1) + ' on the waitlist'; tone = ' warn'; }
    else if (isClosed(r)) { status = 'Sign-ups closed'; tone = ' closed'; }
    else if (isMaybe(r)) status = 'You said maybe';
    else if (isOut(r)) { status = "You can't make it"; tone = ' closed'; }
    else if (st.full) { status = 'Full · ' + st.waiting.length + ' waiting'; tone = ' warn'; }
    else { const left = st.spots - st.playing.length; status = left + (left === 1 ? ' spot' : ' spots') + ' left'; tone = ' warn'; }
    return h('button', { class: 'round', onClick: () => go('round', { id: r.id }) },
      dayCol(r.date),
      h('div', { class: 'rbody' }, h('div', { class: 'title' }, courseName(r.courseId)), h('div', { class: 'rstat' + tone }, status)),
      chev());
  });
  // Top of the home screen: the group (and its logo), a greeting, and the round that matters now. The day you play, that's
  // your foursome's scorecard. Other days it's your next tee time (or the next round you could play), who's in, and
  // what's left for you to do, or a note that nothing is posted.
  let nextCard;
  if (next) {
    const st = roundState(next), g = mine ? myGroup(next, st) : null, t = g ? g.time : null, d = parseDay(next.date), today = next.date === todayStr();
    const times = next.teeTimes || [], first = t || times[0];
    const open = () => go('round', { id: next.id });
    const count = h('span', { class: 'countdown', 'data-countdown': next.date + ' ' + (first || '08:00') }, countdownText(next.date, first));
    const fact = (label, value) => (value ? h('div', { class: 'fact' }, h('span', null, label), h('div', null, value)) : null);
    const note = next.notes ? h('div', { class: 'clamp' }, next.notes) : null;
    if (mine && today) {
      // Scoring is one tap from here, and once the round is over so is the result.
      const res = roundResult(next, st), over = res.done, { grid, hole, note: key } = homeCard(next, g ? g.players : [S.user.uid]);
      const board = () => go('live', { id: next.id }), score = () => go('card', { id: next.id });
      nextCard = h('section', { class: 'lead' },
        h('button', { class: 'leadtop', onClick: open },
          h('span', { class: 'course' }, courseName(next.courseId)),
          over ? h('span', { class: 'countdown' }, 'Finished') : hole ? h('span', { class: 'countdown' }, 'On hole ' + hole) : count,
          h('span', { class: 'sub' }, 'Today' + (first ? (t ? ', ' : ' from ') + fmtTime(first) : ''), wxChip(next, first))),
        grid, key,
        h('div', { class: 'leadbody' },
          over && res.lines.length ? h('div', { role: 'status' }, h('div', { class: 'title' }, res.lines[0]), res.lines[1] ? h('div', null, res.lines[1]) : null) : null,
          over ? null : res.any ? (res.now ? h('div', null, res.now) : null) : note,
          h('div', { class: 'btns' },
            over ? [h('button', { class: 'btn', onClick: board }, 'Leaderboard'), h('button', { class: 'btn ghost', onClick: score }, 'Change scores')]
              : [h('button', { class: 'btn', onClick: score }, 'Enter scores'), res.any ? h('button', { class: 'btn ghost', onClick: board }, 'Leaderboard') : holeMapsButton(next.courseId, next.id)])));
    } else {
      const uid = S.user.uid, closed = isClosed(next), out = isOut(next), maybe = isMaybe(next);
      const others = (g ? g.players : st.playing).filter((u) => u !== uid).map(firstOf);
      const who = others.length > 7 ? others.slice(0, 6).concat(others.length - 6 + ' more') : others;
      const day = (o) => d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', ...o });
      const status = mine ? (t ? null : "You're in") : st.onWait ? "You're #" + (st.waiting.indexOf(uid) + 1) + ' on the waitlist' : out ? "You can't make it" : closed ? 'Sign-ups closed' : maybe ? 'You said maybe' : null;
      const ask = !mine && !st.onWait && !closed;
      nextCard = h('section', { class: 'lead' },
        h('button', { class: 'leadtop', onClick: open },
          h('span', { class: 'when' + (t ? '' : ' day') }, t ? fmtTime(t) : day()), count,
          h('span', { class: 'course' }, courseName(next.courseId)),
          h('span', { class: 'sub' }, t ? day() : null, t ? wxChip(next, first) : [status || (ask ? 'Are you in?' : null), wxChip(next, first)])),
        h('div', { class: 'facts' },
          t ? null : fact(times.length === 1 ? 'Tee time' : 'Tee times', listNames(times.map((x) => fmtTime(x).replace(' ', '\u00a0')))),
          fact(g ? 'You play with' : "Who's in", g ? listNames(who) : who.length ? listNames(mine ? ['You'].concat(who) : who) + ' · ' + st.playing.length + ' of ' + st.spots : mine ? 'Just you so far' : 'No one yet'),
          ask && next.deadline ? fact('Sign up by', fmtDeadline(next.deadline)) : null,
          fact('Notes', note)),
        h('div', { class: 'leadbody' }, h('div', { class: 'btns' },
          ask && !out ? h('button', { class: 'btn', onClick: () => join(next, uid) }, st.full ? 'Join the waitlist' : "I'm in") : null,
          h('button', { class: ask && !out ? 'btn ghost' : 'btn', onClick: open }, 'See the round'),
          mine ? holeMapsButton(next.courseId, null) : null)));
    }
  } else nextCard = S.roundsLoaded ? emptyNextCard() : h('section', { class: 'lead', style: 'min-height:200px' });
  const hr = new Date().getHours();
  const hello = (hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening') + (me()?.name ? ', ' + firstOf(S.user.uid) : '');
  const logo = S.settings.logo ? h('img', { class: 'grouplogo', src: S.settings.logo, alt: (S.settings.groupName || 'Group') + ' logo' }) : null;
  if (!next && S.lastRound === undefined) setTimeout(loadLastRound, 0);
  const last = !next && S.lastRound ? S.lastRound : null;
  const pastRow = h('button', { class: 'round', onClick: () => { S.past = null; go('history'); } }, h('div', { style: 'flex:1;min-width:0' }, h('div', { class: 'title' }, 'Past rounds')), chev());
  return [header(groupSwitch(), hello, false, logo, 'home flush'), h('main', null,
    nextCard,
    banner,
    newsBox,
    cards.length ? h('h2', null, 'Upcoming') : null,
    next ? h('div', { class: 'rounds' }, cards, pastRow) : null,
    last ? h('h2', null, 'Last time out') : null,
    last ? h('div', { class: 'rounds' }, h('button', { class: 'round', onClick: () => { S.past = null; go('history'); } },
      h('span', { class: 'sr' }, 'Last round: ' + fmtDay(last.date, { weekday: 'long', month: 'short', day: 'numeric' }) + '. '),
      dateCol(last.date, true),
      h('div', { style: 'flex:1;min-width:0' }, h('div', { class: 'title' }, courseName(last.courseId)), h('div', { class: 'muted small', style: 'margin-top:2px' }, 'See who played and the scores')),
      chev()), pastRow) : null,
    canPost() && next ? h('button', { class: 'btn dashed', onClick: () => go('editRound', {}) }, '+ New round') : null,
    S.roundsLoaded ? jokeCard() : null), navBar('rounds')];
}

// Nothing posted yet: say so, and offer what helps. Organizers get "Add a round"; golfers can turn on
// an alert for new rounds (or, on an iPhone, learn to put the app on the Home Screen first).
function emptyNextCard() {
  const body = [h('div', { class: 'caltile', 'aria-hidden': 'true' }, h('div', null, 'TEE'), h('div', null, '?')),
    h('div', { class: 'big' }, 'Nothing on the calendar')];
  const can = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const on = can && localStorage.getItem(pushKey()) === '1' && Notification.permission === 'granted';
  const bell = svgIcon('M6 8a6 6 0 0112 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 003.4 0');
  if (canPost()) body.push(h('div', { class: 'muted', style: 'margin-top:6px' }, 'Add the next round once you have tee times booked.'),
    h('button', { class: 'btn', onClick: () => go('editRound', {}) }, '+ Add a round'));
  else {
    body.push(h('div', { class: 'muted', style: 'margin-top:6px' }, 'When the organizer posts the next round, it shows up right here.'));
    if (on && me()?.alerts?.newRound !== false) body.push(h('div', { class: 'small', style: 'margin-top:14px;font-weight:600;color:var(--green)' }, "You'll get an alert when it's posted."));
    else if (on) body.push(h('button', { class: 'btn', onClick: () => safely(() => updateDoc(gdoc('members', S.user.uid), { 'alerts.newRound': true }), "You'll get an alert when the next round is posted.") }, bell, "Notify me when it's posted"));
    else if (can && S.settings.vapidPublicKey && Notification.permission !== 'denied') body.push(h('button', { class: 'btn', onClick: () => safely(async () => {
      if (await turnOnAlerts()) { if (me()?.alerts?.newRound === false) await updateDoc(gdoc('members', S.user.uid), { 'alerts.newRound': true }); render(true); }
    }) }, bell, "Notify me when it's posted"));
    else if (isIOS() && !isStandalone()) body.push(h('button', { class: 'btn', onClick: () => go('install') }, bell, 'Get alerts on my phone'));
  }
  return h('section', { class: 'lead empty' }, body);
}
// The most recent past round, for the empty home screen. Loaded once, only when nothing is upcoming.
async function loadLastRound() {
  S.lastRound = null;
  try {
    const snap = await getDocs(query(gcol('rounds'), where('date', '<', todayStr()), orderBy('date', 'desc'), limit(1)));
    S.lastRound = snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
  } catch (e) { console.error(e); }
  if (S.screen === 'rounds' || !S.screen) render();
}

// The organizer to contact about a round: one of its own if they have a phone, otherwise any admin with one.
function organizerContact(r) {
  const u = organizersOf(r).find((x) => S.members[x]?.phone && !isRoster(x) && roleOf(x) !== 'member')
    || Object.keys(S.members).find((x) => S.members[x].phone && !isRoster(x) && roleOf(x) === 'admin');
  return u ? { name: firstOf(u), phone: digits(S.members[u].phone) } : null;
}
const isMaybe = (r, uid = S.user.uid) => (S.maybes[r.id] || []).includes(uid);
const isOut = (r, uid = S.user.uid) => (S.outs[r.id] || []).includes(uid);
export const smsHref = (nums, body) => isIOS() ? 'sms:/open?addresses=' + nums.join(',') + (body ? '&body=' + encodeURIComponent(body) : '') : 'sms:' + nums.join(',') + (body ? '?body=' + encodeURIComponent(body) : '');

export function screenRound() {
  const r = S.rounds.find((x) => x.id === S.params.id);
  if (!r) return [header('Round', 'Not found', true), h('main', null, h('div', { class: 'card' }, 'This round was removed or is in the past.'))];
  const st = roundState(r);
  const closed = isClosed(r);
  const org = runsRound(r);
  const uid = S.user.uid;
  setTimeout(() => markSeen(r.id), 0);

  // The page follows why people open a round:
  //   deciding  -> is there room, who's going, when do sign-ups close, and the button to join;
  //   signed up -> am I still in, what time, who's in my foursome, the weather;
  //   round day -> where and when to show up, directions, hole maps, and the scorecard.
  // So the top card answers the question for where you stand, and the rest follows in that order.
  const today = r.date === todayStr();
  const c = S.courses[r.courseId];
  const pin = 'M12 21s-7-6.2-7-11.5a7 7 0 0114 0C19 14.8 12 21 12 21zM12 12a2.5 2.5 0 100-5 2.5 2.5 0 000 5z';
  const noteLine = r.notes ? h('div', { class: 'snote' }, svgIcon(pin), h('span', { style: 'white-space:pre-line' }, r.notes)) : null;
  const dirLink = c ? () => h('a', { class: 'smallbtn', style: 'display:flex;align-items:center;justify-content:center;text-decoration:none', href: mapUrl(c), target: '_blank', rel: 'noopener' }, 'Directions') : () => null;
  const scoring = st.inRound && canScore(r);
  // Bringing a guest is part of saying you're coming (a guest takes a spot), so it sits with I'm in.
  const guestBtn = !closed || org ? h('button', { class: 'smallbtn', onClick: () => go('guest', { id: r.id }) }, '+ Bring a guest') : null;
  let status;
  if (st.inRound) {
    const g = myGroup(r, st);
    const mates = g ? g.players.filter((u) => u !== uid).map(firstOf) : [];
    status = h('div', { class: 'status', role: 'status' },
      h('div', { class: 'big' }, h('span', { class: 'sicon' }, svgIcon('M5 12.5l4.5 4.5L19 7.5')), g ? (today ? 'Today at ' : "You're in: ") + fmtTime(g.time) : (today ? "You're playing today" : "You're in")),
      g ? null : timesLine(r),
      g ? (mates.length ? h('div', null, 'With ' + listNames(mates) + '.') : null)
        : h('div', null, org ? 'Your foursome shows here once you approve the foursomes.' : 'Your foursome shows here once the organizer sets it' + (closed ? '.' : ', after sign-ups close.')),
      noteLine,
      today ? roundTeesRow(r) : myTeesRow(c),
      h('div', { class: 'btns' }, today ? [dirLink(), holeMapsButton(r.courseId, scoring ? r.id : null, 'Hole maps', 'smallbtn')] : [calendarButton(r, st), guestBtn]),
      scoring ? h('button', { class: 'btn', onClick: () => go('card', { id: r.id }) }, 'Enter scores') : null);
  } else if (st.onWait) {
    status = h('div', { class: 'status wait', role: 'status' },
      h('div', { class: 'big' }, h('span', { class: 'sicon' }, svgIcon('M12 7v5l3 2M12 21a9 9 0 100-18 9 9 0 000 18z')), "You're #" + (st.waiting.indexOf(uid) + 1) + ' on the waitlist'),
      timesLine(r),
      h('div', null, "You'll move up automatically if someone drops out."),
      noteLine);
  } else if (closed) {
    status = h('div', { class: 'status open', role: 'status' }, h('div', { class: 'big' }, 'Sign-ups are closed'),
      h('div', { class: 'muted' }, 'They closed ' + fmtDeadline(r.deadline) + '.'),
      org ? h('div', { class: 'muted small' }, 'You can still put golfers in from Who\'s coming, or bring a guest.') : null,
      org ? h('div', { class: 'btns' }, guestBtn) : null);
  } else if (isOut(r)) {
    status = h('div', { class: 'status open', role: 'status' },
      h('div', { class: 'big' }, "You can't make it"),
      h('div', { class: 'muted' }, 'The organizer knows not to wait on you. If your plans change, switch your answer before sign-ups close ' + fmtDeadline(r.deadline) + '.'),
      h('div', { class: 'btns' }, h('button', { class: 'smallbtn', onClick: () => join(r, uid) }, st.full ? 'Join the waitlist' : "I'm in"),
        h('button', { class: 'smallbtn', onClick: () => setMaybe(r, true) }, 'Maybe')));
  } else {
    const left = st.spots - st.playing.length;
    status = h('div', { class: 'status open', role: 'status' },
      h('div', { class: 'big' }, isMaybe(r) ? 'You said maybe' : st.full ? 'This round is full' : left + (left === 1 ? ' spot left' : ' spots left')),
      h('div', null, 'Tee times ' + (r.teeTimes || []).map(fmtTime).join(', ') + '. Sign-ups close ' + fmtDeadline(r.deadline) + '.'),
      st.playing.length ? h('div', { class: 'swho' }, faces(st.playing), h('span', null, listNames(st.playing.slice(0, 3).map(firstOf).concat(st.playing.length > 3 ? [(st.playing.length - 3) + (st.playing.length === 4 ? ' other' : ' others')] : [])) + (st.playing.length === 1 ? ' is' : ' are') + ' in.')) : null,
      noteLine,
      h('button', { class: 'btn', onClick: () => join(r, uid) }, st.full ? 'Join the waitlist' : "I'm in"),
      h('div', { class: 'btns' }, isMaybe(r)
        ? h('button', { class: 'smallbtn', onClick: () => setMaybe(r, false) }, 'Take back maybe')
        : h('button', { class: 'smallbtn', onClick: () => setMaybe(r, true) }, 'Maybe'),
        h('button', { class: 'smallbtn', onClick: () => setOut(r, true) }, "Can't make it")),
      guestBtn ? h('button', { class: 'linkbtn', style: 'text-align:center', onClick: () => go('guest', { id: r.id }) }, '+ Bring a guest') : null);
  }

  // After the deadline, golfers can't drop out themselves. Tapping "Drop out" then says why and who to text.
  const cantDrop = () => {
    const oc = organizerContact(r);
    sheet('Sign-ups are closed', oc ? [
      { label: 'Text ' + oc.name, cls: 'solid', run: () => { location.href = smsHref([oc.phone], "I can't make it on " + fmtDay(r.date) + ' at ' + courseName(r.courseId) + '.'); } },
      { label: 'Call ' + oc.name, run: () => { location.href = 'tel:' + oc.phone; } }] : [],
    'You can\'t ' + (st.inRound ? 'drop out' : 'leave the waitlist') + ' in the app anymore. Text ' + (oc ? oc.name : 'the organizer') + ' instead.');
  };

  const personRow = (u, extra) => h('div', { class: 'row' },
    avatar(u),
    h('span', { class: 'dot', style: 'background:' + (teeFor(c, u) ? teeDot(teeFor(c, u)) : TEE_COLOR[teeOf(u)] || '#ccc') }),
    h('span', { class: 'grow', style: u === uid ? 'font-weight:700' : '' }, extra ? extra + ' ' : '', nameOf(u),
      isGuest(u) ? h('span', { class: 'muted small' }, ' · guest of ' + firstOf(S.guests[u]?.host)) : null),
    h('span', { class: 'muted small', 'aria-label': 'Handicap ' + fmtHcp(u) + ', ' + teeOf(u) + ' tees' }, 'Hcp ' + fmtHcp(u)),
    isGuest(u) && (org || S.guests[u]?.host === uid) ? h('button', { class: 'linkbtn', 'aria-label': 'Edit ' + nameOf(u), onClick: () => go('guest', { id: r.id, gid: u }) }, 'Edit') : null,
    org && !isGuest(u) ? answerBtn(r, u, st) : org || (isGuest(u) && S.guests[u]?.host === uid && !closed) ? h('button', { class: 'iconbtn', 'aria-label': 'Remove ' + nameOf(u), onClick: () => { if (confirm('Remove ' + nameOf(u) + ' from this round?')) leave(r, u); } }, svgIcon('M6 6l12 12M18 6L6 18')) : null);

  const maybes = (S.maybes[r.id] || []).filter((u) => !st.playing.includes(u) && !st.waiting.includes(u));
  const menu = org ? h('button', { class: 'iconbtn', 'aria-label': 'Organizer menu', style: 'font-size:1.3rem;font-weight:700;letter-spacing:1px;color:var(--green)', onClick: () => roundMenu(r, st) }, '•••') : null;
  let leaveBtn = null;
  if (st.inRound || st.onWait) leaveBtn = h('button', { class: 'smallbtn red', onClick: () => {
    if (closed && !org) return cantDrop();
    const msg = st.inRound
      ? 'Drop out of ' + fmtDay(r.date) + ' at ' + courseName(r.courseId) + '?' + (st.waiting.length ? ' The next person on the waitlist gets your spot, so if you change your mind you\'ll go to the back of the line.' : '')
      : 'Leave the waitlist for ' + fmtDay(r.date) + '? If you change your mind you\'ll go to the back of the line.';
    if (confirm(msg)) leave(r, uid);
  } }, st.inRound ? 'Drop out' : 'Leave the waitlist');

  // Organizers: a long waitlist means it may be worth booking another tee time.
  const nudge = org && st.waiting.length >= 3 ? h('div', { class: 'notice', style: 'display:flex;gap:10px;align-items:center' },
    h('div', { class: 'grow' }, st.waiting.length + ' people are on the waitlist. Book another tee time?'),
    h('button', { class: 'smallbtn', onClick: () => go('editRound', { id: r.id }) }, 'Add a tee time')) : null;
  return [header(fmtDay(r.date, { weekday: 'long', month: 'short', day: 'numeric' }), courseName(r.courseId), true, menu), h('main', null,
    status,
    nudge,
    livePeek(r, st),
    // Same order for everyone, every time: you, leaderboard, weather, organizer steps, foursomes, who's coming, details.
    weatherCard(r, myTime(r, st) || (r.teeTimes || [])[0] || '08:00'),
    org ? organizerSteps(r, st, closed) : null,
    // Foursomes come first once they matter to you: approved and you're in, or you're organizing past sign-ups.
    foursomesSet(r) ? pairingsSection(r, st) : null,
    roster(r, st, maybes, { org, uid, closed, personRow, collapseIn: foursomesSet(r) && st.playing.length > 0 }),
    h('h2', null, 'Round details'),
    h('div', { class: 'card' },
      h('div', null, 'Tee times: ' + (r.teeTimes || []).map(fmtTime).join(', ')),
      h('div', { class: 'muted' }, (closed ? 'Sign-ups closed ' : 'Sign-ups close ') + fmtDeadline(r.deadline)),
      h('div', { class: 'btns', style: 'flex-wrap:wrap' },
        dirLink(),
        c ? h('button', { class: 'smallbtn', onClick: () => go('course', { id: c.id }) }, 'Course info') : null,
        today ? null : holeMapsButton(r.courseId, null, 'Hole maps', 'smallbtn'),
        st.inRound ? null : calendarButton(r, st))),
    org && canScore(r) && st.playing.length && !st.inRound ? h('button', { class: 'btn', onClick: () => go('card', { id: r.id }) }, 'Enter scores') : null,
    // Less common actions sit together at the bottom, quietest last.
    h('div', { class: 'btns', style: 'margin-top:6px' },
      leaveBtn),
    null)];
}

// Organizers can record an answer for someone else, for example a golfer who doesn't use the app.
function answerBtn(r, u, st) {
  return h('button', { class: 'iconbtn dots', 'aria-label': 'Change the answer for ' + nameOf(u), onClick: () => answerSheet(r, u, st) }, '•••');
}
function answerSheet(r, u, st) {
  const inRound = st.playing.includes(u), signedUp = inRound || st.waiting.includes(u);
  // Taking someone off the round or the waitlist loses their place, so check first.
  const sure = (run) => () => {
    if (signedUp && !confirm('Take ' + nameOf(u) + (inRound ? ' out of this round?' + (st.waiting.length ? ' The next person on the waitlist gets the spot.' : '') : ' off the waitlist?'))) return;
    run();
  };
  const maybe = !signedUp && isMaybe(r, u), out = !signedUp && !maybe && isOut(r, u);
  sheet(nameOf(u), [
    maybe ? null : { label: 'Maybe', run: sure(() => setMaybe(r, true, u)) },
    out ? null : { label: "Can't make it", run: sure(() => setOut(r, true, u)) },
    maybe || out ? { label: 'Clear their answer', run: () => (maybe ? setMaybe : setOut)(r, false, u) } : null,
    signedUp ? { label: inRound ? 'Remove from round' : 'Remove from waitlist', cls: 'danger', run: sure(() => leave(r, u)) } : null,
  ].filter(Boolean));
}

// Who's coming, in one card: In, Maybe and Waitlist for everyone, plus No reply for organizers, who can
// put anyone in with one tap (that's how golfers without the app get added), or tap ••• for maybe or can't make it.
function roster(r, st, maybes, { org, uid, closed, personRow, collapseIn }) {
  const outs = (S.outs[r.id] || []).filter((u) => !st.playing.includes(u) && !st.waiting.includes(u) && !maybes.includes(u));
  const noReply = org ? Object.keys(S.members).filter((u) => !st.playing.includes(u) && !st.waiting.includes(u) && !maybes.includes(u) && !outs.includes(u))
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b))) : [];
  const putIn = (u) => org ? h('button', { class: 'smallbtn inbtn', 'aria-label': 'Put ' + nameOf(u) + ' in', onClick: () => join(r, u) }, st.full ? '+ Waitlist' : '+ In') : null;
  const simpleRow = (u) => h('div', { class: 'row' }, avatar(u), h('span', { class: 'grow', style: u === uid ? 'font-weight:700' : '' }, nameOf(u)), putIn(u), org ? answerBtn(r, u, st) : null);
  // Long or secondary groups fold to a row of faces; tap to open. Each group remembers if you opened it.
  const fold = (key, headEl, uids, rows) => h('details', { class: 'rin', open: S.rosterOpen[key] || null, onToggle: (e) => { S.rosterOpen[key] = e.target.open; } },
    h('summary', null, headEl, faces(uids)), rows);
  const head = (cls, label, n, extra) => h('div', { class: 'rhead ' + cls }, h('span', { class: 'rtag' }, label), h('span', { class: 'muted small' }, n), extra || null);
  const parts = [];
  if (st.playing.length || !maybes.length) {
    const inRows = st.playing.length ? st.playing.map((u) => personRow(u)) : [h('div', { class: 'row muted' }, 'Nobody yet. Be the first.')];
    const inHead = head('in', 'In', st.playing.length + ' of ' + st.spots, st.full ? h('span', { class: 'muted small' }, ' · full') : null);
    parts.push(collapseIn ? fold('in', inHead, st.playing, inRows) : [inHead, inRows]);
  }
  if (st.waiting.length) parts.push(head('wait', 'Waitlist', st.waiting.length + ' · moves up automatically'), st.waiting.map((u, i) => personRow(u, '#' + (i + 1))));
  if (maybes.length) parts.push(head('maybe', 'Maybe', maybes.length + " · not holding a spot"), maybes.map(simpleRow));
  if (outs.length) parts.push(fold('out', head('out', "Can't make it", String(outs.length)), outs, outs.map(simpleRow)));
  if (noReply.length) parts.push(fold('none', head('none', 'No reply', String(noReply.length)), noReply, noReply.map(simpleRow)));
  const summary = [st.playing.length + ' in', maybes.length ? maybes.length + ' maybe' : null, st.waiting.length ? st.waiting.length + ' waiting' : null, outs.length ? outs.length + ' out' : null, noReply.length ? noReply.length + ' no reply' : null].filter(Boolean).join(' · ');
  return [h('h2', null, "Who's coming"), h('div', { class: 'muted small', style: 'margin:-4px 2px 0' }, summary),
    h('div', { class: 'list roster' }, parts)];
}

// Organizers run a round in three steps, shown as a card that says what to do next:
//   1. Sign-ups: watch people say "I'm in", add golfers who don't use the app, then close sign-ups.
//   2. Foursomes: check the draft (swap or shuffle), then approve it so golfers see their tee times.
//   3. Share: send the foursomes to the group text. Changing them later brings this step back.
function organizerSteps(r, st, closed) {
  const set = foursomesSet(r), step = roundStep(r, closed);
  const count = st.playing.length + ' of ' + st.spots + ' playing' + (st.waiting.length ? ', ' + st.waiting.length + ' waiting' : '');
  const open = (label, cls) => h('button', { class: cls || 'linkbtn', style: cls ? null : 'text-align:center', onClick: () => go('foursomes', { id: r.id }) }, label);
  let title, text, actions;
  if (step === 1) {
    title = 'Sign-ups are open';
    text = count + '. They close ' + fmtDeadline(r.deadline) + ". To add someone who doesn't use the app, tap + In next to their name in Who's coming, or ••• to mark them maybe or can't make it.";
    actions = [h('button', { class: 'btn ghost', onClick: () => closeSignups(r) }, 'Close sign-ups now'), st.playing.length ? open('Preview the foursomes') : null];
  } else if (step === 2) {
    title = 'Set the foursomes';
    text = 'Sign-ups are closed: ' + count + '. Check the draft foursomes, swap names if you like, and approve them. Golfers can\'t see them until you do.';
    actions = [open('Check and approve foursomes', 'btn'),
      h('button', { class: 'linkbtn', style: 'text-align:center', onClick: () => go('editRound', { id: r.id }) }, 'Reopen sign-ups')];
  } else if (step === 3) {
    title = r.pairings.sharedAt ? 'The foursomes changed' : 'Share the foursomes';
    text = 'Golfers see them in the app' + (r.pairings.sharedAt ? '.' : ', and anyone with alerts on gets their tee time.') + ' Send them to the group text too, so everyone has them.';
    actions = [h('button', { class: 'btn', onClick: () => textPlayers(r, st) }, 'Share in a group text'),
      h('div', { class: 'btns' }, h('button', { class: 'smallbtn', onClick: () => copyPairings(r, st) }, 'Copy instead'), open('Edit foursomes', 'smallbtn'))];
  } else {
    title = 'All set';
    text = 'The foursomes are approved and shared. If you change them, you\'ll be asked to share again.';
    actions = [h('div', { class: 'btns' }, h('button', { class: 'smallbtn', onClick: () => textPlayers(r, st) }, 'Share again'), open('Edit foursomes', 'smallbtn'))];
  }
  return [h('h2', null, 'Organizer'), h('div', { class: 'card orgsteps' }, stepTrack(step), h('div', { class: 'title' }, title), h('div', null, text), actions)];
}
async function closeSignups(r) {
  if (!confirm('Close sign-ups now? Golfers can\'t sign up or drop out in the app after this. You can still add or remove people.')) return;
  await safely(() => updateDoc(gdoc('rounds', r.id), { deadline: Timestamp.now() }), 'Sign-ups closed. Next, check the foursomes.');
}

// The ••• menu on a round, for organizers. Delete sits apart at the bottom.
function roundMenu(r, st) {
  sheet('Organizer menu', [
    { label: 'Edit round', run: () => go('editRound', { id: r.id }) },
    { label: 'Add a golfer to this round', run: () => addGolferSheet(r, st) },
    { label: 'Who organizes this round', run: () => organizersSheet(r) },
    { label: 'Text everyone playing', run: () => textPlayers(r, st, '') },
    null,
    { label: 'Delete round', cls: 'danger', run: async () => {
      if (!confirm('Delete this round and all its sign-ups? This cannot be undone.')) return;
      await safely(async () => {
        const b = writeBatch(db);
        for (const sub of ['signups', 'maybes', 'outs', 'scores', 'cards']) (await getDocs(gcol('rounds', r.id, sub))).forEach((d) => b.delete(d.ref));
        b.delete(gdoc('rounds', r.id)); await b.commit();
        tab('rounds');
      }, 'Round deleted.');
    } },
  ]);
}
// Add a co-organizer, or hand the round over by adding someone and then taking yourself off. Only people
// an admin made organizers (or admins) can be picked, and a round always keeps at least one.
function organizersSheet(r) {
  const now = organizersOf(r).filter((u) => roleOf(u) !== 'member');
  const save = (list, msg) => safely(() => updateDoc(gdoc('rounds', r.id), { organizers: list }), msg);
  const others = Object.keys(S.members).filter((u) => !isRoster(u) && roleOf(u) !== 'member' && !now.includes(u)).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  sheet('Who organizes this round', [
    ...(now.length > 1 ? now.map((u) => ({ label: 'Remove ' + nameOf(u), cls: 'danger', run: () => {
      if (u === S.user.uid && !isAdmin() && !confirm("Take yourself off? You won't be able to change this round anymore.")) return;
      save(now.filter((x) => x !== u), nameOf(u) + ' no longer organizes this round.');
    } })) : []),
    ...others.map((u) => ({ label: 'Add ' + nameOf(u), run: () => save([...now, u], nameOf(u) + ' can now run this round too.') })),
  ], h('div', null, (now.length ? now.map(nameOf).join(', ') : 'Nobody right now') + '. Admins can change any round.' + (others.length ? '' : ' To add someone else, an admin makes them an organizer on the Group tab first.')));
}
function addGolferSheet(r, st) {
  const others = Object.entries(S.members).filter(([u]) => !st.playing.includes(u) && !st.waiting.includes(u))
    .sort((a, b) => (a[1].name || '').localeCompare(b[1].name || ''));
  if (!others.length) { toast('Everyone in the group is already in this round.'); return; }
  sheet('Add a golfer', others.map(([u, m]) => ({ label: m.name || 'Someone', run: () => join(r, u) })));
}

export async function join(r, uid) {
  const b = writeBatch(db);
  b.set(gdoc('rounds', r.id, 'signups', uid), { createdAt: serverTimestamp() });
  if (isMaybe(r, uid)) b.delete(gdoc('rounds', r.id, 'maybes', uid));
  if (isOut(r, uid)) b.delete(gdoc('rounds', r.id, 'outs', uid));
  const who = uid === S.user.uid ? null : nameOf(uid);
  await safely(() => b.commit(), roundState(r).full
    ? (who ? who + ' is on the waitlist.' : "You're on the waitlist. You'll move up if someone drops.")
    : (who ? who + ' is in.' : "You're in!"));
}
export async function leave(r, uid) {
  await safely(() => deleteDoc(gdoc('rounds', r.id, 'signups', uid)), uid === S.user.uid ? "You're out. The next person on the waitlist moves up." : 'Removed from the round.');
}
// "Maybe" doesn't hold a spot; it just lets the organizer know who might come. "Can't make it" lets the
// organizer stop waiting on you. Golfers mark themselves, and organizers can mark anyone.
function setMaybe(r, on, uid = S.user.uid) {
  const own = uid === S.user.uid;
  return setAnswer(r, on, uid, 'maybes', on
    ? (own ? "Marked as maybe. This doesn't hold a spot: tap I'm in when you know." : nameOf(uid) + ' is marked "Maybe."')
    : (own ? 'Maybe removed.' : 'Answer cleared.'));
}
function setOut(r, on, uid = S.user.uid) {
  const own = uid === S.user.uid;
  return setAnswer(r, on, uid, 'outs', on
    ? (own ? 'Got it. Thanks for letting everyone know.' : nameOf(uid) + ' is marked "Can\'t make it."')
    : (own ? 'Taken back.' : 'Answer cleared.'));
}
// A golfer has one answer at a time, so a new one replaces a sign-up or the other mark.
async function setAnswer(r, on, uid, kind, msg) {
  const b = writeBatch(db);
  const at = (sub) => gdoc('rounds', r.id, sub, uid);
  const has = (sub) => (S[sub][r.id] || []).includes(uid);
  if (on) {
    const other = kind === 'maybes' ? 'outs' : 'maybes';
    if (!has(kind)) b.set(at(kind), { createdAt: serverTimestamp() });
    if (has(other)) b.delete(at(other));
    if ((S.signups[r.id] || []).some((x) => x.uid === uid)) b.delete(at('signups'));
  } else b.delete(at(kind));
  await safely(() => b.commit(), msg);
}

// ---------- Add to calendar ----------
// Google Calendar works from the Home Screen app on both iPhone and Android: the link opens the Google
// Calendar app or site with the round filled in. (The Apple Calendar file below stays hidden until it can
// be served from a real web address, which iPhone needs to show its "Add event" sheet.)
function googleCalendarUrl(r, st) {
  const time = myTime(r, st) || (r.teeTimes || [])[0] || '08:00';
  const [y, m, d] = r.date.split('-').map(Number), [hh, mm] = time.split(':').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (x) => x.getFullYear() + pad(x.getMonth() + 1) + pad(x.getDate()) + 'T' + pad(x.getHours()) + pad(x.getMinutes()) + '00';
  const start = new Date(y, m - 1, d, hh, mm), end = new Date(y, m - 1, d, hh, mm + 270);
  const c = S.courses[r.courseId];
  const g = myGroup(r, st);
  const details = (g ? 'Your group: ' + g.players.map(nameOf).join(', ') + '\n' : '') + (r.notes ? r.notes + '\n' : '') + 'Details: ' + appUrl();
  const q = { action: 'TEMPLATE', text: 'Golf at ' + courseName(r.courseId), dates: stamp(start) + '/' + stamp(end), details };
  if (c?.address) q.location = c.address;
  if (S.settings.timeZone) q.ctz = S.settings.timeZone;
  return 'https://calendar.google.com/calendar/render?' + new URLSearchParams(q);
}
function calendarButton(r, st) {
  if (SHOW_CALENDAR) return h('button', { class: 'smallbtn', onClick: () => addToCalendar(r, st) }, 'Add to calendar');
  return h('a', { class: 'smallbtn', style: 'display:flex;align-items:center;justify-content:center;text-align:center;text-decoration:none', href: googleCalendarUrl(r, st), target: '_blank', rel: 'noopener' }, 'Add to Google Calendar');
}
// A calendar file with the tee time, the course address, your foursome, and reminders the day before and 90 minutes before.
function icsText(r, st) {
  const time = myTime(r, st) || (r.teeTimes || [])[0] || '08:00';
  const [y, m, d] = r.date.split('-'), [hh, mm] = time.split(':');
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/[,;]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const c = S.courses[r.courseId];
  const g = myGroup(r, st);
  const desc = (g ? 'Your group: ' + g.players.map(nameOf).join(', ') + '\n' : '') + (r.notes ? r.notes + '\n' : '') + 'Details: ' + appUrl();
  const alarm = (trig, text) => ['BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:' + trig, 'DESCRIPTION:' + esc(text), 'END:VALARM'];
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Tee Times//EN', 'BEGIN:VEVENT',
    'UID:round-' + r.id + '@tee-times', 'DTSTAMP:' + stamp,
    'DTSTART:' + y + m + d + 'T' + hh.padStart(2, '0') + mm.padStart(2, '0') + '00', 'DURATION:PT4H30M',
    'SUMMARY:' + esc('Golf at ' + courseName(r.courseId)),
    c?.address ? 'LOCATION:' + esc(c.address) : null,
    'DESCRIPTION:' + esc(desc),
    ...alarm('-P1D', 'Golf tomorrow at ' + fmtTime(time) + ', ' + courseName(r.courseId)),
    ...alarm('-PT90M', 'Tee time at ' + fmtTime(time)),
    'END:VEVENT', 'END:VCALENDAR'].filter(Boolean).join('\r\n');
}
function addToCalendar(r, st) {
  const ics = icsText(r, st);
  // iPhone ignores calendar files made inside the app (especially the Home Screen app), so open a small page
  // that makes them in Safari, with Apple and Google Calendar buttons. The details ride after "#", so they
  // stay on the phone and never reach a server.
  if (isIOS()) {
    const c = S.courses[r.courseId];
    const g = myGroup(r, st);
    const notes = (g ? 'Your group: ' + g.players.map(nameOf).join(', ') + '\n' : '') + (r.notes ? r.notes + '\n' : '') + 'Details: ' + appUrl();
    const q = new URLSearchParams({ id: r.id, date: r.date, time: (myTime(r, st) || (r.teeTimes || [])[0] || '08:00').padStart(5, '0'), course: courseName(r.courseId), addr: c?.address || '', notes });
    window.open(new URL('calendar.html#' + q, location.href).href, '_blank');
    return;
  }
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  const a = h('a', { href: url, download: 'tee-time-' + r.date + '.ics' }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast('Calendar file downloaded. Open it to add the round to your calendar.');
}

// Group photo or logo: organizers pick a picture; it's shrunk to a small square and shown at the top of the home screen.
export function logoCard() {
  const picker = h('input', { type: 'file', accept: 'image/*', style: 'display:none' });
  picker.addEventListener('change', async () => {
    const f = picker.files[0]; if (!f) return;
    try { const logo = await shrinkPhoto(f); await safely(() => updateDoc(gdoc(), { logo }), 'Group picture updated.'); render(true); }
    catch (e) { toast(e.message); }
  });
  const cur = S.settings.logo;
  return h('div', { class: 'card' },
    h('div', { class: 'title' }, 'Group photo or logo'),
    h('div', { style: 'display:flex;align-items:center;gap:14px' },
      cur ? h('img', { src: cur, alt: 'Current group picture', style: 'width:72px;height:72px;object-fit:cover;border-radius:50%' })
        : h('div', { class: 'muted small', style: 'width:72px;height:72px;border-radius:50%;border:1.5px dashed #B9C2BC;display:flex;align-items:center;justify-content:center;text-align:center' }, 'None'),
      h('div', { style: 'display:flex;flex-direction:column;gap:6px;flex:1' },
        h('button', { class: 'btn ghost', type: 'button', onClick: () => picker.click() }, cur ? 'Change picture' : 'Add a picture'),
        cur ? h('button', { class: 'linkbtn', type: 'button', onClick: () => safely(async () => { await updateDoc(gdoc(), { logo: deleteField() }); render(true); }, 'Removed.') }, 'Remove picture') : null)),
    h('div', { class: 'muted small' }, 'Everyone sees it on the Rounds and Group tabs. It\'s cropped to a square.'),
    picker);
}

// ---------- Guests ----------
// A guest takes a spot like anyone else, in sign-up order, and is listed as "guest of" whoever added them.
export function screenGuest() {
  const r = S.rounds.find((x) => x.id === S.params.id);
  if (!r) return [header('Guest', 'Not found', true), h('main', null, h('div', { class: 'card' }, 'This round was removed or is in the past.'))];
  const gid = S.params.gid;
  const g = gid ? S.guests[gid] : null;
  if (gid && !g) return [header('Guest', 'Not found', true), h('main', null, h('div', { class: 'card' }, 'This guest was removed.'))];
  const st = roundState(r);
  const gc = S.courses[r.courseId], teeNow = g?.tee || teeFor(gc, S.user.uid)?.name || teeOf(S.user.uid);
  const teeList = [...new Set(teeNames(gc).concat(g?.tee || []))];
  const name = h('input', { autocomplete: 'off', placeholder: 'First and last name', value: g?.name || '' });
  const hcp = h('input', { inputmode: 'decimal', placeholder: 'Optional', value: g?.handicap ?? '' });
  const phone = h('input', { type: 'tel', autocomplete: 'off', placeholder: 'Optional', value: g?.phone || '' });
  const tee = h('select', null, teeList.map((t) => h('option', { value: t, selected: t === teeNow ? true : null }, t)));
  return [header(g ? 'Edit guest' : 'Bring a guest', fmtDay(r.date) + ' · ' + courseName(r.courseId), true), h('main', null,
    h('div', { class: 'card' },
      h('label', null, "Guest's name", name),
      h('label', null, 'Handicap', hcp),
      h('label', null, 'Tees', tee),
      h('label', null, 'Mobile number', phone),
      h('div', { class: 'muted small', style: 'margin-top:-2px' }, 'So they get the foursomes in the group text.'),
      g ? null : h('div', { class: 'muted small' }, st.full ? 'This round is full, so your guest goes on the waitlist.' : 'Your guest takes one of the open spots.'),
      h('button', { class: 'btn', onClick: () => {
        const n = name.value.trim();
        if (!n) { toast("Type your guest's name."); return; }
        const v = hcp.value.toString().trim();
        if (v && isNaN(parseFloat(v))) { toast('Handicap should be a number, or leave it blank.'); return; }
        const data = { name: n, handicap: v, tee: tee.value, phone: phone.value.trim() };
        if (g) {
          safely(async () => { await updateDoc(gdoc('rounds', r.id, 'signups', gid), data); back(); }, 'Guest updated.');
          return;
        }
        const id = 'guest_' + S.user.uid.slice(0, 8) + '_' + Date.now().toString(36);
        const full = st.full;
        safely(async () => {
          await setDoc(gdoc('rounds', r.id, 'signups', id), { createdAt: serverTimestamp(), guest: true, ...data, host: S.user.uid });
          back();
        }, full ? n + ' is on the waitlist.' : n + ' is in!');
      } }, g ? 'Save guest' : 'Add guest')))];
}
