// The trophy case: what a golfer has earned from the scores already in the app. Open to the whole group, from
// Profile for your own and from the Group tab for anyone's.
import { picture } from './birds.js';
import { bestBall, bestBallFinal, earnTrophies } from '../logic.js';
import { avatar, courseName, firstOf, fmtDay, h, nameOf, nowIs, S, sheet } from './core.js';
import { header } from './render.js';
import { holesFor } from './live.js';
import { loadAllRounds } from './scores.js';
import { foursomesSet } from './pairings.js';

// [id, picture on the medal, name, how to get it]. The rules themselves are earnTrophies() in logic.js.
const TROPHIES = [
  ['rounds1', 'tee', 'First round', 'Get a score in for a round.'],
  ['birdie', 'bluebird', 'First birdie', 'One under par on a hole.'],
  ['eagle', 'eagle', 'Eagle', 'Two or more under par on a hole.'],
  ['ace', 'ace', 'Hole-in-one', 'One swing. Drinks are on you.'],
  ['won', 'cup', 'Winning foursome', 'Your foursome wins best ball.'],
  ['low', 'crown', 'Low round', 'The lowest 18-hole score of the day, with at least 4 scores in.'],
  ['carry', 'bag', 'Carried the team', "Be the only one to make your foursome's best ball on 5 or more holes in a round."],
  ['pars', 'train', 'Par train', 'Par or better on 3 holes in a row.'],
  ['bounce', 'spring', 'Bounce back', 'A birdie right after a double bogey or worse.'],
  ['twice', 'birds', 'Back to back', 'Birdie or better on 2 holes in a row.'],
  ['three', 'hat', 'Hat trick', '3 birdies or better in one round.'],
  ['clean', 'soap', 'Clean card', '18 holes with nothing worse than a bogey.'],
  ['best', 'chart', 'Personal best', 'Beat your best score, once you have 3 rounds in.'],
  ['under100', 'flag100', 'Broke 100', 'Shoot 99 or lower over 18 holes.'],
  ['under90', 'flag90', 'Broke 90', 'Shoot 89 or lower over 18 holes.'],
  ['under80', 'flag80', 'Broke 80', 'Shoot 79 or lower over 18 holes.'],
  ['under70', 'flag70', 'Broke 70', 'Shoot 69 or lower over 18 holes.'],
  ['rounds10', 'ball10', '10 rounds', 'Play 10 rounds with the group.', 10],
  ['rounds25', 'ball25', '25 rounds', 'Play 25 rounds with the group.', 25],
  ['rounds50', 'ball50', '50 rounds', 'Play 50 rounds with the group.', 50],
  ['courses5', 'compass', '5 courses', 'Play 5 different courses.', 5],
  ['courses10', 'map', '10 courses', 'Play 10 different courses.', 10],
];

// One golfer's rounds, oldest first, with how their foursome did. Hand-added golfers who joined later keep both.
function roundsOf(uid, all) {
  return all.slice().sort((a, b) => a.r.date.localeCompare(b.r.date)).map(({ r, scores, cards }) => {
    const k = Object.keys({ ...scores, ...cards }).find((x) => nowIs(x) === uid);
    if (!k) return null;
    const holes = holesFor(r.courseId), totals = Object.values(scores).map((x) => x.gross).filter(Boolean);
    const teams = foursomesSet(r) ? (r.pairings.groups || []).filter((g) => g.players.length).map((g, id) => ({ id, uids: g.players, players: g.players.filter((u) => cards[u]).map((u) => ({ u, holes: cards[u] })) })) : [];
    const isMine = (x) => teams[x.id].uids.includes(k), gross = scores[k]?.gross || null;
    const best = bestBall(teams, holes, false).find(isMine)?.best || {}, mates = teams.find((t) => t.uids.includes(k))?.players.length || 0;
    return { date: r.date, courseId: r.courseId, gross, card: cards[k] || null, holes,
      won: bestBallFinal(teams, holes)?.find(isMine)?.pos === 1,
      low: !!gross && totals.length >= 4 && gross === Math.min(...totals),
      alone: mates > 1 ? Object.values(best).filter((b) => b.by.length === 1 && b.by[0] === k).length : 0 };
  }).filter(Boolean);
}

export function screenTrophies() {
  const uid = S.params.id || S.user.uid, own = uid === S.user.uid;
  const head = header('Trophy case', own ? 'My trophies' : nameOf(uid), true), data = S.allRounds;
  if (!data) setTimeout(loadAllRounds, 0);
  if (!data || data.loading) return [head, h('main', null, h('div', { class: 'center' }, 'Loading…'))];
  if (data.error) return [head, h('main', null, h('div', { class: 'card' }, "Couldn't load the scores. Check your connection and try again."),
    h('button', { class: 'btn quiet', onClick: () => loadAllRounds() }, 'Try again'))];
  const got = earnTrophies(roundsOf(uid, data.rounds));
  const won = TROPHIES.filter(([id]) => got[id]?.date).sort((a, b) => got[b[0]].date.localeCompare(got[a[0]].date)), left = TROPHIES.filter(([id]) => !got[id]?.date);
  const medal = ([id, icon, name, how, goal]) => {
    const t = got[id], have = !!t?.date, times = have && !goal && id !== 'rounds1' && t.count > 1 ? t.count : 0;
    const line = have ? fmtDay(t.date, { month: 'short', day: 'numeric', year: 'numeric' }) : goal ? (t?.have || 0) + ' of ' + goal : null;
    const pic = () => h('span', { class: 'medal' + (have ? '' : ' locked'), 'aria-hidden': 'true' }, picture(icon), times ? h('i', null, '×' + times) : null);
    return h('button', { class: 'trophy', onClick: () => sheet(name, [], [h('div', { class: 'medalbig' }, pic()), h('div', null, how),
      h('div', { class: 'muted' }, have ? 'First earned ' + line + ' at ' + courseName(t.courseId) + (times ? ', and ' + times + ' rounds in all.' : '.') : goal ? line + ' so far.' : 'Not yet.')]) },
    pic(), h('b', null, name), line ? h('span', { class: 'muted' }, line) : null, have ? null : h('span', { class: 'sr' }, 'Not earned yet'));
  };
  return [head, h('main', null,
    h('div', { class: 'card casetop' }, avatar(uid, 'lg'), h('div', null, h('div', { class: 'statlede' }, h('b', null, won.length), h('span', null, 'of ' + TROPHIES.length + ' trophies')),
      h('div', { class: 'muted' }, won.length ? 'Newest: ' + won[0][2] : own ? 'Your first one comes with your first score.' : firstOf(uid) + ' has none yet.'))),
    won.length ? [h('h2', null, 'Won'), h('div', { class: 'trophies' }, won.map(medal))] : null,
    left.length ? [h('h2', null, 'Still to win'), h('div', { class: 'trophies' }, left.map(medal))] : null,
    h('div', { class: 'muted small' }, 'Worked out from the scores in this app. Holes only count when they were entered hole by hole. The whole group can see each other\'s trophies.'))];
}
