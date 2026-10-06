// Game Night Arcade server: Discord login, game rooms with join codes, and a
// WebSocket relay. The room host's browser runs the game; everyone else sends
// actions to the host and receives state back through this server.
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');

loadEnv();
const PORT = Number(process.env.PORT) || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const DEV_LOGIN = process.env.DEV_LOGIN === '1';
const REDIRECT_URI = BASE_URL + '/auth/discord/callback';
const GAMES = new Set(['ludo', 'minigolf', 'blackjack', 'three-card', 'eight-ball', 'uno', 'draw-guess', 'darts', 'world-monopoly', 'block-baron', 'holdem']);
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
const SESSION_FILE = path.join(__dirname, '.sessions.json');
const sessions = new Map(Object.entries(readJson(SESSION_FILE) || {}));
let persistTimer = null;
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
function persistSessions() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => fs.writeFile(SESSION_FILE, JSON.stringify(Object.fromEntries(sessions)), () => {}), 500);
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
const SOCIAL_FILE = path.join(__dirname, '.friends.json');
const social = Object.assign({ users: {}, friends: {}, requests: {} }, readJson(SOCIAL_FILE) || {});
let socialTimer = null;
function persistSocial() {
  clearTimeout(socialTimer);
  socialTimer = setTimeout(() => fs.writeFile(SOCIAL_FILE, JSON.stringify(social), () => {}), 500);
}
function friendCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', used = new Set(Object.values(social.users).map(u => u.code));
  let c; do c = Array.from({ length: 6 }, () => A[crypto.randomInt(A.length)]).join(''); while (used.has(c));
  return c;
}
function rememberUser(user) {
  const u = social.users[user.id] || (social.users[user.id] = { code: friendCode() });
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
const brief = id => { const u = social.users[id] || {}; return { id, name: u.name || 'Player', avatar: u.avatar || '' } };
// Where a user is right now: the room they are connected to, if any.
function presence(id) {
  for (const r of rooms.values()) if (r.members.some(m => m.id === id) && isOnline(r, id)) return { code: r.code, game: r.game, started: r.started, players: r.members.filter(m => isOnline(r, m.id)).length, friendsOnly: !!r.friendsOnly, private: !!r.private, host: r.host === id };
  return null;
}
const onlineNow = id => [...wss.clients].some(ws => ws.user && ws.user.id === id);

// ---- HTTP routes ----
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

app.get('/auth/discord', (req, res) => {
  if (!CLIENT_ID || !CLIENT_SECRET) return res.status(500).send('Discord login is not configured yet. Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET in .env (see README.md).');
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie('oauth_state', state + '|' + safeNext(req.query.next), { httpOnly: true, sameSite: 'lax', maxAge: 10 * 60e3 });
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
  res.json({ user });
});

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
app.get(/^\/(?:[\w-]+\/)*(?:[\w-]+(?:\.html)?)?$/, (req, res, next) => {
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
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// ---- Rooms ----
const rooms = new Map();
// Rooms (members, settings, chat and the latest game state) are saved to disk so a restart or deploy
// doesn't end games: players reconnect, or reload the page, and carry on where they left off.
const ROOMS_FILE = path.join(__dirname, '.rooms.json');
const SAVED_FIELDS = ['code', 'game', 'host', 'friendsOnly', 'private', 'maxPlayers', 'members', 'started', 'state', 'views', 'chat'];
let roomsTimer = null;
function roomsJson() { return JSON.stringify({ savedAt: Date.now(), rooms: [...rooms.values()].map(r => Object.fromEntries(SAVED_FIELDS.map(k => [k, r[k] ?? null]))) }) }
// At most one write a second, even while a host is sending many updates.
function saveRooms() { if (roomsTimer) return; roomsTimer = setTimeout(() => { roomsTimer = null; fs.writeFile(ROOMS_FILE + '.tmp', roomsJson(), err => { if (!err) fs.rename(ROOMS_FILE + '.tmp', ROOMS_FILE, () => {}) }) }, 1000) }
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
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { saveRoomsNow(); process.exit(0) });
function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do c = Array.from({ length: 6 }, () => A[crypto.randomInt(A.length)]).join(''); while (rooms.has(c));
  return c;
}
const isOnline = (room, uid) => (room.conns.get(uid) || new Set()).size > 0;
function publicRoom(room) {
  return { code: room.code, game: room.game, host: room.host, started: room.started, friendsOnly: !!room.friendsOnly, private: !!room.private, maxPlayers: room.maxPlayers || null, members: room.members.map(m => ({ ...m, online: isOnline(room, m.id) })) };
}
function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)) }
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
  const next = room.members.find(m => m.id !== room.host && isOnline(room, m.id));
  if (!next) return;
  room.host = next.id;
  broadcastRoom(room); saveRooms();
  if (room.started && room.state) toUser(room, next.id, { t: 'resume', state: room.state });
}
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
  wss.handleUpgrade(req, socket, head, ws => { ws.user = user; wss.emit('connection', ws) });
});

wss.on('connection', ws => {
  rememberUser(ws.user);
  send(ws, { t: 'hello', user: ws.user });
  ws.on('close', () => detach(ws));
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw) } catch { return }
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
        if (!r.members.some(m => m.id === uid)) {
          if (r.friendsOnly && !areFriends(r.host, uid)) return send(ws, { t: 'error', code: 'friends-only', msg: 'That room is for the host\x27s friends only. Ask them to add you as a friend.' });
          if (r.members.length >= (r.maxPlayers || MAX_MEMBERS)) return send(ws, { t: 'error', code: 'full', msg: 'That room is full.' });
          r.members.push({ id: uid, name: ws.user.name, avatar: ws.user.avatar });
        }
        if (ws.room !== r) { detach(ws); attach(r, ws) }
        send(ws, { t: 'chatlog', list: r.chat || [] });
        broadcastRoom(r);
        saveRooms();
        if (r.started && r.host !== uid && !isOnline(r, r.host) && !r.hostTimer)
          r.hostTimer = setTimeout(() => { r.hostTimer = null; if (!isOnline(r, r.host)) migrateHost(r) }, HOST_GRACE_MS);
        if (r.started && r.state) {
          if (r.host === uid) { clearTimeout(r.hostTimer); send(ws, { t: 'resume', state: r.state }) }
          else send(ws, { t: 'state', s: viewFor(r, uid) });
        }
        break;
      }
      case 'chat': {
        if (!room) return;
        const text = String(msg.text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
        if (!text) return;
        const now = Date.now();
        ws.chatTimes = (ws.chatTimes || []).filter(t => now - t < 5000);
        if (ws.chatTimes.length >= 5) return send(ws, { t: 'error', msg: 'Slow down a little before sending more messages.' });
        ws.chatTimes.push(now);
        const m = { id: uid, name: ws.user.name, avatar: ws.user.avatar, text, ts: now };
        room.chat = (room.chat || []).concat(m).slice(-60);
        for (const mem of room.members) toUser(room, mem.id, { t: 'chat', m });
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
        if (room) { detach(ws); removeMember(room, uid) }
        break;
      case 'start':
        if (!isHost) return;
        room.started = true; room.state = null; room.views = null;
        broadcastRoom(room); saveRooms();
        break;
      case 'lobby':
        if (!isHost) return;
        room.started = false; room.state = null; room.views = null;
        broadcastRoom(room); saveRooms();
        break;
      case 'action':
        if (!room || !room.started) return;
        if (!isOnline(room, room.host)) return send(ws, { t: 'error', msg: 'The host is reconnecting. Try again in a moment.' });
        toUser(room, room.host, { t: 'action', uid, a: msg.a });
        break;
      case 'state':
        if (!isHost || !room.started) return;
        room.state = msg.full;
        room.views = msg.views || null;
        for (const m of room.members) if (m.id !== uid) toUser(room, m.id, { t: 'state', s: viewFor(room, m.id) });
        saveRooms();
        break;
    }
  });
});

// HOST=127.0.0.1 keeps the app private when it sits behind a reverse proxy.
server.listen(PORT, process.env.HOST || undefined, () => {
  console.log(`Game Night Arcade running at ${BASE_URL}`);
  if (!CLIENT_ID || !CLIENT_SECRET) console.log('Discord login is NOT configured. Copy .env.example to .env and fill it in.');
  if (DEV_LOGIN) console.log('DEV_LOGIN is on: anyone can log in without Discord. Turn it off before sharing.');
});
