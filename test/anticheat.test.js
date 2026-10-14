const test = require('node:test');
const assert = require('node:assert/strict');
const AC = require('../lib/anticheat');

test('results that end faster than the game allows are rejected while the losers are still here', () => {
  const now = 1e12, base = { game: 'chess', now, players: ['h', 'g'], winners: ['h'], host: 'h', actions: { g: 3 } };
  assert.deepEqual(AC.checkResult({ ...base, since: now - 1000 }), { ok: false, reason: 'too-fast', seconds: 1, min: AC.minSeconds('chess') });
  assert.equal(AC.checkResult({ ...base, since: now - 60e3 }).ok, true);
  // The loser left: a quick win by forfeit is fine.
  assert.equal(AC.checkResult({ ...base, since: now - 1000, online: id => id !== 'g' }).ok, true);
  // Solo games against bots are checked too, with their own reason.
  assert.equal(AC.checkResult({ game: 'world-monopoly', now, since: now - 5000, players: ['h'], winners: ['h'], host: 'h' }).reason, 'too-fast-solo');
  // No start time (a room restored after a restart): nothing to compare, so it passes.
  assert.equal(AC.checkResult({ ...base, since: null }).ok, true);
});

test('a host win where the opponent never moved is marked suspect in turn games only', () => {
  const now = 1e12, base = { now, since: now - 120e3, players: ['h', 'g'], winners: ['h'], host: 'h' };
  assert.deepEqual(AC.checkResult({ ...base, game: 'connect4', actions: {} }), { ok: true, suspect: 'no-opponent-moves', idle: ['g'] });
  assert.equal(AC.checkResult({ ...base, game: 'connect4', actions: { g: 4 } }).suspect, undefined);
  assert.equal(AC.checkResult({ ...base, game: 'connect4', actions: {}, winners: ['g'] }).suspect, undefined);
  assert.equal(AC.checkResult({ ...base, game: 'eight-ball', actions: {} }).suspect, undefined); // a break-and-run is legal
  assert.equal(AC.checkResult({ ...base, game: 'connect4', actions: {}, online: id => id !== 'g' }).suspect, undefined);
});

test('strikes add up to a hold; the same incident counts once; admins can clear', () => {
  const s = {}, t0 = 1e12;
  assert.equal(AC.strike(s, 'u', 'too-fast', 'm1', t0).score, 2);
  assert.equal(AC.strike(s, 'u', 'too-fast', 'm1', t0).score, 2);
  AC.strike(s, 'u', 'too-fast', 'm2', t0);
  const r = AC.strike(s, 'u', 'too-fast', 'm3', t0);
  assert.equal(r.score, 6); assert.equal(r.newlyHeld, true); assert.equal(AC.isHeld(s, 'u'), true);
  AC.clear(s, 'u', 'admin', t0 + 1);
  assert.equal(AC.isHeld(s, 'u'), false); assert.equal(AC.score(s, 'u', t0 + 1), 0);
  assert.ok(AC.view(s, 'u', t0 + 1).strikes.every(x => x.forgiven));
  // Strikes expire after the window.
  AC.strike(s, 'v', 'disputed', 'x', t0); assert.equal(AC.score(s, 'v', t0 + AC.WINDOW + 1), 0);
  AC.hold(s, 'w', 'admin', t0); assert.equal(AC.isHeld(s, 'w'), true);
});

test('action floods are dropped per socket', () => {
  const ws = {}, t = 1e12;
  for (let i = 0; i < AC.ACTION_MAX; i++) assert.equal(AC.allowAction(ws, t), true);
  assert.equal(AC.allowAction(ws, t + 10), false);
  assert.equal(AC.allowAction(ws, t + AC.ACTION_WINDOW + 1), true);
});

test('network keys are keyed hashes: stable, distinct and never the address itself', () => {
  const a = AC.netKey('203.0.113.7'), b = AC.netKey('203.0.113.7'), c = AC.netKey('198.51.100.2');
  assert.equal(a, b); assert.notEqual(a, c); assert.ok(!a.includes('203')); assert.equal(AC.netKey(null), null);
  const req = (remote, headers = {}) => ({ socket: { remoteAddress: remote }, headers });
  assert.equal(AC.ipOf(req('127.0.0.1', { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '10.0.0.1' })), '203.0.113.7');
  assert.equal(AC.ipOf(req('::1', { 'x-forwarded-for': '198.51.100.2, 10.0.0.1' })), '198.51.100.2');
  assert.equal(AC.ipOf(req('127.0.0.1')), null);
  // Headers are only trusted from the local proxy.
  assert.equal(AC.ipOf(req('198.51.100.9', { 'cf-connecting-ip': '1.1.1.1' })), '198.51.100.9');
  assert.equal(AC.sameNetwork(new Set([a]), new Set([b])), true); assert.equal(AC.sameNetwork(new Set([a]), new Set([c])), false);
});
