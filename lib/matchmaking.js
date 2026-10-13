'use strict';
// Ranked matchmaking queue. One entry per player across all games (joining again replaces it).
// Players are paired with the closest rating first; the acceptable gap widens the longer someone waits.
// A pair that just played each other is avoided while other opponents are available.
function create(opts = {}) {
  const base = opts.base ?? 100, perSec = opts.perSec ?? 10, cap = opts.cap ?? 700, timeout = opts.timeout ?? 10 * 60e3;
  const queue = new Map(); // uid → { uid, game, r, rd, at, region, recent: [uid…] }
  const window = (e, now) => Math.min(cap, base + perSec * (now - e.at) / 1000 + e.rd / 4);
  return {
    queue,
    join(e, now = Date.now()) { const prev = queue.get(e.uid); queue.set(e.uid, Object.assign({ recent: [], region: null }, e, { at: prev && prev.game === e.game ? prev.at : now })); return queue.get(e.uid) },
    leave(uid) { return queue.delete(uid) },
    has(uid) { return queue.has(uid) },
    get(uid) { return queue.get(uid) || null },
    // Returns [{ a, b, wait }] for every match made now, and drops players who waited too long.
    tick(now = Date.now()) {
      const made = [], expired = [];
      for (const [uid, e] of queue) if (now - e.at > timeout) { queue.delete(uid); expired.push(e) }
      const byGame = {};
      for (const e of queue.values()) (byGame[e.game] = byGame[e.game] || []).push(e);
      for (const list of Object.values(byGame)) {
        list.sort((a, b) => a.at - b.at); // longest wait gets first pick
        const taken = new Set();
        for (const a of list) {
          if (taken.has(a.uid)) continue;
          let best = null, bestScore = Infinity;
          for (const b of list) {
            if (b === a || taken.has(b.uid)) continue;
            const gap = Math.abs(a.r - b.r);
            if (gap > window(a, now) || gap > window(b, now)) continue;
            // Prefer the same region, and avoid an instant rematch.
            const score = gap + (a.region && b.region && a.region !== b.region ? 150 : 0) + (a.recent.includes(b.uid) || b.recent.includes(a.uid) ? 400 : 0);
            if (score < bestScore) { best = b; bestScore = score }
          }
          if (best) { taken.add(a.uid); taken.add(best.uid); made.push({ a, b: best, game: a.game, wait: Math.max(now - a.at, now - best.at) }) }
        }
      }
      for (const m of made) { queue.delete(m.a.uid); queue.delete(m.b.uid) }
      return { made, expired };
    },
    // How many players are searching per game (shown in the UI).
    counts() { const c = {}; for (const e of queue.values()) c[e.game] = (c[e.game] || 0) + 1; return c },
  };
}
module.exports = { create };
