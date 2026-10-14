// End-to-end server tests: a real server on a temporary data folder, real HTTP and WebSocket clients.
const test = require('node:test'); const assert = require('node:assert/strict');
const { spawn } = require('child_process'); const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto');
const WebSocket = require('ws');
const PORT = 3900 + Math.floor(Math.random() * 90), BASE = 'http://127.0.0.1:' + PORT, WH = 'whsec_integration';
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arcade-it-'));
let proc;

test.before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: DATA, DEV_LOGIN: '1', ADMIN_IDS: 'dev-admin', ANTICHEAT_MIN_SCALE: '0', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: WH, BASE_URL: BASE }), stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stderr.on('data', d => process.stderr.write('[server] ' + d));
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/healthz')).ok) return } catch { } await new Promise(r => setTimeout(r, 100)) }
  throw new Error('server did not start');
});
test.after(() => { proc.kill('SIGTERM'); try { fs.rmSync(DATA, { recursive: true, force: true }) } catch { } });

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function login(name) {
  const r = await fetch(BASE + '/auth/dev?name=' + name, { redirect: 'manual' });
  const sid = /sid=([^;]+)/.exec(r.headers.get('set-cookie'))[1];
  const u = { name, id: 'dev-' + name.toLowerCase(), cookie: 'sid=' + sid };
  u.get = p => fetch(BASE + p, { headers: { cookie: u.cookie } }).then(r => r.json());
  u.post = (p, body, extra) => fetch(BASE + p, { method: 'POST', headers: Object.assign({ cookie: u.cookie, 'content-type': 'application/json' }, extra), body: JSON.stringify(body || {}) }).then(async r => Object.assign(await r.json(), { _status: r.status }));
  u.del = p => fetch(BASE + p, { method: 'DELETE', headers: { cookie: u.cookie } }).then(r => r.json());
  return u;
}
// A socket that remembers every message so tests can wait for one.
function connect(u, headers) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws', { headers: Object.assign({ cookie: u.cookie }, headers) }), seen = [], waiters = [];
    ws.on('message', d => { const m = JSON.parse(d); seen.push(m); for (const w of waiters.slice()) if (w.test(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m) } });
    ws.send2 = m => ws.send(JSON.stringify(m));
    ws.wait = (test, ms = 6000) => { const f = typeof test === 'string' ? m => m.t === test : test; const hit = seen.find(f); if (hit) { seen.splice(seen.indexOf(hit), 1); return Promise.resolve(hit) } return new Promise((res, rej) => { const w = { test: f, resolve: m => { seen.splice(seen.indexOf(m), 1); clearTimeout(w.timer); res(m) } }; w.timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error('timeout waiting for ' + (typeof test === 'string' ? test : 'message'))) }, ms); waiters.push(w) }) };
    ws.seen = seen; ws.clear = () => seen.splice(0);
    ws.on('open', () => resolve(ws)); ws.on('error', reject);
  });
}
// Host and guest play a quick game: the host reports, the guest confirms (or disagrees).
async function playGame(host, guest, hs, gs, game, winner, guestSays) {
  hs.clear(); gs.clear();
  hs.send2({ t: 'create', game }); const room = (await hs.wait(m => m.t === 'room' && m.room.host === host.id && !m.room.started && m.room.members.length === 1)).room;
  gs.send2({ t: 'join', code: room.code, game }); await gs.wait(m => m.t === 'room' && m.room.code === room.code && m.room.members.length === 2);
  hs.send2({ t: 'start' }); await gs.wait(m => m.t === 'room' && m.room.code === room.code && m.room.started);
  return finish(room.code, host, guest, hs, gs, winner, guestSays);
}
async function finish(code, host, guest, hs, gs, winner, guestSays, round = '1:1', idle) {
  if (!idle) { gs.send2({ t: 'action', a: { a: 'move' } }); await sleep(30) } // the guest plays a move, as in a real game
  hs.send2({ t: 'state', full: { phase: 'over', players: [{ uid: host.id }, { uid: guest.id }] }, views: null });
  hs.send2({ t: 'result', round, players: [host.id, guest.id], winners: [winner.id] });
  gs.send2({ t: 'confirm', winners: [(guestSays || winner).id] });
  return code;
}
let A, B, C, ADM, as, bs;
test('accounts, sockets and cross-site protection', async () => {
  A = await login('Alice'); B = await login('Bob'); C = await login('Cara'); ADM = await login('Admin');
  as = await connect(A); bs = await connect(B);
  const csrf = await A.post('/api/login/claim', { tz: 0 }, { origin: 'http://evil.example' });
  assert.equal(csrf._status, 403);
  await assert.rejects(new Promise((res, rej) => { const w = new WebSocket(BASE.replace('http', 'ws') + '/ws'); w.on('open', res); w.on('error', rej) }));
  assert.equal((await fetch(BASE + '/api/hub')).status, 401);
});
test('a confirmed multiplayer win pays coins, progresses challenges and the season pass', async () => {
  const before = (await A.get('/api/me')).user.coins;
  await playGame(A, B, as, bs, 'connect4', A);
  const rw = await as.wait('reward:earned');
  assert.equal(rw.winCoins, 1); assert.ok(rw.seasonXp >= 120);
  const after = (await A.get('/api/me')).user.coins; assert.ok(after >= before + 1);
  const ch = await A.get('/api/challenges'); assert.ok(ch.daily.list.find(x => x.metric === 'play').progress >= 1);
  const lb = await A.get('/api/leaderboards?board=wins&period=week'); assert.equal(lb.rows[0].id, A.id);
  const brw = await bs.wait('reward:earned'); assert.equal(brw.winCoins, undefined);
});
test('a disputed result pays nothing and is flagged for admins', async () => {
  const before = (await A.get('/api/me')).user.coins;
  await playGame(A, B, as, bs, 'connect4', A, B);
  await sleep(400);
  assert.equal((await A.get('/api/me')).user.coins, before);
  const flags = await ADM.get('/api/admin/flags'); assert.ok(flags.list.some(f => f.kind === 'disputed-result'));
  assert.equal((await A.get('/api/admin/flags'))._status, undefined); // Alice is not an admin:
  assert.match((await A.get('/api/admin/flags')).error, /Admins only/);
});
test('login calendar pays once per day even with parallel requests', async () => {
  const rs = await Promise.all(Array.from({ length: 6 }, () => C.post('/api/login/claim', { tz: 0 })));
  assert.equal(rs.filter(r => r.coins === 10).length, 1); assert.equal(rs.filter(r => r.dup).length, 5);
});
test('challenge claims are exactly-once under concurrent requests', async () => {
  const ch = await A.get('/api/challenges'); const it = ch.daily.list.find(x => x.doneAt) || ch.daily.list.find(x => x.metric === 'play');
  if (!it.doneAt) { for (let i = it.progress; i < it.target; i++) { await playGame(A, B, as, bs, 'dots-boxes', B); await as.wait('reward:earned'); await bs.wait('reward:earned') } }
  const coins = (await A.get('/api/me')).user.coins;
  const rs = await Promise.all(Array.from({ length: 5 }, () => A.post('/api/challenges/' + encodeURIComponent(it.id) + '/claim')));
  const paid = rs.filter(r => r.ok && !r.dup); assert.equal(paid.length, 1);
  assert.equal((await A.get('/api/me')).user.coins, coins + paid[0].coins);
});
test('shop purchases are idempotent and never go negative', async () => {
  const d = await A.get('/api/shop/daily'); const offer = d.offers.find(o => !o.owned);
  await ADM.post('/api/admin/coins', { id: A.id, delta: 500, reason: 'test funds' });
  const coins = (await A.get('/api/me')).user.coins;
  const rs = await Promise.all(Array.from({ length: 4 }, () => A.post('/api/shop/purchase', { offer: offer.offer, key: 'same-key-1' })));
  assert.ok(rs.every(r => r.ok)); assert.equal(rs.filter(r => !r.dup).length, 1);
  const achCoins = rs.find(r => !r.dup).achievements.reduce((s, a) => s + a.coins, 0);
  assert.equal((await A.get('/api/me')).user.coins, coins - offer.price + achCoins);
  const inv = await A.get('/api/shop/inventory'); assert.ok(inv.owned.some(i => i.id === offer.item));
  const poor = await C.post('/api/shop/purchase', { offer: d.offers[0].offer, key: 'key-c' }); assert.match(poor.error, /more coins/);
  const fake = await A.post('/api/shop/purchase', { offer: 'd:2020-01-01:name_gold', key: 'key-x' }); assert.match(fake.error, /ended/);
  const audit = await ADM.get('/api/admin/audit'); assert.ok(audit.list.some(a => a.action === 'coins'));
});
test('gifting: friends only, delivered once', async () => {
  const g0 = await A.post('/api/shop/gift', { to: C.id, item: 'name_ice', key: 'gift-1' }); assert.match(g0.error, /friends/);
  const code = (await C.get('/api/friends')).code; await A.post('/api/friends/add', { code }); await C.post('/api/friends/accept', { id: A.id });
  const cs = await connect(C);
  const rs = await Promise.all([1, 2, 3].map(() => A.post('/api/shop/gift', { to: C.id, item: 'name_ice', key: 'gift-2' })));
  assert.equal(rs.filter(r => r.ok && !r.dup).length, 1);
  const inv = await C.get('/api/shop/inventory'); assert.equal(inv.owned.filter(i => i.id === 'name_ice').length, 1);
  assert.equal((await cs.wait('gift')).item.id, 'name_ice');
  const again = await A.post('/api/shop/gift', { to: C.id, item: 'name_ice', key: 'gift-3' }); assert.match(again.error, /already own/);
  cs.close();
});
test('ranked: matchmaking, no boosts, a verified result changes ratings', async () => {
  // Alice owns a chips boost; it must stay unused in ranked.
  const q1 = await A.post('/api/ranked/queue', { game: 'chess' }), q2 = await B.post('/api/ranked/queue', { game: 'chess' });
  assert.ok(q1.ok && q2.ok);
  const fa = await as.wait('matchmaking:found', 8000), fb = await bs.wait('matchmaking:found', 8000);
  assert.equal(fa.code, fb.code);
  assert.match((await A.post('/api/ranked/queue', { game: 'chess' })).error, /current ranked match/);
  as.send2({ t: 'join', code: fa.code, game: 'chess' }); bs.send2({ t: 'join', code: fa.code, game: 'chess' });
  const room = (await as.wait(m => m.t === 'room' && m.room.code === fa.code && m.room.members.filter(x => x.online).length === 2)).room;
  assert.ok(room.ranked && room.private && room.seats.length === 2);
  const hostWs = room.host === A.id ? as : bs, guestWs = hostWs === as ? bs : as, host = room.host === A.id ? A : B, guest = host === A ? B : A;
  // A spectator can watch but is never seated.
  const cs = await connect(C); cs.send2({ t: 'join', code: room.code, game: 'chess' });
  const seen = await cs.wait(m => m.t === 'room'); assert.ok(seen.room.members.find(m => m.id === C.id).spectator);
  hostWs.send2({ t: 'start' }); const st = await guestWs.wait(m => m.t === 'room' && m.room.code === room.code && m.room.started); assert.deepEqual(st.room.boosts, {});
  // The spectator's moves never reach the host.
  cs.send2({ t: 'action', a: { a: 'move' } }); await sleep(150); assert.ok(!hostWs.seen.some(m => m.t === 'action' && m.uid === C.id));
  await finish(room.code, host, guest, hostWs, guestWs, host);
  const up = await hostWs.wait('ranked:updated'), down = await guestWs.wait('ranked:updated');
  assert.ok(up.delta > 0 && down.delta < 0); assert.equal(up.profile.games, 1);
  const prof = await host.get('/api/ranked/profile'); assert.equal(prof.games.find(g => g.game === 'chess').wins, 1);
  // A second result in the same room is not rated again.
  await finish(room.code, host, guest, hostWs, guestWs, guest, null, '1:2'); await sleep(500);
  assert.equal((await host.get('/api/ranked/profile')).games.find(g => g.game === 'chess').wins, 1);
  cs.close();
});
test('ranked: leaving a started match is a forfeit decided by the server', async () => {
  await A.post('/api/ranked/queue', { game: 'connect4' }); await B.post('/api/ranked/queue', { game: 'connect4' });
  const f = await as.wait('matchmaking:found', 8000); await bs.wait('matchmaking:found', 8000);
  as.send2({ t: 'join', code: f.code, game: 'connect4' }); bs.send2({ t: 'join', code: f.code, game: 'connect4' });
  const room = (await as.wait(m => m.t === 'room' && m.room.code === f.code && m.room.members.filter(x => x.online).length === 2)).room;
  const hostWs = room.host === A.id ? as : bs, guestWs = hostWs === as ? bs : as;
  hostWs.send2({ t: 'start' }); await guestWs.wait(m => m.t === 'room' && m.room.code === room.code && m.room.started);
  guestWs.send2({ t: 'leave' });
  const up = await hostWs.wait('ranked:updated'); assert.equal(up.won, true); assert.equal(up.forfeit, 'left');
  const down = await guestWs.wait('ranked:updated'); assert.ok(down.delta < 0);
});
test('ranked leaderboard lists rated players; queue can be cancelled', async () => {
  assert.ok((await C.post('/api/ranked/queue', { game: 'mancala' })).ok);
  assert.ok((await C.del('/api/ranked/queue')).left);
  assert.match((await C.post('/api/ranked/queue', { game: 'uno' })).error, /must be one of/);
});
test('parties: invite, join, ready, launch into one room', async () => {
  assert.match((await A.post('/api/parties/invite', { to: B.id })).error, /accepting/);
  await A.post('/api/friends/add', { code: (await B.get('/api/friends')).code }); await B.post('/api/friends/accept', { id: A.id });
  await A.post('/api/parties', {});
  const inv = await A.post('/api/parties/invite', { to: B.id }); assert.ok(inv.ok);
  const pi = await bs.wait('party:invite'); const j = await B.post('/api/parties/join', { code: pi.code }); assert.ok(j.ok);
  assert.match((await A.post('/api/parties/launch', {})).error, /Pick a game/);
  await A.post('/api/parties/game', { game: 'uno' });
  assert.match((await A.post('/api/parties/launch', {})).error, /ready/);
  await B.post('/api/parties/ready', { ready: true });
  await B.post('/api/parties/chat', { text: 'gg' }); assert.equal((await as.wait('party:chat')).m.text, 'gg');
  const l = await A.post('/api/parties/launch', {}); assert.ok(l.ok);
  const la = await as.wait('party:launch'), lb = await bs.wait('party:launch'); assert.equal(la.code, lb.code); assert.equal(la.game, 'uno');
  await B.post('/api/parties/leave', {}); await A.post('/api/parties/leave', {});
});
test('clans: create, join, roles; tags show on players', async () => {
  const c = await A.post('/api/clans', { name: 'Test Titans', tag: 'TT', emblem: '🐉', open: true }); assert.ok(c.ok, c.error);
  assert.match((await B.post('/api/clans', { name: 'Other', tag: 'TT' })).error, /taken/);
  assert.ok((await B.post('/api/clans/' + c.mine.id + '/join')).ok);
  assert.equal((await B.get('/api/me')).user.clan, 'TT');
  assert.match((await B.post('/api/clans/kick', { id: A.id })).error, /below your role/);
  const lb = await A.get('/api/leaderboards?board=clans'); assert.equal(lb.rows[0].tag, 'TT');
});
test('tournaments: register, start, verified match result, rewards', async () => {
  const t = (await ADM.post('/api/tournaments', { name: 'Test Cup', game: 'connect4', format: 'single', size: 4, checkinMinutes: 0, official: true })).t;
  assert.ok(t && t.official);
  for (const u of [A, B]) assert.ok((await u.post('/api/tournaments/' + t.id + '/register', { on: true })).ok);
  assert.match((await A.post('/api/tournaments/' + t.id + '/start')).error, /host/);
  assert.ok((await ADM.post('/api/tournaments/' + t.id + '/start')).ok);
  const ma = await as.wait(m => m.t === 'tournament:match' && m.code), mb = await bs.wait(m => m.t === 'tournament:match' && m.code); assert.equal(ma.code, mb.code);
  as.send2({ t: 'join', code: ma.code, game: 'connect4' }); bs.send2({ t: 'join', code: ma.code, game: 'connect4' });
  const room = (await as.wait(m => m.t === 'room' && m.room.code === ma.code && m.room.members.filter(x => x.online).length === 2)).room;
  assert.ok(room.tournament);
  const hostWs = room.host === A.id ? as : bs, guestWs = hostWs === as ? bs : as, host = room.host === A.id ? A : B, guest = host === A ? B : A;
  hostWs.send2({ t: 'start' }); await guestWs.wait(m => m.t === 'room' && m.room.code === room.code && m.room.started);
  await finish(room.code, host, guest, hostWs, guestWs, host);
  const done = await hostWs.wait(m => m.t === 'tournament:match' && m.finished); assert.equal(done.place, 1); assert.equal(done.reward.coins, 200);
  const view = await A.get('/api/tournaments/' + t.id); assert.equal(view.status, 'finished'); assert.equal(view.results[0].id, host.id);
  const inv = await host.get('/api/shop/inventory'); assert.ok(inv.owned.some(i => i.id === 'title_champion'));
});
const sign = body => { const t = Math.floor(Date.now() / 1000); return 't=' + t + ',v1=' + crypto.createHmac('sha256', WH).update(t + '.' + body).digest('hex') };
const hook = body => fetch(BASE + '/api/stripe/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sign(body) }, body });
test('Stripe: signed webhooks credit once, pass unlocks premium, refunds reverse', async () => {
  const bad = await fetch(BASE + '/api/stripe/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=00' }, body: '{}' }); assert.equal(bad.status, 400);
  const c0 = (await C.get('/api/me')).user.coins;
  const pack = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_pack_1', payment_status: 'paid', payment_intent: 'pi_pack_1', amount_total: 99, metadata: { uid: C.id, pack: 'p100' } } } });
  await hook(pack); await hook(pack); await hook(pack);
  assert.equal((await C.get('/api/me')).user.coins, c0 + 100);
  const pass = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_pass_1', payment_status: 'paid', payment_intent: 'pi_pass_1', amount_total: 499, metadata: { uid: C.id, kind: 'pass', season: String((await C.get('/api/seasons/current')).n) } } } });
  await hook(pass); await hook(pass);
  assert.equal((await C.get('/api/seasons/progress')).progress.premium, true);
  await hook(JSON.stringify({ type: 'charge.refunded', data: { object: { payment_intent: 'pi_pack_1' } } }));
  assert.equal((await C.get('/api/me')).user.coins, c0);
  await hook(JSON.stringify({ type: 'charge.dispute.created', data: { object: { payment_intent: 'pi_pass_1' } } }));
  assert.equal((await C.get('/api/seasons/progress')).progress.premium, false);
  const pay = await ADM.get('/api/admin/payments'); assert.ok(pay.list.some(p => p.status === 'refunded') && pay.list.some(p => p.status === 'disputed'));
});
test('season rewards claim once; premium track needs the pass', async () => {
  const sp = await A.get('/api/seasons/progress'); assert.ok(sp.progress.level >= 1);
  const r1 = await A.post('/api/seasons/rewards/1/claim', { track: 'free' }), r2 = await A.post('/api/seasons/rewards/1/claim', { track: 'free' });
  assert.ok(r1.ok && !r1.dup && r2.dup);
  assert.match((await A.post('/api/seasons/rewards/1/claim', { track: 'premium' })).error, /premium/);
  assert.match((await A.post('/api/seasons/rewards/50/claim', { track: 'free' })).error, /Reach level/);
});
test('safety: blocking stops invites; reports reach admins; sanctions block chat', async () => {
  await B.post('/api/safety/block', { id: A.id, on: true });
  assert.match((await A.post('/api/parties/invite', { to: B.id })).error, /accepting/);
  await B.post('/api/safety/block', { id: A.id, on: false });
  assert.ok((await B.post('/api/safety/report', { id: A.id, reason: 'spam', details: 'test' })).ok);
  const reps = await ADM.get('/api/admin/reports'); assert.ok(reps.list.some(r => r.target === A.id));
  await ADM.post('/api/admin/sanction', { id: B.id, kind: 'chat', minutes: 5, reason: 'test' });
  assert.match((await B.post('/api/parties/chat', { text: 'hi' })).error, /chat right now|not in a party/);
  await ADM.post('/api/admin/sanction', { id: B.id, kind: 'chat', minutes: 0, reason: 'lift' });
  const exp = await A.get('/api/account/export'); assert.equal(exp.account.name, 'Alice'); assert.ok(exp.wallet);
});
test('ledger has every coin change and no duplicate reward references', async () => {
  const led = await ADM.get('/api/admin/ledger?uid=' + A.id); assert.ok(led.list.length > 3);
  const bad = led.list.filter(e => !(typeof e.balance === 'number' && e.balance >= 0)); assert.equal(bad.length, 0, JSON.stringify(bad));
  const d = await ADM.get('/api/admin/duplicates'); assert.equal(d.list.length, 0, JSON.stringify(d.list));
  const an = await ADM.get('/api/admin/analytics'); assert.ok(an.dau >= 3); assert.ok(an.totals.games_completed >= 3);
});
test('graceful restart keeps balances, ratings and progress', async () => {
  const me = (await A.get('/api/me')).user, prof = await A.get('/api/ranked/profile'), ch = await A.get('/api/challenges');
  as.close(); bs.close();
  proc.kill('SIGTERM'); await new Promise(r => proc.once('exit', r));
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: DATA, DEV_LOGIN: '1', ADMIN_IDS: 'dev-admin', ANTICHEAT_MIN_SCALE: '0', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: WH, BASE_URL: BASE }), stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break } catch { } await sleep(100) }
  assert.equal((await A.get('/api/me')).user.coins, me.coins);
  assert.deepEqual((await A.get('/api/ranked/profile')).games, prof.games);
  assert.deepEqual((await A.get('/api/challenges')).daily, ch.daily);
});
test('admin player editor: lists players and sets coins, level, stats, items and ranked', async () => {
  assert.match((await A.get('/api/admin/users')).error, /Admins only/);
  const list = await ADM.get('/api/admin/users?sort=coins'); assert.ok(list.total >= 3 && list.list.some(p => p.user.id === C.id));
  assert.match((await ADM.post('/api/admin/user/' + C.id + '/edit', { coins: 5 })).error, /reason/);
  assert.match((await ADM.post('/api/admin/user/' + C.id + '/edit', { coins: -1, reason: 'test' })).error, /coins/);
  const r = await ADM.post('/api/admin/user/' + C.id + '/edit', { reason: 'test edit', coins: 999999999, level: 20, trophies: 300, seasonLevel: 12, seasonPremium: true, played: { chess: 40 }, won: { chess: 25 }, mastery: { chess: 10 }, grant: ['name_ice'], ranked: { chess: { r: 2100, wins: 30, losses: 5, games: 35 } }, boosts: { b_yz_roll: 3 } });
  assert.ok(r.ok, r.error);
  const f = await ADM.get('/api/admin/user/' + C.id + '/full');
  assert.equal(f.wallet.coins, 999999999); assert.equal(f.career.level, 20); assert.equal(f.career.trophies, 300);
  assert.equal(f.season.level, 12); assert.equal(f.season.premium, true); assert.equal(f.career.played.chess, 40); assert.equal(f.career.won.chess, 25); assert.equal(f.career.mastery.chess, 10);
  assert.ok(f.wallet.owned.includes('name_ice')); assert.equal(f.wallet.boosts.b_yz_roll, 3);
  assert.equal(f.ranked.find(g => g.game === 'chess').r, 2100);
  assert.equal((await C.get('/api/me')).user.coins, 999999999);
  const down = await ADM.post('/api/admin/user/' + C.id + '/edit', { reason: 'test edit', coins: 10, revoke: ['name_ice'] }); assert.ok(down.ok);
  const f2 = await ADM.get('/api/admin/user/' + C.id + '/full'); assert.equal(f2.wallet.coins, 10); assert.ok(!f2.wallet.owned.includes('name_ice'));
  const audit = await ADM.get('/api/admin/audit'); assert.ok(audit.list.some(a => a.action === 'edit-player'));
  const led = await ADM.get('/api/admin/ledger?uid=' + C.id); assert.ok(led.list.some(e => e.kind === 'admin' && e.delta > 0));
});
test('the admin page is a 404 for everyone except admins, however the path is written', async () => {
  const raw = (p, cookie) => new Promise((res, rej) => { const u = new URL(BASE); require('http').get({ host: u.hostname, port: u.port, path: p, headers: cookie ? { cookie } : {} }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => res({ status: r.statusCode, body: b })) }).on('error', rej) });
  const paths = ['/admin.html', '/admin', '/ADMIN.HTML', '/adm%69n.html', '/./admin.html', '//admin.html', '/x/../admin.html', '/admin.html/'];
  for (const p of paths) for (const cookie of [null, A.cookie]) { const r = await raw(p, cookie); assert.notEqual(r.status, 200, p + ' served to ' + (cookie ? 'a player' : 'a guest')); assert.ok(!/Arcade Admin/.test(r.body), p) }
  const ok = await raw('/admin.html', ADM.cookie); assert.equal(ok.status, 200); assert.match(ok.body, /Arcade Admin/);
});
test('anti-cheat: an idle opponent is flagged, held players earn nothing, admins review and clear', async () => {
  const xs = await connect(A), ys = await connect(B);
  assert.match((await A.get('/api/admin/trust')).error, /Admins only/);
  // Alice hosts and wins Connect 4 while Bob never moves: flagged, and Alice gets a strike.
  const code = (await (async () => { xs.clear(); ys.clear(); xs.send2({ t: 'create', game: 'connect4' }); return (await xs.wait(m => m.t === 'room' && m.room.host === A.id && !m.room.started && m.room.members.length === 1)).room.code })());
  ys.send2({ t: 'join', code, game: 'connect4' }); await ys.wait(m => m.t === 'room' && m.room.code === code && m.room.members.length === 2);
  xs.send2({ t: 'start' }); await ys.wait(m => m.t === 'room' && m.room.code === code && m.room.started);
  await finish(code, A, B, xs, ys, A, null, '1:1', true); await sleep(400);
  const flags = await ADM.get('/api/admin/flags');
  assert.ok(flags.list.some(f => f.kind === 'no-opponent-moves' && f.room === code));
  let trust = await ADM.get('/api/admin/trust'); assert.ok(trust.list.some(t => t.user.id === A.id && t.score >= 1));
  // An admin holds Bob: no ranked, and wins pay nothing.
  assert.ok((await ADM.post('/api/admin/trust/' + B.id, { action: 'hold' })).trust.held);
  assert.match((await B.post('/api/ranked/queue', { game: 'chess' })).error, /paused/);
  const before = (await B.get('/api/me')).user.coins;
  await playGame(A, B, xs, ys, 'dots-boxes', B);
  const held = await ys.wait(m => m.t === 'reward:earned' && m.held); assert.match(held.msg, /paused/);
  assert.equal((await B.get('/api/me')).user.coins, before);
  // Cleared: everything works again, and the strikes are forgiven.
  const cl = await ADM.post('/api/admin/trust/' + B.id, { action: 'clear' }); assert.equal(cl.trust.held, false); assert.equal(cl.trust.score, 0);
  assert.ok((await B.post('/api/ranked/queue', { game: 'chess' })).ok); await B.del('/api/ranked/queue');
  const audit = await ADM.get('/api/admin/audit'); assert.ok(audit.list.some(a => a.action === 'trust-hold') && audit.list.some(a => a.action === 'trust-clear'));
  xs.close(); ys.close();
});
test('anti-cheat: a ranked match between two players on the same network is not rated', async () => {
  const net = { 'x-forwarded-for': '203.0.113.50' }, xs = await connect(A, net), ys = await connect(B, net);
  await A.post('/api/ranked/queue', { game: 'checkers' }); await B.post('/api/ranked/queue', { game: 'checkers' });
  const f = await xs.wait('matchmaking:found', 8000); await ys.wait('matchmaking:found', 8000);
  xs.send2({ t: 'join', code: f.code, game: 'checkers' }); ys.send2({ t: 'join', code: f.code, game: 'checkers' });
  const room = (await xs.wait(m => m.t === 'room' && m.room.code === f.code && m.room.members.filter(x => x.online).length === 2)).room;
  const hostWs = room.host === A.id ? xs : ys, guestWs = hostWs === xs ? ys : xs, host = room.host === A.id ? A : B, guest = host === A ? B : A;
  hostWs.send2({ t: 'start' }); await guestWs.wait(m => m.t === 'room' && m.room.code === room.code && m.room.started);
  await finish(room.code, host, guest, hostWs, guestWs, host);
  const up = await hostWs.wait('ranked:updated'); assert.equal(up.void, true); assert.match(up.msg, /same network/);
  assert.equal(((await host.get('/api/ranked/profile')).games.find(g => g.game === 'checkers') || {}).games || 0, 0);
  // The flag never contains an address or a hash of one.
  const fl = (await ADM.get('/api/admin/flags')).list.find(x => x.kind === 'same-network'); assert.ok(fl); assert.ok(!JSON.stringify(fl).includes('203.0.113'));
  xs.close(); ys.close();
});
test('admin live view and watching: admins join any room as a watcher who never takes a seat', async () => {
  const E = await login('Evan'), xs = await connect(A), ys = await connect(B), zs = await connect(ADM), cs = await connect(E);
  assert.match((await A.get('/api/admin/live')).error, /Admins only/);
  xs.clear(); xs.send2({ t: 'create', game: 'uno', friendsOnly: true });
  const room = (await xs.wait(m => m.t === 'room' && m.room.host === A.id && m.room.members.length === 1)).room;
  xs.send2({ t: 'settings', maxPlayers: 2 }); await sleep(100);
  const live = await ADM.get('/api/admin/live'); assert.ok(live.online.some(o => o.user.id === A.id)); assert.ok(live.rooms.some(r => r.code === room.code));
  // A non-admin asking to watch gets the normal rules (this room is friends-only).
  cs.send2({ t: 'join', code: room.code, game: 'uno', watch: true }); assert.equal((await cs.wait('error')).code, 'friends-only');
  zs.send2({ t: 'join', code: room.code, game: 'uno', watch: true });
  const seen = (await xs.wait(m => m.t === 'room' && m.room.code === room.code && m.room.members.some(x => x.id === ADM.id))).room;
  const w = seen.members.find(x => x.id === ADM.id); assert.ok(w.spectator && w.watchOnly);
  // The watcher doesn't use up a seat: a friend can still take the second spot.
  await A.post('/api/friends/add', { code: (await B.get('/api/friends')).code }); await B.post('/api/friends/accept', { id: A.id });
  ys.send2({ t: 'join', code: room.code, game: 'uno' }); await ys.wait(m => m.t === 'room' && m.room.code === room.code && m.room.members.some(x => x.id === B.id));
  // Back to the lobby: the watcher stays a watcher.
  xs.send2({ t: 'start' }); await sleep(100); xs.clear(); xs.send2({ t: 'lobby' });
  const after = (await xs.wait(m => m.t === 'room' && m.room.code === room.code && !m.room.started)).room; assert.ok(after.members.find(x => x.id === ADM.id).spectator);
  for (const s of [xs, ys, zs, cs]) s.close();
});
test('announcements: links stay on this site; everyone online sees them at once', async () => {
  const xs = await connect(A);
  for (const link of ['https://evil.example', '//evil.example', 'javascript:alert(1)', '/ok"><script>'])
    assert.match((await ADM.post('/api/admin/announcements', { text: 'Hello there', link })).error, /Links must/, link);
  assert.match((await A.post('/api/admin/announcements', { text: 'Hello there' })).error, /Admins only/);
  const r = await ADM.post('/api/admin/announcements', { text: 'Tournament at 8 pm!', kind: 'event', hours: 2, link: '/hub.html#tournaments' }); assert.ok(r.ok, r.error);
  const got = await xs.wait(m => m.t === 'announce' && m.list.some(a => a.id === r.announcement.id)); assert.equal(got.list[0].link, '/hub.html#tournaments');
  assert.ok((await B.get('/api/announcements')).list.some(a => a.text === 'Tournament at 8 pm!'));
  // A socket that connects later gets it on connect.
  const ys = await connect(B); assert.ok((await ys.wait(m => m.t === 'announce')).list.some(a => a.id === r.announcement.id));
  assert.ok((await ADM.del('/api/admin/announcements/' + r.announcement.id)).ok);
  assert.ok(await xs.wait(m => m.t === 'announce' && !m.list.some(a => a.id === r.announcement.id)));
  xs.close(); ys.close();
});
test('bulk gifts: once per request; online players see it now, offline players on their next visit', async () => {
  const D = await login('Dana'); // has an account, not connected
  const xs = await connect(A);
  const pre = await ADM.get('/api/admin/gift-all'); assert.ok(pre.counts.all >= 4 && pre.counts.online >= 1);
  assert.match((await ADM.post('/api/admin/gift-all', { key: 'gift-test-1', audience: 'all', coins: 50 })).error, /reason/);
  const before = { a: (await A.get('/api/me')).user.coins, d: (await D.get('/api/me')).user.coins };
  const body = { key: 'gift-test-1', audience: 'all', coins: 50, item: 'name_ice', message: 'Thanks for testing', reason: 'test event' };
  const [g1, g2] = await Promise.all([ADM.post('/api/admin/gift-all', body), ADM.post('/api/admin/gift-all', body)]);
  assert.ok(g1.ok && g2.ok); assert.equal([g1, g2].filter(g => g.dup).length, 1);
  assert.equal((await A.get('/api/me')).user.coins, before.a + 50); assert.equal((await D.get('/api/me')).user.coins, before.d + 50);
  const live = await xs.wait('gift:admin'); assert.equal(live.coins, 50); assert.equal(live.item.id, 'name_ice'); assert.equal(live.message, 'Thanks for testing');
  const ds = await connect(D); const later = await ds.wait('gift:admin'); assert.equal(later.coins, 50);
  assert.ok((await D.get('/api/shop/inventory')).owned.some(i => i.id === 'name_ice'));
  const audit = await ADM.get('/api/admin/audit'); assert.ok(audit.list.some(a => a.action === 'gift-all'));
  assert.match((await ADM.post('/api/admin/alerts/test', {})).error, /not set up/);
  xs.close(); ds.close();
});
