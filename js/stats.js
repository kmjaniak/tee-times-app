// My stats, opened from Profile: a golfer's own scores over the past year. Only what's already in the app,
// so 18-hole totals fill in the top of the page and hole-by-hole cards fill in the rest.
import { holeStats } from '../logic.js';
import { courseName, fmtDay, h, nowIs, S } from './core.js';
import { go, header } from './render.js';
import { diffsOf, handicapEstimate, loadStandings, openPast } from './scores.js';
import { holesFor } from './live.js';
import { svgEl } from './holes.js';
import { infoBtn } from './help.js';
import { exportRow } from './export.js';

const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const overPar = (v) => { const s = Math.abs(v).toFixed(1); return s === '0.0' ? 'Even' : (v > 0 ? '+' : '−') + s; };
const tile = (value, label, info) => h('div', null, h('b', null, value, info || null), h('span', null, label));

export function screenStats() {
  if (!S.standings) setTimeout(loadStandings, 0);
  if (!S.standings || S.standings.loading) return [header('Past year', 'My stats', true), h('main', null, h('div', { class: 'center' }, 'Loading…'))];
  const reload = (label) => h('button', { class: 'btn quiet', onClick: () => loadStandings() }, label);
  if (S.standings.error) return [header('Past year', 'My stats', true), h('main', null,
    h('div', { class: 'card' }, "Couldn't load your scores. Check your connection and try again."), reload('Try again'))];

  const uid = S.user.uid, own = (all) => Object.entries(all).find(([k]) => nowIs(k) === uid)?.[1];
  const played = S.standings.rounds.map(({ r, scores, cards }) => ({ r, gross: own(scores)?.gross, card: own(cards) })).reverse(); // oldest first
  const rounds = played.filter((x) => x.gross);
  const holes = holeStats(played.filter((x) => x.card).map((x) => ({ card: x.card, holes: holesFor(x.r.courseId) })));
  if (!rounds.length && !holes.count) return [header('Past year', 'My stats', true), h('main', null,
    h('div', { class: 'card' }, h('div', { class: 'title' }, 'No scores yet'),
      h('div', { class: 'muted' }, 'Your average, best round and scoring show up here once you have a score in. To add one from an earlier round, open Past rounds.')),
    h('button', { class: 'btn ghost', onClick: openPast }, 'Past rounds'), reload('Refresh'))];
  return [header('Past year', 'My stats', true), h('main', null,
    rounds.length ? summary(rounds) : null,
    rounds.length > 1 ? trend(rounds) : null,
    scoring(holes),
    rounds.length ? byCourse(rounds) : null,
    rounds.length > 1 ? h('div', { class: 'list' }, h('details', { class: 'faq' }, h('summary', null, 'All ' + rounds.length + ' scores'), h('div', { class: 'ans' },
      rounds.slice().reverse().map(({ r, gross }) => h('div', { class: 'sumline' }, h('span', null, fmtDay(r.date, { month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + courseName(r.courseId)), h('b', null, gross)))))) : null,
    rounds.length ? exportRow() : null,
    h('div', { class: 'muted small' }, 'From rounds scored in this app. Only you see this page, but the group can see your scores on the leaderboard and Standings.'),
    reload('Refresh'))];
}

function summary(rounds) {
  const gross = rounds.map((x) => x.gross), est = handicapEstimate(diffsOf(S.user.uid));
  // Compare with earlier rounds only once there are enough of them to mean something.
  let line = null;
  if (gross.length >= 6) {
    const d = Math.round((avg(gross.slice(-3)) - avg(gross.slice(0, -3))) * 10) / 10;
    line = 'Your last 3 rounds averaged ' + avg(gross.slice(-3)).toFixed(1) + (d ? ', ' + plural(Math.abs(d), 'stroke') + (d < 0 ? ' better' : ' higher') + ' than before.' : ', the same as before.');
  }
  return h('div', { class: 'card' },
    h('div', { class: 'statlede' }, h('b', null, avg(gross).toFixed(1)), h('span', null, 'average score')),
    line ? h('div', null, line) : null,
    h('div', { class: 'histline' }, tile(rounds.length, rounds.length === 1 ? 'Round' : 'Rounds'), tile(Math.min(...gross), 'Best'),
      tile(est == null ? '–' : est < 0 ? '+' + (-est).toFixed(1) : est.toFixed(1), 'Est. handicap', infoBtn('handicap'))),
    est == null ? h('div', { class: 'muted small' }, 'A handicap estimate needs 3 scores at courses with tee ratings.') : null);
}

// Every score in order, with the one you touch spelled out above the line. All of them are also listed further down.
function trend(rounds) {
  const W = 340, H = 170, L = 34, R = 12, T = 10, B = 14;
  const gross = rounds.map((x) => x.gross), n = rounds.length;
  const step = Math.max(...gross) - Math.min(...gross) > 20 ? 10 : 5;
  const lo = Math.floor((Math.min(...gross) - 1) / step) * step, hi = Math.ceil((Math.max(...gross) + 1) / step) * step;
  const x = (i) => L + 6 + i * (W - L - R - 6) / (n - 1), y = (v) => T + (hi - v) * (H - T - B) / (hi - lo);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'trend', role: 'img', 'aria-label': 'Your scores in order: ' + gross.join(', ') });
  for (let v = lo; v <= hi; v += step) {
    const t = svgEl('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }); t.textContent = v;
    svg.append(svgEl('line', { class: 'grid', x1: L, x2: W, y1: y(v), y2: y(v) }), t);
  }
  const cross = svgEl('line', { class: 'cross', y1: T, y2: H - B });
  svg.append(cross, svgEl('polyline', { points: gross.map((v, i) => x(i) + ',' + y(v)).join(' ') }));
  if (n <= 25) gross.forEach((v, i) => svg.append(svgEl('circle', { cx: x(i), cy: y(v), r: 4 })));
  const dot = svgEl('circle', { class: 'on', r: 6.5 }); svg.append(dot);
  const value = h('b'), where = h('span', { class: 'muted small' });
  const pick = (i) => {
    S.params.at = i; // kept if the page redraws
    value.textContent = gross[i]; where.textContent = fmtDay(rounds[i].r.date) + ' · ' + courseName(rounds[i].r.courseId);
    dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(gross[i])); cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i));
  };
  const near = (e) => { const b = svg.getBoundingClientRect(), i = Math.round(((e.clientX - b.left) * W / b.width - x(0)) / (x(1) - x(0))); pick(Math.max(0, Math.min(n - 1, i))); };
  svg.addEventListener('pointerdown', near); svg.addEventListener('pointermove', near);
  pick(Math.min(S.params.at ?? n - 1, n - 1));
  return h('div', { class: 'card' }, h('div', { class: 'title' }, 'Your scores'),
    h('div', { class: 'trendpick' }, value, where), svg,
    h('div', { class: 'trendends muted small' }, h('span', null, fmtDay(rounds[0].r.date, { month: 'short', year: 'numeric' })), h('span', null, 'Lower is better'), h('span', null, fmtDay(rounds[n - 1].r.date, { month: 'short', year: 'numeric' }))));
}

function scoring(s) {
  if (!s.count) return h('div', { class: 'card' }, h('div', { class: 'title' }, 'Hole by hole'),
    h('div', { class: 'muted' }, 'Enter a round hole by hole, at a course with its pars on file, to see your birdies, pars and bogeys, and how you do on par 3s, 4s and 5s.'));
  const pars = [3, 4, 5].filter((p) => s.byPar[p]);
  const worst = pars.slice().sort((a, b) => s.byPar[b].over - s.byPar[a].over)[0];
  const kinds = [['birdie', 'Birdie or better'], ['par', 'Par'], ['bogey', 'Bogey'], ['double', 'Double bogey'], ['worse', 'Triple or worse']];
  const per18 = (k) => s.kinds[k] * 18 / s.count, top = Math.max(...kinds.map(([k]) => per18(k)));
  return [h('div', { class: 'card' }, h('div', { class: 'title' }, 'Your typical 18 holes'),
    h('div', { class: 'muted small' }, 'Averaged from the ' + plural(s.count, 'hole') + ' on your scorecards. Picked-up holes count as the score put down for them.'),
    kinds.map(([k, label]) => h('div', { class: 'kind' }, h('span', null, label),
      h('div', { class: 'kbar', 'aria-hidden': 'true' }, h('div', { style: 'width:' + (100 * per18(k) / top).toFixed(1) + '%' })), h('b', null, per18(k).toFixed(1))))),
  h('div', { class: 'card' }, h('div', { class: 'title' }, 'By par'),
    pars.length > 1 && s.byPar[worst].over > 0 ? h('div', null, 'Par ' + worst + 's cost you the most, ' + s.byPar[worst].over.toFixed(1) + ' over par each.') : null,
    h('div', { class: 'histline' }, pars.map((p) => tile(s.byPar[p].avg.toFixed(1), 'Par ' + p + 's · ' + overPar(s.byPar[p].over)))))];
}

function byCourse(rounds) {
  const at = {};
  for (const { r, gross } of rounds) (at[r.courseId] ||= []).push(gross);
  return [h('h2', null, 'By course'), h('div', { class: 'list' }, Object.entries(at).sort((a, b) => b[1].length - a[1].length || avg(a[1]) - avg(b[1])).map(([id, g]) =>
    h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { style: 'font-weight:600' }, courseName(id)), h('div', { class: 'muted small' }, plural(g.length, 'round') + ' · best ' + Math.min(...g))),
      h('div', { style: 'text-align:right' }, h('div', { style: 'font-weight:700' }, avg(g).toFixed(1)), h('div', { class: 'muted small' }, 'average')))))];
}
