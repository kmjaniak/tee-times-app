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
export function keepPartnersTogether(groups, pairs, hcpOf) {
  const out = groups.map((g) => ({ ...g, players: g.players.slice() }));
  const where = (u) => out.findIndex((g) => g.players.includes(u));
  const locked = new Set();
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

// A repeatable random number source, so every phone (and the alerts job) works out the same groups.
export function seededRand(seed) {
  let a = 0; for (const ch of String(seed)) a = (Math.imul(a, 31) + ch.charCodeAt(0)) | 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// The foursomes for a round. Until an organizer shuffles or moves someone, they're worked out fresh from
// the sign-ups with a fixed random seed per round. Once an organizer saves an arrangement it's kept:
// dropouts are taken out, and each later sign-up joins their guest/partner if there's room, otherwise
// the smallest group whose average handicap it evens out best.
export function computeGroups(round, playing, hcpOf, pairs) {
  const times = round.teeTimes || [];
  if (!round.pairings?.groups?.length) {
    if (!times.length) return [];
    return keepPartnersTogether(balancedGroups(playing, times, hcpOf, seededRand(round.id)), pairs, hcpOf);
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
  for (const u of playing) { const p = partnerOf(u); if (p && inRound.has(p)) pairs.push([u, p]); }
  return pairs;
}
