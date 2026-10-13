const test = require('node:test'); const assert = require('node:assert/strict'); const R = require('../lib/rating'); const MM = require('../lib/matchmaking');
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, a + ' vs ' + b);

test('Glicko-2 matches the worked example in Glickman (2012)', () => {
  // Player 1500/200/0.06 vs 1400/30 (win), 1550/100 (loss), 1700/300 (loss) → 1464.06 / 151.52 / 0.05999
  const out = R.update({ r: 1500, rd: 200, vol: 0.06 }, [{ r: 1400, rd: 30, score: 1 }, { r: 1550, rd: 100, score: 0 }, { r: 1700, rd: 300, score: 0 }]);
  near(out.r, 1464.06, 0.1); near(out.rd, 151.52, 0.1); near(out.vol, 0.05999, 0.0001);
});
test('a win against an equal player raises rating; the loser drops by the same amount when rd is equal', () => {
  const res = R.rateMatch([{ ids: ['a'], place: 1 }, { ids: ['b'], place: 2 }], {});
  assert.ok(res.a.delta > 0); assert.ok(res.b.delta < 0); near(res.a.delta, -res.b.delta, 1);
  assert.equal(res.a.after.wins, 1); assert.equal(res.b.after.losses, 1);
});
test('upsets move ratings more than expected results', () => {
  const profiles = { hi: Object.assign(R.DEFAULT(), { r: 1900, rd: 80 }), lo: Object.assign(R.DEFAULT(), { r: 1300, rd: 80 }) };
  const expected = R.rateMatch([{ ids: ['hi'], place: 1 }, { ids: ['lo'], place: 2 }], profiles);
  const upset = R.rateMatch([{ ids: ['lo'], place: 1 }, { ids: ['hi'], place: 2 }], profiles);
  assert.ok(upset.lo.delta > expected.hi.delta * 3);
});
test('draws count as half a win', () => {
  const res = R.rateMatch([{ ids: ['a'], place: 1 }, { ids: ['b'], place: 1 }], { a: Object.assign(R.DEFAULT(), { r: 1600, rd: 100 }), b: Object.assign(R.DEFAULT(), { r: 1400, rd: 100 }) });
  assert.ok(res.a.delta < 0 && res.b.delta > 0); assert.equal(res.a.after.draws, 1);
});
test('team games use the other team\'s average', () => {
  const res = R.rateMatch([{ ids: ['a', 'b'], place: 1 }, { ids: ['c', 'd'], place: 2 }], {});
  for (const id of ['a', 'b']) assert.ok(res[id].delta > 0);
  for (const id of ['c', 'd']) assert.ok(res[id].delta < 0);
});
test('anti-farming weight 0 leaves the rating unchanged', () => {
  const res = R.rateMatch([{ ids: ['a'], place: 1 }, { ids: ['b'], place: 2 }], {}, { a: 0, b: 0 });
  assert.equal(res.a.delta, 0); assert.equal(res.b.delta, 0);
});
test('inactivity raises rd, season reset pulls toward 1500', () => {
  const p = Object.assign(R.DEFAULT(), { r: 2000, rd: 60, last: Date.now() - 20 * 7 * 864e5 });
  assert.ok(R.decay(p).rd > 60);
  const s = R.seasonReset(p); assert.equal(s.r, 1750); assert.ok(s.rd >= 200);
});
test('divisions: placement first, then Bronze III … Champion', () => {
  assert.equal(R.division({ r: 1500, games: 2 }).placement, true);
  assert.equal(R.division({ r: 850, games: 9 }).label, 'Bronze III');
  assert.equal(R.division({ r: 1199, games: 9 }).label, 'Bronze I');
  assert.equal(R.division({ r: 1450, games: 9 }).label, 'Gold III');
  assert.equal(R.division({ r: 2500, games: 9 }).label, 'Champion');
});
test('matchmaking pairs close ratings first and widens the window over time', () => {
  const q = MM.create({ base: 100, perSec: 10 }), t = 1e6;
  q.join({ uid: 'a', game: 'chess', r: 1500, rd: 50 }, t);
  q.join({ uid: 'b', game: 'chess', r: 1900, rd: 50 }, t);
  q.join({ uid: 'c', game: 'chess', r: 1560, rd: 50 }, t);
  q.join({ uid: 'd', game: 'uno', r: 1500, rd: 50 }, t);
  const m1 = q.tick(t + 1000).made;
  assert.equal(m1.length, 1); assert.deepEqual([m1[0].a.uid, m1[0].b.uid].sort(), ['a', 'c']);
  q.join({ uid: 'e', game: 'chess', r: 1500, rd: 50 }, t);
  assert.equal(q.tick(t + 2000).made.length, 0); // 400 apart: too far for now
  assert.equal(q.tick(t + 40000).made.length, 1); // window has grown
});
test('matchmaking keeps one entry per player and supports cancel and timeout', () => {
  const q = MM.create({ timeout: 5000 });
  q.join({ uid: 'a', game: 'chess', r: 1500, rd: 50 }, 0); q.join({ uid: 'a', game: 'chess', r: 1500, rd: 50 }, 10);
  assert.equal(q.queue.size, 1); assert.equal(q.get('a').at, 0);
  q.join({ uid: 'b', game: 'chess', r: 1500, rd: 50 }, 0); q.leave('b');
  assert.equal(q.tick(10).made.length, 0);
  assert.equal(q.tick(6000).expired.length, 1); assert.equal(q.queue.size, 0);
});
test('matchmaking avoids an instant rematch when someone else is available', () => {
  const q = MM.create(); q.join({ uid: 'a', game: 'chess', r: 1500, rd: 50, recent: ['b'] }, 0); q.join({ uid: 'b', game: 'chess', r: 1500, rd: 50 }, 0); q.join({ uid: 'c', game: 'chess', r: 1540, rd: 50 }, 0);
  const m = q.tick(100).made[0]; assert.deepEqual([m.a.uid, m.b.uid].sort(), ['a', 'c']);
});
