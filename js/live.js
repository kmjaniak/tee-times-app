// Hole-by-hole scorecards that everyone in the group can see, and the live leaderboard.
import {
  deleteField, onSnapshot, serverTimestamp, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { bestBall, bestBallFinal, bestBallPct, goodHole, leaderboard, pickUpMax, roundSpot, strokesByHole } from '../logic.js';
import {
  avatar, courseName, db, firstOf, fmtDay, fmtTime, friendlyError, gcol, gdoc, h, hcpRaw, isGuest, nameOf, runsRound,
  S, toast, todayStr
} from './core.js';
import { followHole, go, header, render, switchTo } from './render.js';
import { canScore, roundForScores } from './scores.js';
import { canScoreFor, currentGroups, foursomesSet } from './pairings.js';
import { hasMap, holeFacts, keepMyHoles } from './holes.js';
import { myTeesRow, pickRoundTees, scorecardOf, strokesAt, strokesInfo, strokesText, teeStamp } from './courses.js';
import { infoBtn } from './help.js';
import { cheerHole, winnerCard } from './celebrate.js';

// ---------- Scorecards ----------
// rounds/{id}/cards/{uid} holds { holes: { '1': 5, '2': 4, ... }, hcp, by, at }. Anyone playing in the round
// can fill in anyone's card, since usually one golfer in each foursome keeps score. Every phone listens to
// the cards of today's rounds. up: { '8': true } marks holes where the golfer picked up. When all 18 holes are in, the total is saved to scores/{uid} for Standings.
let cardUnsubs = {}, scoreUnsubs = {};
export function watchCards(rid) {
  if (cardUnsubs[rid]) return;
  loadEdits();
  cardUnsubs[rid] = onSnapshot(gcol('rounds', rid, 'cards'), (snap) => {
    const first = !S.cards[rid]; // the totals screen waits for the cards, and only redraws when told to
    S.cards[rid] = {}; snap.forEach((d) => { S.cards[rid][d.id] = d.data(); });
    const info = roundForScores(rid), mine = S.cards[rid][S.user?.uid];
    if (info && mine) keepMyHoles(info.r.courseId, rid, info.r.date, mine.holes || {});
    render(first && S.screen === 'scores');
  }, (e) => { console.error(e); S.cards[rid] ||= {}; render(); });
  // Totals typed in without a card count on the leaderboard too, so they're kept live alongside the cards.
  scoreUnsubs[rid] = onSnapshot(gcol('rounds', rid, 'scores'), (snap) => {
    const out = {}; snap.forEach((d) => { out[d.id] = d.data(); }); S.scores[rid] = out; render();
  }, (e) => { console.error(e); S.scores[rid] ||= {}; render(); });
  flushSoon();
}
export function stopCards() {
  Object.values(cardUnsubs).concat(Object.values(scoreUnsubs)).forEach((u) => u()); cardUnsubs = {}; scoreUnsubs = {};
  clearTimeout(flushTimer); edits = null; S.cards = {};
}

// Scores typed on this phone wait here until the database has them, and survive closing the app, because
// golf courses have patchy signal. { roundId: { uid: { hole: strokes, 0 to clear, or minus the strokes for a pick-up } } }
let edits = null, flushTimer = null, slow = false;
const editsKey = () => 'cardEdits:' + S.user.uid;
function loadEdits() {
  if (edits) return;
  try { edits = JSON.parse(localStorage.getItem(editsKey()) || '{}'); } catch { edits = {}; }
}
const storeEdits = () => localStorage.setItem(editsKey(), JSON.stringify(edits));
export function holesOf(rid, uid) {
  const out = { ...(S.cards[rid]?.[uid]?.holes || {}) };
  for (const [n, v] of Object.entries(edits?.[rid]?.[uid] || {})) { if (v) out[n] = Math.abs(v); else delete out[n]; }
  return out;
}
// Holes where the golfer picked up. The card still has a number there (see pickUpScore), so the round counts.
export function pickedUp(rid, uid) {
  const out = { ...(S.cards[rid]?.[uid]?.up || {}) };
  for (const [n, v] of Object.entries(edits?.[rid]?.[uid] || {})) { if (v < 0) out[n] = true; else delete out[n]; }
  return out;
}
export function setHole(rid, uid, n, strokes, picked) {
  loadEdits();
  const v = strokes ? Math.max(1, Math.min(15, strokes)) : 0;
  ((edits[rid] ||= {})[uid] ||= {})[n] = picked ? -v : v;
  storeEdits();
  flushSoon();
}
// Several quick taps on + become one save.
function flushSoon() { clearTimeout(flushTimer); flushTimer = setTimeout(flush, 800); }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && edits) { clearTimeout(flushTimer); flush(); } });
function flush() {
  if (!S.user || !edits) return;
  for (const [rid, golfers] of Object.entries(edits)) {
    const info = S.cards[rid] && roundForScores(rid);
    if (!info) continue; // saved the next time that round is opened
    for (const [uid, holes] of Object.entries(golfers)) saveCard(info.r, uid, { ...holes });
  }
}
const sending = new Set();
async function saveCard(r, uid, sent) {
  const key = r.id + '|' + uid;
  if (sending.has(key)) return; // one save at a time per golfer; the rest goes when it's done
  sending.add(key);
  const slowTimer = setTimeout(() => { slow = true; render(); }, 5000);
  const all = holesOf(r.id, uid), list = holesFor(r.courseId);
  const old = S.cards[r.id]?.[uid], hv = parseFloat(hcpRaw(uid));
  const hcp = old?.hcp ?? (isNaN(hv) ? null : hv); // the handicap at the time of the round
  const stamp = { hcp, ...teeStamp(S.courses[r.courseId], uid, playedTee(r, uid)), by: S.user.uid, at: serverTimestamp() };
  const b = writeBatch(db);
  const card = { ...stamp, holes: Object.fromEntries(Object.entries(sent).map(([n, v]) => [n, Math.abs(v) || deleteField()])) };
  const up = Object.entries(sent).filter(([n, v]) => v < 0 || old?.up?.[n]).map(([n, v]) => [n, v < 0 ? true : deleteField()]);
  if (up.length) card.up = Object.fromEntries(up);
  b.set(gdoc('rounds', r.id, 'cards', uid), card, { merge: true });
  const full = list.length === 18 && list.every((x) => all[x.n]);
  const gross = full ? list.reduce((t, x) => t + all[x.n], 0) : null;
  if (full) b.set(gdoc('rounds', r.id, 'scores', uid), { gross, ...stamp });
  const me = S.user.uid;
  const settle = () => { // drop what was sent, unless it was changed again meanwhile
    const left = edits?.[r.id]?.[uid];
    if (left) {
      for (const [n, v] of Object.entries(sent)) if (left[n] === v) delete left[n];
      if (!Object.keys(left).length) delete edits[r.id][uid];
      if (!Object.keys(edits[r.id]).length) delete edits[r.id];
      storeEdits();
    }
  };
  try {
    await b.commit();
    if (S.user?.uid !== me) return;
    settle();
    if (full) {
      if (S.scores[r.id]) S.scores[r.id][uid] = { gross, hcp, ...(stamp.tee ? { tee: stamp.tee } : {}) };
      S.standings = null;
      toast('All 18 holes in. ' + (uid === me ? 'Your ' : firstOf(uid) + "'s ") + gross + ' is saved to Standings.');
    }
  } catch (e) {
    console.error(e);
    if (S.user?.uid !== me) return;
    if (String(e.code).includes('permission-denied')) { settle(); toast("Couldn't save that score. You can only enter scores for your own foursome."); }
    else toast(friendlyError(e));
  } finally {
    clearTimeout(slowTimer); sending.delete(key); slow = false;
    if (S.user?.uid === me) { if (edits?.[r.id]?.[uid]) flushSoon(); render(); }
  }
}

// The strip of holes on the scoring page and the hole maps, like the top of a paper scorecard: hole numbers over pars.
export const holeCell = (n, par) => [h('b', null, n), h('span', null, par || '–')];
export const cardStrip = (strip) => h('div', { class: 'cardstrip' }, h('div', { class: 'lab', 'aria-hidden': 'true' }, h('b', null, 'Hole'), h('span', null, 'Par')), strip);
// The course's holes with par and handicap rank, from its scorecard, else its hole maps, else just numbers.
export function holesFor(courseId) {
  const card = scorecardOf(S.courses[courseId]);
  const map = hasMap(courseId) ? S.maps[courseId].holes : [];
  const nine = S.courses[courseId]?.og?.holes === 9 || (!S.courses[courseId]?.og?.holes && card.length === 9);
  return Array.from({ length: nine ? 9 : 18 }, (_, i) => {
    const a = card.find((x) => x.n === i + 1), b = map.find((x) => x.n === i + 1);
    return { n: i + 1, par: a?.par || b?.par || null, hcp: a?.hcp || b?.hcp || null };
  });
}
// The total of a card with every hole filled in, else null. Only 18-hole rounds have totals.
export function cardTotal(r, uid) {
  const card = holesOf(r.id, uid), list = holesFor(r.courseId);
  return list.length === 18 && list.every((x) => card[x.n]) ? list.reduce((t, x) => t + card[x.n], 0) : null;
}
// A golfer's handicap for a round: the one saved with their scores, else the one they have now.
export function hcpFor(r, uid) {
  const v = parseFloat(hcpRaw(uid));
  return S.cards[r.id]?.[uid]?.hcp ?? S.scores[r.id]?.[uid]?.hcp ?? (isNaN(v) ? null : v);
}
// The tees a golfer played in a round, saved with their scores. Undefined until they have some.
export const playedTee = (r, uid) => S.cards[r.id]?.[uid]?.tee ?? S.scores[r.id]?.[uid]?.tee;
// "Your tees" on the score screens: this round's once it has scores, otherwise the ones you play at the course.
export function roundTeesRow(r) {
  const uid = S.user.uid, scored = S.cards[r.id]?.[uid] || S.scores[r.id]?.[uid];
  return myTeesRow(S.courses[r.courseId], scored ? r : null, playedTee(r, uid));
}
// What a pick-up counts as: net double bogey, the most a hole can count for a handicap (par + 2, plus any strokes
// the golfer gets there), or par + 5 with no handicap entered.
function pickUpScore(r, uid, hole) {
  return holeCap(r, uid, hcpFor(r, uid), hole, holesFor(r.courseId), playedTee(r, uid));
}
function holeCap(r, uid, hcp, hole, list, tee) {
  const n = strokesAt(S.courses[r.courseId], uid, hcp, list.length, 1, tee), by = strokesByHole(n, list);
  return Math.max(1, Math.min(15, pickUpMax(hole.par || 4, n == null ? null : by ? by[hole.n] : Math.round(n / list.length))));
}
// The score that counts toward a handicap: a full card with each hole held to net double bogey. Null without a
// full card, since a typed-in total has no holes to cap. hcp and tee are the golfer's handicap and tees at the time.
export function cappedTotal(r, uid, card, hcp, tee) {
  const list = holesFor(r.courseId);
  if (list.length !== 18 || !list.every((x) => card?.[x.n])) return null;
  return list.reduce((t, x) => t + (x.par ? Math.min(card[x.n], holeCap(r, uid, hcp, x, list, tee)) : card[x.n]), 0);
}
export const toParText = (v) => (v === 0 ? 'E' : v > 0 ? '+' + v : '−' + -v);

// ---------- Entering scores hole by hole ----------
// What just happened, read out by screen readers. It stays in the page, since the rest is redrawn on every tap.
const said = h('div', { class: 'sr', role: 'status' });
document.body.append(said);
// Whose scores the page shows. Whoever runs the round can score every group, their own first (g picks another).
// Golfers score their own foursome, or everyone while it's a draft.
export function scoringGroup(r, st, g) {
  const groups = runsRound(r) ? currentGroups(r, st).filter((x) => x.players.length) : [{ time: null, players: canScoreFor(r, st) }];
  const own = groups.findIndex((x) => x.players.includes(S.user.uid)), gi = groups[g] ? g : Math.max(0, own);
  return { groups, own, gi, people: groups[gi]?.players || [] };
}
// The strokes a golfer gets on each hole: all of them, so taking them off gives their score "with handicaps" on the
// leaderboard and in Standings. (Best ball can count only part of them; see teamsIn.)
export const strokesOn = (r, u, holes) => strokesByHole(strokesAt(S.courses[r.courseId], u, hcpFor(r, u), holes.length, 1, playedTee(r, u)), holes) || {};
// Like on a paper card, a dot in the corner of the box for each stroke a golfer gets there. A golfer with a plus
// handicap gives strokes back, marked with a plus. Scores stay as they were played.
const corner = (n) => (!n ? null : h('span', { class: 'corner' }, h('span', { class: 'sr' }, n > 0 ? 'Gets ' + (n === 1 ? 'a stroke' : n + ' strokes') : 'Gives a stroke back'),
  h('span', { class: 'strokedots', 'aria-hidden': 'true' }, n > 0 ? Array.from({ length: n }, () => h('i')) : '+')));
// What the marks mean, under a card that has any.
const strokeKey = (gets) => { const all = Object.values(gets).flatMap((x) => Object.values(x));
  return all.some((n) => n > 0) ? [h('span', { class: 'strokedots', 'aria-hidden': 'true' }, h('i')), ' = gets a stroke', all.some((n) => n < 0) ? ', + = gives one back' : ''] : null; };
// A foursome's scorecard: holes across, golfers down, like the paper one. It scrolls sideways when it's wider than the
// phone, with the names staying put. cols are holes ({ n, par }) and columns of totals ({ label, par, get(u), cls }).
// head(x) and cell(u, x) fill in a hole's number and a golfer's score, and at is the hole being played, kept in view.
const cellMark = (v, par) => { const [cls] = markOf(v, par); return v ? h('b', { class: 'mk ' + (cls || '') }, v) : null; };
const swiped = {}; // how far each card was scrolled by hand, so a score coming in from another phone doesn't move it
function scoreGrid({ key, cls, cols, people, at, onHole, head, cell, name }) {
  const cur = (x) => (x.n === at ? 'cur' : ''), sum = (x) => 'tot ' + (x.cls || '');
  const box = h('div', { class: 'sgrid ' + cls, onClick: (e) => { const n = e.target.closest('[data-n]')?.dataset.n; if (n && !e.target.closest('button')) onHole(+n); } },
    h('table', null,
      h('thead', null,
        h('tr', { class: 'holes' }, h('th', { scope: 'col' }, 'Hole'), cols.map((x) => (x.n ? h('th', { scope: 'col', class: cur(x), 'data-n': x.n }, head(x)) : h('th', { scope: 'col', class: sum(x) }, x.label)))),
        h('tr', { class: 'pars' }, h('th', { scope: 'row' }, 'Par'), cols.map((x) => (x.n ? h('td', { class: cur(x), 'data-n': x.n }, x.par || '–') : h('td', { class: sum(x) }, x.par || '')))) ),
      h('tbody', null, people.map((u) => h('tr', { class: u === S.user.uid ? 'me' : null }, h('th', { scope: 'row' }, name(u)), cols.map((x) => (x.n ? cell(u, x, cur(x)) : h('td', { class: sum(x) }, x.get(u) ?? ''))))))));
  key += '|' + at;
  // Shows the hole being played with the two before it and the next one, or fewer when large text leaves less room. Where
  // scores are entered, its column fills whatever is left (--cur), so no hole is cut off.
  Promise.resolve().then(() => {
    const on = box.querySelector('.holes .cur'), names = box.querySelector('th').offsetWidth, one = box.querySelector('.holes th:not(.cur):not(:first-child)')?.offsetWidth || 0;
    // The totals stay in view at the right edge too, unless large text would leave them only a few holes.
    const ends = [...box.querySelectorAll('.holes .end')].reduce((t, x) => t + x.offsetWidth, 0), pin = ends && box.clientWidth - names - ends >= 5 * one;
    box.classList.toggle('pin', !!pin);
    const right = box.clientWidth - (pin ? ends : 0), room = right - names;
    const least = 158, beside = Math.max(0, Math.min(3, Math.floor((room - least) / one)));
    if (cls === 'scoregrid') box.style.setProperty('--cur', Math.max(least, room - beside * one) + 'px');
    if (swiped.key === key) box.scrollLeft = swiped.left;
    else if (on) box.scrollLeft = Math.min(on.offsetLeft - names, on.offsetLeft + on.offsetWidth + (beside > 1 ? one : 0) - right);
    box.addEventListener('scroll', () => { if (box.isConnected) { swiped.key = key; swiped.left = box.scrollLeft; } }, { passive: true });
  });
  return box;
}
// First names, like on a paper card. "Tom W." when two share one, and the full name if even that's the same.
function cardNames(people) {
  const short = (u) => { const w = nameOf(u).split(/\s+/).filter(Boolean); return w.length > 1 ? w[0] + ' ' + w[w.length - 1][0] + '.' : nameOf(u); };
  const alone = (f, u) => !people.some((x) => x !== u && f(x) === f(u));
  return (u) => (alone(firstOf, u) ? firstOf(u) : alone(short, u) ? short(u) : nameOf(u));
}
// Your foursome's scorecard on the home screen, the day you play: every hole, with the totals so far before and after
// handicap strokes. The totals are the leaderboard's own, so the two always agree. Tap a hole to score it.
export function homeCard(r, people) {
  const holes = holesFor(r.courseId), cards = Object.fromEntries(people.map((u) => [u, holesOf(r.id, u)]));
  const gets = Object.fromEntries(people.map((u) => [u, strokesOn(r, u, holes)]));
  const open = roundSpot(holes.map((x) => x.n), people.map((u) => ({ u, card: cards[u] }))).open;
  const started = people.some((u) => Object.keys(cards[u]).length), at = started ? open : null;
  const label = cardNames(people), par = (list) => (list.every((x) => x.par) ? list.reduce((t, x) => t + x.par, 0) : null);
  const nine = (name, list) => ({ label: name, par: par(list), get: (u) => list.reduce((t, x) => t + (cards[u][x.n] || 0), 0) || null });
  const score = (u, net) => leaderboard(cardsIn(r, [u]), holes, net)[0]?.score;
  const cols = holes.length === 18 ? [...holes.slice(0, 9), nine('Out', holes.slice(0, 9)), ...holes.slice(9), nine('In', holes.slice(9))] : holes.slice();
  const known = (u) => strokesAt(S.courses[r.courseId], u, hcpFor(r, u), holes.length, 1, playedTee(r, u)) != null, net = people.some(known);
  cols.push({ label: 'Tot', par: par(holes), get: (u) => score(u, false), cls: net ? 'end total' : 'end net' });
  if (net) cols.push({ label: 'Net', get: (u) => (known(u) ? score(u, true) : null), cls: 'end net' });
  const grid = scoreGrid({ key: 'home|' + r.id, cls: 'homegrid', cols, people, at, onHole: (n) => go('card', { id: r.id, n }), head: (x) => x.n,
    name: (u) => h('span', { class: 'nm' }, label(u)),
    cell: (u, x, cls) => h('td', { class: cls, 'data-n': x.n }, cellMark(cards[u][x.n], x.par), corner(gets[u][x.n])) });
  const dots = strokeKey(gets);
  return { grid, hole: at, note: h('div', { class: 'gridnote' }, h('span', null, dots), h('span', null, 'Swipe for all ' + holes.length + ' holes')) };
}
export function screenCard() {
  const info = roundForScores(S.params.id);
  if (!info) return [header('Scores', 'Not found', true), h('main', null, h('div', { class: 'card' }, 'This round was removed.'))];
  const { r, st } = info, uid = S.user.uid, org = runsRound(r);
  watchCards(r.id);
  if (!S.cards[r.id]) return [header(courseName(r.courseId), 'Scores', true), h('main', null, h('div', { class: 'center' }, 'Loading…'))];
  if (!canScore(r) || !(st.inRound || org)) return [header(courseName(r.courseId), 'Scores', true), h('main', null, h('div', { class: 'card' }, h('div', { class: 'muted' }, canScore(r) ? "You weren't in this round, so there's no score to enter." : 'You can enter scores on the day of the round.')))];
  const { groups, own, gi, people } = scoringGroup(r, st, S.params.g);
  const holes = holesFor(r.courseId);
  // Opens at the hole being played, even with an earlier one skipped. Skipped holes are pointed out below the scores.
  const spot = roundSpot(holes.map((x) => x.n), people.map((u) => ({ u, card: holesOf(r.id, u) })));
  if (!holes.some((x) => x.n === S.params.n)) S.params = { ...S.params, n: spot.open || spot.gaps[0]?.n || holes[holes.length - 1].n };
  const i = holes.findIndex((x) => x.n === S.params.n), hole = holes[i];
  const to = (n) => { S.params = { ...S.params, n, more: false }; followHole(n); render(true); };
  const done = (n) => people.length && people.every((u) => holesOf(r.id, u)[n]);
  const part = (n) => !done(n) && people.some((u) => holesOf(r.id, u)[n]);
  const enter = (u, strokes, picked) => {
    setHole(r.id, u, hole.n, strokes, picked);
    if (strokes && !picked) cheerHole(r.id, u, hole);
    const v = holesOf(r.id, u)[hole.n];
    said.textContent = firstOf(u) + ': ' + (v ? v + (picked ? ', picked up.' : '.') : 'no score.');
    render(true);
  };
  const gets = Object.fromEntries(people.map((u) => [u, strokesOn(r, u, holes)])), dotKey = strokeKey(gets);
  const share = groupsToCompare(r, st).length > 1 ? ballPct(r) : 100; // while foursomes compete, how much of that best ball counts
  const label = cardNames(people);
  const more = !!S.params.more; // showing Picked up and Clear for each golfer
  const nameCell = (u) => {
    const [row] = leaderboard([{ u, holes: holesOf(r.id, u) }], holes, false);
    return [h('div', { class: 'who' }, h('span', { class: 'nm', 'aria-label': nameOf(u) }, label(u))),
      row ? [row.toPar != null ? h('div', { class: 'sub' }, toParText(row.toPar)) : null, h('div', { class: 'sub' }, row.gross + ' thru ' + row.thru)] : h('div', { class: 'sub' }, 'No scores')];
  };
  const scoreCell = (u, cls) => {
    const v = holesOf(r.id, u)[hole.n], up = pickedUp(r.id, u)[hole.n], [mark, word] = up ? [] : markOf(v, hole.par);
    // Tapping the blank box puts down par, and + or − from blank is one over or under it. Without a par on file they all start at 4.
    const start = hole.par || 4, step = (d) => enter(u, v ? v + d : hole.par ? start + d : start);
    return h('td', { class: cls }, corner(gets[u][hole.n]),
      h('div', { class: 'stepper' },
        h('button', { class: 'pm', disabled: v === 1 || null, 'aria-label': 'One less for ' + nameOf(u), onClick: () => step(-1) }, h('span', null, '−')),
        v ? h('div', { class: 'holescore' }, h('span', { class: 'sr' }, nameOf(u) + ': ' + v + ' strokes' + (word ? ', ' + word : '')), h('b', { class: mark || '', 'aria-hidden': 'true' }, v))
          : h('button', { class: 'holescore empty', 'aria-label': (hole.par ? 'Par' : start) + ' for ' + nameOf(u) + '. No score yet', onClick: () => enter(u, start) }, h('b', null, hole.par ? 'par' : '–')),
        h('button', { class: 'pm', disabled: v === 15 || null, 'aria-label': 'One more for ' + nameOf(u), onClick: () => step(1) }, h('span', null, '+'))),
      up ? h('div', { class: 'sub' }, 'Picked up') : null,
      more ? h('div', { class: 'holeacts' },
        up ? null : h('button', { class: 'linkbtn', 'aria-label': nameOf(u) + ' picked up', onClick: () => enter(u, pickUpScore(r, u, hole), true) }, 'Picked up'),
        v ? h('button', { class: 'linkbtn', 'aria-label': 'Clear the score for ' + nameOf(u), onClick: () => enter(u, 0) }, 'Clear') : null) : null);
  };
  const grid = scoreGrid({ key: 'card|' + r.id, cls: 'scoregrid', cols: holes, people, at: hole.n, onHole: (n) => n !== hole.n && to(n), name: nameCell,
    head: (x) => h('button', { 'aria-current': x.n === hole.n ? 'true' : null, 'aria-label': 'Hole ' + x.n + (x.par ? ', par ' + x.par : '') + (done(x.n) ? ', scored' : part(x.n) ? ', some scores missing' : ''), onClick: () => to(x.n) }, x.n),
    cell: (u, x, cls) => (x.n === hole.n ? scoreCell(u, cls) : h('td', { class: spot.gaps.some((g) => g.n === x.n && g.us.includes(u)) ? 'gap' : null, 'data-n': x.n }, pickedUp(r.id, u)[x.n] ? h('b', { class: 'mk' }, holesOf(r.id, u)[x.n]) : cellMark(holesOf(r.id, u)[x.n], x.par), corner(gets[u][x.n]))) });
  const next = holes[i + 1];
  const names = (us) => { const f = us.map(firstOf); return f.length > 1 ? f.slice(0, -1).join(', ') + ' and ' + f[f.length - 1] : f[0]; };
  const out = people.filter((u) => !holesOf(r.id, u)[hole.n]);
  const missing = !out.length ? null : out.length === people.length ? 'No scores on this hole yet' : names(out) + (out.length > 1 ? ' have' : ' has') + ' no score yet';
  // The big button names whoever is missing, and is solid green once everyone is in. It never blocks.
  const big = (text, note, run) => h('button', { class: 'btn next' + (note ? ' ghost' : ''), onClick: run }, text, note ? h('small', null, note) : null);
  const board = () => go('live', { id: r.id });
  // Holes passed with a score missing, which keep a golfer's round out of Standings.
  const gaps = spot.gaps.filter((x) => x.n !== hole.n);
  const gapText = gaps.length ? 'Still blank: ' + gaps.map((x) => (x.us.length === people.length ? 'hole ' + x.n : names(x.us) + ' on ' + x.n)).join('; ') : null;
  // Where the big button goes: the next hole, or from a hole that was already played past, back to where you were.
  // After the last hole, to anything still blank. Nowhere once the whole card is in: then it's the leaderboard.
  const dest = next && !done(next.n) ? next.n : spot.open && spot.open !== hole.n ? spot.open : gaps[0]?.n || null;
  const started = people.some((u) => Object.keys(holesOf(r.id, u)).length);
  const map = hasMap(r.courseId) && S.maps[r.courseId].holes.some((x) => x.n === hole.n) ? h('button', { class: 'iconbtn textbtn', 'aria-label': 'Map of hole ' + hole.n, onClick: () => switchTo('hole', { course: r.courseId, n: hole.n, round: r.id }) }, 'Map') : null;
  return [header(holeFacts(S.courses[r.courseId], hole, playedTee(r, uid)) || courseName(r.courseId), 'Hole ' + hole.n + (hole.par ? ' · Par ' + hole.par : ''), true, map, 'holehead flush'), h('main', null,
    groups.length > 1 ? h('div', { class: 'pills' }, groups.map((g, k) => h('button', { class: 'pill' + (k === gi ? ' on' : ''), 'aria-pressed': k === gi ? 'true' : 'false', onClick: () => { S.params = { id: r.id, g: k, n: hole.n }; render(true); } }, fmtTime(g.time) + (k === own ? ' (yours)' : '')))) : null,
    grid,
    gapText ? h('button', { class: 'linkbtn gapline', onClick: () => to(gaps[0].n) }, gapText + ' ›') : null,
    slow ? h('div', { class: 'notice', role: 'status' }, 'Weak signal. Your scores are safe on this phone.')
      : dotKey ? h('div', { class: 'muted small' }, dotKey, share < 100 ? '. Best ball counts ' + share + '%.' : '', infoBtn('strokes')) : null,
    dest ? big('Hole ' + dest + ' ›', missing || (dest === next?.n ? null : dest === spot.open ? (dest < hole.n ? 'No scores there yet' : null) : gapText), () => to(dest)) : big('See the leaderboard', missing, board),
    people.length ? h('div', { class: 'underlist' }, h('button', { class: 'linkbtn', 'aria-expanded': more ? 'true' : 'false', onClick: () => { S.params = { ...S.params, more: !more }; render(true); } }, more ? 'Done' : 'Picked up or clear'), h('button', { class: 'linkbtn', onClick: board }, 'Leaderboard ›')) : null,
    st.inRound ? roundTeesRow(r) : null,
    started ? h('div', { class: 'muted small' }, 'How scoring works', infoBtn('scores'))
      : h('div', { class: 'muted small' }, 'Tap "par", or + and − for more or less. Enter the actual score. One person can keep score for the foursome, and the whole group can see it.', infoBtn('scores')),
    h('button', { class: 'linkbtn', onClick: () => go('scores', { id: r.id }) }, 'Only have the 18-hole total? Enter that instead'))];
}

// ---------- Leaderboard ----------
// The group's usual bet is best ball, foursome against foursome, so that comes first. Each golfer's own
// standing follows.
function cardsIn(r, uids) {
  const c = S.courses[r.courseId], count = holesFor(r.courseId).length;
  return uids.map((u) => ({ u, holes: holesOf(r.id, u), hcp: hcpFor(r, u), strokes: strokesAt(c, u, hcpFor(r, u), count, 1, playedTee(r, u)), up: pickedUp(r.id, u),
    total: cardTotal(r, u) ? null : S.scores[r.id]?.[u]?.gross ?? null })) // an 18-hole total typed in without a full card
    .filter((p) => Object.keys(p.holes).length || p.total);
}
const ballPct = (r) => bestBallPct(S.settings.bestBall, r.date);
const groupsToCompare = (r, st) => (foursomesSet(r) ? currentGroups(r, st).filter((g) => g.players.length) : []);
// The approved foursomes, when there are at least two to compare. Golfers get the organizer's share of their strokes.
function teamsIn(r, st) {
  const groups = groupsToCompare(r, st);
  const c = S.courses[r.courseId], count = holesFor(r.courseId).length, share = ballPct(r) / 100;
  return groups.length > 1 ? groups.map((g, id) => ({ id, time: g.time, uids: g.players,
    players: cardsIn(r, g.players).map((p) => ({ ...p, strokes: strokesAt(c, p.u, p.hcp, count, share, playedTee(r, p.u)) })) })) : [];
}
const posText = (x) => (x.tied ? 'T' : '') + x.pos;
const ordinal = (n) => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
const thruText = (x, holes) => (x.thru === holes.length ? 'Finished' : 'Thru ' + x.thru);
const scoreText = (x) => (x.toPar != null ? toParText(x.toPar) : x.score);
const firsts = (uids) => uids.map(firstOf).join(', ');
// "2nd, 1 behind the 8:20 am group", "tied for the lead", "leading by 2".
function standing(rows, mine, nameRow, done) {
  const ahead = rows.filter((x) => x.pos === 1);
  const place = mine.tied ? 'tied for ' + (mine.pos === 1 ? (done ? '1st' : 'the lead') : ordinal(mine.pos)) : mine.pos === 1 ? (done ? 'won' : 'leading') : ordinal(mine.pos);
  if (rows.some((x) => x.toPar == null)) return place;
  if (mine.pos > 1) return place + ', ' + (mine.toPar - ahead[0].toPar) + ' behind ' + (ahead.length === 1 ? nameRow(ahead[0]) : 'the leaders');
  return mine.tied ? place : place + ' by ' + (rows[1].toPar - mine.toPar);
}
// "Your foursome is leading by 2" while playing, "Your foursome won by 2" once it's over.
const sentence = (who, whoIs, text) => (text.startsWith('won') ? who : whoIs) + ' ' + text;
// A round is over once everyone playing has a total or the last hole in (with at most 2 holes left blank), or 6 hours after the last tee time, or the next day.
function roundOver(r, st, players, holes) {
  if (r.date < todayStr()) return true;
  if (r.date > todayStr()) return false;
  const [hh, mm] = ((r.teeTimes || []).slice(-1)[0] || '08:00').split(':').map(Number), now = new Date();
  if (now.getHours() * 60 + now.getMinutes() > hh * 60 + mm + 360) return true;
  return players.length > 0 && players.length === st.playing.length && players.every((p) => p.total || (p.holes[holes[holes.length - 1].n] && Object.keys(p.holes).length >= holes.length - 2));
}
// When the newest score in a round was entered, and whether it was on this phone.
export function lastScoreIn(rid) {
  if (edits?.[rid]) return { at: Date.now(), mine: true };
  const all = [...Object.values(S.cards[rid] || {}), ...Object.values(S.scores[rid] || {})].map((x) => ({ at: x.at?.toMillis?.() ?? Date.now(), mine: x.by === S.user.uid }));
  return all.sort((a, b) => b.at - a.at)[0] || { at: 0, mine: false };
}
// Who won, once a round is over and nothing that decides it is missing; otherwise null. Without handicaps, like the
// leaderboard, with the winners on handicaps in net. Best ball when there are foursomes to compare, else lowest score.
export function winnerOf(r, st) {
  const holes = holesFor(r.courseId), players = cardsIn(r, st.playing), all = holes.length;
  if (!players.length || !roundOver(r, st, players, holes)) return null;
  const teams = teamsIn(r, st), own = leaderboard(players, holes, false);
  const rows = teams.length ? bestBallFinal(teams, holes) : own;
  if (!rows || rows.length < 2 || rows.some((x) => x.pos === 1 && x.thru < all)) return null;
  const line = (x) => ({ uids: teams.length ? teams[x.id].uids : [x.u], score: x.score, toPar: x.toPar, pos: x.pos, place: posText(x) });
  const table = rows.map(line), win = table.filter((x) => x.pos === 1), next = table.find((x) => x.pos > 1);
  const full = own.filter((x) => x.thru === all), gross = Math.min(...full.map((x) => x.gross));
  // Handicaps only count when everyone's is known and the course ranks its holes.
  const ranked = strokesByHole(0, holes) !== null && players.every((p) => p.strokes != null);
  const net = ranked ? (teams.length ? bestBallFinal(teams, holes, true) : leaderboard(players, holes, true)) : null;
  const good = players.flatMap((p) => holes.map((x) => ({ u: p.u, n: x.n, kind: p.up[x.n] ? null : goodHole(p.holes[x.n], x.par) })).filter((x) => x.kind));
  const birdies = players.map((p) => ({ u: p.u, n: good.filter((x) => x.u === p.u && x.kind === 'birdie').length })).filter((x) => x.n).sort((a, b) => b.n - a.n);
  return { r, teams: teams.length > 0, table, win, by: next && next.toPar != null ? next.toPar - win[0].toPar : 0, mine: win.some((x) => x.uids.includes(S.user.uid)),
    low: teams.length && full.length > 1 ? { uids: full.filter((x) => x.gross === gross).map((x) => x.u), gross } : null,
    birdies, special: good.filter((x) => x.kind !== 'birdie'),
    net: net && !net.some((x) => x.pos === 1 && x.thru < all) ? net.filter((x) => x.pos === 1).map(line) : null };
}
// Today's round for the home screen: whether anyone has scores in, whether it's over, and how you did.
export function roundResult(r, st) {
  const holes = holesFor(r.courseId), players = cardsIn(r, st.playing), uid = S.user.uid;
  const teams = teamsIn(r, st), teamRows = bestBall(teams, holes, false), rows = leaderboard(players, holes, false);
  const mineT = teamRows.find((x) => teams[x.id].uids.includes(uid)), me = rows.find((x) => x.u === uid);
  const lines = [mineT && teamRows.length > 1 ? sentence('Your foursome', 'Your foursome is', standing(teamRows, mineT, (x) => 'the ' + fmtTime(teams[x.id].time) + ' group', true)) + '.' : null,
    me ? (me.thru === holes.length ? 'You shot ' + me.gross : 'You had ' + me.gross + ' through ' + me.thru + ' holes') + '.' : null].filter(Boolean);
  const now = mineT && teamRows.length > 1 ? sentence('Your foursome', 'Your foursome is', standing(teamRows, mineT, (x) => 'the ' + fmtTime(teams[x.id].time) + ' group')) + '.' : null;
  return { any: players.length > 0, done: roundOver(r, st, players, holes), lines, now };
}
// One line of the leaderboard; tap it to open the card. Opened lines stay open when scores come in.
function boardRow(key, x, holes, mine, pic, title, sub, card) {
  return h('details', { class: 'lbrow' + (mine ? ' me' : ''), open: S.rosterOpen[key] || null, onToggle: (e) => { S.rosterOpen[key] = e.target.open; } },
    h('summary', null, h('b', { class: 'pos' }, posText(x)), pic,
      h('div', { class: 'grow' }, h('div', { style: 'font-weight:' + (mine ? 700 : 600) }, title), h('div', { class: 'muted small' }, sub)),
      h('div', { class: 'lbscore' }, h('b', null, scoreText(x)), x.toPar != null ? h('span', { class: 'muted small' }, x.score) : null)),
    card);
}
export function screenLive() {
  const info = roundForScores(S.params.id);
  if (!info) return [header('Leaderboard', 'Not found', true), h('main', null, h('div', { class: 'card' }, 'This round was removed.'))];
  const { r, st } = info, uid = S.user.uid;
  watchCards(r.id);
  const head = header(courseName(r.courseId) + ' · ' + fmtDay(r.date), 'Leaderboard', true);
  if (!S.cards[r.id]) return [head, h('main', null, h('div', { class: 'center' }, 'Loading…'))];
  const enter = canScore(r) && (st.inRound || runsRound(r)) ? h('button', { class: 'btn', onClick: () => go('card', { id: r.id }) }, 'Enter scores') : null;
  const players = cardsIn(r, st.playing);
  if (!players.length) return [head, h('main', null,
    h('div', { class: 'card' }, h('div', { class: 'title' }, 'No scores yet'), h('div', { class: 'muted' }, 'Standings show up here as soon as someone enters a hole.')), enter)];
  const net = S.params.view === 'net', holes = holesFor(r.courseId);
  const ranked = strokesByHole(0, holes) !== null; // are the course's hole handicaps on file?
  const teams = teamsIn(r, st), teamRows = bestBall(teams, holes, net);
  const rows = leaderboard(players, holes, net);
  const groupName = (x) => 'the ' + fmtTime(teams[x.id].time) + ' group';
  const myTeam = teamRows.find((x) => teams[x.id].uids.includes(uid)), me = rows.find((x) => x.u === uid);
  const over = roundOver(r, st, players, holes), won = winnerOf(r, st);
  const teamLine = myTeam && teamRows.length > 1 ? sentence('Your foursome', 'Your foursome is', standing(teamRows, myTeam, groupName, over)) : null;
  const ownLine = me && rows.length > 1 ? sentence('you', "you're", standing(rows, me, (x) => firstOf(x.u), over)) : null;
  const pick = (val, label, on) => h('button', { class: 'pill' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', onClick: () => { S.params = { ...S.params, view: val }; render(true); } }, label);
  const missing = st.playing.filter((u) => !players.some((p) => p.u === u));
  const noHcp = net ? players.filter((p) => p.hcp == null).map((p) => p.u) : [];
  return [head, h('main', null,
    won ? winnerCard(won, [teamLine && !won.mine ? teamLine + '.' : null, ownLine && !(won.mine && !won.teams) ? 'On your own, ' + ownLine + '.' : null].filter(Boolean).join(' ')) : teamLine || ownLine ? h('div', { class: 'status', role: 'status' },
      h('div', { class: 'big' }, teamLine || ownLine[0].toUpperCase() + ownLine.slice(1)),
      teamLine && ownLine ? h('div', null, 'On your own, ' + ownLine + '.') : null) : null,
    h('div', { class: 'pills' }, pick('gross', 'No handicaps', !net), pick('net', 'With handicaps', net), infoBtn('strokes')),
    teams.length ? !teamRows.length ? null : [h('h2', null, 'Foursomes', infoBtn('leaderboard')),
      h('div', { class: 'muted small', style: 'margin:-4px 2px 0' }, 'Best ball: the lowest score in the group counts on each hole' + (net && ranked ? ', after ' + (ballPct(r) === 100 ? 'full' : ballPct(r) + '% of') + ' handicap strokes.' : '.')),
      h('div', { class: 'list' }, teamRows.map((x) => {
        const t = teams[x.id];
        return boardRow('team:' + t.time, x, holes, x === myTeam, null, firsts(t.uids), fmtTime(t.time) + ' · ' + thruText(x, holes), teamCard(x, holes));
      }), teams.filter((t) => !teamRows.some((x) => x.id === t.id)).map((t) => h('div', { class: 'row muted' }, firsts(t.uids) + (t.players.length ? ': only 18-hole totals' : ': no scores yet'))))]
      : foursomesSet(r) ? null : h('div', { class: 'muted small' }, 'Foursome standings show here once the organizer approves the foursomes.'),
    enter,
    h('h2', null, 'Golfers'),
    h('div', { class: 'list' }, rows.map((x) => boardRow('live:' + x.u, x, holes, x.u === uid, avatar(x.u),
      [nameOf(x.u), isGuest(x.u) ? h('span', { class: 'muted small' }, ' (guest)') : null], thruText(x, holes), golferCard(r, players.find((p) => p.u === x.u), holes, net, teams.length && ranked ? ballPct(r) : 100)))),
    missing.length ? h('div', { class: 'muted small' }, 'No scores yet: ' + firsts(missing) + '.') : null,
    net && !ranked ? h('div', { class: 'muted small' }, "This course's hole handicaps aren't on file, so best ball uses gross scores, and golfers' strokes are spread evenly over the round.") : null,
    noHcp.length ? h('div', { class: 'muted small' }, 'No handicap, so no strokes: ' + firsts(noHcp) + '.') : null)];
}
// Marked like on TV: a circle for a birdie, a square for a bogey, and two of them for anything beyond that.
const MARKS = { 1: ['sq', 'bogey'], 2: ['sq two', 'double bogey or worse'], '-1': ['ci', 'birdie'], '-2': ['ci two', 'eagle or better'] };
const markOf = (v, par) => (v && par && MARKS[Math.max(-2, Math.min(2, v - par))]) || [];
const grid = (holes, cell) => h('div', { class: 'lbgrid' }, holes.map((x) => { const [v, mark, say, plain] = cell(x), [cls, word] = plain ? [] : markOf(v, x.par);
  return h('div', { role: 'img', 'aria-label': 'Hole ' + x.n + ': ' + (say || 'no score') + (word ? ', ' + word : '') }, h('span', { class: 'muted' }, x.n), h('b', { class: cls }, v ?? '–'), h('i', null, mark)); }));
const nines = (holes, at) => { const sum = (from, to) => holes.filter((x) => x.n >= from && x.n <= to).reduce((t, x) => t + (at(x.n) || 0), 0);
  return (holes.length === 18 ? 'Front ' + (sum(1, 9) || '–') + ' · Back ' + (sum(10, 18) || '–') + ' · ' : '') + 'Total ' + sum(1, 18); };
// A golfer's gross scores. A dot marks a hole where they get a stroke.
function golferCard(r, p, holes, net, pct) {
  const c = S.courses[r.courseId], tee = playedTee(r, p.u);
  const change = (p.u === S.user.uid || runsRound(r)) && c?.og?.tees?.some((t) => t.rating && t.slope) ? () => pickRoundTees(r, p.u, tee) : null;
  const by = net ? strokesByHole(p.strokes, holes) : null;
  return h('div', { class: 'lbcard' },
    p.total ? h('div', { class: 'muted small' }, 'Only the 18-hole total was entered: ' + p.total + '.') : null,
    p.total && !Object.keys(p.holes).length ? null : grid(holes, (x) => { const v = p.holes[x.n], s = by?.[x.n] || 0, up = p.up[x.n]; return [v, (up ? 'PU' : '') + (s > 0 ? '•'.repeat(s) : s < 0 ? '+' : ''), (v || 'no score') + (up ? ', picked up' : '') + (s ? ', ' + (s > 0 ? 'gets ' + s : 'gives back ' + -s) : ''), up]; }),
    h('div', { class: 'muted small' }, (p.total ? 'Total ' + p.total : nines(holes, (n) => p.holes[n])) + ' gross' + (net && p.strokes != null ? ' · ' + strokesText(p.strokes) : ''), net && p.strokes != null ? strokesInfo(c, p.u, p.hcp, holes.length, pct, tee, change) : null));
}
// The score that counted on each hole, with the initial of whoever made it (= when golfers tied).
function teamCard(x, holes) {
  const used = {};
  for (const b of Object.values(x.best)) if (b.by.length === 1) used[b.by[0]] = (used[b.by[0]] || 0) + 1;
  const top = Object.entries(used).sort((a, b) => b[1] - a[1]);
  return h('div', { class: 'lbcard' },
    grid(holes, (q) => { const b = x.best[q.n]; return b ? [b.v, b.by.length > 1 ? '=' : firstOf(b.by[0]).slice(0, 3), b.v + ' by ' + b.by.map(firstOf).join(' and ')] : [null, '', '']; }),
    h('div', { class: 'muted small' }, nines(holes, (n) => x.best[n]?.v)),
    top.length ? h('div', { class: 'muted small' }, 'Best ball alone: ' + top.map(([u, n]) => firstOf(u) + ' ' + n).join(', ') + '. The rest were ties (=).') : null);
}

// The top of the leaderboard on the round page, once someone has a score in: foursomes when they're set.
export function livePeek(r, st) {
  if (r.date !== todayStr()) return null;
  const players = cardsIn(r, st.playing);
  if (!players.length) return null;
  const holes = holesFor(r.courseId), uid = S.user.uid, teams = teamsIn(r, st);
  const rows = teams.length ? bestBall(teams, holes, false) : leaderboard(players, holes, false);
  const isMine = (x) => (teams.length ? teams[x.id].uids.includes(uid) : x.u === uid);
  const top = rows.slice(0, 3), mine = rows.find(isMine);
  if (mine && !top.includes(mine)) top.push(mine);
  return [h('h2', null, 'Leaderboard'), h('button', { class: 'list peek', onClick: () => go('live', { id: r.id }) },
    top.map((x) => h('div', { class: 'row' }, h('b', { class: 'pos' }, posText(x)),
      h('span', { class: 'grow', style: isMine(x) ? 'font-weight:700' : '' }, teams.length ? firsts(teams[x.id].uids) : nameOf(x.u)),
      h('span', { class: 'muted small', style: 'white-space:nowrap' }, thruText(x, holes)), h('b', { class: 'num' }, scoreText(x)))),
    h('div', { class: 'row more' }, teams.length ? 'Best ball · See everyone' : 'See everyone'))];
}
