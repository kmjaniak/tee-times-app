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
