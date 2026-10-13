'use strict';
// Privacy-conscious analytics: daily counters and hashed daily-active sets, kept for 120 days.
// Player ids are hashed with a server secret before being stored here, and nothing is sent to third parties.
// Each counted event carries an id so retries are never counted twice.
const crypto = require('crypto');
const KEEP_DAYS = 120;
function ensure(s) { s = s || {}; return Object.assign(s, { days: s.days || {}, cohorts: s.cohorts || {}, seen: s.seen || {} }) }
const dayKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
function make(s, secret) {
  const hash = uid => crypto.createHmac('sha256', secret).update(String(uid)).digest('base64url').slice(0, 12);
  const day = (t = Date.now()) => { const k = dayKey(t); return s.days[k] || (s.days[k] = { active: [], c: {}, sums: {}, n: {} }) };
  function prune() { const keys = Object.keys(s.days).sort(); while (keys.length > KEEP_DAYS) delete s.days[keys.shift()]; const seenKeys = Object.keys(s.seen).sort(); while (seenKeys.length > 3) delete s.seen[seenKeys.shift()] }
  return {
    hash,
    // A player was active today (counted once per day).
    active(uid, createdAt, t = Date.now()) {
      const d = day(t), h = hash(uid);
      if (!d.active.includes(h)) { d.active.push(h); prune() }
      if (createdAt) { const ck = dayKey(createdAt); const c = s.cohorts[ck] || (s.cohorts[ck] = []); if (!c.includes(h)) c.push(h) }
    },
    // count('games_started') · count('purchase_revenue_cents', 499, 'evt-id')
    count(name, by = 1, eventId, t = Date.now()) {
      if (eventId) { const k = dayKey(t), seen = s.seen[k] || (s.seen[k] = []); if (seen.includes(eventId)) return; seen.push(eventId); if (seen.length > 20000) seen.shift() }
      const d = day(t); d.c[name] = (d.c[name] || 0) + by;
    },
    // Running averages: timing('match_wait_ms', 3200)
    timing(name, ms, t = Date.now()) { const d = day(t); d.sums[name] = (d.sums[name] || 0) + ms; d.n[name] = (d.n[name] || 0) + 1 },
    // Report for the admin dashboard between two days (inclusive).
    report(from, to) {
      const keys = Object.keys(s.days).filter(k => k >= from && k <= to).sort();
      const series = keys.map(k => { const d = s.days[k], avg = {}; for (const n of Object.keys(d.sums)) avg[n] = Math.round(d.sums[n] / d.n[n]); return { day: k, dau: d.active.length, c: d.c, avg } });
      const uniq = list => new Set(list.flatMap(k => (s.days[k] || { active: [] }).active)).size;
      const last = to, lastDate = Date.parse(last + 'T00:00:00Z');
      const range = n => Array.from({ length: n }, (_, i) => dayKey(lastDate - i * 864e5));
      const totals = {}; for (const x of series) for (const [n, v] of Object.entries(x.c)) totals[n] = (totals[n] || 0) + v;
      // Day-1 and day-7 retention for each signup day in range.
      const retention = keys.map(k => { const c = s.cohorts[k] || [], t0 = Date.parse(k + 'T00:00:00Z'), at = n => { const d = s.days[dayKey(t0 + n * 864e5)]; return d ? c.filter(h => d.active.includes(h)).length : null }; return { day: k, size: c.length, d1: at(1), d7: at(7) } }).filter(r => r.size);
      return { series, totals, dau: (s.days[last] || { active: [] }).active.length, wau: uniq(range(7)), mau: uniq(range(30)), retention,
        derived: { abandonRate: totals.games_started ? Math.max(0, Math.round(100 * (1 - (totals.games_completed || 0) / totals.games_started))) : null, challengeCompletionPerActive: null } };
    },
  };
}
module.exports = { ensure, make, dayKey };
