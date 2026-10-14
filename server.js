// Game Night Arcade server: Discord login, game rooms with join codes, and a
// WebSocket relay. The room host's browser runs the game; everyone else sends
// actions to the host and receives state back through this server.
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const Career = require('./lib/career');
const Wallet = require('./lib/wallet');
const AntiCheat = require('./lib/anticheat');
const Alerts = require('./lib/alerts');
const Preferences = require('./lib/preferences');
const Store = require('./lib/store');
const Platform = require('./lib/platform');
const Log = require('./lib/log');

loadEnv();
const PORT = Number(process.env.PORT) || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const DEV_LOGIN = process.env.DEV_LOGIN === '1';
const REDIRECT_URI = BASE_URL + '/auth/discord/callback';
const GAMES = new Set(['ludo', 'minigolf', 'blackjack', 'three-card', 'eight-ball', 'uno', 'draw-guess', 'darts', 'world-monopoly', 'block-baron', 'holdem', 'connect4', 'battleship', 'codewords', 'yahtzee', 'trivia', 'chess', 'checkers', 'dots-boxes', 'twenty-questions', 'knockout', 'tanks', 'shuffleboard', 'mancala']);
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : __dirname;
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
// Discord user ids of admins (comma separated).
const ADMIN_IDS = String(process.env.ADMIN_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
const APP_ENV = process.env.APP_ENV || (DEV_LOGIN ? 'development' : 'production');
const MAX_MEMBERS = 12;
const SESSION_MS = 30 * 864e5;
const HOST_GRACE_MS = 8000;
const EMPTY_ROOM_MS = 30 * 60e3;

function loadEnv() {
  const file = path.join(__dirname, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

// ---- Sessions (persisted so a restart doesn't log everyone out) ----
const SESSION_FILE = path.join(DATA_DIR, '.sessions.json');
const sessions = new Map(Object.entries(readJson(SESSION_FILE) || {}));
let persistTimer = null;
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
function persistSessions() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => { try { Store.writeAtomic(SESSION_FILE, JSON.stringify(Object.fromEntries(sessions))) } catch (e) { console.error('Could not save sessions:', e.message) } }, 500);
}
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function userOf(req) {
  const sid = parseCookies(req).sid;
  const s = sid && sessions.get(sid);
  if (!s) return null;
  if (s.exp < Date.now()) { sessions.delete(sid); persistSessions(); return null }
  return s.user;
}
function startSession(res, user) {
  // A nickname the player picked replaces the name from Discord on every login.
  const known = social.users[user.id];
  user.discordName = user.name;
  if (known && known.nick) user.name = known.nick;
  rememberUser(user);
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sid, { user, exp: Date.now() + SESSION_MS });
  persistSessions();
  res.cookie('sid', sid, { httpOnly: true, sameSite: 'lax', secure: BASE_URL.startsWith('https'), maxAge: SESSION_MS });
}
function safeNext(next) { return typeof next === 'string' && next.startsWith('/') && !next.startsWith('//') ? next : '/' }

// ---- Friends (persisted): friend codes, requests and friend lists ----
const socialStore = Store.open(path.join(DATA_DIR, '.friends.json'), { users: {}, friends: {}, requests: {} });
const social = socialStore.data;
const persistSocial = () => socialStore.save();
// Log every session of a user out (account deletion, suspensions).
function endSessions(uid) { for (const [sid, s] of sessions) if (s.user && s.user.id === uid) sessions.delete(sid); persistSessions() }
function friendCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', used = new Set(Object.values(social.users).map(u => u.code));
  let c; do c = Array.from({ length: 6 }, () => A[crypto.randomInt(A.length)]).join(''); while (used.has(c));
  return c;
}
function rememberUser(user) {
  const u = social.users[user.id] || (social.users[user.id] = { code: friendCode() });
  if (!u.createdAt) { u.createdAt = Date.now(); persistSocial() }
  if (user.discordName && u.discordName !== user.discordName) { u.discordName = user.discordName; persistSocial() }
  if (u.name !== user.name || u.avatar !== user.avatar) { u.name = user.name; u.avatar = user.avatar; persistSocial() }
  else if (!u.name) persistSocial();
  return u;
}
const friendsOf = id => social.friends[id] || [];
const areFriends = (a, b) => friendsOf(a).includes(b);
const listOf = (obj, id) => obj[id] || (obj[id] = []);
function link(a, b) { if (!areFriends(a, b)) { listOf(social.friends, a).push(b); listOf(social.friends, b).push(a) } }
function unlinkReq(from, to) { social.requests[to] = (social.requests[to] || []).filter(x => x !== from) }
const brief = id => { const u = social.users[id] || {}; return { id, name: u.name || 'Player', avatar: u.avatar || '', cos: cosOf(id), clan: platform ? platform.clanTag(id) : null } };
// Where a user is right now: the room they are connected to, if any.
function presence(id) {
  for (const r of rooms.values()) if (r.members.some(m => m.id === id) && isOnline(r, id)) return { code: r.code, game: r.game, started: r.started, players: r.members.filter(m => isOnline(r, m.id)).length, friendsOnly: !!r.friendsOnly, private: !!r.private, host: r.host === id };
  return null;
}
const onlineNow = id => [...wss.clients].some(ws => ws.user && ws.user.id === id);

// ---- HTTP routes ----
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
// Basic hardening for every response.
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'SAMEORIGIN', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' });
  if (BASE_URL.startsWith('https')) res.set('Strict-Transport-Security', 'max-age=15552000');
  next();
});
// Cross-site request protection: requests that change something must come from this site.
// (Cookies are SameSite=Lax too; this also covers browsers that ignore that.) Stripe's webhook has no Origin.
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.path === '/api/stripe/webhook') return next();
  const origin = req.get('origin');
  if (origin) { let host = ''; try { host = new URL(origin).host } catch { } if (host !== req.get('host')) return res.status(403).json({ error: 'Cross-site request blocked.' }) }
  next();
});
let platform = null;
app.get('/favicon.ico', (req, res) => res.redirect(301, '/logo.svg'));
app.get('/healthz', (req, res) => res.json({ ok: true, env: APP_ENV, uptime: Math.round(process.uptime()), rooms: rooms.size, sockets: wss.clients.size }));
// ---- Wallets (persisted): coins, owned cosmetics and boosts ----
const walletStore = Store.open(path.join(DATA_DIR, '.wallet.json'), {}, 400);
const wallets = walletStore.data;
const persistWallets = () => walletStore.save();
// Each wallet is normalized once and then reused, so every caller changes the same object.
const ensuredWallets = new WeakSet();
const walletOf = id => { let w = wallets[id]; if (!w || !ensuredWallets.has(w)) { w = wallets[id] = Wallet.ensure(w, id); ensuredWallets.add(w) } return w };
const cosOf = id => wallets[id] ? Wallet.publicCos(wallets[id]) : {};
const STRIPE_KEY = process.env.STRIPE_SECRET_KEY || '', STRIPE_WEBHOOK = process.env.STRIPE_WEBHOOK_SECRET || '';
// Stripe tells us a checkout finished; coins are credited once per checkout session.
app.post('/api/stripe/webhook', express.raw({ type: 'application/json', limit: '256kb' }), (req, res) => {
  const payload = req.body.toString('utf8');
  if (!Wallet.verifyStripe(payload, req.get('stripe-signature'), STRIPE_WEBHOOK)) return res.status(400).send('bad signature');
  let ev; try { ev = JSON.parse(payload) } catch { return res.status(400).send('bad json') }
  // Season passes, refunds and disputes are handled by the platform; coin packs here (as before).
  // Saved to disk before Stripe hears back, so a crash means Stripe retries instead of a lost purchase.
  if (platform && platform.onStripe(ev)) { Store.flushAll(); return res.json({ received: true }) }
  if (ev.type === 'checkout.session.completed') {
    const s = ev.data && ev.data.object || {}, uid = s.metadata && s.metadata.uid, pack = s.metadata && s.metadata.pack;
    if (uid && pack && s.payment_status === 'paid') { const w = walletOf(uid), r = Wallet.creditPack(w, s.id, pack, { paymentIntent: s.payment_intent }); persistWallets(); Store.flushAll(); if (r.coins) notifyUser(uid, { t: 'coins', n: r.coins, coins: w.coins, why: 'purchase' }) }
  }
  res.json({ received: true });
});
app.use(express.json({ limit: '16kb' }));

app.get('/auth/discord', (req, res) => {
  if (!CLIENT_ID || !CLIENT_SECRET) return res.status(500).send('Discord login is not configured yet. Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET in .env (see README.md).');
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie('oauth_state', state + '|' + safeNext(req.query.next), { httpOnly: true, sameSite: 'lax', secure: BASE_URL.startsWith('https'), maxAge: 10 * 60e3 });
  const url = new URL('https://discord.com/oauth2/authorize');
  url.search = new URLSearchParams({ client_id: CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT_URI, scope: 'identify', state });
  res.redirect(url.toString());
});

app.get('/auth/discord/callback', async (req, res) => {
  const [state, next] = (parseCookies(req).oauth_state || '').split('|');
  res.clearCookie('oauth_state');
  if (req.query.error) return res.redirect('/?login=cancelled');
  if (!req.query.code || !state || req.query.state !== state) return res.status(400).send('Login failed (state mismatch). <a href="/">Try again</a>');
  try {
    const token = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: 'authorization_code', code: req.query.code, redirect_uri: REDIRECT_URI }),
    }).then(r => r.json());
    if (!token.access_token) throw new Error(token.error_description || token.error || 'no access token');
    const me = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: 'Bearer ' + token.access_token } }).then(r => r.json());
    if (!me.id) throw new Error('could not read Discord profile');
    const avatar = me.avatar
      ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=64`
      : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(me.id) >> 22n) % 6n)}.png`;
    startSession(res, { id: me.id, name: me.global_name || me.username, avatar });
    res.redirect(safeNext(next));
  } catch (e) {
    console.error('Discord login failed:', e.message);
    res.status(502).send('Discord login failed. <a href="/">Try again</a>');
  }
});

// Local testing only: log in under any name without Discord. Off unless DEV_LOGIN=1.
if (DEV_LOGIN) {
  app.get('/auth/dev', (req, res) => {
    const name = String(req.query.name || 'Tester').slice(0, 24);
    startSession(res, { id: 'dev-' + name.toLowerCase().replace(/[^a-z0-9]/g, ''), name, avatar: '' });
    res.redirect(safeNext(req.query.next));
  });
}

app.get('/auth/logout', (req, res) => {
  const sid = parseCookies(req).sid;
  if (sid) { sessions.delete(sid); persistSessions() }
  res.clearCookie('sid');
  res.redirect('/');
});

app.get('/api/me', (req, res) => {
  const user = userOf(req);
  if (!user) return res.status(401).json({ error: 'login required', discord: !!(CLIENT_ID && CLIENT_SECRET), devLogin: DEV_LOGIN });
  res.json({ user: { ...user, coins: wallets[user.id] ? wallets[user.id].coins : 0, cos: cosOf(user.id), clan: platform.clanTag(user.id), admin: platform.isAdmin(user.id) }, env: APP_ENV });
});
// ---- Shop: browse, buy with coins, equip cosmetics, turn boosts on or off, buy coins with Stripe ----
const shopView = id => { const w = walletOf(id); return { coins: w.coins, owned: w.owned, equipped: w.equipped, boosts: w.boosts, armed: w.armed, cos: Wallet.publicCos(w) } };
app.get('/api/shop', (req, res) => {
  const user = userOf(req);
  if (!user) return res.status(401).json({ error: 'login required' });
  res.json({ catalog: Wallet.CATALOG.filter(it => !it.rotation), packs: Wallet.PACKS, payments: !!(STRIPE_KEY && STRIPE_WEBHOOK), wallet: shopView(user.id), twoCoin: Wallet.TWO_COIN });
});
const shopTimes = new Map();
function shopAction(req, res, fn) {
  const user = userOf(req);
  if (!user) return res.status(401).json({ error: 'login required' });
  const now = Date.now(), t = (shopTimes.get(user.id) || []).filter(x => now - x < 5000);
  if (t.length >= 12) return res.status(429).json({ error: 'Slow down a little.' });
  shopTimes.set(user.id, t.concat(now));
  const w = walletOf(user.id), out = fn(w, req.body || {});
  if (out.error) return res.status(400).json({ error: out.error });
  persistWallets(); Store.flushAll(); refreshRooms(user.id);
  res.json({ ok: true, wallet: shopView(user.id) });
}
app.post('/api/shop/buy', (req, res) => shopAction(req, res, (w, b) => Wallet.buy(w, String(b.item || ''))));
app.post('/api/shop/equip', (req, res) => shopAction(req, res, (w, b) => Wallet.equip(w, String(b.slot || ''), b.item ? String(b.item) : null)));
app.post('/api/shop/arm', (req, res) => shopAction(req, res, (w, b) => Wallet.arm(w, String(b.item || ''), !!b.on)));
app.post('/api/shop/checkout', async (req, res) => {
  const user = userOf(req);
  if (!user) return res.status(401).json({ error: 'login required' });
  if (!STRIPE_KEY || !STRIPE_WEBHOOK) return res.status(503).json({ error: 'Coin purchases are not set up yet.' });
  const pack = Wallet.PACKS.find(p => p.id === String((req.body || {}).pack || ''));
  if (!pack) return res.status(400).json({ error: 'Unknown pack.' });
  try {
    const body = new URLSearchParams({ mode: 'payment', 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': String(pack.cents),
      'line_items[0][price_data][product_data][name]': pack.label + ' · Game Night Arcade', success_url: BASE_URL + '/shop.html?paid=1', cancel_url: BASE_URL + '/shop.html?cancelled=1',
      client_reference_id: user.id, 'metadata[uid]': user.id, 'metadata[pack]': pack.id });
    const r = await fetch('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', headers: { Authorization: 'Bearer ' + STRIPE_KEY, 'Content-Type': 'application/x-www-form-urlencoded' }, body }).then(x => x.json());
    if (!r.url) throw new Error((r.error && r.error.message) || 'no checkout url');
    res.json({ url: r.url });
  } catch (e) { console.error('Stripe checkout failed:', e.message); res.status(502).json({ error: 'Could not start the payment. Try again later.' }) }
});

// Account-synced game library preferences: favorites, pins, custom order and recents.
function preferencesOf(id){const u=social.users[id]||(social.users[id]={code:friendCode()});return Preferences.normalize(u.library||{},GAMES)}
function savePreferences(id,value){social.users[id].library=value;persistSocial();return value}
app.get('/api/library', (req,res)=>{const user=userOf(req);if(!user)return res.status(401).json({error:'login required'});res.json(preferencesOf(user.id))});
app.post('/api/library/favorite', (req,res)=>{const user=userOf(req);if(!user)return res.status(401).json({error:'login required'});try{res.json(savePreferences(user.id,Preferences.favorite(preferencesOf(user.id),req.body?.game,!!req.body?.favorite,GAMES)))}catch(e){res.status(400).json({error:e.message})}});
app.post('/api/library/pin', (req,res)=>{const user=userOf(req);if(!user)return res.status(401).json({error:'login required'});try{res.json(savePreferences(user.id,Preferences.pin(preferencesOf(user.id),req.body?.game,!!req.body?.pinned,GAMES)))}catch(e){res.status(400).json({error:e.message})}});
app.post('/api/library/order', (req,res)=>{const user=userOf(req);if(!user)return res.status(401).json({error:'login required'});try{res.json(savePreferences(user.id,Preferences.reorder(preferencesOf(user.id),req.body?.games,GAMES)))}catch(e){res.status(400).json({error:e.message})}});
app.post('/api/library/recent', (req,res)=>{const user=userOf(req);if(!user)return res.status(401).json({error:'login required'});try{res.json(savePreferences(user.id,Preferences.played(preferencesOf(user.id),req.body?.game,req.body?.mode,GAMES)))}catch(e){res.status(400).json({error:e.message})}});

// Change your nickname (2-20 characters). An empty name goes back to your Discord name.
// It updates every login session, friends lists and any room you're in.
const nickTimes = new Map();
app.post('/api/nickname', (req, res) => {
  const user = userOf(req);
  if (!user) return res.status(401).json({ error: 'login required' });
  const last = nickTimes.get(user.id) || 0;
  if (Date.now() - last < 1500) return res.status(429).json({ error: 'Please wait a moment before changing your name again.' });
  let name = String((req.body && req.body.name) || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
  if (name && (name.length < 2 || name.length > 20)) return res.status(400).json({ error: 'Nicknames need 2 to 20 characters.' });
  nickTimes.set(user.id, Date.now());
  const u = rememberUser(user);
  if (name) u.nick = name; else { delete u.nick; name = u.discordName || user.discordName || user.name }
  for (const s of sessions.values()) if (s.user && s.user.id === user.id) s.user.name = name;
  u.name = name; persistSocial(); persistSessions();
  for (const room of rooms.values()) { const m = room.members.find(x => x.id === user.id); if (m) { m.name = name; broadcastRoom(room); saveRooms() } }
  res.json({ ok: true, user: { ...user, name } });
});

// ---- Stats (persisted): games played and won per player, weekly wins for leaderboards ----
const STATS_FILE = path.join(DATA_DIR, '.stats.json');
const statsStore = Store.open(STATS_FILE, { users: {}, weeks: {}, months: {} }, 800);
const stats = statsStore.data;
// One-time production migration: clear every player's career and leaderboard
// progress while preserving accounts, sessions, friends, and room data.
const PROGRESSION_RESET_VERSION = 1;
if (stats.resetVersion !== PROGRESSION_RESET_VERSION) {
  stats.users = {};
  stats.weeks = {};
  stats.resetVersion = PROGRESSION_RESET_VERSION;
  fs.writeFileSync(STATS_FILE, JSON.stringify(stats));
}
const persistStats = () => statsStore.save();
function weekKey(t = Date.now()) { const d = new Date(t); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10) }
function recordResult(game, players, winners, matchId) {
  const isDraw = winners.length !== 1;
  for (const id of players) {
    const opponents = players.filter(x => x !== id).map(x => brief(x).name);
    stats.users[id] = Career.applyMatch(stats.users[id], { id: matchId, game, won: winners.includes(id), draw: isDraw, opponents }).career;
  }
  persistStats();
}
const sum = o => Object.values(o || {}).reduce((a, b) => a + b, 0);
const BADGES = [
  ['first', '🥇', 'First win', 'Win any game', s => sum(s.won) >= 1],
  ['roll', '🔥', 'On a roll', 'Win 10 games', s => sum(s.won) >= 10],
  ['champ', '👑', 'Champion', 'Win 50 games', s => sum(s.won) >= 50],
  ['regular', '🎮', 'Regular', 'Play 25 games', s => sum(s.played) >= 25],
  ['explorer', '🧭', 'Explorer', 'Play 5 different games', s => Object.keys(s.played || {}).length >= 5],
  ['mogul', '🌍', 'Monopoly mogul', 'Win 5 games of World Monopoly', s => (s.won['world-monopoly'] || 0) >= 5],
  ['baron', '🏙️', 'Block baron', 'Win 3 games of Block Baron', s => (s.won['block-baron'] || 0) >= 3],
  ['bullseye', '🎯', 'Bullseye', 'Win 3 games of Darts', s => (s.won.darts || 0) >= 3],
  ['shark', '🃏', 'Card shark', 'Win 5 games of Uno or Hold\'em', s => (s.won.uno || 0) + (s.won.holdem || 0) >= 5],
  ['artist', '🎨', 'Artist', 'Win 3 games of Draw & Guess', s => (s.won['draw-guess'] || 0) >= 3],
  ['putter', '⛳', 'Ace putter', 'Win 3 rounds of Minigolf', s => (s.won.minigolf || 0) >= 3],
  ['hustler', '🎱', 'Pool hustler', 'Win 3 games of 8 Ball', s => (s.won['eight-ball'] || 0) >= 3],
  ['racer', '🎲', 'Ludo racer', 'Win 3 games of Ludo', s => (s.won.ludo || 0) >= 3],
  ['tactician', '♟️', 'Tactician', 'Win 3 games of Chess or Checkers', s => (s.won.chess || 0) + (s.won.checkers || 0) >= 3],
  ['admiral', '🚢', 'Admiral', 'Win 3 games of Battleship', s => (s.won.battleship || 0) >= 3],
  ['brain', '🧠', 'Big brain', 'Win 3 Trivia games', s => (s.won.trivia || 0) >= 3],
  ['spy', '🕵️', 'Spymaster', 'Win 3 games of Code Words', s => (s.won.codewords || 0) >= 3],
  ['four', '🔴', 'Four in a row', 'Win 3 games of Connect 4', s => (s.won.connect4 || 0) >= 3],
  ['dice', '🎲', 'Dice master', 'Win 3 games of Yahtzee', s => (s.won.yahtzee || 0) >= 3],
  ['new-six', '🌟', 'Game explorer', 'Win one of the newest six games', s => ['dots-boxes', 'twenty-questions', 'knockout', 'tanks', 'shuffleboard', 'mancala'].some(g => (s.won[g] || 0) >= 1)],
];
app.get('/api/profile/:id', (req, res) => {
  const user = userOf(req);
  if (!user) return res.status(401).json({ error: 'login required' });
  const id = req.params.id === 'me' ? user.id : String(req.params.id);
  if (!social.users[id]) return res.status(404).json({ error: 'Player not found.' });
  const s = Career.publicCareer(stats.users[id] || { createdAt: social.users[id].createdAt });
  const extra = platform.profileExtra(user.id, id);
  if (extra.private) return res.json({ ...brief(id), me: false, friend: false, private: true, level: s.level, rank: s.rank, banner: extra.banner, clan: extra.clan });
  res.json({ ...brief(id), me: id === user.id, friend: areFriends(user.id, id), accountAge: social.users[id].createdAt || null, ...s, ...extra,
    badges: BADGES.map(([key, icon, name, how, test]) => ({ key, icon, name, how, earned: !!test(s) })) });
});
app.get('/api/career', (req, res) => {
  const user = userOf(req);
  if (!user) return res.status(401).json({ error: 'login required' });
  const career = Career.publicCareer(stats.users[user.id] || { createdAt: social.users[user.id]?.createdAt });
  const favoriteGame = Object.entries(career.played).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  res.json({ ...brief(user.id), ...career, favoriteGame, history: career.history.slice(0, 10) });
});
app.get('/api/leaderboard', (req, res) => {
  if (!userOf(req)) return res.status(401).json({ error: 'login required' });
  const game = String(req.query.game || 'all'), all = req.query.period === 'all', tally = {};
  if (all) for (const [id, s] of Object.entries(stats.users)) tally[id] = game === 'all' ? sum(s.won) : (s.won[game] || 0);
  else { const W = stats.weeks[weekKey()] || {}; for (const [g, m] of Object.entries(W)) if (game === 'all' || g === game) for (const [id, n] of Object.entries(m)) tally[id] = (tally[id] || 0) + n }
  res.json({ week: weekKey(), top: Object.entries(tally).filter(([id, n]) => n > 0 && social.users[id] && !social.users[id].deleted).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([id, wins]) => ({ ...brief(id), wins })) });
});
// Public rooms anyone can join or watch (private and friends-only rooms stay hidden unless you're a friend).
app.get('/api/rooms', (req, res) => {
  const user = userOf(req);
  if (!user) return res.status(401).json({ error: 'login required' });
  const list = [...rooms.values()].filter(r => !r.private && (!r.friendsOnly || areFriends(r.host, user.id)) && r.members.some(m => isOnline(r, m.id)))
    .map(r => ({ code: r.code, game: r.game, host: (r.members.find(m => m.id === r.host) || {}).name || 'Host', players: r.members.filter(m => isOnline(r, m.id)).length, max: r.maxPlayers || null, started: !!r.started, friendsOnly: !!r.friendsOnly }))
    .sort((a, b) => (a.started - b.started) || b.players - a.players).slice(0, 30);
  res.json({ rooms: list });
});
// Game invites from friends: delivered live over the socket, and kept for two minutes for the home page.
const invites = new Map();
const invitesFor = id => (invites.get(id) || []).filter(x => Date.now() - x.ts < 120e3);

app.get('/api/friends', (req, res) => {
  const user = userOf(req);
  if (!user) return res.status(401).json({ error: 'login required' });
  const me = rememberUser(user);
  const outgoing = Object.entries(social.requests).filter(([, from]) => from.includes(user.id)).map(([to]) => brief(to));
  res.json({
    code: me.code,
    friends: friendsOf(user.id).map(id => ({ ...brief(id), online: onlineNow(id), room: presence(id) })).sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name)),
    incoming: (social.requests[user.id] || []).map(brief),
    outgoing,
    invites: invitesFor(user.id).filter(x => rooms.has(x.code)),
  });
});
app.post('/api/friends/:action', (req, res) => {
  const user = userOf(req);
  if (!user) return res.status(401).json({ error: 'login required' });
  rememberUser(user);
  const body = req.body || {};
  let other = String(body.id || '');
  if (body.code) {
    const c = String(body.code).toUpperCase().trim();
    other = Object.keys(social.users).find(id => social.users[id].code === c) || '';
    if (!other) return res.status(404).json({ error: 'No player has that friend code.' });
  }
  if (!other || !social.users[other]) return res.status(404).json({ error: 'Player not found.' });
  if (other === user.id) return res.status(400).json({ error: 'That is your own code.' });
  switch (req.params.action) {
    case 'add':
      if (areFriends(user.id, other)) return res.json({ ok: true, msg: 'You are already friends.' });
      if ((social.requests[user.id] || []).includes(other)) { unlinkReq(other, user.id); link(user.id, other); persistSocial(); return res.json({ ok: true, msg: 'You are now friends with ' + brief(other).name + '.' }) }
      if (!listOf(social.requests, other).includes(user.id)) social.requests[other].push(user.id);
      persistSocial();
      return res.json({ ok: true, msg: 'Friend request sent to ' + brief(other).name + '.' });
    case 'accept':
      if (!(social.requests[user.id] || []).includes(other)) return res.status(400).json({ error: 'No request from that player.' });
      unlinkReq(other, user.id); link(user.id, other); persistSocial();
      return res.json({ ok: true, msg: 'You are now friends with ' + brief(other).name + '.' });
    case 'decline':
      unlinkReq(other, user.id); unlinkReq(user.id, other); persistSocial();
      return res.json({ ok: true });
    case 'remove':
      social.friends[user.id] = friendsOf(user.id).filter(x => x !== other);
      social.friends[other] = friendsOf(other).filter(x => x !== user.id);
      persistSocial();
      return res.json({ ok: true });
  }
  res.status(404).json({ error: 'Unknown action.' });
});

app.get('/api/room/:code', (req, res) => {
  if (!userOf(req)) return res.status(401).json({ error: 'login required' });
  const room = rooms.get(String(req.params.code).toUpperCase());
  if (!room) return res.status(404).json({ error: 'Room not found' });
  const user = userOf(req);
  if (room.friendsOnly && !room.members.some(m => m.id === user.id) && !areFriends(room.host, user.id)) return res.status(403).json({ error: 'That room is for the host\x27s friends only.' });
  res.json({ code: room.code, game: room.game, started: room.started, members: room.members.length });
});

// Pages are served with a version stamp on every local CSS/JS link (from the file's modified time),
// so browsers and Cloudflare never keep an old stylesheet or script after a deploy.
const PUBLIC_DIR = path.join(__dirname, 'public');
const pagesRouter = express.Router();
pagesRouter.get(/^\/(?:[\w-]+\/)*(?:[\w-]+(?:\.html)?)?$/, (req, res, next) => {
  let rel = req.path === '/' ? '/index.html' : req.path.endsWith('/') ? req.path + 'index.html' : req.path;
  if (!rel.endsWith('.html')) rel += '.html';
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return next();
  fs.readFile(file, 'utf8', (err, html) => {
    if (err) return next();
    const dir = path.dirname(file);
    html = html.replace(/(href|src)="([^":?#]+\.(?:css|js))"/g, (m, attr, ref) => {
      try { return attr + '="' + ref + '?v=' + Math.round(fs.statSync(path.join(dir, ref)).mtimeMs).toString(36) + '"' } catch { return m }
    });
    res.set('Cache-Control', 'no-cache').type('html').send(html);
  });
});

// ---- Rooms ----
const rooms = new Map();
// Rooms (members, settings, chat and the latest game state) are saved to disk so a restart or deploy
// doesn't end games: players reconnect, or reload the page, and carry on where they left off.
const ROOMS_FILE = path.join(DATA_DIR, '.rooms.json');
const SAVED_FIELDS = ['code', 'game', 'host', 'friendsOnly', 'private', 'maxPlayers', 'members', 'started', 'state', 'views', 'chat', 'gameNo', 'reportedKeys', 'boosts', 'ranked', 'tournament', 'seats', 'party', 'pending', 'awaySince', 'startedAt', 'lastResultAt', 'acts'];
let roomsTimer = null;
function roomsJson() { return JSON.stringify({ savedAt: Date.now(), rooms: [...rooms.values()].map(r => Object.fromEntries(SAVED_FIELDS.map(k => [k, r[k] ?? null]))) }) }
// At most one write a second, even while a host is sending many updates.
function saveRooms() { if (roomsTimer) return; roomsTimer = setTimeout(() => { roomsTimer = null; fs.writeFile(ROOMS_FILE + '.tmp', roomsJson(), err => { if (!err) fs.rename(ROOMS_FILE + '.tmp', ROOMS_FILE, () => {}) }) }, 1000); if (roomsTimer.unref) roomsTimer.unref() }
function saveRoomsNow() { clearTimeout(roomsTimer); roomsTimer = null; try { fs.writeFileSync(ROOMS_FILE, roomsJson()) } catch (e) { console.error('Could not save rooms:', e.message) } }
{
  const saved = readJson(ROOMS_FILE);
  if (saved && Array.isArray(saved.rooms) && Date.now() - (saved.savedAt || 0) < EMPTY_ROOM_MS) {
    // Everyone is offline right after a restart; rooms nobody comes back to expire as usual.
    for (const s of saved.rooms) if (s && s.code && GAMES.has(s.game) && Array.isArray(s.members) && s.members.length)
      rooms.set(s.code, { ...s, conns: new Map(), emptySince: Date.now(), hostTimer: null, restored: true });
    if (rooms.size) console.log('Restored ' + rooms.size + ' room(s) from the last run.');
  }
}
// Graceful shutdown: save everything, tell browsers to reconnect (they resume where they were), then exit.
// Discord alerts (downtime is checked by scripts/watchdog.js; crashes are reported from here).
const alerts = Alerts.create(process.env.DISCORD_ALERT_WEBHOOK);
const RUN_MARKER = path.join(DATA_DIR, '.running');
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  Alerts.endRun(RUN_MARKER);
  saveRoomsNow();
  try { if (platform) platform.flush(); Store.flushAll(); clearTimeout(persistTimer); Store.writeAtomic(SESSION_FILE, JSON.stringify(Object.fromEntries(sessions))) } catch (e) { console.error('Shutdown save failed:', e.message) }
  for (const c of wss.clients) try { c.close(1012, 'restarting') } catch { }
  setTimeout(() => process.exit(0), 150);
});
// A crash: save what we can, tell Discord, and exit so systemd restarts the server.
process.on('uncaughtException', e => {
  console.error('Crashed:', e && e.stack || e);
  try { saveRoomsNow(); if (platform) platform.flush(); Store.flushAll() } catch { }
  alerts.send('⚠️ The arcade server crashed and is restarting: ' + String(e && e.message || e).slice(0, 200), { force: true }).finally(() => process.exit(1));
  setTimeout(() => process.exit(1), 4000).unref();
});
function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do c = Array.from({ length: 6 }, () => A[crypto.randomInt(A.length)]).join(''); while (rooms.has(c));
  return c;
}
const isOnline = (room, uid) => (room.conns.get(uid) || new Set()).size > 0;
function publicRoom(room) {
  return { code: room.code, game: room.game, host: room.host, started: room.started, gameNo: room.gameNo || 0, friendsOnly: !!room.friendsOnly, private: !!room.private, maxPlayers: room.maxPlayers || null, boosts: room.started ? room.boosts || {} : {}, ...platform.roomExtra(room), members: room.members.map(m => ({ ...m, online: isOnline(room, m.id), cos: cosOf(m.id), clan: platform.clanTag(m.id) })) };
}
function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)) }
function notifyUser(uid, msg) { for (const c of wss.clients) if (c.user && c.user.id === uid) send(c, msg) }
// New cosmetics show up right away in any room you're in.
function refreshRooms(uid) { for (const r of rooms.values()) if (r.members.some(m => m.id === uid)) broadcastRoom(r) }
function toUser(room, uid, msg) { for (const ws of room.conns.get(uid) || []) send(ws, msg) }
function broadcastRoom(room) { for (const m of room.members) toUser(room, m.id, { t: 'room', room: publicRoom(room) }) }
function viewFor(room, uid) { return room.views ? (room.views[uid] ?? room.views['*'] ?? null) : room.state }

function attach(room, ws) {
  const uid = ws.user.id;
  if (!room.conns.has(uid)) room.conns.set(uid, new Set());
  room.conns.get(uid).add(ws);
  ws.room = room;
  room.emptySince = null;
}
function detach(ws) {
  const room = ws.room;
  if (!room) return;
  ws.room = null;
  const set = room.conns.get(ws.user.id);
  if (set) set.delete(ws);
  if (!room.members.some(m => isOnline(room, m.id))) room.emptySince = Date.now();
  broadcastRoom(room);
  if (ws.user.id === room.host && !isOnline(room, room.host)) {
    clearTimeout(room.hostTimer);
    room.hostTimer = setTimeout(() => { if (!isOnline(room, room.host)) migrateHost(room) }, HOST_GRACE_MS);
  }
}
function migrateHost(room) {
  // Spectators never become host: the host runs the game.
  const next = room.members.find(m => m.id !== room.host && !m.spectator && isOnline(room, m.id));
  if (!next) return;
  room.host = next.id;
  broadcastRoom(room); saveRooms();
  if (room.started && room.state) toUser(room, next.id, { t: 'resume', state: room.state });
}
const playersIn = room => room.members.filter(m => !m.watchOnly).length;
function removeMember(room, uid) {
  room.members = room.members.filter(m => m.id !== uid);
  for (const ws of room.conns.get(uid) || []) if (ws.room === room) ws.room = null;
  room.conns.delete(uid);
  saveRooms();
  if (!room.members.length) { rooms.delete(room.code); return }
  if (room.host === uid) migrateHost(room);
  broadcastRoom(room);
}
setInterval(() => {
  for (const room of rooms.values()) if (room.emptySince && Date.now() - room.emptySince > EMPTY_ROOM_MS) { rooms.delete(room.code); saveRooms() }
}, 60e3);

// ---- WebSocket ----
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
server.on('upgrade', (req, socket, head) => {
  const user = new URL(req.url, 'http://x').pathname === '/ws' && userOf(req);
  if (!user) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return }
  if (platform.banned(user.id)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return }
  // Only this site's pages may open a socket with the player's cookie.
  const origin = req.headers.origin; if (origin) { let host = ''; try { host = new URL(origin).host } catch { } if (host !== req.headers.host) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return } }
  // Only a keyed hash of the address is kept, on the socket, for same-network checks in ranked.
  const net = AntiCheat.netKey(AntiCheat.ipOf(req));
  wss.handleUpgrade(req, socket, head, ws => { ws.user = user; ws.net = net; wss.emit('connection', ws) });
});

wss.on('connection', ws => {
  rememberUser(ws.user);
  send(ws, { t: 'hello', user: ws.user });
  platform.onConnect(ws);
  ws.on('close', () => { detach(ws); platform.onClose(ws) });
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw) } catch { return }
    if (!msg || typeof msg !== 'object') return;
    // Only game state may be large; every other message is small.
    if (msg.t !== 'state' && raw.length > 8192) return;
    if (platform.onMessage(ws, msg)) return;
    const uid = ws.user.id;
    const room = ws.room;
    const isHost = room && room.host === uid;
    switch (msg.t) {
      case 'create': {
        if (!GAMES.has(msg.game)) return send(ws, { t: 'error', msg: 'Unknown game.' });
        detach(ws);
        const r = { code: newCode(), game: msg.game, host: uid, friendsOnly: !!msg.friendsOnly, members: [{ id: uid, name: ws.user.name, avatar: ws.user.avatar }], conns: new Map(), started: false, state: null, views: null, emptySince: null };
        rooms.set(r.code, r); saveRooms();
        attach(r, ws);
        send(ws, { t: 'chatlog', list: [] });
        broadcastRoom(r);
        break;
      }
      case 'join': {
        const r = rooms.get(String(msg.code || '').toUpperCase().trim());
        if (!r) return send(ws, { t: 'error', code: 'no-room', msg: 'That room code does not exist or has expired.' });
        if (msg.game && r.game !== msg.game) return send(ws, { t: 'redirect', game: r.game, code: r.code });
        const adminWatch = !!msg.watch && platform.isAdmin(uid);
        if (!r.members.some(m => m.id === uid) && adminWatch) {
          if (r.members.length >= 40) return send(ws, { t: 'error', code: 'full', msg: 'That room is full.' });
          r.members.push({ id: uid, name: ws.user.name, avatar: ws.user.avatar, spectator: true, watchOnly: true });
        } else if (!r.members.some(m => m.id === uid)) {
          if (r.friendsOnly && !areFriends(r.host, uid)) return send(ws, { t: 'error', code: 'friends-only', msg: 'That room is for the host\x27s friends only. Ask them to add you as a friend.' });
          const pol = platform.joinPolicy(r, uid);
          if (pol.error) return send(ws, { t: 'error', code: 'no-room', msg: pol.error });
          if (!pol.spectator && playersIn(r) >= (r.maxPlayers || MAX_MEMBERS)) return send(ws, { t: 'error', code: 'full', msg: 'That room is full.' });
          if (r.members.length >= 40) return send(ws, { t: 'error', code: 'full', msg: 'That room is full.' });
          r.members.push({ id: uid, name: ws.user.name, avatar: ws.user.avatar, ...(pol.spectator ? { spectator: true } : {}) });
        }
        if (ws.room !== r) { detach(ws); attach(r, ws) }
        send(ws, { t: 'chatlog', list: r.chat || [] });
        broadcastRoom(r);
        saveRooms();
        if (r.started && r.host !== uid && !isOnline(r, r.host) && !r.hostTimer)
          r.hostTimer = setTimeout(() => { r.hostTimer = null; if (!isOnline(r, r.host)) migrateHost(r) }, HOST_GRACE_MS);
        if (r.started && r.state) {
          if (r.host === uid) { clearTimeout(r.hostTimer); send(ws, { t: 'resume', state: r.state }) }
          else { const delay = platform.spectatorDelay(r, uid), m2 = { t: 'state', s: viewFor(r, uid) }; if (delay) setTimeout(() => send(ws, m2), delay); else send(ws, m2) }
        }
        break;
      }
      case 'chat': {
        if (!room) return;
        const now = Date.now();
        ws.chatTimes = (ws.chatTimes || []).filter(t => now - t < 5000);
        if (ws.chatTimes.length >= 5) return send(ws, { t: 'error', msg: 'Slow down a little before sending more messages.' });
        // Bad words are masked, links and repeats are dropped, chat-banned players can't talk.
        const f = platform.filterRoomChat(ws, msg.text);
        if (f.error) { if (f.error !== 'empty') send(ws, { t: 'error', msg: f.error }); return }
        ws.chatTimes.push(now);
        const m = { id: uid, name: ws.user.name, avatar: ws.user.avatar, text: f.text, ts: now, cos: cosOf(uid), clan: platform.clanTag(uid) };
        room.chat = (room.chat || []).concat(m).slice(-60);
        for (const mem of room.members) if (platform.chatVisible(mem.id, uid)) toUser(room, mem.id, { t: 'chat', m });
        saveRooms();
        break;
      }
      case 'settings':
        if (!isHost) return;
        if ('friendsOnly' in msg) room.friendsOnly = !!msg.friendsOnly;
        if ('private' in msg) room.private = !!msg.private;
        if ('maxPlayers' in msg) { const n = Math.round(Number(msg.maxPlayers)); room.maxPlayers = n >= 1 && n <= MAX_MEMBERS ? n : null }
        broadcastRoom(room); saveRooms();
        break;
      case 'privacy':
        if (!isHost) return;
        room.friendsOnly = !!msg.friendsOnly;
        broadcastRoom(room);
        break;
      case 'leave':
        if (room) { platform.onLeave(room, uid); detach(ws); removeMember(room, uid) }
        break;
      case 'start':
        if (!isHost || room.started) return;
        // Ranked and tournament matches start only with both players here, and never with paid boosts.
        if (room.seats && !room.seats.every(id => isOnline(room, id))) return send(ws, { t: 'error', msg: 'Waiting for your opponent to join.' });
        if ((room.ranked && room.ranked.done) || (room.tournament && room.tournament.done)) return send(ws, { t: 'error', msg: 'This match is over. Find a new one from the menu.' });
        room.started = true; room.state = null; room.views = null; room.gameNo = (room.gameNo || 0) + 1;
        room.startedAt = Date.now(); room.lastResultAt = null; room.acts = {}; room.floods = {};
        room.boosts = {};
        if (platform.onStart(room).allowBoosts) {
          for (const m of room.members) if (!m.spectator && isOnline(room, m.id) && wallets[m.id]) { const used = Wallet.takeBoosts(walletOf(m.id), room.game); if (used.length) room.boosts[m.id] = used }
          if (Object.keys(room.boosts).length) persistWallets();
        }
        broadcastRoom(room); saveRooms();
        break;
      case 'lobby':
        if (!isHost) return;
        room.started = false; room.state = null; room.views = null;
        // Watchers of the last game can play the next one (except in ranked or tournament matches).
        if (!room.seats) for (const m of room.members) if (!m.watchOnly) delete m.spectator;
        broadcastRoom(room); saveRooms();
        break;
      case 'action':
        if (!room || !room.started) return;
        if (!platform.allowAction(ws, room, uid)) return;
        if (!isOnline(room, room.host)) return send(ws, { t: 'error', msg: 'The host is reconnecting. Try again in a moment.' });
        toUser(room, room.host, { t: 'action', uid, a: msg.a });
        break;
      case 'result': {
        // The host reports the winners once per game; only room members count.
        const key = String(msg.round || room.gameNo || 0).slice(0, 40);
        if (!isHost || !room.started || (room.reportedKeys || []).includes(key)) return;
        const ids = new Set(room.members.map(m => m.id));
        const players = [...new Set((msg.players || []).map(String))].filter(id => ids.has(id));
        const winners = [...new Set((msg.winners || []).map(String))].filter(id => players.includes(id));
        if (!players.length) return;
        room.reportedKeys = (room.reportedKeys || []).concat(key).slice(-60);
        // Anti-cheat: results that came in impossibly fast, or from a player under review, are not recorded.
        const chk = platform.checkReport(room, players, winners, key);
        if (!chk.ok) { saveRooms(); return send(ws, { t: 'error', msg: chk.msg }) }
        room.lastResultAt = Date.now();
        recordResult(room.game, players, winners, room.code + ':' + key); saveRooms();
        for (const id of players) toUser(room, id, { t: 'progression', career: Career.publicCareer(stats.users[id]), match: stats.users[id].history[0] });
        // Coins, challenges, season XP, ratings and the rest follow once other players confirm the result.
        platform.onResult(room, { key, matchId: room.code + ':' + key, players, winners, bots: Number(msg.bots) || 0, suspect: chk.suspect });
        break;
      }
      case 'confirm':
        // Another player's browser saw the same game end; see platform.onConfirm.
        if (room && room.started && Array.isArray(msg.winners)) platform.onConfirm(ws, room, msg);
        break;
      case 'quick': {
        // Quick Play: the fullest open public room of this game with a free seat, if any.
        if (!GAMES.has(msg.game)) return;
        const open = [...rooms.values()].filter(r => r.game === msg.game && !r.started && !r.private && !r.friendsOnly && isOnline(r, r.host) && playersIn(r) < (r.maxPlayers || MAX_MEMBERS))
          .sort((a, b) => b.members.length - a.members.length)[0];
        send(ws, { t: 'quickRoom', code: open ? open.code : null });
        break;
      }
      case 'invite': {
        const to = String(msg.to || '');
        if (!room || !areFriends(uid, to) || !platform.mayInvite(uid, to)) return;
        const inv = { from: uid, name: ws.user.name, avatar: ws.user.avatar, game: room.game, code: room.code, ts: Date.now() };
        invites.set(to, invitesFor(to).filter(x => x.from !== uid).concat(inv).slice(-5));
        for (const c of wss.clients) if (c.user && c.user.id === to) send(c, { t: 'invite', inv });
        send(ws, { t: 'invited', to });
        break;
      }
      case 'react': {
        const REACTS = ['😂', '🔥', '😡', '👏', '😮', '❤️', '👍', '🎉'];
        // Extra emoji come from emote packs the player owns (reaction pack, season packs, shop packs).
        if (!room || !(REACTS.includes(msg.e) || (wallets[uid] && Wallet.emotesOf(walletOf(uid)).includes(msg.e)))) return;
        const now = Date.now();
        ws.reactTimes = (ws.reactTimes || []).filter(t => now - t < 3000);
        if (ws.reactTimes.length >= 4) return;
        ws.reactTimes.push(now);
        for (const m of room.members) toUser(room, m.id, { t: 'react', e: msg.e, id: uid, name: ws.user.name, cos: cosOf(uid) });
        break;
      }
      case 'state':
        if (!isHost || !room.started) return;
        room.state = msg.full;
        room.views = msg.views || null;
        for (const m of room.members) if (m.id !== uid) {
          const delay = platform.spectatorDelay(room, m.id), msg2 = { t: 'state', s: viewFor(room, m.id) };
          if (delay) setTimeout(() => toUser(room, m.id, msg2), delay); else toUser(room, m.id, msg2);
        }
        saveRooms();
        break;
    }
  });
});

platform = Platform.init({ app, DATA_DIR, userOf, social, stats, wallets, walletOf, persistWallets, persistStats, persistSocial, cosOf, brief, areFriends, friendsOf, notifyUser, rooms, isOnline, broadcastRoom, toUser, saveRooms, newCode, GAMES, BASE_URL, ADMIN_IDS, STRIPE_KEY, STRIPE_WEBHOOK, onlineNow, wss, refreshRooms, endSessions, alerts });
// Pages and static files are registered after the API so API routes always win.
// The admin page only exists for admins: everyone else, logged in or not, gets a plain 404.
app.use((req, res, next) => {
  let p; try { p = decodeURIComponent(req.path) } catch { p = req.path } p = path.posix.normalize(p);
  if (!/^\/+admin(\.html)?\/*$/i.test(p)) return next();
  const u = userOf(req); if (u && platform.isAdmin(u.id)) { res.set('Cache-Control', 'no-store'); return next() }
  res.set('Cache-Control', 'no-store').status(404).type('text').send('Not found');
});
app.use(pagesRouter);
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((err, req, res, next) => { Log.error('request failed', { url: req.path, err: err.message }); res.status(err.status || 500).json({ error: err.status === 400 ? 'Bad request.' : 'Something went wrong.' }) });
process.on('unhandledRejection', e => Log.error('unhandled rejection', { err: String(e && e.message || e) }));

// HOST=127.0.0.1 keeps the app private when it sits behind a reverse proxy.
server.listen(PORT, process.env.HOST || undefined, () => {
  console.log(`Game Night Arcade running at ${BASE_URL}`);
  if (Alerts.startRun(RUN_MARKER).unclean) alerts.send('⚠️ The arcade server restarted after stopping unexpectedly (crash, out of memory or a server reboot). It is back up now.', { force: true });
  if (!CLIENT_ID || !CLIENT_SECRET) console.log('Discord login is NOT configured. Copy .env.example to .env and fill it in.');
  if (DEV_LOGIN) console.log('DEV_LOGIN is on: anyone can log in without Discord. Turn it off before sharing.');
});
