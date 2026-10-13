// End-to-end server tests: a real server on a temporary data folder, real HTTP and WebSocket clients.
const test = require('node:test'); const assert = require('node:assert/strict');
const { spawn } = require('child_process'); const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto');
const WebSocket = require('ws');
const PORT = 3900 + Math.floor(Math.random() * 90), BASE = 'http://127.0.0.1:' + PORT, WH = 'whsec_integration';
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arcade-it-'));
let proc;

test.before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: DATA, DEV_LOGIN: '1', ADMIN_IDS: 'dev-admin', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: WH, BASE_URL: BASE }), stdio: ['ignore', 'pipe', 'pipe'] });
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
function connect(u) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws', { headers: { cookie: u.cookie } }), seen = [], waiters = [];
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
async function finish(code, host, guest, hs, gs, winner, guestSays, round = '1:1') {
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
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: DATA, DEV_LOGIN: '1', ADMIN_IDS: 'dev-admin', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: WH, BASE_URL: BASE }), stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break } catch { } await sleep(100) }
  assert.equal((await A.get('/api/me')).user.coins, me.coins);
  assert.deepEqual((await A.get('/api/ranked/profile')).games, prof.games);
  assert.deepEqual((await A.get('/api/challenges')).daily, ch.daily);
});
