const test = require('node:test'); const assert = require('node:assert/strict'); const P = require('../lib/progression');
const ev = o => Object.assign({ game: 'connect4', won: false, draw: false, humans: 2, bots: 0, friends: 0, ranked: false }, o);
const T0 = Date.parse('2026-10-12T10:00:00Z');

test('daily challenges are stable per player and day, and reset at UTC midnight', () => {
  const a = P.refresh({}, 'u1', {}, 1, T0), b = P.refresh({}, 'u1', {}, 1, T0 + 3600e3);
  assert.deepEqual(a.daily.list.map(x => x.id), b.daily.list.map(x => x.id));
  assert.ok(a.daily.list.length >= 4 && a.daily.list.length <= 5);
  assert.ok(a.daily.list.some(x => x.metric === 'win_mp') && a.daily.list.some(x => x.metric === 'play'));
  const next = P.refresh(a, 'u1', {}, 1, T0 + 14 * 3600e3);
  assert.equal(next.daily.day, '2026-10-13');
  assert.ok(next.daily.list.every(x => x.progress === 0));
});
test('weekly missions: 6 of them, with bonus milestones', () => {
  const p = P.refresh({}, 'u1', {}, 5, T0);
  assert.equal(p.weekly.list.length, 6);
  assert.match(P.claimWeeklyBonus(p, 'b4').error, /Finish 4/);
});
test('difficulty scales targets with level', () => {
  const low = P.genDaily('x', '2026-10-12', {}, 1), high = P.genDaily('x', '2026-10-12', {}, 40);
  const t = l => l.list.find(i => i.metric === 'play').target;
  assert.ok(t(high) > t(low));
  assert.equal(high.list.length, 5);
});
test('win challenges only count wins against people; bot wins do not count', () => {
  const p = P.refresh({}, 'u1', {}, 1, T0), win = p.daily.list.find(x => x.metric === 'win_mp');
  P.applyMatch(p, ev({ won: true, humans: 1, bots: 1 }));
  assert.equal(win.progress, 0);
  P.applyMatch(p, ev({ won: true }));
  assert.equal(win.progress, 1);
});
test('distinct-games challenge counts each game once', () => {
  const p = P.refresh({}, 'u1', {}, 1, T0); const it = { id: 'd:x', metric: 'distinct', target: 3, progress: 0 }; p.daily.list.push(it);
  P.applyMatch(p, ev({ game: 'chess' })); P.applyMatch(p, ev({ game: 'chess' })); P.applyMatch(p, ev({ game: 'uno' }));
  assert.equal(it.progress, 2);
});
test('claims are exactly-once and need completion', () => {
  const p = P.refresh({}, 'u1', {}, 1, T0), it = p.daily.list.find(x => x.metric === 'play');
  assert.match(P.claim(p, it.id).error, /Finish/);
  for (let i = 0; i < it.target; i++) P.applyMatch(p, ev({}));
  const first = P.claim(p, it.id), second = P.claim(p, it.id);
  assert.ok(first.coins > 0 && first.xp > 0);
  assert.equal(second.dup, true); assert.equal(second.coins, 0);
  assert.match(P.claim(p, 'd:nope').error, /not active/);
});
test('completing daily challenges advances the weekly "complete daily challenges" mission', () => {
  const p = P.refresh({}, 'u1', {}, 1, T0); const w = { id: 'w:w_daily', metric: 'daily_done', target: 10, progress: 0 }; p.weekly.list.push(w);
  const it = p.daily.list.find(x => x.metric === 'play');
  for (let i = 0; i < it.target; i++) P.applyMatch(p, ev({}));
  assert.ok(w.progress >= 1); assert.ok(p.counters.dailyDone >= 1);
});
test('login calendar: consecutive days build a streak, same day is a no-op, a long gap resets', () => {
  const p = {}; const day = n => T0 + n * 864e5;
  assert.deepEqual([P.checkIn(p, day(0), 0).coins, P.checkIn(p, day(0) + 3600e3, 0).dup], [10, true]);
  for (let i = 1; i < 7; i++) P.checkIn(p, day(i), 0);
  assert.equal(p.login.streak, 7);
  const r8 = P.checkIn(p, day(7), 0); assert.equal(r8.day, 1); assert.equal(r8.coins, 10); assert.equal(r8.streak, 8);
  P.checkIn(p, day(12), 0); assert.equal(p.login.streak, 1);
});
test('login day 7 pays 150 coins and the exclusive frame', () => {
  const p = {}; let r; for (let i = 0; i < 7; i++) r = P.checkIn(p, T0 + i * 864e5, 0);
  assert.equal(r.coins, 150); assert.equal(r.item, 'frame_streak'); assert.deepEqual(r.badges, [7]);
});
test('one missed day is forgiven once a week (grace)', () => {
  const p = {}; P.checkIn(p, T0, 0); const r = P.checkIn(p, T0 + 2 * 864e5, 0);
  assert.equal(r.grace, true); assert.equal(r.streak, 2);
  const r2 = P.checkIn(p, T0 + 4 * 864e5, 0); assert.equal(r2.streak, 1);
});
test('time zone can not be switched to claim twice in one day', () => {
  const p = {}; P.checkIn(p, T0, 0); // UTC 10:00
  const again = P.checkIn(p, T0 + 60e3, -840); // pretend to be UTC+14 a minute later
  assert.equal(again.dup, true);
});
test('mastery levels and milestone rewards are given once', () => {
  assert.equal(P.masteryLevel(0).level, 1);
  const xp10 = Array.from({ length: 9 }, (_, i) => P.masteryXpFor(i + 1)).reduce((a, b) => a + b, 0);
  assert.equal(P.masteryLevel(xp10).level, 10);
  const p = {}; const r = P.masteryRewards(p, 'chess', xp10);
  assert.deepEqual(r.map(x => x.level), [5, 10]);
  assert.deepEqual(r[1].items, ['mt_chess_10']);
  assert.equal(P.masteryRewards(p, 'chess', xp10).length, 0);
  assert.equal(P.masteryItem('mt_chess_10').text, '♟️ Chess Adept');
  assert.equal(P.masteryItem('mt_nope_10'), null);
});
test('there are at least 100 achievements and they unlock once', () => {
  assert.ok(P.ACH.length >= 100, 'only ' + P.ACH.length);
  assert.equal(new Set(P.ACH.map(a => a.id)).size, P.ACH.length);
  const p = {}, ctx = { career: { played: { chess: 1 }, won: { chess: 1 }, bestStreak: 1, level: 1 } };
  const first = P.checkAchievements(p, ctx).map(a => a.id);
  assert.ok(first.includes('first_win') && first.includes('chess_win') && first.includes('chess_play'));
  assert.equal(P.checkAchievements(p, ctx).length, 0);
  const list = P.achievementList(p, ctx); assert.equal(list.find(a => a.id === 'chess_pro').progress, 1);
});
