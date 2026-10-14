// Anti-cheat: plausibility checks on reported results, a trust score per player built from strikes,
// a rate limit on game actions, and same-network detection. Raw IP addresses are never stored:
// sockets keep only a keyed hash, and the key is random for each server run.
const crypto = require('crypto');

// The fastest a real game (or one round of it) can finish, in seconds. A result reported sooner
// while every loser is still in the room is not counted.
const MIN_SECONDS = {
  blackjack: 2, 'three-card': 2, holdem: 4, trivia: 10, darts: 15, 'eight-ball': 8, minigolf: 15, ludo: 25, uno: 15,
  'draw-guess': 20, 'world-monopoly': 45, 'block-baron': 45, connect4: 5, battleship: 15, codewords: 20, yahtzee: 30,
  chess: 5, checkers: 10, 'dots-boxes': 10, 'twenty-questions': 10, knockout: 5, tanks: 8, shuffleboard: 8, mancala: 6,
};
const DEFAULT_MIN = 3;
// ANTICHEAT_MIN_SCALE (tests only) scales these times; 0 turns the speed check off.
const SCALE = process.env.ANTICHEAT_MIN_SCALE !== undefined ? Math.max(0, Number(process.env.ANTICHEAT_MIN_SCALE) || 0) : 1;
const minSeconds = game => (MIN_SECONDS[game] ?? DEFAULT_MIN) * SCALE;
// Two-player turn games where the loser must make at least one move before the game can end.
const LOSER_MUST_MOVE = new Set(['chess', 'checkers', 'connect4', 'battleship', 'dots-boxes', 'mancala', 'yahtzee', 'darts']);

// Checks one reported result. since: when the game (or the previous round) started.
function checkResult({ game, since, now = Date.now(), players, winners, host, actions = {}, online = () => true }) {
  const losers = players.filter(id => !winners.includes(id)), seconds = (now - (since || now)) / 1000;
  const losersHere = losers.every(online);
  if (since && losersHere && seconds < minSeconds(game)) return { ok: false, reason: players.length > 1 ? 'too-fast' : 'too-fast-solo', seconds: Math.round(seconds * 10) / 10, min: minSeconds(game) };
  // The host won and an opponent who is still here never moved: the host's browser decided this alone.
  if (players.length === 2 && LOSER_MUST_MOVE.has(game) && winners.length === 1 && winners[0] === host) {
    const idle = losers.filter(id => id !== host && online(id) && !(actions[id] > 0));
    if (idle.length) return { ok: true, suspect: 'no-opponent-moves', idle };
  }
  return { ok: true };
}

// ---- Trust ----
// Each strike adds points; points older than WINDOW stop counting. At HOLD_AT points a player's
// rewards and ranked play pause until an admin reviews them.
const WEIGHTS = { 'disputed-host': 3, 'too-fast': 2, 'too-fast-solo': 1, 'no-opponent-moves': 1, 'action-flood': 1, 'same-network-ranked': 1, 'result-rate': 2 };
const WINDOW = 30 * 864e5, HOLD_AT = 6;
const ensure = s => (s.trust = s.trust || {});
const entry = (s, uid) => { const t = ensure(s); return t[uid] || (t[uid] = { strikes: [], held: false }) };
function score(s, uid, now = Date.now()) { const e = ensure(s)[uid]; if (!e) return 0; return e.strikes.filter(x => now - x.at < WINDOW && !(e.clearedAt && x.at <= e.clearedAt)).reduce((n, x) => n + x.pts, 0) }
function strike(s, uid, kind, ref, now = Date.now()) {
  const e = entry(s, uid), pts = WEIGHTS[kind] || 1;
  // The same incident counts once.
  if (ref && e.strikes.some(x => x.kind === kind && x.ref === ref)) return { score: score(s, uid, now), held: e.held, newlyHeld: false };
  e.strikes.push({ kind, ref: ref ? String(ref).slice(0, 80) : null, pts, at: now }); e.strikes = e.strikes.filter(x => now - x.at < WINDOW).slice(-100);
  const sc = score(s, uid, now); let newlyHeld = false;
  if (!e.held && sc >= HOLD_AT) { e.held = true; e.heldAt = now; e.heldBy = 'auto'; newlyHeld = true }
  return { score: sc, held: e.held, newlyHeld };
}
const isHeld = (s, uid) => !!(ensure(s)[uid] && ensure(s)[uid].held);
// Admin: release a hold and forgive every strike so far.
function clear(s, uid, by, now = Date.now()) { const e = entry(s, uid); e.held = false; e.clearedAt = now; e.clearedBy = by; return e }
function hold(s, uid, by, now = Date.now()) { const e = entry(s, uid); e.held = true; e.heldAt = now; e.heldBy = by; return e }
function view(s, uid, now = Date.now()) { const e = ensure(s)[uid]; return { score: score(s, uid, now), held: !!(e && e.held), heldAt: e && e.heldAt || null, heldBy: e && e.heldBy || null, holdAt: HOLD_AT, strikes: e ? e.strikes.filter(x => now - x.at < WINDOW).slice(-20).reverse().map(x => Object.assign({ forgiven: !!(e.clearedAt && x.at <= e.clearedAt) }, x)) : [] } }

// ---- Action rate limit: a sliding window per socket ----
const ACTION_MAX = 60, ACTION_WINDOW = 2000;
function allowAction(ws, now = Date.now()) {
  const t = ws.actTimes || (ws.actTimes = []);
  while (t.length && now - t[0] > ACTION_WINDOW) t.shift();
  if (t.length >= ACTION_MAX) return false;
  t.push(now); return true;
}

// ---- Same network ----
const NET_KEY = crypto.randomBytes(32);
const LOOPBACK = /^(::1|127\.|::ffff:127\.)/;
// The visitor's address: from Cloudflare or nginx when the request came through them, else the socket.
function ipOf(req) {
  const remote = (req.socket && req.socket.remoteAddress) || '';
  // A local connection without proxy headers has no real address to compare (local testing).
  if (LOOPBACK.test(remote)) { const h = req.headers || {}; const v = h['cf-connecting-ip'] || h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0]; return v ? String(v).trim() : null }
  return remote.replace(/^::ffff:/, '');
}
const netKey = ip => ip ? crypto.createHmac('sha256', NET_KEY).update(String(ip)).digest('hex').slice(0, 16) : null;
// True when any socket of a shares a network with any socket of b.
const sameNetwork = (netsA, netsB) => [...netsA].some(n => n && netsB.has(n));

module.exports = { MIN_SECONDS, minSeconds, LOSER_MUST_MOVE, checkResult, WEIGHTS, WINDOW, HOLD_AT, score, strike, isHeld, clear, hold, view, ACTION_MAX, ACTION_WINDOW, allowAction, ipOf, netKey, sameNetwork };
