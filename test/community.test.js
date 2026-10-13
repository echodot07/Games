const test = require('node:test'); const assert = require('node:assert/strict'); const C = require('../lib/clans'); const Pa = require('../lib/parties'); const Mo = require('../lib/moderation'); const T = require('../lib/tournaments'); const A = require('../lib/admin');

test('clans: unique tags and names, roles and permissions', () => {
  const s = C.ensure({});
  assert.ok(C.create(s, 'a', { name: 'Night Owls', tag: 'owl' }).ok);
  assert.match(C.create(s, 'b', { name: 'Other', tag: 'OWL' }).error, /tag is taken/);
  assert.match(C.create(s, 'a', { name: 'Second', tag: 'SEC' }).error, /Leave/);
  const c = C.clanOf(s, 'a');
  assert.ok(C.join(s, 'b', c.id, 'Bob').ok);
  assert.match(C.invite(s, 'b', 'x').error, /officers/);
  assert.ok(C.setRole(s, 'a', 'b', 'officer').ok);
  assert.ok(C.invite(s, 'b', 'x').ok);
  assert.match(C.kick(s, 'b', 'a').error, /below your role/);
  assert.ok(C.kick(s, 'a', 'b').ok); assert.equal(C.clanOf(s, 'b'), null);
});
test('closed clans take join requests; leaving as leader passes leadership on', () => {
  const s = C.ensure({}); C.create(s, 'a', { name: 'Closed Club', tag: 'CC', open: false }); const c = C.clanOf(s, 'a');
  assert.ok(C.join(s, 'b', c.id).requested);
  assert.ok(C.answerRequest(s, 'a', 'b', true).ok); assert.equal(C.roleOf(c, 'b'), 'member');
  C.leave(s, 'a'); assert.equal(c.leader, 'b'); assert.equal(C.roleOf(c, 'b'), 'leader');
  assert.ok(C.leave(s, 'b').disbanded);
});
test('clan XP from verified matches is capped per member per day', () => {
  const s = C.ensure({}); C.create(s, 'a', { name: 'Grinders', tag: 'GR' });
  let total = 0; for (let i = 0; i < 20; i++) { const r = C.addMatch(s, 'a', { won: true, humans: 2 }); total += r ? r.xp : 0 }
  assert.equal(total, 60);
});
test('clan wars: opted-in clans are paired and settled from verified wins', () => {
  const s = C.ensure({}); const now = Date.parse('2026-10-12T10:00:00Z');
  for (const [u, v, n, t] of [['a', 'a2', 'Alpha', 'AA'], ['b', 'b2', 'Bravo', 'BB']]) { C.create(s, u, { name: n, tag: t }); C.join(s, v, C.clanOf(s, u).id) }
  C.settleWars(s, now); const wk = Object.keys(s.wars)[0]; assert.equal(s.wars[wk].pairs.length, 1);
  C.addMatch(s, 'a', { won: true, humans: 2 }, now); C.addMatch(s, 'a2', { won: true, humans: 2 }, now); C.addMatch(s, 'b', { won: true, humans: 2 }, now);
  const winners = C.settleWars(s, now + 8 * 864e5);
  assert.deepEqual(winners, [C.clanOf(s, 'a').id]); assert.equal(C.clanOf(s, 'a').warWins, 1);
});
test('parties: invites, codes, ready checks, leader handover', () => {
  const s = Pa.ensure({}); const p = Pa.create(s, 'a').party;
  assert.match(Pa.join(s, 'b', p.code, false).error, /invite/);
  Pa.invite(s, 'a', 'b'); assert.ok(Pa.join(s, 'b', p.code, false).ok);
  assert.equal(Pa.allReady(p), false); Pa.setReady(s, 'b', true); assert.equal(Pa.allReady(p), true);
  assert.match(Pa.setGame(s, 'b', 'chess', () => true).error, /leader/);
  Pa.leave(s, 'a'); assert.equal(p.leader, 'b');
  for (const u of ['c', 'd', 'e', 'f', 'g', 'h', 'i']) { Pa.invite(s, 'b', u); Pa.join(s, u, p.code, false) }
  assert.equal(p.members.length, 8); Pa.invite(s, 'b', 'z'); assert.match(Pa.join(s, 'z', p.code, false).error, /full/);
});
test('moderation: chat filter masks words, blocks links and repeats', () => {
  assert.equal(Mo.filterChat('what the fuck').text, 'what the f***');
  assert.equal(Mo.filterChat('sh1t happens').text, 's*** happens');
  assert.equal(Mo.filterChat('class assignment').text, 'class assignment');
  assert.ok(Mo.filterChat('join https://evil.example').error);
  assert.ok(Mo.filterChat('hi', ['hi', 'hi']).error);
});
test('moderation: blocks stop invites; privacy settings; report dedupe and limits', () => {
  const s = Mo.ensure({});
  assert.equal(Mo.mayInvite(s, 'a', 'b', false), true);
  Mo.setPrivacy(s, 'b', { invites: 'friends' }); assert.equal(Mo.mayInvite(s, 'a', 'b', false), false); assert.equal(Mo.mayInvite(s, 'a', 'b', true), true);
  Mo.block(s, 'b', 'a', true); assert.equal(Mo.mayInvite(s, 'a', 'b', true), false);
  assert.ok(Mo.report(s, 'a', 'b', 'spam', 'x').ok); assert.ok(Mo.report(s, 'a', 'b', 'spam', 'x').dup);
  assert.ok(Mo.report(s, 'a', 'a', 'spam').error); assert.ok(Mo.report(s, 'a', 'b', 'bogus').error);
  Mo.sanction(s, 'b', 'chat', Date.now() + 1000, 'test', 'admin'); assert.equal(Mo.active(s, 'b', 'chat'), true); assert.equal(Mo.active(s, 'b', 'ban'), false);
});
const run = (t, pick = m => m.a) => { let guard = 0; while (t.status === 'running' && guard++ < 500) { const m = Object.values(t.matches).find(x => x.status === 'ready'); if (!m) break; T.report(t, m.id, pick(m)) } };
const make = (format, n) => { const s = T.ensure({}); const t = T.create(s, 'admin', { name: 'Cup', game: 'chess', format, size: 64, checkinMinutes: 0, startsAt: Date.now() + 120e3 }, true).t; for (let i = 0; i < n; i++) T.register(t, 'p' + i, true); return t };
test('single elimination: byes, seeding and a full run to a champion', () => {
  const t = make('single', 6); T.start(t, id => 2000 - +id.slice(1));
  assert.equal(t.seeds[0], 'p0'); assert.equal(Object.keys(t.matches).length, 7);
  run(t, m => t.seeds.indexOf(m.a) < t.seeds.indexOf(m.b) ? m.a : m.b);
  assert.equal(t.status, 'finished'); assert.equal(t.results[0].id, 'p0'); assert.equal(t.results[0].place, 1);
});
test('double elimination: everyone loses twice except the champion; 4, 8 and 16 players', () => {
  for (const n of [4, 8, 16]) {
    const t = make('double', n); T.start(t); run(t, m => +m.a.slice(1) > +m.b.slice(1) ? m.a : m.b);
    assert.equal(t.status, 'finished', 'n=' + n); assert.equal(t.results[0].id, 'p' + (n - 1));
    const losses = {}; for (const m of Object.values(t.matches)) if (m.loser && m.loser !== T.BYE) losses[m.loser] = (losses[m.loser] || 0) + 1;
    assert.equal(Object.keys(losses).length, n - 1, 'n=' + n); assert.equal(losses[t.results[0].id], undefined);
    assert.ok(Object.values(losses).every(l => l === 2), JSON.stringify(losses));
  }
});
test('round robin plays everyone once; Swiss avoids rematches', () => {
  const rr = make('roundrobin', 5); T.start(rr); assert.equal(Object.keys(rr.matches).length, 10); run(rr); assert.equal(rr.status, 'finished'); assert.equal(rr.results.length, 5);
  const sw = make('swiss', 8); T.start(sw); run(sw, m => +m.a.slice(1) < +m.b.slice(1) ? m.a : m.b);
  assert.equal(sw.status, 'finished'); assert.equal(sw.rounds.length, 3);
  const pairs = Object.values(sw.matches).filter(m => m.b !== T.BYE).map(m => [m.a, m.b].sort().join());
  assert.equal(new Set(pairs).size, pairs.length); assert.equal(sw.results[0].id, 'p0');
});
test('tournaments: registration limits, draws replay in knockouts, no-shows forfeit', () => {
  const s = T.ensure({}); const t = T.create(s, 'u', { name: 'Tiny', game: 'chess', format: 'single', size: 4, checkinMinutes: 0 }, false).t;
  for (const u of ['a', 'b', 'c', 'd']) T.register(t, u, true);
  assert.match(T.register(t, 'e', true).error, /full/);
  T.start(t); const m = Object.values(t.matches).find(x => x.status === 'ready');
  assert.ok(T.report(t, m.id, null).replay); assert.equal(m.status, 'ready');
  const out = T.noShows(t, (uid, mm) => uid === mm.a, m.readyAt + 6 * 60e3);
  assert.ok(out.length >= 1); assert.equal(m.winner, m.a); assert.equal(m.forfeit, 'no-show');
});
test('tournaments with fewer than 2 checked-in players are cancelled', () => {
  const s = T.ensure({}); const t = T.create(s, 'u', { name: 'Empty', game: 'chess', format: 'single', size: 4, checkinMinutes: 10 }, false).t;
  T.register(t, 'a', true); T.register(t, 'b', true); T.checkIn(t, 'a', t.startsAt - 60e3);
  assert.ok(T.start(t).cancelled);
});
test('admin config only accepts known keys and audits changes', () => {
  const s = A.ensure({});
  A.patch(s, 'admin1', { flags: { ranked: false, bogus: true }, rewards: { coinMultiplier: 99 }, season: { days: 45 } });
  assert.equal(s.config.flags.ranked, false); assert.equal(s.config.flags.bogus, undefined);
  assert.equal(s.config.rewards.coinMultiplier, 1); assert.equal(s.config.season.days, 45);
  assert.equal(s.audit.length, 1); assert.equal(s.audit[0].by, 'admin1');
  assert.equal(A.isAdmin(s, ['x'], 'x'), true); assert.equal(A.isAdmin(s, ['x'], 'y'), false);
});
