// Scores, standings, handicaps and past rounds.
import {
  getDocs, limit, orderBy, query, serverTimestamp, updateDoc, where, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { splitSignups } from '../logic.js';
import {
  avatar, courseName, db, firstOf, fmtDay, fmtTime, friendlyError, gcol, gdoc, h, hcpRaw, isAdmin, isGuest, nameOf,
  nowIs, runsRound, S, safely, svgIcon, toast, todayStr
} from './core.js';
import { roundState } from './data.js';
import { back, go, header, render } from './render.js';
import { myTeesRow, strokesAt, teeFor, teeStamp } from './courses.js';
import { cappedTotal, cardTotal, roundTeesRow, watchCards } from './live.js';
import { infoBtn } from './help.js';
import { listNames } from './rounds.js';
import { canScoreFor, currentGroups, foursomesSet } from './pairings.js';

// ---------- Scores and standings ----------
// After a round, golfers enter scores for their foursome (organizers can enter anyone's in their round). Scores are kept per round
// in rounds/{id}/scores/{uid}, with the golfer's handicap at the time, so standings can show net scores.
// The app also estimates a handicap from recent scores, using each course's tee ratings from the open
// course database (looked up automatically) and the World Handicap System's "best of your last 20" table.
const scoresOf = (rid) => S.scores[rid] || {};
async function loadScores(rid) {
  const ss = await getDocs(gcol('rounds', rid, 'scores'));
  const out = {}; ss.forEach((d) => { out[d.id] = d.data(); });
  S.scores[rid] = out;
  return out;
}
// The round and who played, whether it's an upcoming (today's) round or a past one.
export function roundForScores(id) {
  const live = S.rounds.find((x) => x.id === id);
  if (live) { const st = roundState(live); return { r: live, playing: st.playing, st }; }
  const p = S.past?.rounds.find((x) => x.r.id === id) || (S.lastRound?.r?.id === id ? S.lastRound : null);
  if (!p) return null;
  const spots = (p.r.teeTimes || []).length * 4;
  const { playing, waiting } = splitSignups(p.signups, spots);
  return { r: p.r, playing, st: { spots, playing, waiting, inRound: playing.includes(S.user.uid), onWait: false, full: playing.length >= spots } };
}
export const canScore = (r) => r.date <= todayStr();
export function screenScores() {
  const info = roundForScores(S.params.id);
  if (!info) return [header('Scores', 'Not found', true), h('main', null, h('div', { class: 'card' }, 'This round was removed.'))];
  const { r, playing, st } = info;
  watchCards(r.id); // so a total can't disagree with the hole-by-hole card
  if (!S.scores[r.id] || !S.cards[r.id]) { if (!S.scores[r.id]) loadScores(r.id).then(() => { if (S.screen === 'scores') render(true); }, (e) => { console.error(e); toast(friendlyError(e)); }); return [header('Scores', courseName(r.courseId), true), h('main', null, h('div', { class: 'center' }, 'Loading…'))]; }
  const org = runsRound(r), uid = S.user.uid, have = scoresOf(r.id);
  const order = currentGroups(r, st).flatMap((g) => g.players);
  const allowed = new Set(canScoreFor(r, st)), people = order.filter((u) => allowed.has(u));
  const inputs = {};
  const rows = people.map((u) => {
    // Every hole is on the card, so the total comes from there. Changing it means changing the hole.
    const sum = cardTotal(r, u);
    if (sum) return h('div', { class: 'row' }, avatar(u), h('div', { class: 'grow' }, h('div', { style: u === uid ? 'font-weight:700' : '' }, nameOf(u)), h('div', { class: 'muted small' }, 'Added up from the hole-by-hole card')), h('b', { style: 'width:96px;flex-shrink:0;text-align:center' }, sum));
    const inp = h('input', { type: 'number', inputmode: 'numeric', min: 18, max: 200, step: 1, placeholder: '–', value: have[u]?.gross ?? '', 'aria-label': 'Score for ' + nameOf(u), style: 'width:96px;flex-shrink:0;text-align:center' });
    inputs[u] = inp;
    return h('div', { class: 'row' }, avatar(u), h('span', { class: 'grow', style: u === uid ? 'font-weight:700' : '' }, nameOf(u), isGuest(u) ? h('span', { class: 'muted small' }, ' (guest)') : null), inp);
  });
  const others = order.filter((u) => !allowed.has(u) && have[u]);
  return [header('Scores', fmtDay(r.date) + ' · ' + courseName(r.courseId), true), h('main', null,
    !playing.includes(uid) && !org ? h('div', { class: 'card' }, h('div', { class: 'muted' }, "You weren't in this round, so there's no score to enter.")) : null,
    people.length ? [people.every((u) => cardTotal(r, u)) ? h('div', { class: 'muted small' }, 'To change a score, change it on the hole where it\'s wrong. The total follows.') : h('div', { class: 'muted small' }, 'Enter 18-hole scores (the total strokes)' + (org || !foursomesSet(r) ? '.' : ' for your foursome.') + ' Leave a box empty if you don\'t know it.'),
      h('div', { class: 'list' }, rows),
      playing.includes(uid) ? roundTeesRow(r) : null,
      canScore(r) ? h('button', { class: Object.keys(inputs).length ? 'btn ghost' : 'btn', onClick: () => go('card', { id: r.id }) }, people.some((u) => cardTotal(r, u)) ? 'Change scores hole by hole' : 'Enter hole by hole') : null,
      !Object.keys(inputs).length ? null : h('button', { class: 'btn', onClick: () => {
        const b = writeBatch(db); let n = 0, bad = '';
        for (const [u, inp] of Object.entries(inputs)) {
          const v = inp.value.trim();
          if (v === '') { if (have[u]) { b.delete(gdoc('rounds', r.id, 'scores', u)); n++; } continue; }
          const g = Number(v);
          if (!Number.isInteger(g) || g < 18 || g > 200) { bad = nameOf(u); break; }
          if (have[u]?.gross === g) continue;
          const hv = parseFloat(hcpRaw(u));
          b.set(gdoc('rounds', r.id, 'scores', u), { gross: g, hcp: have[u]?.hcp ?? S.cards[r.id]?.[u]?.hcp ?? (isNaN(hv) ? null : hv), ...teeStamp(S.courses[r.courseId], u, have[u]?.tee ?? S.cards[r.id]?.[u]?.tee), by: uid, at: serverTimestamp() }); n++;
        }
        if (bad) { toast('Check the score for ' + bad + ': it should be a whole number between 18 and 200.'); return; }
        if (!n) { back(); return; }
        safely(async () => { await b.commit(); await loadScores(r.id); S.standings = null; back(); }, n === 1 ? 'Score saved.' : 'Scores saved.');
      } }, 'Save')] : null,
    others.length ? [h('h2', null, 'Other scores'), h('div', { class: 'list' }, others.map((u) => h('div', { class: 'row' }, avatar(u), h('span', { class: 'grow' }, nameOf(u)), h('b', null, have[u].gross))))] : null)];
}
// Score differential for one round, if the course has a rating and slope.
// Score differential, using the course database's rating and slope for the tees the golfer plays
// (the ones saved with that round). Null if the course has no tee data.
function differential(r, gross, uid, tee) {
  const t = teeFor(S.courses[r.courseId], uid, tee);
  return t ? Math.round((113 / t.slope) * (gross - t.rating) * 10) / 10 : null;
}
// World Handicap System: average of the best differentials from the most recent 20, with the
// adjustments it uses for fewer than 20 scores. Needs at least 3.
const WHS = { 3: [1, -2], 4: [1, -1], 5: [1, 0], 6: [2, -1], 7: [2, 0], 8: [2, 0], 9: [3, 0], 10: [3, 0], 11: [3, 0], 12: [4, 0], 13: [4, 0], 14: [4, 0], 15: [5, 0], 16: [5, 0], 17: [6, 0], 18: [6, 0], 19: [7, 0], 20: [8, 0] };
export function handicapEstimate(diffs) {
  const recent = diffs.slice(0, 20);
  const rule = WHS[recent.length];
  if (!rule) return null;
  const best = recent.slice().sort((a, b) => a - b).slice(0, rule[0]);
  return Math.round((best.reduce((a, b) => a + b, 0) / best.length + rule[1]) * 10) / 10;
}
// Loads a year of rounds and their scores, for Standings and My stats.
export async function loadStandings() {
  S.standings = { loading: true }; render(true);
  await fetchStandings();
  if (S.screen === 'standings' || S.screen === 'stats') render(true);
}
async function fetchStandings() {
  try {
    const d = new Date(); d.setFullYear(d.getFullYear() - 1);
    const from = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const rounds = await roundsWithScores(where('date', '>=', from), where('date', '<=', todayStr()));
    S.standings = { loading: false, rounds, from };
    fillHistory(rounds);
  } catch (e) { console.error(e); S.standings = { loading: false, rounds: [], error: true }; }
}
async function roundsWithScores(...when) {
  const snap = await getDocs(query(gcol('rounds'), ...when, orderBy('date', 'desc')));
  return Promise.all(snap.docs.map(async (x) => { const r = { id: x.id, ...x.data() }; const [scores, cs] = await Promise.all([loadScores(r.id), getDocs(gcol('rounds', r.id, 'cards'))]);
      const cards = {}, tees = {}; cs.forEach((d) => { cards[d.id] = d.data().holes; tees[d.id] = d.data().tee; }); return { r, scores, cards, tees }; }));
}
// Every round there has ever been, for the trophy case and the export: the past year's, plus the older ones Standings leaves out.
let olderRounds = null;
export async function loadAllRounds() {
  S.allRounds = { loading: true }; render(true);
  const me = S.user.uid;
  await fetchStandings();
  let all = { loading: false, rounds: [], error: true };
  if (!S.standings.error) try {
    olderRounds ||= await roundsWithScores(where('date', '<', S.standings.from));
    all = { loading: false, rounds: S.standings.rounds.concat(olderRounds) };
  } catch (e) { console.error(e); }
  if (S.user?.uid !== me) return;
  S.allRounds = all;
  if (S.screen === 'trophies' || S.screen === 'export') render(true);
}
// Fills in what older rounds are missing, once, from an admin's phone, so later changes leave them alone: the
// tees and handicap each golfer has now, and which login a hand-added golfer from back then has today.
async function fillHistory(rounds) {
  if (!isAdmin()) return;
  const todo = [];
  for (const { r, scores } of rounds) for (const [k, x] of Object.entries(scores)) {
    const u = nowIs(k), hv = parseFloat(S.members[u]?.handicap);
    if (isGuest(k) || !S.members[u]) continue;
    const add = { ...(x.tee ? {} : teeStamp(S.courses[r.courseId], u)), ...(x.hcp == null && !isNaN(hv) ? { hcp: hv } : {}) };
    if (Object.keys(add).length) todo.push({ x, add, ref: gdoc('rounds', r.id, 'scores', k) });
  }
  try {
    for (let i = 0; i < todo.length; i += 400) {
      const b = writeBatch(db), part = todo.slice(i, i + 400);
      part.forEach((q) => b.update(q.ref, q.add));
      await b.commit(); part.forEach((q) => Object.assign(q.x, q.add));
    }
    const joined = S.linkInvites.filter((iv) => iv.memberId && iv.usedBy && !S.members[iv.memberId] && S.members[iv.usedBy] && !S.settings.former?.[iv.memberId]);
    if (joined.length) await updateDoc(gdoc(), Object.fromEntries(joined.map((iv) => ['former.' + iv.memberId, { name: nameOf(iv.usedBy), now: iv.usedBy }])));
  } catch (e) { console.error(e); }
}
// Under Handicap on Profile: works out the golfer's estimate when they ask, and offers to fill it in.
export function estimateLine(use) {
  const box = h('div', { class: 'muted small', style: 'margin-top:-2px;display:flex;align-items:center;flex-wrap:wrap;gap:0 10px' });
  const say = (...kids) => box.replaceChildren(...kids);
  const ask = async () => {
    say('Checking your scores…');
    if (!S.standings || S.standings.loading || S.standings.error) await fetchStandings();
    if (S.standings.error) { S.standings = null; say("Couldn't load your scores. Try again later."); return; }
    const diffs = diffsOf(S.user.uid), est = handicapEstimate(diffs), n = Math.min(20, diffs.length);
    if (est == null) { say('Needs at least 3 scores at courses with tee ratings. You have ' + n + '.', infoBtn('handicap')); return; }
    say('Your last ' + n + ' scores suggest ' + est.toFixed(1) + '.', infoBtn('handicap'),
      h('button', { class: 'linkbtn', type: 'button', onClick: () => { use(est); say('Filled in. Tap Save profile to keep it.'); } }, 'Use ' + est.toFixed(1)));
  };
  say(h('button', { class: 'linkbtn', type: 'button', onClick: ask }, 'Estimate it from my scores'));
  return box;
}
// A golfer's score differentials over the past year, newest first.
export const diffsOf = (uid) => S.standings.rounds.flatMap(({ r, scores, cards }) => Object.entries(scores).filter(([k]) => nowIs(k) === uid).map(([k, x]) =>
  differential(r, cappedTotal(r, uid, cards[k], x.hcp, x.tee) ?? x.gross, uid, x.tee))).filter((d) => d != null);
// Courses someone has scores at where the app doesn't know which tees they play, so can't rate those rounds.
const needTees = (uid) => [...new Set(S.standings.rounds.filter(({ r, scores }) => scores[uid] && !teeFor(S.courses[r.courseId], uid, scores[uid].tee)).map(({ r }) => r.courseId))].map((id) => S.courses[id]).filter((c) => c?.og?.tees?.some((t) => t.rating && t.slope));
export function screenStandings() {
  if (!S.standings) { setTimeout(loadStandings, 0); return [header('This year', 'Standings', true), h('main', null, h('div', { class: 'center' }, 'Loading…'))]; }
  if (S.standings.loading) return [header('This year', 'Standings', true), h('main', null, h('div', { class: 'center' }, 'Loading…'))];
  const year = String(new Date().getFullYear());
  const per = {}; // uid -> { gross: [], net: [], diffs: [] (newest first) }
  for (const { r, scores, cards } of S.standings.rounds) for (const [k, x] of Object.entries(scores)) {
    const u = nowIs(k);
    if (isGuest(u) || !S.members[u]) continue;
    const p = per[u] ||= { gross: [], net: [], diffs: [] };
    const dv = differential(r, cappedTotal(r, u, cards[k], x.hcp, x.tee) ?? x.gross, u, x.tee); if (dv != null) p.diffs.push(dv);
    if (r.date.startsWith(year)) { p.gross.push(x.gross); const hc = strokesAt(S.courses[r.courseId], u, x.hcp ?? S.members[u].handicap, 18, 1, x.tee); if (hc != null) p.net.push(x.gross - hc); }
  }
  const avg = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  const table = Object.entries(per).filter(([, p]) => p.gross.length).map(([u, p]) => ({ u, n: p.gross.length, best: Math.min(...p.gross), avgGross: avg(p.gross), avgNet: avg(p.net), est: handicapEstimate(p.diffs) }))
    .sort((a, b) => (a.avgNet ?? a.avgGross + 100) - (b.avgNet ?? b.avgGross + 100));
  const mine = per[S.user.uid];
  return [header(year, 'Standings', true), h('main', null,
    S.standings.error ? h('div', { class: 'card' }, "Couldn't load scores. Check your connection and try again.") : null,
    table.length ? [
      h('div', { class: 'muted small' }, 'Ranked by average net score this year. Enter scores from Past rounds.', infoBtn('net')),
      h('div', { class: 'list' }, table.map((t, i) => h('div', { class: 'row' },
        h('b', { style: 'width:24px;text-align:right;flex-shrink:0' }, i + 1),
        avatar(t.u),
        h('div', { class: 'grow' }, h('div', { style: 'font-weight:' + (t.u === S.user.uid ? 700 : 600) }, nameOf(t.u)),
          h('div', { class: 'muted small' }, t.n + (t.n === 1 ? ' round' : ' rounds') + ' · best ' + t.best + ' · avg ' + t.avgGross.toFixed(1) + (t.est != null ? ' · est. hcp ' + t.est.toFixed(1) : ''))),
        h('div', { style: 'text-align:right' }, h('div', { style: 'font-weight:700' }, t.avgNet != null ? t.avgNet.toFixed(1) : '–'), h('div', { class: 'muted small' }, 'net')))))]
      : h('div', { class: 'card' }, h('div', { class: 'muted' }, 'No scores yet this year. After a round, enter scores from Past rounds.')),
    mine ? needTees(S.user.uid).slice(0, 3).map((c) => h('div', { class: 'card' }, h('div', { class: 'title' }, c.name), myTeesRow(c), h('div', { class: 'muted small' }, 'Once you pick, your rounds here count toward your handicap estimate.'))) : null,
    h('button', { class: 'btn quiet', onClick: () => loadStandings() }, 'Refresh'))];
}

// ---------- Past rounds ----------
// Loaded when opened (not kept live). The newest show right away and the rest follow, because the filters are only
// right with all of them. Older rounds hardly change, so they're looked up once and kept until Refresh.
const NEWEST = 20;
async function fetchPast(...when) {
  const snap = await getDocs(query(gcol('rounds'), ...when));
  const rounds = await Promise.all(snap.docs.map(async (d) => {
    const r = { id: d.id, ...d.data() };
    const [ss] = await Promise.all([getDocs(query(gcol('rounds', d.id, 'signups'), orderBy('createdAt'))), loadScores(d.id).catch(() => {})]);
    const signups = ss.docs.map((x) => {
      const data = x.data();
      if (isGuest(x.id)) S.guests[x.id] = { name: data.name, handicap: data.handicap, tee: data.tee, host: data.host, phone: data.phone || '' };
      return { uid: x.id, at: data.createdAt ? data.createdAt.toMillis() : 0 };
    });
    return { r, signups };
  }));
  fixGroups(rounds);
  return rounds;
}
async function loadPast(fresh) {
  const old = fresh ? null : S.past, mine = S.past = { rounds: old?.rounds || [], loading: true, all: false };
  const show = () => { if (S.past === mine && (S.screen === 'history' || S.screen === 'pastRound')) render(true); };
  show();
  try {
    const top = await fetchPast(where('date', '<', todayStr()), orderBy('date', 'desc'), limit(NEWEST));
    const last = top[top.length - 1], ids = new Set(top.map((x) => x.r.id)), rest = (xs) => xs.filter((x) => x.r.date <= last.r.date && !ids.has(x.r.id));
    if (top.length < NEWEST) mine.rounds = top;
    else if (old?.all) mine.rounds = top.concat(rest(old.rounds));
    else {
      mine.rounds = top; show();
      mine.rounds = top.concat(rest(await fetchPast(where('date', '<=', last.r.date), orderBy('date', 'desc'))));
    }
    mine.all = true;
  } catch (e) { console.error(e); mine.error = true; }
  mine.loading = false;
  show();
}
export function openPast() { loadPast(); go('history'); }
// The latest past round, for the Home screen. Looked up once a day.
export async function loadLastRound() {
  const day = todayStr(), last = S.lastRound = { day, loading: true };
  try {
    const [x] = await fetchPast(where('date', '<', day), orderBy('date', 'desc'), limit(1));
    Object.assign(last, x || { none: true });
  } catch (e) { console.error(e); }
  last.loading = false;
  if (S.lastRound === last && S.screen === 'rounds') render();
}
// Someone added after the foursomes were approved gets a group worked out from today's handicaps. Once the round is
// over, an organizer's phone saves where they ended up, so it stays put.
async function fixGroups(rounds) {
  for (const { r, signups } of rounds) {
    if (!foursomesSet(r) || !runsRound(r)) continue;
    const { playing } = splitSignups(signups, (r.teeTimes || []).length * 4), saved = new Set(r.pairings.groups.flatMap((g) => g.players));
    if (playing.every((u) => saved.has(u))) continue;
    const groups = currentGroups(r, { playing });
    try { await updateDoc(gdoc('rounds', r.id), { 'pairings.groups': groups }); r.pairings.groups = groups; } catch (e) { console.error(e); }
  }
}
// What a row needs to know about a past round: who played, who you played with, and the scores. Golfers go by the login
// they have now.
function pastFacts({ r, signups }) {
  const uid = S.user.uid, { playing } = splitSignups(signups, (r.teeTimes || []).length * 4), who = playing.map(nowIs);
  // Foursomes nobody approved were only a draft, so everyone who played counts as playing together.
  const groups = foursomesSet(r) ? currentGroups(r, { playing }).filter((g) => g.players.length) : [];
  const own = groups.map((g) => g.players.map(nowIs)).find((g) => g.includes(uid)) || who;
  const scores = Object.entries(scoresOf(r.id)).map(([k, x]) => ({ u: nowIs(k), gross: x.gross })).sort((a, b) => a.gross - b.gross);
  return { r, playing, who, groups, scores, played: who.includes(uid), mates: own.filter((u) => u !== uid), gross: scores.find((x) => x.u === uid)?.gross };
}
// The line about a past round: your score if you played, otherwise the low one.
export function pastLine(x) {
  const f = pastFacts(x), low = f.scores[0];
  return f.gross ? 'You shot ' + f.gross : f.played ? 'Add your score' : low ? firstOf(low.u) + ' shot ' + low.gross : '';
}
export function screenHistory() {
  if (!S.past) setTimeout(loadPast, 0);
  const p = S.past || { rounds: [], loading: true }, head = header('History', 'Past rounds', true);
  const retry = h('button', { class: 'btn quiet', onClick: () => loadPast(true) }, p.error ? 'Try again' : 'Refresh');
  const failed = p.error ? h('div', { class: 'card' }, p.rounds.length ? "Couldn't load every round, so some may be missing." : "Couldn't load past rounds. Check your connection and try again.") : null;
  if (!p.rounds.length) return [head, h('main', null, p.loading ? h('div', { class: 'center' }, 'Loading…') : [failed || h('div', { class: 'card' }, h('div', { class: 'muted' }, 'No past rounds yet.')), retry])];

  // Filters live in the screen's params, so they're still set when you come back from a round.
  const all = p.rounds.map(pastFacts), f = S.params, set = (x) => { S.params = { ...S.params, ...x }; render(true); };
  const mine = f.view ? f.view === 'mine' : p.loading || all.some((x) => x.played), base = mine ? all.filter((x) => x.played) : all;
  const people = (x) => (mine ? x.mates : x.who).filter((u) => !isGuest(u));
  const uniq = (xs) => [...new Set(xs)], byName = (name) => (a, b) => name(a).localeCompare(name(b));
  const pick = (key, any, label, values, name) => (values.length < 2 && !f[key] ? null : h('select', { class: f[key] ? 'on' : '', 'aria-label': label, onChange: (e) => set({ [key]: e.target.value || null }) },
    h('option', { value: '' }, any), uniq(f[key] ? values.concat(f[key]) : values).map((v) => h('option', { value: v, selected: f[key] === v || null }, name(v)))));
  const filters = [
    pick('course', 'Any course', 'Course', uniq(base.map((x) => x.r.courseId)).sort(byName(courseName)), courseName),
    pick('year', 'Any year', 'Year', uniq(base.map((x) => x.r.date.slice(0, 4))), (y) => y),
    pick('who', mine ? 'Played with anyone' : 'Any golfer', mine ? 'Played with' : 'Golfer', uniq(base.flatMap(people)).sort(byName(nameOf)), (u) => (mine ? 'With ' : '') + nameOf(u))].filter(Boolean);
  const list = base.filter((x) => (!f.course || x.r.courseId === f.course) && (!f.year || x.r.date.startsWith(f.year)) && (!f.who || people(x).includes(f.who)));
  const tab = (view, label) => h('button', { class: 'pill' + (mine === (view === 'mine') ? ' on' : ''), 'aria-pressed': String(mine === (view === 'mine')), onClick: () => set({ view }) }, label);
  const tile = (value, label) => h('div', null, h('b', null, value), h('span', null, label));
  const gross = list.map((x) => x.gross).filter(Boolean);
  const row = (x) => h('button', { class: 'round', onClick: () => go('pastRound', { id: x.r.id }) },
    h('div', { class: 'dcol' }, h('span', null, fmtDay(x.r.date, { weekday: 'short' })), h('b', null, fmtDay(x.r.date, { month: 'short', day: 'numeric' }))),
    h('div', { style: 'flex:1;min-width:0' }, h('div', { class: 'title' }, courseName(x.r.courseId)),
      h('div', { class: 'muted small' }, mine ? (x.mates.length ? 'With ' + (x.mates.length > 3 ? x.mates.length + ' others' : listNames(x.mates.map(firstOf))) : 'On your own')
        : x.who.length + (x.who.length === 1 ? ' golfer' : ' golfers') + (x.scores[0] ? ' · low score ' + firstOf(x.scores[0].u) + ' ' + x.scores[0].gross : ''))),
    !mine ? null : x.gross ? h('b', { class: 'pscore' }, h('span', { class: 'sr' }, 'You shot '), x.gross) : h('span', { class: 'rstat warn', style: 'margin:0' }, 'Add score'),
    svgIcon('M9 6l6 6-6 6', 'chev'));
  return [head, h('main', null,
    h('div', { class: 'pills' }, tab('mine', 'My rounds'), tab('all', "Everyone's")),
    filters.length ? h('div', { class: 'filters' }, filters) : null,
    mine && gross.length ? h('div', { class: 'card' }, h('div', { class: 'histline' },
      tile(list.length, list.length === 1 ? 'Round' : 'Rounds'), tile((gross.reduce((a, b) => a + b, 0) / gross.length).toFixed(1), 'Average'), tile(Math.min(...gross), 'Best'))) : null,
    list.length ? uniq(list.map((x) => x.r.date.slice(0, 4))).map((y) => [h('h2', null, y), h('div', { class: 'rounds' }, list.filter((x) => x.r.date.startsWith(y)).map(row))])
      : p.loading ? null : h('div', { class: 'card' }, h('div', { class: 'muted' }, base.length ? 'No rounds match these filters.' : "You haven't played in a round yet."),
        base.length ? h('button', { class: 'smallbtn', style: 'align-self:flex-start', onClick: () => set({ course: null, year: null, who: null }) }, 'Clear filters') : null),
    p.loading ? h('div', { class: 'center', role: 'status' }, p.rounds.length <= NEWEST ? 'Loading older rounds…' : 'Checking for changes…') : [failed, retry])];
}
// One past round: how you did, then each foursome with its scores.
export function screenPastRound() {
  const info = roundForScores(S.params.id);
  if (!info) {
    if (!S.past) setTimeout(loadPast, 0);
    return [header('Past rounds', 'Round', true), h('main', null, !S.past || S.past.loading ? h('div', { class: 'center' }, 'Loading…') : h('div', { class: 'card' }, 'This round was removed.'))];
  }
  const { r, st } = info, f = pastFacts({ r, signups: st.playing.map((uid) => ({ uid })) }), may = (st.inRound || runsRound(r)) && f.playing.length;
  const row = (u) => { const g = f.scores.find((x) => x.u === nowIs(u))?.gross, me = nowIs(u) === S.user.uid;
    return h('div', { class: 'row' }, avatar(u), h('span', { class: 'grow', style: me ? 'font-weight:700' : '' }, nameOf(u), isGuest(u) ? h('span', { class: 'muted small' }, ' (guest)') : null), h('b', { class: 'pscore' }, g || '–')); };
  const scored = f.scores.length > 0;
  return [header(fmtDay(r.date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }), courseName(r.courseId), true), h('main', null,
    h('div', { class: 'card' },
      f.gross ? h('div', { class: 'statlede' }, h('b', null, f.gross), h('span', null, 'your score')) : h('div', { class: 'title' }, f.played ? "Your score isn't in yet" : scored ? 'You sat this one out' : 'No scores yet'),
      h('div', { class: 'btns' },
        scored || !may ? h('button', { class: 'btn', onClick: () => go('live', { id: r.id }) }, 'Leaderboard') : null,
        may ? h('button', { class: scored ? 'btn ghost' : 'btn', onClick: () => go('scores', { id: r.id }) }, f.gross ? 'Change scores' : 'Enter scores') : null)),
    f.groups.length ? f.groups.map((g) => [h('h2', null, fmtTime(g.time)), h('div', { class: 'list' }, g.players.map(row))])
      : f.playing.length ? [h('h2', null, 'Who played'), h('div', { class: 'list' }, f.playing.map(row))] : h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Nobody signed up.')))];
}
