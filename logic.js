// Pure logic, kept separate so it can be tested on its own.

// Who is playing and who is waiting: first come, first served by sign-up time.
// When someone drops, everyone behind them moves up automatically.
export function splitSignups(signups, spots) {
  const order = signups.slice().sort((a, b) => a.at - b.at).map((s) => s.uid);
  return { playing: order.slice(0, spots), waiting: order.slice(spots) };
}

// Spread n players over k tee times as evenly as possible, bigger groups first (10 over 3 -> 4, 3, 3).
export function groupSizes(n, k) {
  return Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0));
}

function shuffleInPlace(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Handicap-balanced foursomes. Players are ranked by handicap (with a little randomness so each
// shuffle differs), cut into tiers of one player per group, and each tier is dealt out to the
// groups in random order. Every group gets a mix of low, middle and high handicaps.
export function balancedGroups(uids, teeTimes, hcpOf, rand = Math.random) {
  const k = teeTimes.length;
  const sizes = groupSizes(uids.length, k);
  const ranked = uids.map((u) => ({ u, key: hcpOf(u) + rand() * 4 })).sort((a, b) => a.key - b.key).map((x) => x.u);
  const groups = teeTimes.map((t) => ({ time: t, players: [] }));
  for (let i = 0; i < ranked.length; i += k) {
    const tier = ranked.slice(i, i + k);
    const open = shuffleInPlace(groups.map((_, gi) => gi).filter((gi) => groups[gi].players.length < sizes[gi]), rand);
    tier.forEach((u, j) => groups[open[j]].players.push(u));
  }
  return groups;
}

// Keep requested partners in the same group, best effort, after balancing.
// pairs is a list of [a, b]. For each pair split across groups, b swaps with the player in a's group
// whose handicap is closest to b's (so the balance barely changes); if nobody in a's group can move,
// a swaps into b's group instead. Players already placed with their partner are never moved again.
export function keepPartnersTogether(groups, pairs, hcpOf, pinned = new Set()) {
  const out = groups.map((g) => ({ ...g, players: g.players.slice() }));
  const where = (u) => out.findIndex((g) => g.players.includes(u));
  const locked = new Set(pinned);
  const trySwap = (stay, move) => {
    const gs = where(stay), gm = where(move);
    const cands = out[gs].players.filter((u) => u !== stay && !locked.has(u));
    if (!cands.length) return false;
    cands.sort((x, y) => Math.abs(hcpOf(x) - hcpOf(move)) - Math.abs(hcpOf(y) - hcpOf(move)));
    const c = cands[0];
    out[gs].players[out[gs].players.indexOf(c)] = move;
    out[gm].players[out[gm].players.indexOf(move)] = c;
    return true;
  };
  for (const [a, b] of pairs) {
    if (a === b || where(a) < 0 || where(b) < 0) continue;
    if (locked.has(a) && locked.has(b) && where(a) !== where(b)) continue;
    if (where(a) !== where(b)) {
      const ok = (!locked.has(b) && trySwap(a, b)) || (!locked.has(a) && trySwap(b, a));
      if (!ok) continue;
    }
    locked.add(a); locked.add(b);
  }
  return out;
}

// ---------- Mixing up who plays together ----------
// How often each pair of golfers played in the same foursome lately. pastRounds is a list of
// { date, groups } (approved foursomes), any order. The most recent round counts 1, the one before 0.6,
// then 0.36 and so on, so last week's foursome matters most and a month ago barely at all.
export function pairHistory(pastRounds, keep = 6) {
  const seen = new Map();
  const recent = pastRounds.filter((x) => x.groups?.length).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, keep);
  recent.forEach((x, i) => {
    const w = Math.pow(0.6, i);
    for (const g of x.groups) for (let a = 0; a < g.players.length; a++) for (let b = a + 1; b < g.players.length; b++) {
      const k = pairKey(g.players[a], g.players[b]);
      seen.set(k, (seen.get(k) || 0) + w);
    }
  });
  return seen;
}
export const pairKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);

// How much a group repeats recent pairings, and how far its average handicap is from everyone's.
// A full repeat of last week's pair costs about as much as a group averaging 3 strokes off the rest.
const REPEAT_COST = 9;
function groupCost(players, seen, hcpOf, target) {
  let repeat = 0;
  for (let a = 0; a < players.length; a++) for (let b = a + 1; b < players.length; b++) repeat += seen.get(pairKey(players[a], players[b])) || 0;
  if (!players.length) return 0;
  const avg = players.reduce((t, u) => t + hcpOf(u), 0) / players.length;
  return REPEAT_COST * repeat + (avg - target) ** 2;
}

// Starting from balanced groups, swap players between groups whenever that lowers the total cost:
// fewer repeat pairings, with the handicap balance kept close. Players in `fixed` (guests and requested
// partners) never move. Deterministic: the same input always gives the same groups.
export function mixGroups(groups, seen, hcpOf, fixed = new Set()) {
  const out = groups.map((g) => ({ ...g, players: g.players.slice() }));
  if (!seen || !seen.size) return out;
  const all = out.flatMap((g) => g.players);
  const target = all.length ? all.reduce((t, u) => t + hcpOf(u), 0) / all.length : 0;
  const cost = (g) => groupCost(g.players, seen, hcpOf, target);
  for (let pass = 0; pass < 20; pass++) {
    let improved = false;
    for (let x = 0; x < out.length; x++) for (let y = x + 1; y < out.length; y++) {
      for (let i = 0; i < out[x].players.length; i++) for (let j = 0; j < out[y].players.length; j++) {
        const a = out[x].players[i], b = out[y].players[j];
        if (fixed.has(a) || fixed.has(b)) continue;
        const before = cost(out[x]) + cost(out[y]);
        out[x].players[i] = b; out[y].players[j] = a;
        if (cost(out[x]) + cost(out[y]) < before - 1e-9) improved = true;
        else { out[x].players[i] = a; out[y].players[j] = b; }
      }
    }
    if (!improved) break;
  }
  return out;
}
// Pairs in a group who played together recently, for showing organizers. Each item is [a, b, weight].
export function repeatsIn(players, seen) {
  const out = [];
  for (let a = 0; a < players.length; a++) for (let b = a + 1; b < players.length; b++) {
    const w = seen?.get(pairKey(players[a], players[b]));
    if (w) out.push([players[a], players[b], w]);
  }
  return out.sort((p, q) => q[2] - p[2]);
}

// The draft foursomes: balanced by handicap, guests and partners kept together, and (given seen) mixed
// so people don't keep playing with the same golfers.
// pins (optional) is the current groups' pinned players, { time: [uids] }: an organizer placed them by
// hand, so they stay put and everyone else is shuffled around them.
export function draftGroups(playing, teeTimes, hcpOf, pairs, seen, rand, pins) {
  const pinned = new Set(Object.values(pins || {}).flat().filter((u) => playing.includes(u)));
  const start = pinned.size ? fillAround(playing, teeTimes, hcpOf, pins, pinned, rand) : balancedGroups(playing, teeTimes, hcpOf, rand);
  const kept = keepPartnersTogether(start, pairs, hcpOf, pinned);
  const fixed = new Set([...pairs.flat(), ...pinned]);
  return mixGroups(kept, seen, hcpOf, fixed);
}
// Balanced groups that start with the pinned players in place. Everyone else, strongest first with a
// little randomness, joins the group with the fewest players, then the one whose average it evens out best.
function fillAround(playing, teeTimes, hcpOf, pins, pinned, rand) {
  const groups = teeTimes.map((t) => ({ time: t, players: (pins[t] || []).filter((u) => playing.includes(u)) }));
  const target = playing.length ? playing.reduce((a, u) => a + hcpOf(u), 0) / playing.length : 0;
  const rest = playing.filter((u) => !pinned.has(u)).map((u) => ({ u, key: hcpOf(u) + rand() * 4 })).sort((a, b) => a.key - b.key).map((x) => x.u);
  const avgWith = (g, u) => (g.players.reduce((a, p) => a + hcpOf(p), 0) + hcpOf(u)) / (g.players.length + 1);
  for (const u of rest) {
    const open = groups.filter((g) => g.players.length < 4);
    if (!open.length) break;
    const fewest = Math.min(...open.map((g) => g.players.length));
    open.filter((g) => g.players.length === fewest).sort((x, y) => Math.abs(avgWith(x, u) - target) - Math.abs(avgWith(y, u) - target))[0].players.push(u);
  }
  return groups;
}

// A repeatable random number source, so every phone (and the alerts job) works out the same groups.
export function seededRand(seed) {
  let a = 0; for (const ch of String(seed)) a = (Math.imul(a, 31) + ch.charCodeAt(0)) | 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// The foursomes for a round. Until an organizer shuffles or moves someone, they're worked out fresh from
// the sign-ups with a fixed random seed per round. Once an organizer saves an arrangement it's kept:
// dropouts are taken out, and each later sign-up joins their guest/partner if there's room, otherwise
// the smallest group whose average handicap it evens out best.
export function computeGroups(round, playing, hcpOf, pairs, seen) {
  const times = round.teeTimes || [];
  if (!round.pairings?.groups?.length) {
    if (!times.length) return [];
    return draftGroups(playing, times, hcpOf, pairs, seen, seededRand(round.id));
  }
  const inRound = new Set(playing);
  const saved = round.pairings.groups;
  const groups = times.map((t, i) => {
    const g = saved.find((x) => x.time === t) || saved[i];
    return { time: t, players: (g ? g.players : []).filter((u) => inRound.has(u)) };
  });
  const placed = new Set();
  for (const g of groups) { g.players = g.players.filter((u) => !placed.has(u)); g.players.forEach((u) => placed.add(u)); }
  const all = playing.map(hcpOf);
  const target = all.length ? all.reduce((a, b) => a + b, 0) / all.length : 0;
  const avgWith = (g, u) => (g.players.reduce((a, p) => a + hcpOf(p), 0) + hcpOf(u)) / (g.players.length + 1);
  for (const u of playing) {
    if (placed.has(u)) continue;
    const buddy = pairs.find(([a, b]) => a === u || b === u);
    const mate = buddy && (buddy[0] === u ? buddy[1] : buddy[0]);
    let g = mate && groups.find((x) => x.players.includes(mate) && x.players.length < 4);
    if (!g) {
      const open = groups.filter((x) => x.players.length < 4);
      if (!open.length) continue; // more players than spots: they're on the waitlist anyway
      const fewest = Math.min(...open.map((x) => x.players.length));
      g = open.filter((x) => x.players.length === fewest).sort((x, y) => Math.abs(avgWith(x, u) - target) - Math.abs(avgWith(y, u) - target))[0];
    }
    g.players.push(u); placed.add(u);
  }
  return groups;
}

// Who should play together: guests with the golfer who brought them, then each golfer's requested partner.
// guestHost(u) gives a guest's host; partnerOf(u) gives a member's requested partner.
export function partnerPairsFor(playing, guestHost, partnerOf) {
  const inRound = new Set(playing);
  const pairs = [];
  for (const u of playing) { const host = guestHost(u); if (host && inRound.has(host)) pairs.push([host, u]); }
  // partnerOf(u) can give one uid or a list (golfers can pick up to 3 people they like to play with).
  for (const u of playing) for (const p of [].concat(partnerOf(u) || [])) if (p && p !== u && inRound.has(p)) pairs.push([u, p]);
  return pairs;
}

// ---------- Live leaderboard ----------
// holes is [{ n, par, hcp }]: par and hcp (the hole's handicap rank, 1 = hardest) can be null when nobody
// has them on file. A golfer's card is { hole number: strokes }.

// Course handicap: how many strokes a golfer gets from one set of tees (Rules of Handicapping, rule 6.1).
//   handicap x slope / 113 + (course rating - par), rounded, with halves going up.
// tee is { rating, slope }. Without a tee or par it's just the handicap, rounded. count is how many holes are
// played, 9 or 18. A nine-hole course can list nine-hole ratings (about 35), which use half the handicap.
// share takes a part of it (0.75 for best ball), before rounding, as rule 6.2 says.
// null when the golfer has no handicap.
export function courseHandicap(handicap, tee, par, count = 18, share = 1) {
  const v = parseFloat(handicap);
  if (isNaN(v)) return null;
  let raw = v * count / 18;
  if (tee?.rating && tee?.slope && par) {
    const nine = tee.rating < 50, half = Math.round(v * 5) / 10; // half the handicap, to one decimal
    raw = nine ? (half * tee.slope / 113 + tee.rating - (par > 50 ? par / 2 : par)) * count / 9
      : (v * tee.slope / 113 + tee.rating - (par < 50 ? par * 2 : par)) * count / 18;
  }
  return Math.round(Number((raw * share).toFixed(6))) || 0;
}
// How much of their strokes golfers get in best ball, as a percent. The organizer can change it; each change is
// kept with the day it started, [{ from: '2026-12-22', pct: 100 }], so rounds already played keep their result.
// 75 is the official recommendation when one ball of four counts.
export function bestBallPct(changes, date) {
  const past = (changes || []).filter((x) => x.from <= date).sort((a, b) => (a.from < b.from ? 1 : -1));
  return past[0]?.pct || 75;
}
export function setBestBallPct(changes, date, pct) {
  return (changes || []).filter((x) => x.from < date).concat({ from: date, pct });
}
// Where those strokes fall: one on each of the hardest holes, two when there are more strokes than holes, and
// so on. Someone who gives strokes back (a plus handicap) gives them on the easiest holes.
// null when the course's hole rankings aren't on file.
export function strokesByHole(strokes, holes) {
  if (!holes.length || holes.some((x) => !x.hcp) || new Set(holes.map((x) => x.hcp)).size !== holes.length) return null;
  const total = strokes || 0, n = holes.length;
  const ranked = holes.slice().sort((a, b) => a.hcp - b.hcp);
  const out = {};
  ranked.forEach((x, i) => {
    out[x.n] = total >= 0 ? Math.floor(total / n) + (i < total % n ? 1 : 0)
      : -(Math.floor(-total / n) + (n - 1 - i < -total % n ? 1 : 0));
  });
  return out;
}
// What a picked-up hole counts as for a handicap (rule 3.1): net double bogey, which is par + 2 plus the strokes
// the golfer gets there, and never more than par + 5. Without a handicap (strokes null) it's par + 5.
export function pickUpMax(par, strokes) {
  return par + (strokes == null ? 5 : Math.min(5, 2 + strokes));
}

// Standings, best first. players is [{ u, holes, strokes, total }], where strokes is their course handicap and total is an 18-hole score entered without a full card. Golfers have played different numbers of holes
// mid-round, so they're ranked against par for the holes they've played, like on TV.
// Each row: { u, thru, gross, score (gross or net), toPar (null without pars), pos, tied }.
export function leaderboard(players, holes, net) {
  return rank(players.map(({ u, holes: card, strokes: gets, total }) => {
    if (total) { const score = total - (net ? gets || 0 : 0); return { u, thru: holes.length, gross: total, score, toPar: versusPar(score, holes) }; }
    const played = holes.filter((x) => card[x.n]);
    const gross = played.reduce((t, x) => t + card[x.n], 0);
    let strokes = 0;
    if (net) {
      const by = strokesByHole(gets, holes);
      // Without hole rankings, spread the strokes evenly over the round.
      strokes = by ? played.reduce((t, x) => t + by[x.n], 0) : Math.round((gets || 0) * played.length / holes.length);
    }
    return { u, thru: played.length, gross, score: gross - strokes, toPar: versusPar(gross - strokes, played) };
  }));
}
const versusPar = (score, played) => (played.every((x) => x.par) ? score - played.reduce((t, x) => t + x.par, 0) : null);
function rank(all) {
  const rows = all.filter((x) => x.thru);
  const pars = rows.every((x) => x.toPar != null);
  const key = (x) => (pars ? x.toPar : x.score / x.thru);
  rows.sort((a, b) => key(a) - key(b) || b.thru - a.thru);
  rows.forEach((x) => {
    x.pos = 1 + rows.filter((y) => key(y) < key(x)).length;
    x.tied = rows.some((y) => y !== x && key(y) === key(x));
  });
  return rows;
}

// Best ball, foursome against foursome: a team's score on a hole is the lowest score anyone in it made.
// A golfer who picked up just has no score on that hole. teams is [{ id, players: [{ u, holes, strokes }] }].
// Net needs the course's hole rankings; without them this uses gross scores.
// Rows are like leaderboard()'s, plus id and best: { hole number: { v: score, by: [who made it] } }.
export function bestBall(teams, holes, net) {
  return rank(teams.map(({ id, players }) => {
    const strokes = players.map((p) => (net ? strokesByHole(p.strokes, holes) : null));
    const best = {};
    for (const x of holes) {
      const sc = players.map((p, i) => ({ u: p.u, v: p.holes[x.n] ? p.holes[x.n] - (strokes[i]?.[x.n] || 0) : null })).filter((q) => q.v != null);
      if (!sc.length) continue;
      const v = Math.min(...sc.map((q) => q.v));
      best[x.n] = { v, by: sc.filter((q) => q.v === v).map((q) => q.u) };
    }
    const played = holes.filter((x) => best[x.n]);
    const score = played.reduce((t, x) => t + best[x.n].v, 0);
    return { id, best, thru: played.length, score, toPar: versusPar(score, played) };
  }));
}

// ---------- My stats ----------
// How a golfer scores hole by hole. rounds is [{ card: { hole number: strokes }, holes: [{ n, par }] }]. Holes without
// a score or a par on file are left out, so half-finished rounds count for the holes played.
// Returns { count, kinds: { birdie (or better), par, bogey, double, worse }, byPar: { 3: { n, avg, over } } }.
export function holeStats(rounds) {
  const out = { count: 0, kinds: { birdie: 0, par: 0, bogey: 0, double: 0, worse: 0 }, byPar: {} }, sums = {};
  for (const { card, holes } of rounds) for (const x of holes) {
    const v = card?.[x.n];
    if (!v || !x.par) continue;
    const d = v - x.par;
    out.count++;
    out.kinds[d < 0 ? 'birdie' : ['par', 'bogey', 'double'][d] || 'worse']++;
    const s = sums[x.par] ||= { n: 0, total: 0 };
    s.n++; s.total += v;
  }
  for (const [p, s] of Object.entries(sums)) out.byPar[p] = { n: s.n, avg: s.total / s.n, over: s.total / s.n - p };
  return out;
}

// ---------- Exporting scores ----------
// A golfer's rounds as a CSV file, one line each. The columns through Total are the ones Squabbit's import asks for; it
// wants hole scores or a Total on a line, not both, so Gross Score is the one that's always filled in. The last four are
// what handicap programs ask for.
// rounds, oldest first: [{ date, course, tee, rating, slope, holes: [strokes] or null, gross, adjusted }]
export function scoresCsv(name, rounds) {
  // Text that starts like a formula would run as one in a spreadsheet.
  const cell = (v) => { const s = typeof v === 'string' ? v.replace(/^[\s=+@-]+/, '') : String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const [first, ...last] = name.trim().split(/\s+/), nums = Array.from({ length: 18 }, (_, i) => i);
  const lines = [['First', 'Last', 'Round', 'Date', 'Course', 'Tee', ...nums.map((i) => 'Hole' + (i + 1)), 'Total', 'Gross Score', 'Adjusted Gross Score', 'Course Rating', 'Course Slope'],
    ...rounds.map((x, i) => [first, last.join(' '), i + 1, x.date, x.course, x.tee, ...nums.map((n) => x.holes?.[n]), x.holes ? null : x.gross, x.gross, x.adjusted, x.rating, x.slope])];
  return lines.map((l) => l.map(cell).join(',') + '\r\n').join('');
}

// ---------- Celebrations, winners and trophies ----------
// What a good score on a hole is called, or null for par and worse. Without a par only a 1 is sure to be good.
export function goodHole(v, par) {
  if (v === 1) return 'ace';
  if (!v || !par || v >= par) return null;
  return ['birdie', 'eagle'][par - v - 1] || 'albatross';
}

// Where a group is in its round. ns: the course's hole numbers; golfers: [{ u, card: { hole: strokes } }].
// open is the hole to score next: the first hole, or the one after the last hole scored (after the last hole comes the
// first, for a group that started in the middle). Null when every hole has a score from someone.
// gaps are holes the group has passed where someone is blank: [{ n, us }]. Golfers with no scores at all don't count.
export function roundSpot(ns, golfers) {
  const at = golfers.filter((g) => Object.keys(g.card).length), any = (n) => at.some((g) => g.card[n]);
  const open = at.length ? [...ns].reverse().find((n, i, back) => !any(n) && any(back[(i + 1) % ns.length])) || null : ns[0];
  const ahead = new Set(); // not played yet: from open to the next hole with a score
  for (let k = ns.indexOf(open); open && !any(ns[k]) && !ahead.has(ns[k]); k = (k + 1) % ns.length) ahead.add(ns[k]);
  return { open, gaps: ns.filter((n) => !ahead.has(n)).map((n) => ({ n, us: at.filter((g) => !g.card[n]).map((g) => g.u) })).filter((x) => x.us.length) };
}

// Best ball once it's settled: every foursome has a score on every hole. Null until then. Rows are bestBall()'s.
export function bestBallFinal(teams, holes, net = false) {
  const rows = bestBall(teams, holes, net);
  return teams.length > 1 && rows.length === teams.length && rows.every((x) => x.thru === holes.length) ? rows : null;
}

// The trophies a golfer has earned. rounds is their own rounds, oldest first:
//   [{ date, courseId, gross (18-hole total or null), card: { hole: strokes } or null, holes: [{ n, par }],
//      won (their foursome won best ball), low (lowest score of the day), alone (holes where only they made the best ball) }]
// Returns { id: { date, courseId, count, have } }: when it was first earned and how many times, or, for the ones that
// count up (rounds and courses), how many so far. date is missing until it's earned.
export function earnTrophies(rounds) {
  const out = {};
  const earn = (id, x) => { const t = out[id] ||= { count: 0 }; if (!t.count++) { t.date = x.date; t.courseId = x.courseId; } };
  const reach = (id, goal, have, x) => { const t = out[id] ||= { count: 0 }; t.have = Math.min(goal, have); if (have >= goal && !t.count) earn(id, x); };
  const courses = new Set(), totals = [];
  let played = 0;
  for (const x of rounds) {
    const card = x.card || {}, scored = x.holes.filter((q) => card[q.n]);
    if (x.gross || scored.length >= 9) {
      played++; courses.add(x.courseId);
      for (const n of [1, 10, 25, 50]) reach('rounds' + n, n, played, x);
      for (const n of [5, 10]) reach('courses' + n, n, courses.size, x);
    }
    // Hole by hole. over is null where there's no score or no par, which also breaks a run of holes.
    const kinds = x.holes.map((q) => goodHole(card[q.n], q.par)), over = x.holes.map((q) => (card[q.n] && q.par ? card[q.n] - q.par : null));
    const run = (n, ok) => over.some((_, i) => i + n <= over.length && over.slice(i, i + n).every((d) => d != null && ok(d)));
    if (kinds.includes('birdie')) earn('birdie', x);
    if (kinds.includes('eagle') || kinds.includes('albatross')) earn('eagle', x);
    if (kinds.includes('ace')) earn('ace', x);
    if (kinds.filter(Boolean).length >= 3) earn('three', x);
    if (run(2, (d) => d < 0)) earn('twice', x);
    if (run(3, (d) => d <= 0)) earn('pars', x);
    if (over.some((d, i) => i && d != null && d < 0 && over[i - 1] >= 2)) earn('bounce', x);
    if (over.length === 18 && over.every((d) => d != null && d <= 1)) earn('clean', x);
    // Totals. A short course (par 67 or less) doesn't count for breaking 100, 90, 80 or 70.
    if (x.gross) {
      const par = x.holes.every((q) => q.par) ? x.holes.reduce((t, q) => t + q.par, 0) : null;
      if (x.holes.length === 18 && (par == null || par >= 68)) for (const n of [100, 90, 80, 70]) if (x.gross < n) earn('under' + n, x);
      if (totals.length >= 3 && x.gross < Math.min(...totals)) earn('best', x);
      totals.push(x.gross);
    }
    if (x.won) earn('won', x);
    if (x.low) earn('low', x);
    if (x.alone >= 5) earn('carry', x);
  }
  return out;
}
