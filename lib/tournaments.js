'use strict';
// Tournaments: single elimination, double elimination, round robin and Swiss.
// Brackets are built on the server; results come only from verified match results (or forfeits the
// server decides, or an admin ruling on a dispute). Rewards are coins, XP, cosmetics and trophies only.
const crypto = require('crypto');
const FORMATS = ['single', 'double', 'roundrobin', 'swiss'];
const SIZES = [4, 8, 16, 32, 64];
const BYE = 'BYE';

function ensure(s) { s = s || {}; return Object.assign(s, { list: s.list || {}, seq: s.seq || 0 }) }
const nextPow2 = n => { let p = 2; while (p < n) p *= 2; return p };
// Standard bracket order so top seeds meet last: 1v8, 4v5, 2v7, 3v6 for 8.
function seedOrder(size) { let o = [1]; while (o.length < size) { const n = o.length * 2; o = o.flatMap(x => [x, n + 1 - x]) } return o }

function create(s, by, x, official) {
  const format = FORMATS.includes(x.format) ? x.format : 'single';
  let size = Number(x.size); if (!SIZES.includes(size)) size = 8;
  if (format === 'roundrobin') size = Math.min(size, 8);
  const name = String(x.name || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (name.length < 3) return { error: 'Give the tournament a name (3+ characters).' };
  const startsAt = Math.max(Date.now() + 60e3, Number(x.startsAt) || Date.now() + 15 * 60e3);
  const id = 't' + (++s.seq).toString(36) + crypto.randomBytes(3).toString('hex');
  const t = { id, name, game: x.game, format, size, official: !!official, createdBy: by, created: Date.now(), startsAt, checkinMinutes: Math.max(0, Math.min(60, Number(x.checkinMinutes ?? 10))),
    status: 'registration', players: [], checked: {}, seeds: [], matches: {}, rounds: [], results: [], showMinutes: 5, log: [] };
  s.list[id] = t; return { ok: true, t };
}
const phase = (t, now = Date.now()) => t.status === 'registration' && now >= t.startsAt - t.checkinMinutes * 60e3 ? 'checkin' : t.status;
function register(t, uid, on, now = Date.now()) {
  const ph = phase(t, now);
  if (!['registration', 'checkin'].includes(ph)) return { error: 'Registration is closed.' };
  if (on) { if (t.players.includes(uid)) return { ok: true, dup: true }; if (t.players.length >= t.size) return { error: 'The tournament is full.' }; t.players.push(uid); return { ok: true } }
  t.players = t.players.filter(x => x !== uid); delete t.checked[uid]; return { ok: true };
}
function checkIn(t, uid, now = Date.now()) {
  if (!t.players.includes(uid)) return { error: 'Register first.' };
  if (phase(t, now) !== 'checkin') return { error: 'Check-in opens ' + t.checkinMinutes + ' minutes before the start.' };
  t.checked[uid] = now; return { ok: true };
}

// ---- Bracket building ----
function newMatch(t, m) { const id = 'm' + (Object.keys(t.matches).length + 1); t.matches[id] = Object.assign({ id, a: null, b: null, winner: null, loser: null, status: 'pending', room: null, to: {} }, m); return t.matches[id] }
function buildSingle(t, seeds) {
  const S = nextPow2(seeds.length), order = seedOrder(S), k = Math.log2(S), rounds = [];
  for (let r = 1; r <= k; r++) { const list = []; for (let i = 0; i < S / 2 ** r; i++) list.push(newMatch(t, { round: r, bracket: 'W', slot: i }).id); rounds.push(list) }
  for (let r = 0; r < k - 1; r++) rounds[r].forEach((id, i) => t.matches[id].to.win = [rounds[r + 1][i >> 1], i % 2 ? 'b' : 'a']);
  rounds[0].forEach((id, i) => { const m = t.matches[id]; m.a = seeds[order[2 * i] - 1] || BYE; m.b = seeds[order[2 * i + 1] - 1] || BYE });
  return rounds;
}
function buildDouble(t, seeds) {
  const W = buildSingle(t, seeds), k = W.length, L = [];
  for (let l = 1; l <= 2 * (k - 1); l++) {
    const count = l === 1 ? W[0].length / 2 : l % 2 === 0 ? W[l / 2].length : L[l - 2].length / 2, list = [];
    for (let i = 0; i < count; i++) list.push(newMatch(t, { round: l, bracket: 'L', slot: i }).id);
    L.push(list);
  }
  // Winners-bracket losers drop into the losers bracket.
  W[0].forEach((id, i) => t.matches[id].to.lose = [L[0][i >> 1], i % 2 ? 'b' : 'a']);
  for (let j = 1; j < k; j++) W[j].forEach((id, i) => t.matches[id].to.lose = [L[2 * j - 1][i], 'b']);
  for (let l = 0; l < L.length - 1; l++) L[l].forEach((id, i) => { const nextIsEven = (l + 2) % 2 === 0; t.matches[id].to.win = nextIsEven ? [L[l + 1][i], 'a'] : [L[l + 1][i >> 1], i % 2 ? 'b' : 'a'] });
  const gf = newMatch(t, { round: 1, bracket: 'GF', slot: 0 });
  t.matches[W[k - 1][0]].to.win = [gf.id, 'a'];
  if (L.length) t.matches[L[L.length - 1][0]].to.win = [gf.id, 'b']; else t.matches[W[k - 1][0]].to.lose = [gf.id, 'b'];
  return [...W, ...L, [gf.id]];
}
// Circle method: every player meets every other once.
function buildRoundRobin(t, seeds) {
  const ps = seeds.slice(); if (ps.length % 2) ps.push(BYE);
  const n = ps.length, rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const list = [];
    for (let i = 0; i < n / 2; i++) { const a = ps[i], b = ps[n - 1 - i]; if (a !== BYE && b !== BYE) list.push(newMatch(t, { round: r + 1, bracket: 'RR', slot: i, a, b }).id) }
    rounds.push(list); ps.splice(1, 0, ps.pop());
  }
  return rounds;
}
const swissRounds = n => Math.max(1, Math.ceil(Math.log2(n)));
function points(t) {
  const p = Object.fromEntries(t.seeds.map(id => [id, 0]));
  for (const m of Object.values(t.matches)) if (m.status === 'done') {
    if (m.winner && m.winner !== BYE && p[m.winner] !== undefined) p[m.winner] += 3;
    if (m.draw) { if (p[m.a] !== undefined) p[m.a] += 1; if (p[m.b] !== undefined) p[m.b] += 1 }
  }
  return p;
}
function met(t, a, b) { return Object.values(t.matches).some(m => (m.a === a && m.b === b) || (m.a === b && m.b === a)) }
// Swiss: pair players with equal scores, avoiding rematches; the odd one out gets a bye (a win).
function swissPair(t, round) {
  const pts = points(t), list = t.seeds.slice().sort((a, b) => pts[b] - pts[a] || t.seeds.indexOf(a) - t.seeds.indexOf(b)), ids = [];
  let bye = null;
  if (list.length % 2) { for (let i = list.length - 1; i >= 0; i--) if (!Object.values(t.matches).some(m => m.a === list[i] && m.b === BYE)) { bye = list.splice(i, 1)[0]; break } if (!bye) bye = list.pop() }
  while (list.length) {
    const a = list.shift(); let j = list.findIndex(b => !met(t, a, b)); if (j < 0) j = 0;
    const b = list.splice(j, 1)[0]; ids.push(newMatch(t, { round, bracket: 'S', slot: ids.length, a, b }).id);
  }
  if (bye) { const m = newMatch(t, { round, bracket: 'S', slot: ids.length, a: bye, b: BYE }); ids.push(m.id) }
  return ids;
}

// Start: checked-in players are seeded (by rating when given) and the bracket is built.
function start(t, ratingOf = () => 1500, now = Date.now()) {
  if (!['registration', 'checkin'].includes(t.status)) return { error: 'Already started.' };
  const ready = t.players.filter(id => t.checked[id] || t.checkinMinutes === 0);
  if (ready.length < 2) { t.status = 'cancelled'; t.log.push({ at: now, text: 'Cancelled: not enough checked-in players' }); return { ok: true, cancelled: true } }
  t.seeds = ready.sort((a, b) => ratingOf(b) - ratingOf(a));
  t.status = 'running'; t.started = now;
  t.rounds = t.format === 'double' ? buildDouble(t, t.seeds) : t.format === 'roundrobin' ? buildRoundRobin(t, t.seeds) : t.format === 'swiss' ? [swissPair(t, 1)] : buildSingle(t, t.seeds);
  t.log.push({ at: now, text: 'Started with ' + ready.length + ' players' });
  return { ok: true, ready: resolve(t, now) };
}
// Fill byes and decide which matches can be played now. Returns matches that just became ready.
function resolve(t, now = Date.now()) {
  const ready = [];
  for (let changed = true; changed;) {
    changed = false;
    for (const m of Object.values(t.matches)) {
      if (m.status !== 'pending' || !m.a || !m.b) continue;
      if (m.a === BYE || m.b === BYE) { finish(t, m, m.a === BYE ? m.b : m.a, null, now, true); changed = true; continue }
      m.status = 'ready'; m.readyAt = now; ready.push(m);
    }
  }
  if (t.format === 'swiss' && t.status === 'running') {
    const last = t.rounds[t.rounds.length - 1];
    if (last.every(id => t.matches[id].status === 'done') && t.rounds.length < swissRounds(t.seeds.length)) { t.rounds.push(swissPair(t, t.rounds.length + 1)); return ready.concat(resolve(t, now)) }
  }
  checkDone(t, now);
  return ready;
}
function place(t, m, uid, side) { if (!m) return; m[side] = uid }
function finish(t, m, winner, loser, now, bye) {
  m.winner = winner; m.loser = loser || BYE; m.status = 'done'; m.doneAt = now; if (bye) m.bye = true;
  if (m.to.win) place(t, t.matches[m.to.win[0]], winner, m.to.win[1]);
  if (m.to.lose) place(t, t.matches[m.to.lose[0]], loser || BYE, m.to.lose[1]);
}
// A verified result for a match. Draws replay in knockout formats and score a point each otherwise.
function report(t, matchId, winner, now = Date.now(), opts = {}) {
  const m = t.matches[matchId];
  if (!m || !['ready', 'live'].includes(m.status)) return { error: 'That match is not being played.' };
  if (winner && ![m.a, m.b].includes(winner)) return { error: 'That player is not in this match.' };
  if (!winner) {
    if (['RR', 'S'].includes(m.bracket)) { m.status = 'done'; m.draw = true; m.doneAt = now; return { ok: true, draw: true, ready: resolve(t, now) } }
    m.status = 'ready'; m.room = null; m.readyAt = now; m.replays = (m.replays || 0) + 1; return { ok: true, replay: true, ready: [m] };
  }
  if (opts.forfeit) m.forfeit = opts.forfeit;
  if (opts.admin) m.ruledBy = opts.admin;
  finish(t, m, winner, winner === m.a ? m.b : m.a, now);
  t.log.push({ at: now, text: 'Match ' + m.id + ' decided' + (opts.forfeit ? ' by forfeit' : opts.admin ? ' by an admin' : '') });
  return { ok: true, ready: resolve(t, now) };
}
// No-shows: a player who hasn't joined the match room within the limit forfeits.
// present(uid) tells whether a player is in the match room.
function noShows(t, present, now = Date.now()) {
  const out = [];
  for (const m of Object.values(t.matches)) {
    if (m.status !== 'ready' || now - m.readyAt < t.showMinutes * 60e3) continue;
    const pa = present(m.a, m), pb = present(m.b, m);
    if (pa && pb) continue;
    const winner = pa ? m.a : pb ? m.b : (t.seeds.indexOf(m.a) <= t.seeds.indexOf(m.b) ? m.a : m.b);
    out.push({ match: m, winner, result: report(t, m.id, winner, now, { forfeit: pa || pb ? 'no-show' : 'both-absent' }) });
  }
  return out;
}
function standings(t) {
  if (['RR', 'S'].includes((Object.values(t.matches)[0] || {}).bracket)) { const p = points(t); return t.seeds.slice().sort((a, b) => p[b] - p[a] || t.seeds.indexOf(a) - t.seeds.indexOf(b)).map((id, i) => ({ id, place: i + 1, points: p[id] })) }
  const all = Object.values(t.matches), fin = all.find(m => m.bracket === 'GF') || all.filter(m => m.bracket === 'W').sort((a, b) => b.round - a.round)[0];
  if (!fin || fin.status !== 'done') return [];
  const out = [{ id: fin.winner, place: 1 }, { id: fin.loser, place: 2 }];
  // Third: losers-bracket final loser (double) or both semi-final losers (single).
  if (t.format === 'double') { const lf = all.filter(m => m.bracket === 'L').sort((a, b) => b.round - a.round)[0]; if (lf && lf.loser && lf.loser !== BYE) out.push({ id: lf.loser, place: 3 }) }
  else for (const m of all.filter(m => m.bracket === 'W' && m.round === fin.round - 1)) if (m.loser && m.loser !== BYE) out.push({ id: m.loser, place: 3 });
  return out.filter(x => x.id && x.id !== BYE);
}
function checkDone(t, now) {
  if (t.status !== 'running') return;
  const all = Object.values(t.matches);
  const doneSwiss = t.format === 'swiss' ? t.rounds.length >= swissRounds(t.seeds.length) && all.every(m => m.status === 'done') : true;
  if (all.length && all.every(m => m.status === 'done') && doneSwiss) { t.status = 'finished'; t.finished = now; t.results = standings(t); t.log.push({ at: now, text: 'Finished' }) }
}
// Rewards by final place. Official tournaments pay coins and cosmetics; community ones give trophies only.
function rewardsFor(t, placeN) {
  const base = t.official ? { 1: { coins: 200, xp: 500, item: 'title_champion', season: 500 }, 2: { coins: 100, xp: 300, season: 300 }, 3: { coins: 50, xp: 200, season: 200 } } : { 1: { xp: 150, season: 150 }, 2: { xp: 100, season: 100 }, 3: { xp: 60, season: 60 } };
  return base[placeN] || (t.official ? { coins: 10, xp: 80, season: 80 } : { xp: 30, season: 30 });
}
module.exports = { FORMATS, SIZES, BYE, ensure, seedOrder, nextPow2, create, phase, register, checkIn, start, resolve, report, noShows, standings, rewardsFor, swissRounds };
