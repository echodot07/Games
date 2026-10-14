'use strict';
// The arcade platform services: challenges, login rewards, achievements, mastery, ranked play and
// matchmaking, season pass, rotating shop and gifting, clans, parties, player safety, tournaments,
// spectating, the 3D arcade's presence, admin tools and analytics.
//
// server.js owns accounts, rooms and the game relay; it hands its context to init() and calls the
// returned hooks at the points where these services need to act.
//
// Trust model: each game's rules run in the host player's browser. A result the host reports is only
// "verified" once another player's browser, which runs the same result check on the state it was sent,
// reports the same winners. Ranked ratings need a verified result (or a server-decided forfeit).
// Rewards for unconfirmed results (e.g. everyone else left) are still paid in casual play, but a
// disagreement pays nothing and is flagged for an admin.
const path = require('path');
const crypto = require('crypto');
const Store = require('./store');
const Log = require('./log');
const { V, shape, limiter } = require('./validate');
const Wallet = require('./wallet');
const Career = require('./career');
const G = require('./games');
const P = require('./progression');
const Rating = require('./rating');
const MM = require('./matchmaking');
const Season = require('./season');
const Shop = require('./shop');
const Clans = require('./clans');
const Parties = require('./parties');
const Mod = require('./moderation');
const AC = require('./anticheat');
const Tour = require('./tournaments');
const Admin = require('./admin');
const Analytics = require('./analytics');

const CONFIRM_MS = 20e3, FORFEIT_MS = 60e3, RANKED_SHOW_MS = 3 * 60e3, SPECTATOR_DELAY_MS = 4000;

// Reward-only cosmetics that aren't generated per season or per game.
Wallet.register([
  { id: 'frame_streak', slot: 'frame', name: 'Streak frame', style: 'streak', icon: '📆', rarity: 'epic', desc: 'Day 7 of the login calendar', source: 'login' },
  { id: 'title_streak_7', slot: 'title', name: '7-day streak', text: '📆 Regular', icon: '📆', rarity: 'rare', desc: 'Log in 7 days in a row', source: 'login' },
  { id: 'title_streak_30', slot: 'title', name: '30-day streak', text: '📆 Devoted', icon: '📆', rarity: 'epic', desc: 'Log in 30 days in a row', source: 'login' },
  { id: 'title_streak_90', slot: 'title', name: '90-day streak', text: '📆 Unstoppable', icon: '📆', rarity: 'legendary', desc: 'Log in 90 days in a row', source: 'login' },
  { id: 'title_streak_365', slot: 'title', name: '365-day streak', text: '📆 Year One', icon: '📆', rarity: 'legendary', desc: 'Log in 365 days in a row', source: 'login' },
  { id: 'title_champion', slot: 'title', name: 'Tournament champion', text: '🏆 Champion', icon: '🏆', rarity: 'legendary', desc: 'Win an official tournament', source: 'tournament' },
]);
Wallet.addResolver(Season.seasonItem);
Wallet.addResolver(P.masteryItem);

function init(ctx) {
  const { app, DATA_DIR, userOf, social, stats, wallets, walletOf, persistWallets, persistStats, cosOf, brief, areFriends, friendsOf, notifyUser, rooms, isOnline, broadcastRoom, toUser, saveRooms, newCode, GAMES, BASE_URL, ADMIN_IDS, STRIPE_KEY, STRIPE_WEBHOOK, onlineNow, wss } = ctx, alerts = ctx.alerts || { configured: false, send: async () => ({ ok: false }) };
  const file = n => path.join(DATA_DIR, n);
  const prog = Store.open(file('.progress.json'), { users: {}, payments: {}, rarity: {} });
  const ranked = Store.open(file('.ranked.json'), { season: 0, games: {}, overall: {}, matches: [], pairs: {}, archive: {}, recent: {}, cooldown: {} });
  const community = Store.open(file('.community.json'), { clans: {}, parties: {} });
  const modStore = Store.open(file('.moderation.json'), {});
  const tourStore = Store.open(file('.tournaments.json'), {});
  const adminStore = Store.open(file('.admin.json'), {});
  const anaStore = Store.open(file('.analytics.json'), {});
  const ledger = Store.ledger(file('.ledger.jsonl'));
  Clans.ensure(community.data.clans); Parties.ensure(community.data.parties);
  const clanS = community.data.clans, partyS = community.data.parties, modS = Mod.ensure(modStore.data), tourS = Tour.ensure(tourStore.data), adm = Admin.ensure(adminStore.data);
  const secret = process.env.ANALYTICS_SALT || crypto.createHash('sha256').update(String(process.env.DISCORD_CLIENT_SECRET || DATA_DIR)).digest('hex');
  const ana = Analytics.make(Analytics.ensure(anaStore.data), secret);
  Wallet.setLedger(e => ledger.append(e));
  const cfg = () => adm.config;
  const flag = k => cfg().flags[k] !== false;
  function applyConfig() { Season.configure(cfg().season); P.setMasteryCurve(cfg().mastery.base, cfg().mastery.step); Mod.setWords(cfg().words) }
  applyConfig();
  const isAdmin = uid => Admin.isAdmin(adm, ADMIN_IDS, uid);

  // ---- helpers ----
  const progOf = uid => { const u = prog.data.users[uid] || (prog.data.users[uid] = {}); P.ensureUser(u); u.season = Season.ensure(u.season); return u };
  const careerOf = uid => Career.publicCareer(stats.users[uid] || { createdAt: (social.users[uid] || {}).createdAt });
  const levelOf = uid => careerOf(uid).level;
  const extraTemplates = () => (cfg().challenges.extra || []).map(t => Object.assign({}, t, { text: n => t.textTpl.replace('{n}', n) }));
  const refreshProg = (uid, now = Date.now()) => P.refresh(progOf(uid), uid, stats.users[uid], levelOf(uid), now, { extra: extraTemplates(), ranked: flag('ranked') });
  const nameOf = id => brief(id);
  const accountAgeDays = uid => (Date.now() - ((social.users[uid] || {}).createdAt || Date.now())) / 864e5;
  const gamesPlayed = uid => Object.values((stats.users[uid] || {}).played || {}).reduce((a, b) => a + b, 0);
  function addCareerXp(uid, xp) { if (!xp) return; const c = stats.users[uid] = Career.ensureCareer(stats.users[uid] || { createdAt: (social.users[uid] || {}).createdAt }); c.xp += Math.round(xp * cfg().rewards.xpMultiplier); persistStats() }
  function addCoins(uid, n, kind, ref) { if (!n) return 0; const w = walletOf(uid), got = Wallet.credit(w, n, kind, ref); persistWallets(); return got }
  function grantItem(uid, item, ref) { const r = Wallet.grant(walletOf(uid), item, ref); persistWallets(); return r }
  const json = (res, code, body) => res.status(code).json(body);
  // Route helper: login required, optional feature flag, rate limited per user.
  const rl = limiter(40, 10e3);
  function route(method, url, opts, fn) {
    if (typeof opts === 'function') { fn = opts; opts = {} }
    app[method](url, async (req, res) => {
      const user = userOf(req);
      if (!user) return json(res, 401, { error: 'login required' });
      if (Mod.active(modS, user.id, 'ban')) return json(res, 403, { error: 'Your account is suspended.' });
      if (opts.flag && !flag(opts.flag)) return json(res, 404, { error: 'This feature is turned off right now.' });
      if (opts.admin && !isAdmin(user.id)) return json(res, 403, { error: 'Admins only.' });
      if (method !== 'get' && !rl.allow(user.id + ':' + method)) return json(res, 429, { error: 'Slow down a little.' });
      try { const out = await fn(req, user, res); if (method !== 'get') Store.flushAll(); if (out !== undefined && !res.headersSent) { if (out && out.error) json(res, out.status || 400, { error: out.error }); else json(res, 200, out) } }
      catch (e) { Log.error('route failed', { url: req.path, err: e.message, stack: e.stack && e.stack.split('\n').slice(0, 4).join(' | ') }); if (!res.headersSent) json(res, 500, { error: 'Something went wrong. Try again.' }) }
    });
  }

  // ===================== Anti-cheat =====================
  // Adds a strike; a player who reaches the limit is held (no rewards, no ranked) until an admin reviews them.
  function strike(uid, kind, ref) {
    const r = AC.strike(modS, uid, kind, ref);
    if (r.newlyHeld) { Mod.flag(modS, 'trust-hold', { uid, players: [uid], score: r.score }); queue.leave(uid) }
    return r;
  }
  // Network hashes of a player's open sockets (memory only).
  const netsOf = uid => { const out = new Set(); for (const c of wss.clients) if (c.user && c.user.id === uid && c.net) out.add(c.net); return out };
  // Game actions: spectators in seated matches can't act, and floods are dropped.
  function allowAction(ws, room, uid) {
    if (room.seats && !room.seats.includes(uid)) return false;
    if (!AC.allowAction(ws)) {
      room.floods = room.floods || {}; room.floods[uid] = (room.floods[uid] || 0) + 1;
      if (room.floods[uid] === 50) { Mod.flag(modS, 'action-flood', { room: room.code, game: room.game, players: [uid] }); strike(uid, 'action-flood', room.code + ':' + (room.gameNo || 0)); modStore.save() }
      return false;
    }
    room.acts = room.acts || {}; room.acts[uid] = (room.acts[uid] || 0) + 1;
    return true;
  }
  // Called before the host's result is recorded. { ok:false } means it is ignored entirely.
  const hostDaily = new Map();
  function checkReport(room, players, winners, key) {
    const host = room.host, matchId = room.code + ':' + key;
    if (AC.isHeld(modS, host)) return { ok: false, msg: 'This result was not counted.' };
    const c = AC.checkResult({ game: room.game, since: room.lastResultAt || room.startedAt, players, winners, host, actions: room.acts || null, online: id => isOnline(room, id) });
    if (!c.ok) {
      Mod.flag(modS, 'implausible-result', { room: room.code, game: room.game, players, host, claimed: winners, seconds: c.seconds, min: c.min });
      strike(host, c.reason, matchId); modStore.save(); ana.count('results_rejected');
      return { ok: false, msg: 'That game ended too quickly to count.' };
    }
    // A very high number of reported results in one day is reviewed too.
    const day = P.dayKey(), d = hostDaily.get(host) || { day, n: 0 }; if (d.day !== day) { d.day = day; d.n = 0 } d.n++; hostDaily.set(host, d);
    if (d.n === 300) { Mod.flag(modS, 'result-rate', { players: [host], count: d.n }); strike(host, 'result-rate', 'rate:' + day); modStore.save() }
    // Without action counts (a room restored after a restart) the idle-opponent check is skipped.
    return { ok: true, suspect: c.suspect && room.acts ? { kind: c.suspect, idle: c.idle } : null };
  }

  // ===================== Results: confirmation, finalizing and rewards =====================
  // Called by server.js when the host reports a finished game (career stats are already recorded).
  function onResult(room, r) {
    ana.count('games_completed', 1, 'res:' + r.matchId);
    const pending = { key: r.key, matchId: r.matchId, game: room.game, players: r.players, winners: r.winners, bots: Math.max(0, Math.min(12, r.bots | 0)), host: room.host, at: Date.now(), confirms: {}, ranked: room.ranked && !room.ranked.done ? room.ranked.id : null, tournament: room.tournament || null, party: room.party || null, suspect: r.suspect || null };
    room.pending = (room.pending || []).filter(p => !p.final).concat(pending).slice(-5);
    // Confirmations that arrived just before the host's report.
    for (const [uid, c] of Object.entries(room.early || {})) if (Date.now() - c.at < CONFIRM_MS && pending.players.includes(uid)) pending.confirms[uid] = c.w;
    room.early = {};
    maybeFinalize(room, pending);
    saveRooms();
  }
  const wKey = list => [...new Set(list)].sort().join('|');
  // A non-host player's browser saw the game end with these winners.
  function onConfirm(ws, room, msg) {
    const uid = ws.user.id, w = wKey((msg.winners || []).map(String).slice(0, 12));
    const p = (room.pending || []).find(x => !x.final && x.players.includes(uid) && uid !== x.host && !(uid in x.confirms));
    if (!p) { room.early = room.early || {}; room.early[uid] = { w, at: Date.now() }; return }
    p.confirms[uid] = w; maybeFinalize(room, p);
  }
  function maybeFinalize(room, p, timedOut) {
    if (p.final) return;
    const others = p.players.filter(id => id !== p.host), want = wKey(p.winners), votes = Object.values(p.confirms);
    const disagree = votes.some(v => v !== want), agree = votes.filter(v => v === want).length;
    let status = null;
    if (disagree) status = 'disputed';
    else if (others.length && agree >= others.filter(id => isOnline(room, id)).length && agree > 0) status = 'verified';
    else if (!others.length) status = 'solo';
    else if (timedOut) status = agree > 0 ? 'verified' : 'unconfirmed';
    if (!status) return;
    p.final = status; finalize(room, p);
  }
  // Pending results that never got every confirmation are settled after a short wait.
  setInterval(() => { for (const room of rooms.values()) for (const p of room.pending || []) if (!p.final && Date.now() - p.at > CONFIRM_MS) maybeFinalize(room, p, true) }, 3000).unref();

  function pairCount(players, game) {
    const day = P.dayKey(), key = game + ':' + [...players].sort().join('|'), d = ranked.data.pairs[day] || (ranked.data.pairs[day] = {});
    for (const k of Object.keys(ranked.data.pairs)) if (k < P.dayKey(Date.now() - 2 * 864e5)) delete ranked.data.pairs[k];
    d[key] = (d[key] || 0) + 1; ranked.save(); return d[key];
  }
  function tallyWin(game, uid) {
    const wk = P.weekKey(), mo = new Date().toISOString().slice(0, 7);
    stats.weeks = stats.weeks || {}; stats.months = stats.months || {};
    for (const [bucket, k] of [[stats.weeks, wk], [stats.months, mo]]) { const B = bucket[k] || (bucket[k] = {}), g = B[game] || (B[game] = {}); g[uid] = (g[uid] || 0) + 1 }
    for (const bucket of [stats.weeks, stats.months]) { const keys = Object.keys(bucket).sort(); while (keys.length > 14) delete bucket[keys.shift()] }
    persistStats();
  }
  function finalize(room, p) {
    const humans = p.players.length, game = p.game;
    if (p.final === 'disputed') {
      Mod.flag(modS, 'disputed-result', { room: room.code, game, players: p.players, claimed: p.winners, confirms: p.confirms }); ana.count('results_disputed');
      // Either side may be the one lying, so the host and every player who disagreed get one strike (once per group per day).
      const ref = 'disp:' + P.dayKey() + ':' + [...p.players].sort().join('|'), want = wKey(p.winners);
      for (const id of [p.host, ...Object.keys(p.confirms).filter(id => p.confirms[id] !== want)]) strike(id, 'disputed', ref);
      modStore.save();
      if (p.ranked && room.ranked && room.ranked.id === p.ranked) voidRanked(room, 'The players\' games disagreed about the result, so this match was not rated. An admin will take a look.');
      return;
    }
    // Ranked: rating changes need a verified result, or the loser to be gone (a forfeit).
    if (p.suspect) { Mod.flag(modS, p.suspect.kind, { room: room.code, game, players: p.players, host: p.host, idle: p.suspect.idle }); strike(p.host, p.suspect.kind, p.matchId); modStore.save() }
    // Ranked is not rated when a player is under review, the result looks wrong, or both players share a network.
    if (p.ranked && room.ranked && room.ranked.id === p.ranked && !room.ranked.done) {
      const seats = room.seats || p.players;
      if (seats.some(id => AC.isHeld(modS, id))) voidRanked(room, 'This match was not rated.');
      else if (p.suspect) voidRanked(room, 'This match was not rated: the result could not be checked.');
      else if (seats.length === 2 && AC.sameNetwork(netsOf(seats[0]), netsOf(seats[1]))) {
        Mod.flag(modS, 'same-network', { room: room.code, game, players: seats }); for (const id of seats) strike(id, 'same-network-ranked', p.matchId); modStore.save();
        voidRanked(room, 'This match was not rated because both players were on the same network.');
      }
    }
    if (p.ranked && room.ranked && room.ranked.id === p.ranked && !room.ranked.done) {
      const losersGone = p.players.filter(id => !p.winners.includes(id)).every(id => !isOnline(room, id));
      if (p.final === 'verified' || (p.final === 'unconfirmed' && losersGone)) rateRanked(room, p.winners, p.final === 'verified' ? null : 'left');
      else { Mod.flag(modS, 'ranked-unconfirmed', { room: room.code, game, players: p.players }); modStore.save(); voidRanked(room, 'The result could not be confirmed, so this match was not rated.') }
    }
    if (p.tournament) tournamentResult(room, p);
    // Farming guard: the same group playing the same game over and over stops earning.
    const n = humans >= 2 ? pairCount(p.players, game) : 0, cap = cfg().rewards.pairDailyCap, farm = humans >= 2 && n > cap;
    if (farm && n === cap + 1) { Mod.flag(modS, 'repeat-opponents', { game, players: p.players, count: n }); modStore.save() }
    const draw = p.winners.length !== 1;
    for (const uid of p.players) {
      const won = p.winners.includes(uid) && !draw;
      const friends = p.players.filter(o => o !== uid && areFriends(uid, o)).length;
      const ev = { uid, game, won, draw, humans, bots: p.bots, friends, ranked: !!p.ranked, tournament: !!p.tournament, party: !!p.party, verified: p.final === 'verified', matchId: p.matchId };
      if (AC.isHeld(modS, uid)) toUser(room, uid, { t: 'reward:earned', held: true, msg: 'Rewards are paused on your account while recent games are reviewed.' });
      else if (p.suspect && uid === p.host) continue;
      else if (!farm) rewardMatch(room, uid, ev);
      else toUser(room, uid, { t: 'reward:earned', farm: true, msg: 'You have played this matchup a lot today. Rewards resume tomorrow or against new opponents.' });
    }
    if (!farm && humans >= 2) for (const uid of p.winners) if (!draw && !AC.isHeld(modS, uid) && !(p.suspect && uid === p.host)) tallyWin(game, uid);
    prog.save(); persistWallets();
    // Rewards are on disk before anyone could act on them.
    Store.flushAll();
  }
  // Everything a finished match earns one player.
  function rewardMatch(room, uid, ev) {
    const out = { coins: 0, xp: 0, seasonXp: 0, challenges: [], achievements: [], mastery: [], game: ev.game };
    const u = refreshProg(uid);
    // Coins for beating other people (unchanged rule: 1 or 2 per win).
    if (ev.won && ev.humans >= 2) { const n = Math.max(1, Math.round(Wallet.coinReward(ev.game) * cfg().rewards.coinMultiplier)); out.coins += addCoins(uid, n, 'win', ev.matchId); out.winCoins = n }
    if (flag('challenges')) for (const it of P.applyMatch(u, ev)) out.challenges.push({ id: it.id, text: it.text, coins: it.coins, xp: it.xp });
    else P.applyMatch({ daily: null, weekly: null, counters: u.counters, gameStreak: u.gameStreak }, ev);
    if (flag('season')) { const s = Season.addXp(u.season, (Season.XP.match + (ev.won && ev.humans >= 2 ? Season.XP.win : 0)) * cfg().rewards.seasonXpMultiplier, true); out.seasonXp = s.xp; if (s.levelUp) { out.seasonLevel = s.after; notifyUser(uid, { t: 'season:levelup', level: s.after }) } }
    if (flag('mastery')) for (const m of P.masteryRewards(u, ev.game, ((stats.users[uid] || {}).masteryXp || {})[ev.game] || 0)) { out.coins += addCoins(uid, m.coins, 'reward', 'mastery:' + ev.game + ':' + m.level); for (const it of m.items) grantItem(uid, it, 'mastery:' + ev.game + ':' + m.level + ':' + it); out.mastery.push(m) }
    if (flag('clans')) { const r = Clans.addMatch(clanS, uid, ev); if (r) { community.save(); if (r.levelUp || r.ach.length) for (const m of Object.keys(r.clan.members)) notifyUser(m, { t: 'clan:notification', text: r.levelUp ? r.clan.name + ' reached level ' + r.levelUp + '!' : 'Clan achievement: ' + r.ach.join(', ') }) } }
    out.achievements = checkAch(uid);
    // Victory celebration for everyone in the room.
    const vic = ev.won && cosOf(uid).victory;
    if (vic && room) for (const m of room.members) toUser(room, m.id, { t: 'victory', id: uid, burst: vic });
    if (out.challenges.length) notifyUser(uid, { t: 'challenge:progress', done: out.challenges });
    out.wallet = walletOf(uid).coins;
    toUser(room, uid, Object.assign({ t: 'reward:earned' }, out));
    return out;
  }
  // Achievement context for one player, and unlocking (each achievement pays its coins once).
  function achCtx(uid) {
    const c = careerOf(uid), clan = Clans.clanOf(clanS, uid), w = walletOf(uid), u = progOf(uid);
    let best = -1; for (const g of Object.keys(ranked.data.games)) { const pr = ranked.data.games[g][uid]; if (pr) best = Math.max(best, Rating.division(pr).index) }
    return { career: c, friends: friendsOf(uid).length, clan: clan ? { leader: clan.leader === uid, level: Clans.levelOf(clan.xp).level } : null, ranked: { best }, shop: { purchases: w.history.filter(h => h.kind === 'buy').length, owned: w.owned.length }, season: { level: Season.levelOf(u.season.xp).level } };
  }
  function checkAch(uid) {
    if (!flag('achievements')) return [];
    const u = progOf(uid), got = P.checkAchievements(u, achCtx(uid));
    for (const a of got) addCoins(uid, a.coins, 'reward', 'ach:' + a.id);
    if (got.length) { prog.save(); notifyUser(uid, { t: 'achievement', list: got.map(a => ({ id: a.id, icon: a.icon, name: a.name, coins: a.coins })) }) }
    return got.map(a => ({ id: a.id, icon: a.icon, name: a.name, coins: a.coins }));
  }
  // Rarity: share of players with each achievement, refreshed every 10 minutes.
  function computeRarity() { const users = Object.values(prog.data.users).filter(u => u.ach && Object.keys(u.ach).length), n = users.length || 1, r = {}; for (const a of P.ACH) r[a.id] = Math.round(1000 * users.filter(u => u.ach[a.id]).length / n) / 10; prog.data.rarity = r }
  computeRarity(); setInterval(computeRarity, 10 * 60e3).unref();

  // ===================== Challenges, login calendar, achievements, mastery =====================
  const challengeView = uid => { const u = refreshProg(uid); prog.save(); return { daily: u.daily, weekly: u.weekly, bonus: P.WEEKLY_BONUS.map(b => Object.assign({}, b, { claimed: !!u.weekly.bonus[b.id], ready: u.weekly.list.filter(x => x.doneAt).length >= b.need })), resets: { daily: P.nextDay(), weekly: P.nextWeek() } } };
  route('get', '/api/challenges', { flag: 'challenges' }, (req, user) => challengeView(user.id));
  route('get', '/api/challenges/progress', { flag: 'challenges' }, (req, user) => challengeView(user.id));
  function giveClaim(uid, r, kind) {
    const out = { coins: 0, xp: r.xp || 0, seasonXp: 0 };
    out.coins = addCoins(uid, Math.round((r.coins || 0) * cfg().rewards.coinMultiplier), 'reward', kind);
    addCareerXp(uid, r.xp);
    if (flag('season')) { const u = progOf(uid), s = Season.addXp(u.season, (kind.startsWith('w') ? Season.XP.weekly : Season.XP.daily) * cfg().rewards.seasonXpMultiplier, false); out.seasonXp = s.xp; if (s.levelUp) out.seasonLevel = s.after }
    out.achievements = checkAch(uid); prog.save(); return out;
  }
  route('post', '/api/challenges/:id/claim', { flag: 'challenges' }, (req, user) => {
    const u = refreshProg(user.id), r = P.claim(u, String(req.params.id));
    if (r.error) return r; if (r.dup) return { ok: true, dup: true, view: challengeView(user.id) };
    ana.count('challenges_claimed', 1, 'c:' + user.id + ':' + req.params.id + ':' + P.dayKey());
    return Object.assign({ ok: true }, giveClaim(user.id, r, (req.params.id.startsWith('w:') ? 'w' : 'd') + ':' + req.params.id), { view: challengeView(user.id), wallet: walletOf(user.id).coins });
  });
  route('post', '/api/challenges/bonus/:id/claim', { flag: 'challenges' }, (req, user) => {
    const u = refreshProg(user.id), r = P.claimWeeklyBonus(u, String(req.params.id));
    if (r.error) return r; if (r.dup) return { ok: true, dup: true };
    return Object.assign({ ok: true }, giveClaim(user.id, r, 'wb:' + u.weekly.week + ':' + req.params.id), { view: challengeView(user.id), wallet: walletOf(user.id).coins });
  });
  route('get', '/api/login', { flag: 'login' }, (req, user) => P.loginView(progOf(user.id)));
  route('post', '/api/login/claim', { flag: 'login' }, (req, user) => {
    const u = progOf(user.id), r = P.checkIn(u, Date.now(), (req.body || {}).tz);
    if (r.dup) return Object.assign({ ok: true, dup: true }, P.loginView(u));
    const out = { ok: true, coins: addCoins(user.id, r.coins, 'reward', 'login:' + u.login.last), day: r.day, streak: r.streak, grace: r.grace, items: [] };
    if (r.item && grantItem(user.id, r.item, 'login-item:' + r.item).ok) out.items.push(r.item);
    for (const n of r.badges) { grantItem(user.id, 'title_streak_' + n, 'streak:' + n); out.items.push('title_streak_' + n) }
    out.achievements = checkAch(user.id); prog.save(); ana.count('login_claims');
    return Object.assign(out, { view: P.loginView(u), wallet: walletOf(user.id).coins });
  });
  route('get', '/api/achievements', { flag: 'achievements' }, (req, user) => {
    const id = req.query.user ? String(req.query.user) : user.id;
    if (id !== user.id && Mod.privacyOf(modS, id).profile === 'friends' && !areFriends(id, user.id)) return { error: 'This profile is private.', status: 403 };
    const list = P.achievementList(progOf(id), achCtx(id), prog.data.rarity);
    return { list, unlocked: list.filter(a => a.at).length, total: list.length };
  });
  route('get', '/api/mastery', { flag: 'mastery' }, (req, user) => {
    const id = req.query.user ? String(req.query.user) : user.id, c = stats.users[id] || {}, u = progOf(id);
    return { games: G.GAMES.filter(g => !g.house).map(g => { const xp = (c.masteryXp || {})[g.id] || 0, lv = P.masteryLevel(xp); return { game: g.id, name: g.name, icon: g.icon, xp, level: lv.level, current: lv.current, next: lv.next, played: (c.played || {})[g.id] || 0, won: (c.won || {})[g.id] || 0, streak: u.gameStreak[g.id] || 0, tiers: P.MASTERY_TIERS.map(t => ({ level: t.level, title: t.title || null, coins: t.coins, got: ((u.mastery[g.id] || {}).got || []).includes(t.level) })) } }).sort((a, b) => b.xp - a.xp) };
  });

  // ===================== Ranked: profiles, queue, matches, leaderboards =====================
  // A new ranked season archives the top 100 and pulls every rating halfway back to 1500.
  function rankedSeason() {
    const n = Season.current().n;
    if (ranked.data.season === n) return;
    if (ranked.data.season) {
      const arch = ranked.data.archive[ranked.data.season] = {};
      for (const [g, ps] of Object.entries(ranked.data.games)) { arch[g] = Object.entries(ps).filter(([, p]) => p.games >= Rating.PLACEMENT).sort((a, b) => b[1].r - a[1].r).slice(0, 100).map(([id, p], i) => ({ id, r: Math.round(p.r), place: i + 1, div: Rating.division(p).label })); for (const id of Object.keys(ps)) ps[id] = Object.assign(Rating.seasonReset(ps[id]), { games: 0 }) }
      for (const k of Object.keys(ranked.data.archive).sort().slice(0, -6)) delete ranked.data.archive[k];
    }
    ranked.data.season = n; ranked.save();
  }
  rankedSeason(); setInterval(rankedSeason, 60e3).unref();
  const profileOf = (game, uid) => Object.assign(Rating.DEFAULT(), (ranked.data.games[game] || {})[uid]);
  const publicProfile = (game, uid) => { const p = Rating.decay(profileOf(game, uid)); return { game, r: Math.round(p.r), rd: Math.round(p.rd), games: p.games, wins: p.wins, losses: p.losses, draws: p.draws, peak: Math.round(p.peak || p.r), division: Rating.division(p) } };
  const queue = MM.create();
  const activeMatchOf = uid => [...rooms.values()].find(r => r.ranked && !r.ranked.done && r.seats && r.seats.includes(uid));
  route('get', '/api/ranked/profile', { flag: 'ranked' }, (req, user) => {
    const id = req.query.user ? String(req.query.user) : user.id;
    const games = G.RANKED.map(g => publicProfile(g, id));
    const q = queue.get(id), active = id === user.id ? activeMatchOf(id) : null;
    return { season: Season.current().n, seasonEnds: Season.current().end, games, queue: q && id === user.id ? { game: q.game, since: q.at } : null, active: active ? { code: active.code, game: active.game } : null, counts: queue.counts(), history: (ranked.data.matches || []).filter(m => m.players.includes(id)).slice(-15).reverse(), eligible: G.RANKED, placement: Rating.PLACEMENT, divisions: Rating.DIVISIONS.map((d, i) => ({ name: d, floor: Rating.FLOORS[i], icon: Rating.ICONS[i] })) };
  });
  route('post', '/api/ranked/queue', { flag: 'ranked' }, (req, user) => {
    const v = shape(req.body, { game: V.oneOf(G.RANKED) }); if (v.error) return v;
    if (Mod.active(modS, user.id, 'ranked')) return { error: 'You can\'t play ranked right now.' };
    if (AC.isHeld(modS, user.id)) return { error: 'Ranked is paused on your account while recent games are reviewed.' };
    if (gamesPlayed(user.id) < 3 && !DEV_RANKED) return { error: 'Finish 3 casual games first to unlock ranked.' };
    const cd = ranked.data.cooldown[user.id]; if (cd && cd > Date.now()) return { error: 'You missed a ranked match. You can queue again in ' + Math.ceil((cd - Date.now()) / 1000) + ' seconds.' };
    const act = activeMatchOf(user.id); if (act) return { error: 'Finish your current ranked match first.', code: act.code, game: act.game };
    const p = Rating.decay(profileOf(v.value.game, user.id));
    queue.join({ uid: user.id, game: v.value.game, r: p.r, rd: p.rd, recent: ranked.data.recent[user.id] || [] });
    ana.count('ranked_queued');
    return { ok: true, queued: v.value.game, counts: queue.counts() };
  });
  const DEV_RANKED = process.env.DEV_LOGIN === '1';
  route('delete', '/api/ranked/queue', { flag: 'ranked' }, (req, user) => ({ ok: true, left: queue.leave(user.id) }));
  // Pair players every 2 seconds and open a private room for each match.
  setInterval(() => {
    const { made, expired } = queue.tick();
    for (const e of expired) notifyUser(e.uid, { t: 'matchmaking:status', state: 'expired', msg: 'No opponent found. Try again in a bit.' });
    for (const m of made) {
      const room = openMatchRoom(m.game, [m.a.uid, m.b.uid], { ranked: { id: 'rk' + crypto.randomBytes(5).toString('hex'), game: m.game, created: Date.now() } });
      ana.timing('match_wait_ms', m.wait); ana.count('ranked_matches');
      for (const [me, op] of [[m.a.uid, m.b.uid], [m.b.uid, m.a.uid]]) notifyUser(me, { t: 'matchmaking:found', code: room.code, game: m.game, opponent: brief(op), rating: publicProfile(m.game, op) });
    }
  }, 2000).unref();
  // A private room for a ranked or tournament match: only the seated players can play; others may watch.
  function openMatchRoom(game, seats, extra) {
    const code = newCode();
    const room = Object.assign({ code, game, host: seats[0], friendsOnly: false, private: true, maxPlayers: seats.length, members: seats.map(id => ({ id, name: brief(id).name, avatar: brief(id).avatar })), conns: new Map(), started: false, state: null, views: null, emptySince: Date.now(), seats }, extra);
    rooms.set(code, room); saveRooms(); return room;
  }
  function rateRanked(room, winners, forfeit) {
    const rk = room.ranked, game = room.game, seats = room.seats, profs = {}; rk.done = true;
    for (const id of seats) profs[id] = profileOf(game, id);
    const sides = seats.map(id => ({ ids: [id], place: winners.length === 1 ? (winners.includes(id) ? 1 : 2) : 1 }));
    // The same two players: full rating for the first 3 games a day, then nothing.
    const key = 'rk:' + game + ':' + [...seats].sort().join('|'), day = P.dayKey(), d = ranked.data.pairs[day] || (ranked.data.pairs[day] = {}); d[key] = (d[key] || 0) + 1;
    const weight = d[key] > 3 ? 0 : 1; if (d[key] === 4) { Mod.flag(modS, 'ranked-repeat', { game, players: seats }); modStore.save() }
    const res = Rating.rateMatch(sides, profs, Object.fromEntries(seats.map(id => [id, weight])));
    const g = ranked.data.games[game] || (ranked.data.games[game] = {});
    for (const id of seats) {
      g[id] = res[id].after; const ov = ranked.data.overall[id] || (ranked.data.overall[id] = { games: 0, wins: 0 }); ov.games++; if (winners.length === 1 && winners.includes(id)) ov.wins++;
      ranked.data.recent[id] = [seats.find(x => x !== id), ...(ranked.data.recent[id] || [])].slice(0, 3);
    }
    ranked.data.matches.push({ id: rk.id, game, at: Date.now(), players: seats, winners, forfeit: forfeit || null, deltas: Object.fromEntries(seats.map(id => [id, res[id].delta])), weight });
    if (ranked.data.matches.length > 3000) ranked.data.matches = ranked.data.matches.slice(-2000);
    ranked.save();
    for (const id of seats) { const pp = publicProfile(game, id); notifyUser(id, { t: 'ranked:updated', game, delta: res[id].delta, profile: pp, won: winners.length === 1 && winners.includes(id), draw: winners.length !== 1, forfeit: forfeit || null, unrated: !weight }); checkAch(id) }
    broadcastRoom(room); saveRooms(); Store.flushAll();
  }
  function voidRanked(room, msg) { if (!room.ranked || room.ranked.done) return; room.ranked.done = true; room.ranked.void = true; for (const id of room.seats) notifyUser(id, { t: 'ranked:updated', game: room.game, void: true, msg }); broadcastRoom(room); saveRooms() }
  // Forfeits and no-shows, decided by the server.
  setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      if (!room.seats || !(room.ranked || room.tournament)) continue;
      room.awaySince = room.awaySince || {};
      for (const id of room.seats) { if (isOnline(room, id)) delete room.awaySince[id]; else if (!room.awaySince[id]) room.awaySince[id] = now }
      const away = room.seats.filter(id => room.awaySince[id] && now - room.awaySince[id] > FORFEIT_MS), here = room.seats.filter(id => !away.includes(id));
      if (room.ranked && !room.ranked.done) {
        if (!room.started && now - room.ranked.created > RANKED_SHOW_MS) {
          const missing = room.seats.filter(id => !isOnline(room, id));
          if (missing.length) { for (const id of missing) ranked.data.cooldown[id] = now + 5 * 60e3; ranked.save(); voidRanked(room, 'Your opponent did not show up. The match was cancelled.') }
        } else if (room.started && away.length && here.length) forfeit(room, here, 'left');
        else if (room.started && away.length === room.seats.length) voidRanked(room, 'Both players left. The match was cancelled.');
      }
    }
  }, 5000).unref();
  function forfeit(room, winners, why) {
    if (room.ranked && !room.ranked.done) rateRanked(room, winners, why);
    for (const m of room.members) toUser(room, m.id, { t: 'matchEnd', reason: 'forfeit', winners, msg: 'Your opponent left the match.' });
    room.started = false; room.state = null; room.views = null; broadcastRoom(room); saveRooms();
  }
  // Leaving a started ranked match on purpose is an immediate forfeit.
  function onLeave(room, uid) {
    queue.leave(uid);
    if (room && room.ranked && !room.ranked.done && room.started && room.seats.includes(uid)) forfeit(room, room.seats.filter(id => id !== uid), 'left');
  }

  // ---- Leaderboards: global, friends, per game, weekly, monthly, season (ranked), all-time, level, clans ----
  route('get', '/api/leaderboards', (req, user) => {
    const board = ['wins', 'ranked', 'level', 'clans'].includes(req.query.board) ? req.query.board : 'wins';
    const period = ['week', 'month', 'season', 'all'].includes(req.query.period) ? req.query.period : 'week';
    const game = req.query.game && (GAMES.has(req.query.game) || req.query.game === 'all') ? req.query.game : 'all';
    const scope = req.query.scope === 'friends' ? 'friends' : 'global', q = String(req.query.q || '').toLowerCase().slice(0, 30);
    const page = Math.max(0, Math.min(200, Number(req.query.page) || 0)), size = 20;
    const visible = id => id === user.id || Mod.privacyOf(modS, id).leaderboard !== false;
    const inScope = id => scope === 'global' || id === user.id || areFriends(user.id, id);
    let rows = [];
    if (board === 'clans') {
      const wk = P.weekKey();
      rows = Object.values(clanS.clans).map(c => ({ id: c.id, clan: true, name: c.name, tag: c.tag, emblem: c.emblem, color: c.color, score: period === 'week' ? c.weekly[wk] || 0 : c.xp, level: Clans.levelOf(c.xp).level, members: Object.keys(c.members).length, warWins: c.warWins })).filter(r => !q || r.name.toLowerCase().includes(q) || r.tag.toLowerCase().includes(q)).sort((a, b) => b.score - a.score);
    } else {
      let tally = {};
      if (board === 'wins') {
        if (period === 'all') for (const [id, s] of Object.entries(stats.users)) tally[id] = game === 'all' ? Object.values(s.won || {}).reduce((a, b) => a + b, 0) : (s.won || {})[game] || 0;
        else { const B = period === 'month' ? (stats.months || {})[new Date().toISOString().slice(0, 7)] : (stats.weeks || {})[P.weekKey()]; for (const [g, m] of Object.entries(B || {})) if (game === 'all' || g === game) for (const [id, n] of Object.entries(m)) tally[id] = (tally[id] || 0) + n }
      } else if (board === 'level') { for (const id of Object.keys(stats.users)) tally[id] = stats.users[id].xp || 0 }
      else { const games = game === 'all' ? G.RANKED : [game]; for (const g of games) for (const [id, p] of Object.entries(ranked.data.games[g] || {})) if (p.games >= Rating.PLACEMENT) tally[id] = Math.max(tally[id] || 0, Math.round(Rating.decay(p).r)) }
      rows = Object.entries(tally).filter(([id, n]) => n > 0 && visible(id) && inScope(id) && social.users[id]).map(([id, score]) => {
        const c = careerOf(id), b = brief(id), wins = c.totalWon, played = c.totalPlayed;
        const row = Object.assign(b, { score, level: c.level, wins, losses: c.losses, winRate: c.winRate, played, clanTag: clanTag(id) });
        if (board === 'ranked') { const gg = game === 'all' ? G.RANKED.reduce((best, g) => { const p = (ranked.data.games[g] || {})[id]; return p && p.games >= Rating.PLACEMENT && (!best || p.r > best.p.r) ? { g, p } : best }, null) : { g: game, p: profileOf(game, id) }; if (gg) { row.division = Rating.division(gg.p); row.rankedGame = gg.g; row.rankedWins = gg.p.wins; row.rankedLosses = gg.p.losses } }
        return row;
      }).filter(r => !q || r.name.toLowerCase().includes(q)).sort((a, b) => b.score - a.score);
    }
    rows.forEach((r, i) => r.rank = i + 1);
    const mine = rows.find(r => r.id === user.id) || null;
    return { board, period, game, scope, page, pages: Math.max(1, Math.ceil(rows.length / size)), total: rows.length, rows: rows.slice(page * size, page * size + size), me: mine };
  });

  // ===================== Season pass =====================
  const seasonView = uid => { const s = Season.current(), u = progOf(uid), lv = Season.levelOf(u.season.xp); return { season: { n: s.n, theme: s.theme, start: s.start, end: s.end, levels: s.levels, premiumCents: s.premiumCents, premiumCoins: s.premiumCoins, payments: !!(STRIPE_KEY && STRIPE_WEBHOOK) && flag('premiumPass') }, progress: { xp: u.season.xp, level: lv.level, current: lv.current, next: lv.next, premium: !!u.season.premium, boost: u.season.boost, claimed: u.season.claimed, history: u.season.history }, track: Season.track(s.n).map(l => ({ level: l.level, free: describe(l.free), premium: describe(l.premium) })) } };
  function describe(r) { const it = r.item && Wallet.itemOf(r.item); return Object.assign({}, r, it ? { itemInfo: { id: it.id, name: it.name, icon: it.icon, slot: it.slot, style: it.style, text: it.text, emoji: it.emoji, color: it.color, pip: it.pip, emotes: it.emotes, burst: it.burst, rarity: it.rarity, desc: it.desc } } : {}) }
  route('get', '/api/seasons/current', { flag: 'season' }, () => { const s = Season.current(); return { n: s.n, theme: s.theme, start: s.start, end: s.end, levels: s.levels } });
  route('get', '/api/seasons/progress', { flag: 'season' }, (req, user) => seasonView(user.id));
  route('post', '/api/seasons/rewards/:level/claim', { flag: 'season' }, (req, user) => {
    const u = progOf(user.id), track = (req.body || {}).track === 'premium' ? 'premium' : 'free', r = Season.claim(u.season, req.params.level, track);
    if (r.error) return r; if (r.dup) return { ok: true, dup: true, view: seasonView(user.id) };
    const ref = 'season:' + u.season.n + ':' + track + ':' + req.params.level, out = { ok: true, coins: 0, items: [] };
    if (r.reward.coins) out.coins = addCoins(user.id, r.reward.coins, 'reward', ref);
    if (r.reward.item) { grantItem(user.id, r.reward.item, ref); out.items.push(r.reward.item) }
    if (r.reward.boost) { u.season.boost += r.reward.boost; out.boost = r.reward.boost }
    out.achievements = checkAch(user.id); prog.save();
    return Object.assign(out, { view: seasonView(user.id), wallet: walletOf(user.id).coins });
  });
  // Premium with coins…
  route('post', '/api/seasons/premium', { flag: 'premiumPass' }, (req, user) => {
    const u = progOf(user.id), s = Season.current(), key = String((req.body || {}).key || '');
    if (u.season.premium) return { ok: true, dup: true, view: seasonView(user.id) };
    const w = walletOf(user.id); if (key && w.keys.includes(key)) return { ok: true, dup: true, view: seasonView(user.id) };
    if (!Wallet.debit(w, s.premiumCoins, 'buy', 'pass:' + s.n)) return { error: 'You need ' + (s.premiumCoins - w.coins) + ' more coins.' };
    Wallet.remember(w, key); Wallet.pushHistory(w, { kind: 'pass', season: s.n, price: s.premiumCoins });
    u.season.premium = true; u.season.premiumRef = 'coins'; prog.save(); persistWallets(); ana.count('pass_purchases'); ana.count('coins_spent_pass', s.premiumCoins);
    return { ok: true, view: seasonView(user.id), wallet: w.coins };
  });
  // …or with a card through Stripe Checkout (fulfilled only by the verified webhook).
  route('post', '/api/seasons/checkout', { flag: 'premiumPass' }, async (req, user) => {
    if (!STRIPE_KEY || !STRIPE_WEBHOOK) return { error: 'Card payments are not set up yet.', status: 503 };
    const u = progOf(user.id), s = Season.current(); if (u.season.premium) return { error: 'You already have this season\'s premium pass.' };
    const body = new URLSearchParams({ mode: 'payment', 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': String(s.premiumCents),
      'line_items[0][price_data][product_data][name]': 'Season ' + s.n + ' Premium Pass · ' + s.theme.name, success_url: BASE_URL + '/hub.html?paid=pass#pass', cancel_url: BASE_URL + '/hub.html?cancelled=1#pass',
      client_reference_id: user.id, 'metadata[uid]': user.id, 'metadata[kind]': 'pass', 'metadata[season]': String(s.n), 'payment_intent_data[metadata][uid]': user.id });
    try {
      const r = await fetch('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', headers: { Authorization: 'Bearer ' + STRIPE_KEY, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': 'pass-' + user.id + '-' + s.n + '-' + Math.floor(Date.now() / 60e3) }, body }).then(x => x.json());
      if (!r.url) throw new Error((r.error && r.error.message) || 'no checkout url');
      return { url: r.url };
    } catch (e) { Log.error('pass checkout failed', { err: e.message }); return { error: 'Could not start the payment. Try again later.', status: 502 } }
  });
  // Stripe events beyond coin packs: season pass fulfillment, refunds and disputes.
  // Returns true when handled. Signature checks happen in server.js before this is called.
  function onStripe(ev) {
    const o = (ev.data && ev.data.object) || {};
    if (ev.type === 'checkout.session.completed' && o.payment_status === 'paid') {
      const uid = o.metadata && o.metadata.uid, kind = o.metadata && o.metadata.kind;
      if (o.payment_intent && uid) { prog.data.payments[o.payment_intent] = { uid, session: o.id, kind: kind || 'pack', at: Date.now() }; prog.save() }
      ana.count('revenue_cents_' + (kind || 'pack'), o.amount_total || 0, 'rev:' + o.id); ana.count('purchases_' + (kind || 'pack'), 1, 'p:' + o.id);
      if (kind === 'pass' && uid) {
        const u = progOf(uid), n = Number(o.metadata.season);
        if (u.season.n === n && !u.season.premium) { u.season.premium = true; u.season.premiumRef = o.id; prog.save(); const w = walletOf(uid); w.payments[o.id] = { kind: 'pass', season: n, cents: o.amount_total, at: Date.now(), status: 'paid', pi: o.payment_intent }; Wallet.pushHistory(w, { kind: 'pass', season: n, ref: o.id }); persistWallets(); notifyUser(uid, { t: 'season:premium', season: n }) }
        else if (u.season.n !== n) { Mod.flag(modS, 'late-pass-payment', { uid, session: o.id, season: n }); modStore.save() }
        return true;
      }
      return false;
    }
    if (ev.type === 'charge.refunded' || ev.type === 'charge.dispute.created') {
      const pi = o.payment_intent, rec = pi && prog.data.payments[pi]; if (!rec) return true;
      const w = walletOf(rec.uid), status = ev.type === 'charge.refunded' ? 'refunded' : 'disputed';
      if (rec.kind === 'pass') {
        const pay = w.payments[rec.session]; if (pay && pay.status === 'paid') {
          pay.status = status; const u = progOf(rec.uid);
          if (u.season.premiumRef === rec.session) { u.season.premium = false; for (const k of Object.keys(u.season.claimed)) if (k.startsWith('p')) { const r = Season.rewardsFor(u.season.n, +k.slice(1)).premium; if (r.item) { w.owned = w.owned.filter(x => x !== r.item); for (const [s, v] of Object.entries(w.equipped)) if (v === r.item) delete w.equipped[s] } } }
          prog.save();
        }
      } else Wallet.reversePayment(w, rec.session, status);
      persistWallets(); Admin.audit(adm, 'stripe', status, { uid: rec.uid, session: rec.session }); adminStore.save();
      return true;
    }
    return false;
  }

  // ===================== Shop: daily deals, weekly bundle, inventory, gifting =====================
  const shopOpts = () => ({ pinned: cfg().shop.pinned, retired: cfg().shop.retired });
  const itemInfo = id => { const it = Wallet.itemOf(id); return it ? { id: it.id, name: it.name, icon: it.icon, slot: it.slot, style: it.style, text: it.text, emoji: it.emoji, color: it.color, pip: it.pip, emotes: it.emotes, burst: it.burst, rarity: it.rarity, desc: it.desc, price: it.price, rotation: !!it.rotation, source: it.source || null, season: it.season || null } : { id, name: id, icon: '❔' } };
  route('get', '/api/shop/daily', { flag: 'dailyShop' }, (req, user) => { const d = Shop.daily(Date.now(), shopOpts()), w = walletOf(user.id); return { day: d.day, resetsAt: d.resetsAt, offers: d.offers.map(o => Object.assign({}, o, { info: itemInfo(o.item), owned: w.owned.includes(o.item) })), bundle: d.bundle && Object.assign({}, d.bundle, { info: d.bundle.items.map(itemInfo), owned: d.bundle.items.filter(id => w.owned.includes(id)) }), season: seasonShop() } });
  const seasonShop = () => { const s = Season.current(); return { n: s.n, theme: s.theme, end: s.end, items: ['name', 'frame', 'banner', 'title', 'token', 'dice', 'emote', 'pframe', 'pbanner', 'victory', 'pname', 'ptitle'].map(k => itemInfo('s' + s.n + '_' + k)) } };
  route('get', '/api/shop/inventory', (req, user) => { const w = walletOf(user.id); return { coins: w.coins, debt: w.debt, owned: w.owned.map(itemInfo), equipped: w.equipped, boosts: w.boosts, cos: Wallet.publicCos(w), slots: Wallet.SLOTS } });
  route('get', '/api/shop/history', (req, user) => { const w = walletOf(user.id); return { history: w.history.slice().reverse().map(h => Object.assign({}, h, { info: h.item && !String(h.item).includes(',') ? itemInfo(h.item) : null, toName: h.to ? brief(h.to).name : undefined, fromName: h.from ? brief(h.from).name : undefined })) } });
  route('post', '/api/shop/purchase', { flag: 'dailyShop' }, (req, user) => {
    const v = shape(req.body, { offer: V.str(3, 80), key: V.opt(V.str(4, 80)) }); if (v.error) return v;
    const o = Shop.findOffer(v.value.offer, Date.now(), shopOpts()); if (!o) return { error: 'That offer has ended. The shop has refreshed.' };
    const w = walletOf(user.id), key = v.value.key ? 'shop:' + v.value.key : null;
    const r = o.kind === 'bundle' ? Shop.buyBundle(w, o, key) : Wallet.buy(w, o.item, { price: o.price, offer: o.offer, key });
    if (r.error) return r;
    persistWallets(); ctx.refreshRooms(user.id);
    if (!r.dup) { ana.count('shop_purchases', 1, key || undefined); ana.count('coins_spent_shop', r.price || 0) }
    const ach = checkAch(user.id);
    return { ok: true, dup: !!r.dup, price: r.price, wallet: walletOf(user.id).coins, achievements: ach };
  });
  route('post', '/api/shop/gift', { flag: 'gifting' }, (req, user) => {
    const v = shape(req.body, { to: V.id(), offer: V.opt(V.str(3, 80)), item: V.opt(V.id()), key: V.str(4, 80) }); if (v.error) return v;
    const { to, key } = v.value; let item, price, offer = null;
    if (v.value.offer) { const o = Shop.findOffer(v.value.offer, Date.now(), shopOpts()); if (!o || o.kind !== 'deal') return { error: 'That offer has ended.' }; item = Wallet.itemOf(o.item); price = o.price; offer = o.offer }
    else { item = Wallet.itemOf(v.value.item); if (item && item.rotation) return { error: 'Rotation items can be gifted only while they are in the shop.' }; price = item && item.price }
    if (!social.users[to]) return { error: 'Player not found.' };
    const day = P.dayKey(), sent = walletOf(user.id).history.filter(h => h.kind === 'gift-sent' && P.dayKey(h.at) === day).length;
    const ok = Shop.canGift({ sender: user.id, recipient: to, item, areFriends: areFriends(user.id, to) && !Mod.isBlocked(modS, user.id, to), senderAgeDays: DEV_RANKED ? 99 : accountAgeDays(user.id), senderGames: DEV_RANKED ? 99 : gamesPlayed(user.id), giftsToday: sent, recipientAllows: Mod.privacyOf(modS, to).gifts });
    if (ok.error) return ok;
    const r = Shop.gift(walletOf(user.id), walletOf(to), item, price, 'gift:' + key, offer); if (r.error) return r;
    persistWallets();
    if (!r.dup) { progOf(user.id).counters.gifts++; prog.save(); ana.count('gifts', 1, 'gift:' + key); notifyUser(to, { t: 'gift', from: brief(user.id), item: itemInfo(item.id) }); Admin.audit(adm, user.id, 'gift', { to, item: item.id, price, key }); adminStore.save() }
    return { ok: true, dup: !!r.dup, wallet: walletOf(user.id).coins, achievements: checkAch(user.id) };
  });

  // ===================== Clans =====================
  const clanTag = id => { const c = Clans.clanOf(clanS, id); return c ? c.tag : null };
  const myClan = uid => { const c = Clans.clanOf(clanS, uid); return c ? Object.assign(Clans.publicClan(c, nameOf, true), { role: Clans.roleOf(c, uid) }) : null };
  route('get', '/api/clans', { flag: 'clans' }, (req, user) => {
    const q = String(req.query.q || '').toLowerCase().slice(0, 30);
    const list = Object.values(clanS.clans).filter(c => !q || c.name.toLowerCase().includes(q) || c.tag.toLowerCase().includes(q)).sort((a, b) => b.xp - a.xp).slice(0, 50).map(c => Clans.publicClan(c, nameOf));
    const invites = Object.values(clanS.clans).filter(c => c.invites[user.id]).map(c => Object.assign(Clans.publicClan(c, nameOf), { by: brief(c.invites[user.id].by) }));
    return { list, mine: myClan(user.id), invites, emblems: Clans.EMBLEMS };
  });
  route('get', '/api/clans/war', { flag: 'clanWars' }, (req, user) => {
    Clans.settleWars(clanS); community.save();
    const c = Clans.clanOf(clanS, user.id), wk = P.weekKey(), war = clanS.wars[wk];
    if (!c || !war) return { war: null, ends: P.nextWeek() };
    const pair = war.pairs.find(p => p.includes(c.id)); if (!pair) return { war: null, ends: P.nextWeek(), optIn: c.warOptIn };
    const other = clanS.clans[pair.find(x => x !== c.id)];
    return { ends: P.nextWeek(), war: { us: Clans.publicClan(c, nameOf), them: other ? Clans.publicClan(other, nameOf) : null, ours: war.scores[c.id] || 0, theirs: other ? war.scores[other.id] || 0 : 0 }, last: Object.entries(clanS.wars).filter(([k, w]) => k < wk && w.results).slice(-1).map(([k, w]) => ({ week: k, result: (w.results || []).find(r => r.a === c.id || r.b === c.id) || null }))[0] || null };
  });
  route('get', '/api/clans/:id', { flag: 'clans' }, (req, user) => { const c = clanS.clans[req.params.id]; if (!c) return { error: 'Clan not found.', status: 404 }; return Clans.publicClan(c, nameOf, true) });
  const clanDo = (fn, after) => (req, user) => { const r = fn(req, user); if (r.error) return r; community.save(); if (after) after(req, user, r); checkAch(user.id); return Object.assign({ ok: true }, r.requested ? { requested: true } : {}, { mine: myClan(user.id) }) };
  route('post', '/api/clans', { flag: 'clans' }, clanDo((req, user) => levelOf(user.id) < 2 && !DEV_RANKED ? { error: 'Reach player level 2 to found a clan.' } : Clans.create(clanS, user.id, req.body || {})));
  route('post', '/api/clans/edit', { flag: 'clans' }, clanDo((req, user) => Clans.edit(clanS, user.id, req.body || {})));
  route('post', '/api/clans/:id/join', { flag: 'clans' }, clanDo((req, user) => Clans.join(clanS, user.id, req.params.id, user.name), (req, user, r) => { const c = clanS.clans[req.params.id]; if (c && r.requested) for (const [id, m] of Object.entries(c.members)) if (m.role !== 'member') notifyUser(id, { t: 'clan:notification', text: user.name + ' asked to join ' + c.name }) }));
  route('post', '/api/clans/invite', { flag: 'clans' }, clanDo((req, user) => { const to = String((req.body || {}).to || ''); if (!social.users[to]) return { error: 'Player not found.' }; return Clans.invite(clanS, user.id, to, !Mod.mayInvite(modS, user.id, to, areFriends(user.id, to))) }, (req, user) => { const c = Clans.clanOf(clanS, user.id); notifyUser(String(req.body.to), { t: 'clan:notification', text: user.name + ' invited you to join ' + c.name + ' [' + c.tag + ']', clan: c.id }) }));
  route('post', '/api/clans/requests', { flag: 'clans' }, clanDo((req, user) => Clans.answerRequest(clanS, user.id, String((req.body || {}).id || ''), !!(req.body || {}).accept, brief(String((req.body || {}).id || '')).name), (req) => { if (req.body.accept) notifyUser(String(req.body.id), { t: 'clan:notification', text: 'Your clan request was accepted!' }) }));
  route('post', '/api/clans/role', { flag: 'clans' }, clanDo((req, user) => Clans.setRole(clanS, user.id, String((req.body || {}).id || ''), String((req.body || {}).role || ''))));
  route('post', '/api/clans/kick', { flag: 'clans' }, clanDo((req, user) => Clans.kick(clanS, user.id, String((req.body || {}).id || ''))));
  route('post', '/api/clans/leave', { flag: 'clans' }, clanDo((req, user) => Clans.leave(clanS, user.id)));
  route('post', '/api/clans/disband', { flag: 'clans' }, clanDo((req, user) => Clans.disband(clanS, user.id)));
  route('post', '/api/clans/decline', { flag: 'clans' }, (req, user) => { const c = clanS.clans[String((req.body || {}).id || '')]; if (c) { delete c.invites[user.id]; community.save() } return { ok: true } });

  // ===================== Parties =====================
  const partyView = p => p && { id: p.id, code: p.code, leader: p.leader, open: p.open, game: p.game, link: BASE_URL + '/hub.html?party=' + p.code + '#party', members: p.members.map(id => Object.assign(brief(id), { online: onlineNow(id), ready: !!p.ready[id] || id === p.leader, leader: id === p.leader })), chat: p.chat.slice(-30).map(m => Object.assign({}, m, { name: brief(m.id).name })), allReady: Parties.allReady(p), max: Parties.MAX };
  const pushParty = p => { if (!p) return; p.touched = Date.now(); community.save(); const v = partyView(p); for (const id of p.members) notifyUser(id, { t: 'party:update', party: v }) };
  route('get', '/api/parties/mine', { flag: 'parties' }, (req, user) => { const p = Parties.partyOf(partyS, user.id); const invites = Object.values(partyS.parties).filter(x => x.invites[user.id] && Date.now() - x.invites[user.id].at < 10 * 60e3).map(x => ({ id: x.id, code: x.code, from: brief(x.invites[user.id].by), size: x.members.length })); return { party: partyView(p), invites } });
  route('post', '/api/parties', { flag: 'parties' }, (req, user) => { const r = Parties.create(partyS, user.id); pushParty(r.party); return { ok: true, party: partyView(r.party) } });
  route('post', '/api/parties/invite', { flag: 'parties' }, (req, user) => {
    const to = String((req.body || {}).to || ''); if (!social.users[to]) return { error: 'Player not found.' };
    const pv = Mod.privacyOf(modS, to), friends = areFriends(user.id, to);
    if (Mod.isBlocked(modS, user.id, to) || pv.party === 'nobody' || (pv.party === 'friends' && !friends)) return { error: 'That player isn\'t accepting party invites.' };
    if (!Parties.partyOf(partyS, user.id)) Parties.create(partyS, user.id);
    const r = Parties.invite(partyS, user.id, to); if (r.error) return r;
    notifyUser(to, { t: 'party:invite', from: brief(user.id), code: r.party.code, id: r.party.id }); pushParty(r.party); return { ok: true, party: partyView(r.party) };
  });
  route('post', '/api/parties/join', { flag: 'parties' }, (req, user) => {
    const code = String((req.body || {}).code || ''), target = partyS.parties[code] || Object.values(partyS.parties).find(x => x.code === code.toUpperCase());
    if (target && Mod.isBlocked(modS, user.id, target.leader)) return { error: 'You can\'t join that party.' };
    const old = Parties.partyOf(partyS, user.id), r = Parties.join(partyS, user.id, code, false); if (r.error) return r;
    if (old && old !== r.party) pushParty(partyS.parties[old.id]);
    pushParty(r.party); return { ok: true, party: partyView(r.party) };
  });
  route('post', '/api/parties/decline', { flag: 'parties' }, (req, user) => { const p = partyS.parties[String((req.body || {}).id || '')]; if (p) { delete p.invites[user.id]; pushParty(p) } return { ok: true } });
  const partyDo = fn => (req, user) => { const r = fn(req, user); if (r.error) return r; const p = r.party || Parties.partyOf(partyS, user.id); pushParty(p); return { ok: true, party: partyView(Parties.partyOf(partyS, user.id)) } };
  route('post', '/api/parties/ready', { flag: 'parties' }, partyDo((req, user) => Parties.setReady(partyS, user.id, !!(req.body || {}).ready)));
  route('post', '/api/parties/game', { flag: 'parties' }, partyDo((req, user) => Parties.setGame(partyS, user.id, String((req.body || {}).game || ''), g => GAMES.has(g))));
  route('post', '/api/parties/open', { flag: 'parties' }, partyDo((req, user) => Parties.setOpen(partyS, user.id, !!(req.body || {}).open)));
  route('post', '/api/parties/kick', { flag: 'parties' }, (req, user) => { const p = Parties.partyOf(partyS, user.id), id = String((req.body || {}).id || ''), r = Parties.kick(partyS, user.id, id); if (r.error) return r; notifyUser(id, { t: 'party:update', party: null }); pushParty(p); return { ok: true, party: partyView(p) } });
  route('post', '/api/parties/leave', { flag: 'parties' }, (req, user) => { const p = Parties.partyOf(partyS, user.id); Parties.leave(partyS, user.id); if (p && partyS.parties[p.id]) pushParty(p); community.save(); notifyUser(user.id, { t: 'party:update', party: null }); return { ok: true, party: null } });
  const partyChatRl = limiter(5, 5000);
  route('post', '/api/parties/chat', { flag: 'parties' }, (req, user) => {
    if (Mod.active(modS, user.id, 'chat')) return { error: 'You can\'t chat right now.' };
    if (!partyChatRl.allow(user.id)) return { error: 'Slow down a little.' };
    const p = Parties.partyOf(partyS, user.id); if (!p) return { error: 'You are not in a party.' };
    const f = Mod.filterChat((req.body || {}).text, p.chat.filter(m => m.id === user.id).slice(-3).map(m => m.text.toLowerCase())); if (f.error) return f.error === 'empty' ? { ok: true } : f;
    const r = Parties.chat(partyS, user.id, f.text); const m = Object.assign({}, r.m, { name: user.name });
    for (const id of p.members) if (!Mod.hasMuted(modS, id, user.id)) notifyUser(id, { t: 'party:chat', m });
    community.save(); return { ok: true };
  });
  // Launch: everyone ready → a room for the party (private), or join an open public room together.
  route('post', '/api/parties/launch', { flag: 'parties' }, (req, user) => {
    const p = Parties.partyOf(partyS, user.id); if (!p || p.leader !== user.id) return { error: 'Only the leader can start.' };
    if (!p.game) return { error: 'Pick a game first.' };
    if (!Parties.allReady(p)) return { error: 'Waiting for everyone to be ready.' };
    let room = null;
    if ((req.body || {}).mode === 'quick') room = [...rooms.values()].find(r => r.game === p.game && !r.started && !r.private && !r.friendsOnly && !r.seats && isOnline(r, r.host) && r.members.length + p.members.length <= (r.maxPlayers || 12));
    if (!room) {
      const code = newCode();
      room = { code, game: p.game, host: p.leader, friendsOnly: false, private: (req.body || {}).mode !== 'quick', members: p.members.map(id => ({ id, name: brief(id).name, avatar: brief(id).avatar })), conns: new Map(), started: false, state: null, views: null, emptySince: Date.now(), party: p.id };
      rooms.set(code, room); saveRooms();
    } else { for (const id of p.members) if (!room.members.some(m => m.id === id)) room.members.push({ id, name: brief(id).name, avatar: brief(id).avatar }); room.party = p.id; saveRooms() }
    p.ready = {}; p.lastRoom = room.code; pushParty(p);
    for (const id of p.members) notifyUser(id, { t: 'party:launch', code: room.code, game: p.game });
    ana.count('party_launches');
    return { ok: true, code: room.code, game: p.game };
  });
  setInterval(() => { Parties.sweep(partyS, Date.now(), onlineNow); community.save() }, 10 * 60e3).unref();

  // ===================== Safety: blocks, mutes, reports, privacy; account data =====================
  route('get', '/api/safety', (req, user) => ({ blocked: (modS.blocks[user.id] || []).map(brief), muted: (modS.mutes[user.id] || []).map(brief), privacy: Mod.privacyOf(modS, user.id), reasons: Mod.REASONS, sanction: modS.sanctions[user.id] || null }));
  route('post', '/api/safety/block', (req, user) => { const id = String((req.body || {}).id || ''); if (!social.users[id] || id === user.id) return { error: 'Player not found.' }; const on = (req.body || {}).on !== false; Mod.block(modS, user.id, id, on); modStore.save(); return { ok: true } });
  route('post', '/api/safety/mute', (req, user) => { const id = String((req.body || {}).id || ''); if (!social.users[id] || id === user.id) return { error: 'Player not found.' }; Mod.mute(modS, user.id, id, (req.body || {}).on !== false); modStore.save(); return { ok: true } });
  route('post', '/api/safety/report', (req, user) => {
    const b = req.body || {}, id = String(b.id || ''); if (!social.users[id]) return { error: 'Player not found.' };
    // Recent chat from the reported player in a shared room helps admins review it.
    const room = b.room && rooms.get(String(b.room)), context = room && room.members.some(m => m.id === user.id) ? { room: room.code, game: room.game, chat: (room.chat || []).filter(m => m.id === id).slice(-10).map(m => ({ text: m.text, ts: m.ts })) } : null;
    const r = Mod.report(modS, user.id, id, String(b.reason || ''), b.details, context); if (r.error) return r;
    modStore.save(); ana.count('reports'); return { ok: true, msg: 'Thanks. An admin will review this report.' };
  });
  route('get', '/api/settings/privacy', (req, user) => Mod.privacyOf(modS, user.id));
  route('post', '/api/settings/privacy', (req, user) => { const r = Mod.setPrivacy(modS, user.id, req.body || {}); modStore.save(); return r });
  // Your data, as a JSON download.
  route('get', '/api/account/export', (req, user, res) => {
    const id = user.id, data = { exportedAt: new Date().toISOString(), account: social.users[id] || null, friends: friendsOf(id), career: stats.users[id] || null, wallet: wallets[id] || null, progress: prog.data.users[id] || null, ranked: Object.fromEntries(Object.entries(ranked.data.games).map(([g, ps]) => [g, ps[id] || null]).filter(([, v]) => v)), clan: myClan(id), privacy: Mod.privacyOf(modS, id), reportsFiled: modS.reports.filter(r => r.from === id).map(r => ({ target: r.target, reason: r.reason, at: r.at, status: r.status })) };
    res.set('Content-Disposition', 'attachment; filename="arcade-data-' + id + '.json"'); res.json(data);
  });
  // Delete your account data. Purchases can't be refunded this way; the ledger keeps payment records for accounting.
  route('post', '/api/account/delete', (req, user) => {
    if ((req.body || {}).confirm !== 'DELETE') return { error: 'Type DELETE to confirm.' };
    const id = user.id;
    Clans.leave(clanS, id); Parties.leave(partyS, id); queue.leave(id);
    for (const f of friendsOf(id)) social.friends[f] = (social.friends[f] || []).filter(x => x !== id);
    delete social.friends[id]; delete social.requests[id]; for (const k of Object.keys(social.requests)) social.requests[k] = social.requests[k].filter(x => x !== id);
    if (social.users[id]) social.users[id] = { code: social.users[id].code, name: 'Deleted player', avatar: '', deleted: Date.now() };
    delete stats.users[id]; delete prog.data.users[id]; for (const g of Object.values(ranked.data.games)) delete g[id];
    if (wallets[id]) wallets[id] = { deleted: Date.now(), paid: wallets[id].paid, payments: wallets[id].payments };
    delete modS.privacy[id]; delete modS.blocks[id]; delete modS.mutes[id];
    ctx.endSessions(id);
    Admin.audit(adm, id, 'account-delete', {}); adminStore.save();
    community.save(); prog.save(); ranked.save(); modStore.save(); ctx.persistSocial(); persistStats(); persistWallets();
    return { ok: true };
  });

  // ===================== Tournaments and spectating =====================
  const tView = (t, uid, full) => {
    const ph = Tour.phase(t), me = { registered: t.players.includes(uid), checked: !!t.checked[uid] };
    const out = { id: t.id, name: t.name, game: t.game, gameName: G.nameOf(t.game), icon: G.iconOf(t.game), format: t.format, size: t.size, official: t.official, status: ph, startsAt: t.startsAt, checkinMinutes: t.checkinMinutes, players: t.players.length, createdBy: brief(t.createdBy), me, results: t.results.map(r => Object.assign({}, r, brief(r.id))), canStart: (t.createdBy === uid || isAdmin(uid)) && ['registration', 'checkin'].includes(t.status), rewards: [1, 2, 3, 4].map(n => Object.assign({ place: n }, Tour.rewardsFor(t, n))) };
    if (full) {
      out.entrants = t.players.map(id => Object.assign(brief(id), { checked: !!t.checked[id] }));
      out.rounds = t.rounds.map(ids => ids.map(id => { const m = t.matches[id]; const room = m.room && rooms.get(m.room); return { id: m.id, round: m.round, bracket: m.bracket, a: m.a && m.a !== Tour.BYE ? brief(m.a) : m.a, b: m.b && m.b !== Tour.BYE ? brief(m.b) : m.b, winner: m.winner, status: m.status, draw: !!m.draw, forfeit: m.forfeit || null, room: m.room && (m.a === uid || m.b === uid || flag('spectate')) ? m.room : null, live: !!(room && room.started), watchers: room ? room.members.filter(x => x.spectator && isOnline(room, x.id)).length : 0 } }));
      out.log = t.log.slice(-15);
    }
    return out;
  };
  route('get', '/api/tournaments', { flag: 'tournaments' }, (req, user) => ({ list: Object.values(tourS.list).filter(t => t.status !== 'cancelled' || Date.now() - t.created < 864e5).sort((a, b) => (a.status === 'finished') - (b.status === 'finished') || a.startsAt - b.startsAt).slice(0, 40).map(t => tView(t, user.id)), formats: Tour.FORMATS, sizes: Tour.SIZES, games: G.GAMES.filter(g => !g.house && !g.party).map(g => ({ id: g.id, name: g.name, icon: g.icon })) }));
  route('post', '/api/tournaments', { flag: 'tournaments' }, (req, user) => {
    const official = isAdmin(user.id) && !!(req.body || {}).official;
    if (!official && !flag('communityTournaments')) return { error: 'Only admins can create tournaments right now.' };
    if (!official && levelOf(user.id) < 3 && !DEV_RANKED) return { error: 'Reach level 3 to host a tournament.' };
    const b = req.body || {}; if (!GAMES.has(b.game) || (G.byId[b.game] || {}).house) return { error: 'Pick a game.' };
    if (!official && Object.values(tourS.list).filter(t => t.createdBy === user.id && ['registration', 'running'].includes(t.status)).length >= 2) return { error: 'You already host two active tournaments.' };
    const r = Tour.create(tourS, user.id, b, official); if (r.error) return r;
    if (official) { Admin.audit(adm, user.id, 'tournament-create', { id: r.t.id, name: r.t.name }); adminStore.save() }
    tourStore.save(); return { ok: true, t: tView(r.t, user.id, true) };
  });
  const getT = id => tourS.list[String(id)];
  route('get', '/api/tournaments/:id', { flag: 'tournaments' }, (req, user) => { const t = getT(req.params.id); return t ? tView(t, user.id, true) : { error: 'Tournament not found.', status: 404 } });
  route('get', '/api/tournaments/:id/bracket', { flag: 'tournaments' }, (req, user) => { const t = getT(req.params.id); return t ? tView(t, user.id, true) : { error: 'Tournament not found.', status: 404 } });
  route('post', '/api/tournaments/:id/register', { flag: 'tournaments' }, (req, user) => {
    const t = getT(req.params.id); if (!t) return { error: 'Tournament not found.' };
    const on = (req.body || {}).on !== false, r = Tour.register(t, user.id, on); if (r.error) return r;
    if (on && !r.dup) { progOf(user.id).counters.tournamentsJoined++; prog.save(); checkAch(user.id); ana.count('tournament_signups') }
    tourStore.save(); return { ok: true, t: tView(t, user.id, true) };
  });
  route('post', '/api/tournaments/:id/checkin', { flag: 'tournaments' }, (req, user) => { const t = getT(req.params.id); if (!t) return { error: 'Tournament not found.' }; const r = Tour.checkIn(t, user.id); if (r.error) return r; tourStore.save(); return { ok: true, t: tView(t, user.id, true) } });
  route('post', '/api/tournaments/:id/start', { flag: 'tournaments' }, (req, user) => { const t = getT(req.params.id); if (!t) return { error: 'Tournament not found.' }; if (t.createdBy !== user.id && !isAdmin(user.id)) return { error: 'Only the host can start it.' }; startTournament(t); return { ok: true, t: tView(t, user.id, true) } });
  route('get', '/api/tournaments/:id/spectate', { flag: 'spectate' }, (req, user) => { const t = getT(req.params.id); if (!t) return { error: 'Tournament not found.', status: 404 }; return { live: Object.values(t.matches).filter(m => m.room && rooms.get(m.room) && rooms.get(m.room).started).map(m => ({ match: m.id, code: m.room, game: t.game, a: brief(m.a), b: brief(m.b), url: '/games/' + t.game + '.html?room=' + m.room + '&watch=1' })) } });
  const ratingFor = game => uid => Rating.decay(profileOf(game, uid)).r;
  function startTournament(t) {
    const r = Tour.start(t, G.RANKED.includes(t.game) ? ratingFor(t.game) : () => 1500);
    if (r.cancelled) { for (const id of t.players) notifyUser(id, { t: 'tournament:started', id: t.id, name: t.name, cancelled: true }) }
    else { for (const id of t.seeds) notifyUser(id, { t: 'tournament:started', id: t.id, name: t.name }); ana.count('tournaments_started'); openTourMatches(t, r.ready) }
    tourStore.save();
  }
  function openTourMatches(t, ready) {
    for (const m of ready || []) {
      if (m.room && rooms.get(m.room)) continue;
      const room = openMatchRoom(t.game, [m.a, m.b], { tournament: { id: t.id, match: m.id, name: t.name } }); m.room = room.code; m.readyAt = Date.now();
      for (const [me, op] of [[m.a, m.b], [m.b, m.a]]) notifyUser(me, { t: 'tournament:match', id: t.id, name: t.name, code: room.code, game: t.game, opponent: brief(op) });
    }
  }
  function tournamentResult(room, p) {
    const t = tourS.list[room.tournament.id], m = t && t.matches[room.tournament.match]; if (!m || !['ready', 'live'].includes(m.status)) return;
    if (p.final !== 'verified' && p.final !== 'unconfirmed') return;
    const draw = p.winners.length !== 1, r = Tour.report(t, m.id, draw ? null : p.winners[0]);
    if (r.error) return;
    room.tournament.done = !r.replay;
    for (const id of [m.a, m.b]) notifyUser(id, { t: 'tournament:match', id: t.id, name: t.name, result: r.replay ? 'replay' : draw ? 'draw' : id === p.winners[0] ? 'win' : 'loss', code: r.replay ? room.code : null, game: t.game });
    if (r.replay) { m.room = room.code; room.started = false; broadcastRoom(room) }
    afterTournamentChange(t, r.ready);
  }
  function afterTournamentChange(t, ready) {
    openTourMatches(t, ready);
    if (t.status === 'finished' && !t.rewarded) {
      t.rewarded = true;
      for (const r of t.results) {
        const rw = Tour.rewardsFor(t, r.place), ref = 'tourney:' + t.id + ':' + r.id;
        if (rw.coins) addCoins(r.id, rw.coins, 'reward', ref); if (rw.xp) addCareerXp(r.id, rw.xp); if (rw.item) grantItem(r.id, rw.item, ref + ':item');
        if (rw.season && flag('season')) Season.addXp(progOf(r.id).season, rw.season, false);
        if (r.place === 1) progOf(r.id).counters.tournamentsWon++;
        const u = progOf(r.id); u.trophies = (u.trophies || []).concat({ t: t.id, name: t.name, game: t.game, place: r.place, official: t.official, at: Date.now() }).slice(-50);
        notifyUser(r.id, { t: 'tournament:match', id: t.id, name: t.name, finished: true, place: r.place, reward: rw }); checkAch(r.id);
      }
      for (const id of t.seeds) if (!t.results.some(r => r.id === id)) { const rw = Tour.rewardsFor(t, 9); if (rw.coins) addCoins(id, rw.coins, 'reward', 'tourney:' + t.id + ':' + id); if (rw.xp) addCareerXp(id, rw.xp) }
      prog.save(); persistWallets();
    }
    tourStore.save(); Store.flushAll();
  }
  // Scheduled starts, no-shows and stale rooms.
  setInterval(() => {
    const now = Date.now();
    for (const t of Object.values(tourS.list)) {
      if (['registration'].includes(t.status) && now >= t.startsAt) startTournament(t);
      if (t.status !== 'running') continue;
      const out = Tour.noShows(t, (uid, m) => { const r = m.room && rooms.get(m.room); return !!(r && isOnline(r, uid)) }, now);
      for (const x of out) { const r = x.match.room && rooms.get(x.match.room); if (r) { r.tournament.done = true; for (const mm of r.members) toUser(r, mm.id, { t: 'matchEnd', reason: 'forfeit', winners: [x.winner], msg: 'Match decided: a player did not show up.' }) } afterTournamentChange(t, x.result.ready) }
      // A started tournament match whose player has been gone a minute is forfeited.
      for (const m of Object.values(t.matches)) { const r = m.status === 'ready' && m.room && rooms.get(m.room); if (!r || !r.started || !r.awaySince) continue; const gone = [m.a, m.b].filter(id => r.awaySince[id] && now - r.awaySince[id] > FORFEIT_MS); if (gone.length === 1) { const w = gone[0] === m.a ? m.b : m.a; const res = Tour.report(t, m.id, w, now, { forfeit: 'left' }); r.tournament.done = true; for (const mm of r.members) toUser(r, mm.id, { t: 'matchEnd', reason: 'forfeit', winners: [w], msg: 'Your opponent left the match.' }); r.started = false; broadcastRoom(r); afterTournamentChange(t, res.ready) } }
    }
  }, 5000).unref();

  // ===================== Room hooks: starting, joining, spectators =====================
  // Boosts are casual-only: never in ranked or tournament matches.
  const fairRoom = room => !!(room.ranked || room.tournament);
  function onStart(room) { ana.count('games_started'); if (room.ranked && !room.ranked.done) room.ranked.startedAt = Date.now(); if (room.tournament) { const t = tourS.list[room.tournament.id], m = t && t.matches[room.tournament.match]; if (m && m.status === 'ready') { m.status = 'live'; tourStore.save() } } return { allowBoosts: !fairRoom(room) } }
  // May this user join this room, and as what? Returns { error } | { spectator: bool }.
  function joinPolicy(room, uid) {
    if (room.seats) {
      if (room.seats.includes(uid)) return { spectator: false };
      if (!flag('spectate')) return { error: 'This is a private match.' };
      for (const id of room.seats) { if (Mod.isBlocked(modS, id, uid)) return { error: 'You can\'t watch this match.' }; if (!Mod.privacyOf(modS, id).spectate && !areFriends(id, uid)) return { error: 'These players have turned off spectating.' } }
      return { spectator: true };
    }
    return { spectator: !!room.started };
  }
  // Ranked and tournament spectators see the game a few seconds late.
  const spectatorDelay = (room, uid) => room.seats && !room.seats.includes(uid) ? SPECTATOR_DELAY_MS : 0;
  const roomExtra = room => ({ ranked: room.ranked ? { id: room.ranked.id, done: !!room.ranked.done, void: !!room.ranked.void } : null, tournament: room.tournament ? { id: room.tournament.id, name: room.tournament.name, done: !!room.tournament.done } : null, seats: room.seats || null, party: room.party ? true : false, watchers: room.members.filter(m => m.spectator && isOnline(room, m.id)).length });

  // ===================== Chat safety for rooms =====================
  // Returns { text } to send, or { error }.
  function filterRoomChat(ws, text) {
    if (Mod.active(modS, ws.user.id, 'chat')) return { error: 'You can\'t chat right now.' };
    ws.recentChat = ws.recentChat || [];
    const f = Mod.filterChat(text, ws.recentChat); if (f.error) return f;
    ws.recentChat = ws.recentChat.concat(f.text.toLowerCase()).slice(-3);
    return f;
  }
  const chatVisible = (to, from) => !Mod.hasMuted(modS, to, from);
  const mayInvite = (from, to) => Mod.mayInvite(modS, from, to, areFriends(from, to));
  const banned = uid => Mod.active(modS, uid, 'ban');

  // ===================== 3D arcade presence =====================
  // Positions of players walking around the arcade. Separate from game rooms; nothing here affects a match.
  const arcade = new Map(); // uid → { ws, x, z, ry, emote, emoteAt, at }
  const arcadeRl = limiter(30, 1000);
  function arcadeMsg(ws, msg) {
    const uid = ws.user.id;
    if (msg.t === 'arcade:join') { if (!flag('arcade3d')) return true; if (arcade.size >= 80 && !arcade.has(uid)) { ws.send(JSON.stringify({ t: 'arcade:full' })); return true } arcade.set(uid, { ws, x: 0, z: 6, ry: Math.PI, emote: null, emoteAt: 0, at: Date.now() }); ws.inArcade = true; ana.count('arcade_visits'); return true }
    if (msg.t === 'arcade:leave') { arcade.delete(uid); ws.inArcade = false; return true }
    const me = arcade.get(uid); if (!me || me.ws !== ws) return msg.t && msg.t.startsWith('arcade:');
    if (!arcadeRl.allow(uid)) return true;
    if (msg.t === 'arcade:move') { const num = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0)); me.x = num(msg.x, -40, 40); me.z = num(msg.z, -40, 40); me.ry = num(msg.ry, -10, 10); me.at = Date.now(); return true }
    if (msg.t === 'arcade:emote') { const E = ['👋', '😂', '🔥', '🎉', '💃', '😎', '❤️', '👏']; if (E.includes(msg.e)) { me.emote = msg.e; me.emoteAt = Date.now() } return true }
    return msg.t && msg.t.startsWith('arcade:');
  }
  setInterval(() => {
    if (!arcade.size) return;
    const now = Date.now(), list = [];
    for (const [uid, a] of arcade) { if (a.ws.readyState !== 1 || now - a.at > 5 * 60e3) { arcade.delete(uid); continue } const b = brief(uid); list.push({ id: uid, n: b.name, av: b.avatar, cos: b.cos, x: Math.round(a.x * 100) / 100, z: Math.round(a.z * 100) / 100, ry: Math.round(a.ry * 100) / 100, e: now - a.emoteAt < 3000 ? a.emote : null }) }
    const msg = JSON.stringify({ t: 'arcade:presence', list, online: wss.clients.size });
    for (const a of arcade.values()) if (a.ws.readyState === 1) a.ws.send(msg);
  }, 100).unref();
  route('get', '/api/arcade', { flag: 'arcade3d' }, (req, user) => {
    const live = {}; for (const r of rooms.values()) if (!r.private && r.members.some(m => isOnline(r, m.id))) { const g = live[r.game] || (live[r.game] = { rooms: 0, players: 0, open: 0 }); g.rooms++; g.players += r.members.filter(m => isOnline(r, m.id)).length; if (!r.started) g.open++ }
    const top = Object.entries(stats.users).map(([id, s]) => [id, s.xp || 0]).filter(([id]) => Mod.privacyOf(modS, id).leaderboard !== false && social.users[id]).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, xp]) => Object.assign(brief(id), { level: Career.levelFromXp(xp).level }));
    return { games: G.GAMES.map(g => Object.assign({ id: g.id, name: g.name, icon: g.icon }, live[g.id] || { rooms: 0, players: 0, open: 0 })), top, tournaments: Object.values(tourS.list).filter(t => ['registration', 'running'].includes(t.status)).length, here: arcade.size };
  });

  // ===================== Hub summary for the home page =====================
  route('get', '/api/hub', (req, user) => {
    const id = user.id, u = refreshProg(id), s = Season.current(), lv = Season.levelOf(u.season.xp); prog.save();
    let best = null; for (const g of G.RANKED) { const p = (ranked.data.games[g] || {})[id]; if (p && (!best || p.r > best.p.r)) best = { g, p } }
    const d = flag('dailyShop') ? Shop.daily(Date.now(), shopOpts()) : null;
    const recentAch = Object.entries(u.ach).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([aid, at]) => { const a = P.ACH_BY_ID[aid]; return a ? { id: aid, icon: a.icon, name: a.name, at } : null }).filter(Boolean);
    return {
      flags: cfg().flags, admin: isAdmin(id),
      challenges: flag('challenges') ? { daily: u.daily.list.map(x => ({ id: x.id, text: x.text, progress: x.progress, target: x.target, coins: x.coins, xp: x.xp, done: !!x.doneAt, claimed: x.claimed })), weeklyDone: u.weekly.list.filter(x => x.doneAt).length, weeklyTotal: u.weekly.list.length, resets: P.nextDay() } : null,
      login: flag('login') ? P.loginView(u) : null,
      season: flag('season') ? { n: s.n, theme: s.theme, end: s.end, level: lv.level, current: lv.current, next: lv.next, premium: !!u.season.premium, claimable: Season.track(s.n).filter(l => l.level <= lv.level).reduce((n, l) => n + (u.season.claimed['f' + l.level] ? 0 : 1) + (u.season.premium && !u.season.claimed['p' + l.level] ? 1 : 0), 0) } : null,
      ranked: flag('ranked') ? (best ? Object.assign({ game: best.g, gameName: G.nameOf(best.g) }, publicProfile(best.g, id)) : { none: true }) : null,
      queue: queue.get(id) ? { game: queue.get(id).game, since: queue.get(id).at } : null,
      shop: d ? { offers: d.offers.slice(0, 3).map(o => Object.assign({}, o, { info: itemInfo(o.item) })), resetsAt: d.resetsAt } : null,
      tournaments: flag('tournaments') ? Object.values(tourS.list).filter(t => ['registration', 'running'].includes(t.status)).sort((a, b) => a.startsAt - b.startsAt).slice(0, 3).map(t => tView(t, id)) : null,
      achievements: recentAch, achCount: Object.keys(u.ach).length, achTotal: P.ACH.length,
      party: flag('parties') ? partyView(Parties.partyOf(partyS, id)) : null,
      clan: flag('clans') ? (c => c ? Clans.publicClan(c, nameOf) : null)(Clans.clanOf(clanS, id)) : null,
    };
  });
  // Extra profile details: banner, clan, ranked best, achievements and top mastery.
  function profileExtra(viewer, id) {
    const u = prog.data.users[id] || {}, w = wallets[id], cos = cosOf(id), c = Clans.clanOf(clanS, id), priv = Mod.privacyOf(modS, id);
    let best = null; for (const g of G.RANKED) { const p = (ranked.data.games[g] || {})[id]; if (p && p.games >= Rating.PLACEMENT && (!best || p.r > best.p.r)) best = { g, p } }
    const mast = Object.entries((stats.users[id] || {}).masteryXp || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g, xp]) => ({ game: g, name: G.nameOf(g), icon: G.iconOf(g), level: P.masteryLevel(xp).level }));
    return { banner: cos.banner || null, clan: c ? { id: c.id, name: c.name, tag: c.tag, emblem: c.emblem, color: c.color } : null, rankedBest: best ? { game: best.g, gameName: G.nameOf(best.g), r: Math.round(best.p.r), division: Rating.division(best.p) } : null, achievements: Object.keys(u.ach || {}).length, achTotal: P.ACH.length, mastery: mast, trophies: (u.trophies || []).slice(-6).reverse(), loginBest: (u.login || {}).best || 0, private: priv.profile === 'friends' && viewer !== id && !areFriends(viewer, id), blocked: Mod.isBlocked(modS, viewer, id), owned: w ? (w.owned || []).length : 0 };
  }

  // ===================== Admin =====================
  route('get', '/api/admin/overview', { admin: true }, () => {
    const W = Object.values(wallets).filter(w => w && !w.deleted), today = P.dayKey();
    return { users: Object.keys(social.users).length, online: wss.clients.size, rooms: rooms.size, live: [...rooms.values()].filter(r => r.started).length, queue: queue.queue.size, coins: { total: W.reduce((s, w) => s + (w.coins || 0), 0), earned: W.reduce((s, w) => s + (w.earned || 0), 0), spent: W.reduce((s, w) => s + (w.spent || 0), 0), debt: W.reduce((s, w) => s + (w.debt || 0), 0) }, openReports: modS.reports.filter(r => r.status === 'open').length, openFlags: modS.flags.filter(f => f.status === 'open').length, tournaments: Object.values(tourS.list).filter(t => ['registration', 'running'].includes(t.status)).length, clans: Object.keys(clanS.clans).length, today: ana.report(today, today) };
  });
  route('get', '/api/admin/config', { admin: true }, () => ({ config: cfg(), catalog: Wallet.CATALOG.map(it => ({ id: it.id, name: it.name, rotation: !!it.rotation, kind: it.kind || 'cosmetic' })), flags: Object.keys(Admin.FLAGS), metrics: ['play', 'win_mp', 'distinct', 'friends', 'short', 'multi', 'ranked_play', 'ranked_win'], adminIds: ADMIN_IDS }));
  route('post', '/api/admin/config', { admin: true }, (req, user) => { const r = Admin.patch(adm, user.id, req.body || {}); applyConfig(); adminStore.save(); return { ok: true, changes: r.changes, config: cfg() } });
  route('get', '/api/admin/reports', { admin: true }, (req) => { const st = req.query.status || 'open'; return { list: modS.reports.filter(r => st === 'all' || r.status === st).slice(-200).reverse().map(r => Object.assign({}, r, { fromUser: brief(r.from), targetUser: brief(r.target), targetSanction: modS.sanctions[r.target] || null })) } });
  route('post', '/api/admin/reports/:id', { admin: true }, (req, user) => { const r = modS.reports.find(x => x.id === req.params.id); if (!r) return { error: 'Not found.' }; const st = String((req.body || {}).status || ''); if (!['open', 'resolved', 'dismissed'].includes(st)) return { error: 'Bad status.' }; r.status = st; r.note = String((req.body || {}).note || '').slice(0, 300); r.by = user.id; Admin.audit(adm, user.id, 'report', { id: r.id, status: st }); modStore.save(); adminStore.save(); return { ok: true } });
  route('post', '/api/admin/sanction', { admin: true }, (req, user) => {
    const b = req.body || {}, id = String(b.id || ''); if (!social.users[id]) return { error: 'Player not found.' };
    const minutes = Math.max(0, Math.min(525600, Number(b.minutes) || 0)), until = minutes ? Date.now() + minutes * 60e3 : 0;
    const r = Mod.sanction(modS, id, String(b.kind || ''), until, b.reason, user.id); if (r.error) return r;
    if (b.kind === 'ban' && until) { ctx.endSessions(id); for (const c of wss.clients) if (c.user && c.user.id === id) c.close(4003, 'suspended'); queue.leave(id) }
    Admin.audit(adm, user.id, 'sanction', { id, kind: b.kind, minutes, reason: String(b.reason || '').slice(0, 200) }); modStore.save(); adminStore.save(); return { ok: true };
  });
  route('get', '/api/admin/flags', { admin: true }, (req) => ({ list: modS.flags.filter(f => (req.query.status || 'open') === 'all' || f.status === (req.query.status || 'open')).slice(-200).reverse().map(f => Object.assign({}, f, { users: (f.players || [f.uid]).filter(Boolean).map(brief) })) }));
  route('post', '/api/admin/flags/:id', { admin: true }, (req, user) => { const f = modS.flags.find(x => x.id === req.params.id); if (!f) return { error: 'Not found.' }; f.status = (req.body || {}).status === 'open' ? 'open' : 'reviewed'; f.by = user.id; Admin.audit(adm, user.id, 'flag', { id: f.id, status: f.status }); modStore.save(); adminStore.save(); return { ok: true } });
  route('get', '/api/admin/ledger', { admin: true }, (req) => { const uid = req.query.uid ? String(req.query.uid) : null, ref = req.query.ref ? String(req.query.ref) : null, kind = req.query.kind ? String(req.query.kind) : null; return { list: ledger.read(e => (!uid || e.uid === uid) && (!ref || String(e.ref || '').includes(ref)) && (!kind || e.kind === kind), 300).reverse() } });
  // Duplicate reward check: the same reference credited more than once.
  route('get', '/api/admin/duplicates', { admin: true }, () => { const seen = {}, dups = []; for (const e of ledger.read(e => e.delta > 0 && e.ref && e.kind !== 'win', 20000)) { const k = e.uid + '|' + e.kind + '|' + e.ref; if (seen[k]) dups.push(e); else seen[k] = 1 } return { list: dups.slice(-200) } });
  route('get', '/api/admin/payments', { admin: true }, () => { const list = []; for (const [uid, w] of Object.entries(wallets)) for (const [sid, p] of Object.entries((w && w.payments) || {})) list.push(Object.assign({ uid, user: brief(uid), session: sid }, p)); return { list: list.sort((a, b) => b.at - a.at).slice(0, 300), stripe: !!(STRIPE_KEY && STRIPE_WEBHOOK) } });
  route('post', '/api/admin/coins', { admin: true }, (req, user) => {
    const b = req.body || {}, id = String(b.id || ''), delta = Math.round(Number(b.delta) || 0), reason = String(b.reason || '').trim().slice(0, 200);
    if (!social.users[id]) return { error: 'Player not found.' }; if (!delta || Math.abs(delta) > 100000) return { error: 'Enter an amount.' }; if (reason.length < 3) return { error: 'Give a reason.' };
    const w = walletOf(id); if (delta > 0) Wallet.credit(w, delta, 'admin', 'admin:' + user.id + ':' + reason); else if (!Wallet.debit(w, -delta, 'admin', 'admin:' + user.id + ':' + reason)) return { error: 'They only have ' + w.coins + ' coins.' };
    persistWallets(); Admin.audit(adm, user.id, 'coins', { id, delta, reason }); adminStore.save(); notifyUser(id, { t: 'coins', n: delta, coins: w.coins, why: 'admin' }); return { ok: true, coins: w.coins };
  });
  route('get', '/api/admin/audit', { admin: true }, () => ({ list: adm.audit.slice(-300).reverse().map(a => Object.assign({}, a, { byUser: a.by && social.users[a.by] ? brief(a.by) : { name: a.by } })) }));
  route('get', '/api/admin/analytics', { admin: true }, (req) => { const to = /^\d{4}-\d\d-\d\d$/.test(req.query.to || '') ? req.query.to : P.dayKey(), from = /^\d{4}-\d\d-\d\d$/.test(req.query.from || '') ? req.query.from : P.dayKey(Date.now() - 29 * 864e5); return ana.report(from, to) });
  route('get', '/api/admin/user/:id', { admin: true }, (req) => { const id = String(req.params.id); if (!social.users[id]) { const found = Object.entries(social.users).find(([, u]) => (u.name || '').toLowerCase() === id.toLowerCase() || u.code === id.toUpperCase()); if (!found) return { error: 'Player not found.', status: 404 }; return { redirect: found[0] } } return { user: brief(id), account: social.users[id], career: careerOf(id), wallet: wallets[id] ? { coins: wallets[id].coins, debt: wallets[id].debt, owned: (wallets[id].owned || []).length, earned: wallets[id].earned, spent: wallets[id].spent } : null, sanction: modS.sanctions[id] || null, reports: modS.reports.filter(r => r.target === id).slice(-20), clan: clanTag(id), ranked: G.RANKED.map(g => publicProfile(g, id)).filter(p => p.games) } });
  // Player editor: list every account and set any stat directly. Every change goes to the audit log; coin changes also go to the ledger.
  const levelXp = level => { let xp = 0; for (let l = 1; l < level; l++) xp += Career.xpForLevel(l); return xp };
  const masteryXpAt = level => { let xp = 0; for (let l = 1; l < level; l++) xp += P.masteryXpFor(l); return xp };
  const playerRow = id => { const u = social.users[id] || {}, c = careerOf(id), w = wallets[id], sp = progOf(id).season;
    return { user: brief(id), coins: w ? w.coins : 0, debt: w ? w.debt || 0 : 0, level: c.level, xp: c.xp, played: c.totalPlayed, won: c.totalWon, trophies: c.trophies, season: Season.levelOf(sp.xp || 0).level, premium: !!sp.premium, owned: w ? (w.owned || []).length : 0, last: c.lastPlayed || 0, created: u.createdAt || c.createdAt || 0, sanctioned: !!modS.sanctions[id], admin: isAdmin(id) } };
  route('get', '/api/admin/users', { admin: true }, (req) => {
    const q = String(req.query.q || '').trim().toLowerCase(), sort = ['coins', 'level', 'played', 'won', 'trophies', 'season', 'last', 'created', 'name'].includes(req.query.sort) ? req.query.sort : 'last', page = Math.max(0, Number(req.query.page) | 0);
    const list = Object.keys(social.users).filter(id => !q || id.includes(q) || (social.users[id].name || '').toLowerCase().includes(q) || String(social.users[id].code || '').toLowerCase() === q).map(playerRow);
    list.sort(sort === 'name' ? (a, b) => a.user.name.localeCompare(b.user.name) : (a, b) => (b[sort] || 0) - (a[sort] || 0));
    return { total: list.length, page, pageSize: 100, list: list.slice(page * 100, page * 100 + 100) };
  });
  route('get', '/api/admin/user/:id/full', { admin: true }, (req) => {
    const id = String(req.params.id); if (!social.users[id]) return { error: 'Player not found.', status: 404 };
    const c = careerOf(id), w = walletOf(id), u = progOf(id), sp = u.season;
    return { row: playerRow(id), trust: AC.view(modS, id), career: { xp: c.xp, level: c.level, trophies: c.trophies, currentStreak: c.currentStreak, bestStreak: c.bestStreak, losses: c.losses, draws: c.draws, played: c.played, won: c.won, mastery: Object.fromEntries(Object.entries(c.masteryXp || {}).map(([g, x]) => [g, P.masteryLevel(x).level])) },
      wallet: { coins: w.coins, debt: w.debt || 0, earned: w.earned || 0, spent: w.spent || 0, owned: w.owned || [], equipped: w.equipped || {}, boosts: w.boosts || {} },
      season: { n: Season.current().n, xp: sp.xp || 0, level: Season.levelOf(sp.xp || 0).level, levels: Season.config().levels, premium: !!sp.premium },
      login: { streak: u.login.streak, best: u.login.best, total: u.login.total },
      ranked: G.RANKED.map(g => Object.assign(publicProfile(g, id), { name: G.nameOf(g) })), games: [...GAMES].map(g => ({ id: g, name: G.nameOf(g), icon: G.iconOf(g) })),
      catalog: Wallet.CATALOG.map(it => ({ id: it.id, name: it.name, icon: it.icon || '', kind: it.kind || 'cosmetic', slot: it.slot || null })) };
  });
  // ---- Live view: who is online, which rooms are running ----
  route('get', '/api/admin/live', { admin: true }, () => {
    const online = new Map();
    for (const c of wss.clients) if (c.user) { const o = online.get(c.user.id) || { since: c.connectedAt || Date.now(), sockets: 0 }; o.sockets++; o.since = Math.min(o.since, c.connectedAt || o.since); online.set(c.user.id, o) }
    const where = id => { for (const r of rooms.values()) { const m = r.members.find(x => x.id === id); if (m && isOnline(r, id)) return { code: r.code, game: r.game, gameName: G.nameOf(r.game), started: !!r.started, watching: !!m.spectator, host: r.host === id } } return null };
    const list = [...rooms.values()].filter(r => r.members.some(m => isOnline(r, m.id))).map(r => ({ code: r.code, game: r.game, gameName: G.nameOf(r.game), icon: G.iconOf(r.game), started: !!r.started, startedAt: r.startedAt || null, gameNo: r.gameNo || 0, ranked: !!r.ranked, tournament: r.tournament ? r.tournament.name || true : null, private: !!r.private, friendsOnly: !!r.friendsOnly, host: brief(r.host),
      members: r.members.map(m => Object.assign(brief(m.id), { online: isOnline(r, m.id), spectator: !!m.spectator, watchOnly: !!m.watchOnly })) })).sort((a, b) => (b.started - a.started) || (b.members.length - a.members.length));
    return { at: Date.now(), online: [...online].map(([id, o]) => Object.assign({ user: brief(id), where: where(id), inArcade: arcade.has(id) }, o)).sort((a, b) => a.since - b.since), rooms: list, queue: queue.queue.size };
  });

  // ---- Announcements: a banner on everyone's screen ----
  const ANN_KINDS = ['info', 'event', 'warning'];
  const activeAnnouncements = () => { const now = Date.now(); adm.announcements = (adm.announcements || []).filter(a => a.until > now); return adm.announcements.map(a => ({ id: a.id, text: a.text, kind: a.kind, link: a.link, until: a.until })) };
  const broadcastAnnouncements = () => { const msg = JSON.stringify({ t: 'announce', list: activeAnnouncements() }); for (const c of wss.clients) if (c.readyState === 1) c.send(msg) };
  route('get', '/api/announcements', () => ({ list: activeAnnouncements() }));
  route('get', '/api/admin/announcements', { admin: true }, () => ({ list: (adm.announcements || []).filter(a => a.until > Date.now()) }));
  route('post', '/api/admin/announcements', { admin: true }, (req, user) => {
    const b = req.body || {}, text = String(b.text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim(), kind = ANN_KINDS.includes(b.kind) ? b.kind : 'info', hours = Math.max(0.25, Math.min(168, Number(b.hours) || 24));
    const link = String(b.link || '').trim();
    if (text.length < 3 || text.length > 200) return { error: 'Announcements need 3 to 200 characters.' };
    // Only links to pages on this site, so a banner can't send players somewhere else.
    if (link && !/^\/(?!\/)[\w\-./#?=&%]*$/.test(link)) return { error: 'Links must be a page on this site, starting with / (for example /hub.html#tournaments).' };
    const a = { id: 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, kind, link: link || null, at: Date.now(), until: Date.now() + hours * 3600e3, by: user.id };
    adm.announcements = (adm.announcements || []).concat(a).slice(-10);
    Admin.audit(adm, user.id, 'announce', { id: a.id, text, hours }); adminStore.save(); broadcastAnnouncements(); return { ok: true, announcement: a };
  });
  route('delete', '/api/admin/announcements/:id', { admin: true }, (req, user) => {
    const before = (adm.announcements || []).length; adm.announcements = (adm.announcements || []).filter(a => a.id !== req.params.id);
    if (adm.announcements.length === before) return { error: 'Not found.' };
    Admin.audit(adm, user.id, 'announce-remove', { id: req.params.id }); adminStore.save(); broadcastAnnouncements(); return { ok: true };
  });

  // ---- Bulk gifts: coins and/or an item to many players at once ----
  const lastPlayedAt = id => ((stats.users[id] || {}).lastPlayed || {}).at || 0;
  function giftAudience(aud) {
    const now = Date.now(), ids = Object.keys(social.users).filter(id => !(wallets[id] && wallets[id].deleted) && !Mod.active(modS, id, 'ban'));
    if (aud === 'online') return ids.filter(id => onlineNow(id));
    if (aud === 'active7') return ids.filter(id => now - lastPlayedAt(id) < 7 * 864e5 || onlineNow(id));
    if (aud === 'active30') return ids.filter(id => now - lastPlayedAt(id) < 30 * 864e5 || onlineNow(id));
    return ids;
  }
  const AUDIENCES = ['all', 'active30', 'active7', 'online'];
  route('get', '/api/admin/gift-all', { admin: true }, () => ({ counts: Object.fromEntries(AUDIENCES.map(a => [a, giftAudience(a).length])), recent: (adm.gifts || []).slice(-10).reverse(), items: Wallet.CATALOG.map(it => ({ id: it.id, name: it.name, icon: it.icon || '', kind: it.kind || 'cosmetic' })) }));
  route('post', '/api/admin/gift-all', { admin: true }, (req, user) => {
    const b = req.body || {}, key = String(b.key || '').slice(0, 64), coins = Math.floor(Number(b.coins) || 0), item = b.item ? String(b.item) : null, aud = AUDIENCES.includes(b.audience) ? b.audience : null;
    const message = String(b.message || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140), reason = String(b.reason || '').trim().slice(0, 200);
    if (key.length < 8) return { error: 'Missing request key.' };
    if (!aud) return { error: 'Choose who gets the gift.' };
    if (coins < 0 || coins > 100000) return { error: 'Coins must be between 0 and 100,000 per player.' };
    const it = item ? Wallet.itemOf(item) : null; if (item && !it) return { error: 'Unknown item.' };
    if (!coins && !it) return { error: 'Give some coins, an item, or both.' };
    if (reason.length < 3) return { error: 'Give a reason.' };
    adm.gifts = adm.gifts || [];
    // The same request (a double click, a retry) is applied once.
    const dup = adm.gifts.find(g => g.key === key); if (dup) return { ok: true, dup: true, gift: dup };
    const ids = giftAudience(aud), ref = 'giftall:' + key, note = { id: key, coins, item: it ? { id: item, name: it.name, icon: it.icon || '' } : null, message, at: Date.now() };
    let items = 0;
    for (const id of ids) {
      const w = walletOf(id);
      if (coins) Wallet.credit(w, coins, 'gift-all', ref);
      if (it) { if (it.kind === 'boost') { w.boosts[item] = (w.boosts[item] || 0) + 1; if (w.armed[item] === undefined) w.armed[item] = true; items++ } else if (!(w.owned || []).includes(item) && Wallet.grant(w, item, ref).ok) items++ }
      // Online players see it now; everyone else when they next connect.
      if (onlineNow(id)) notifyUser(id, Object.assign({ t: 'gift:admin', wallet: w.coins }, note)); else { const u = progOf(id); u.inbox = (u.inbox || []).concat(note).slice(-10) }
    }
    const g = { key, at: Date.now(), by: user.id, audience: aud, count: ids.length, coins, item: item || null, items, message, reason };
    adm.gifts = adm.gifts.concat(g).slice(-100);
    persistWallets(); prog.save(); Admin.audit(adm, user.id, 'gift-all', { audience: aud, count: ids.length, coins, item, reason }); adminStore.save();
    return { ok: true, gift: g };
  });

  // ---- Discord alerts: status and a test message (the webhook URL itself is never sent here) ----
  route('get', '/api/admin/alerts', { admin: true }, () => ({ configured: !!alerts.configured }));
  route('post', '/api/admin/alerts/test', { admin: true }, async (req, user) => {
    if (!alerts.configured) return { error: 'Discord alerts are not set up yet: add DISCORD_ALERT_WEBHOOK to the server settings.' };
    const r = await alerts.send('✅ Test alert from the arcade admin page. Downtime and crash alerts will appear in this channel.', { force: true });
    Admin.audit(adm, user.id, 'alert-test', { ok: r.ok }); adminStore.save();
    return r.ok ? { ok: true } : { error: 'Discord did not accept the message' + (r.status ? ' (HTTP ' + r.status + ')' : '') + '. Check the webhook.' };
  });
  route('get', '/api/admin/trust', { admin: true }, () => ({ holdAt: AC.HOLD_AT, list: Object.keys(modS.trust || {}).map(id => Object.assign({ user: brief(id) }, AC.view(modS, id))).filter(t => t.held || t.score > 0).sort((a, b) => (b.held - a.held) || (b.score - a.score)).slice(0, 200) }));
  route('post', '/api/admin/trust/:id', { admin: true }, (req, user) => {
    const id = String(req.params.id), action = String((req.body || {}).action || ''); if (!social.users[id]) return { error: 'Player not found.' };
    if (action === 'clear') AC.clear(modS, id, user.id); else if (action === 'hold') { AC.hold(modS, id, user.id); queue.leave(id) } else return { error: 'Unknown action.' };
    Admin.audit(adm, user.id, 'trust-' + action, { id }); modStore.save(); adminStore.save(); return { ok: true, trust: AC.view(modS, id) };
  });
  route('post', '/api/admin/user/:id/edit', { admin: true }, (req, user) => {
    const id = String(req.params.id), b = req.body || {}, reason = String(b.reason || '').trim().slice(0, 200); if (!social.users[id]) return { error: 'Player not found.' };
    if (reason.length < 3) return { error: 'Give a reason.' };
    const int = (v, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 && n <= max ? n : null }, has = k => b[k] !== undefined && b[k] !== '' && b[k] !== null, changes = {}, bad = [];
    const num = (k, max) => { if (!has(k)) return null; const n = int(b[k], max); if (n === null) bad.push(k); return n };
    const coins = num('coins', 1e12), debt = num('debt', 1e12), level = num('level', 100), xp = num('xp', 1e12), trophies = num('trophies', 1e9), cur = num('currentStreak', 1e6), best = num('bestStreak', 1e6), losses = num('losses', 1e9), draws = num('draws', 1e9), sLevel = num('seasonLevel', Season.config().levels), sXp = num('seasonXp', 1e9), lStreak = num('loginStreak', 1e5), lBest = num('loginBest', 1e5);
    const perGame = (k, max) => { const o = b[k]; if (!o || typeof o !== 'object') return null; const r = {}; for (const [g, v] of Object.entries(o)) { if (!GAMES.has(g)) { bad.push(k + '.' + g); continue } if (v === '' || v === null) continue; const n = int(v, max); if (n === null) bad.push(k + '.' + g); else r[g] = n } return r };
    const played = perGame('played', 1e9), won = perGame('won', 1e9), mastery = perGame('mastery', 100);
    const rk = b.ranked && typeof b.ranked === 'object' ? b.ranked : null;
    if (rk) for (const [g, p] of Object.entries(rk)) { if (!G.RANKED.includes(g) || !p || typeof p !== 'object') { bad.push('ranked.' + g); continue } for (const k of ['r', 'wins', 'losses', 'draws', 'games']) if (p[k] !== undefined && p[k] !== '' && int(p[k], 10000) === null) bad.push('ranked.' + g + '.' + k) }
    const grant = Array.isArray(b.grant) ? b.grant.map(String) : [], revoke = Array.isArray(b.revoke) ? b.revoke.map(String) : [];
    for (const it of grant) if (!Wallet.itemOf(it)) bad.push('item ' + it);
    const boosts = b.boosts && typeof b.boosts === 'object' ? b.boosts : null;
    if (boosts) for (const [k, v] of Object.entries(boosts)) { const it = Wallet.itemOf(k); if (!it || it.kind !== 'boost' || int(v, 1e6) === null) bad.push('boost ' + k) }
    if (bad.length) return { error: 'Check these values: ' + bad.slice(0, 6).join(', ') };
    const tag = 'admin:' + user.id + ':' + reason;
    // Wallet. A set balance is exact: it does not go to repaying debt.
    const w = walletOf(id);
    let coinDelta = 0; if (coins !== null && coins !== w.coins) { const d = coins - w.coins; if (d > 0) { const owed = w.debt || 0; w.debt = 0; Wallet.credit(w, d, 'admin', tag); w.debt = owed } else Wallet.debit(w, -d, 'admin', tag); changes.coins = w.coins; coinDelta = d }
    if (debt !== null && debt !== (w.debt || 0)) { w.debt = debt; changes.debt = debt }
    for (const it of grant) if (!(w.owned || []).includes(it) && Wallet.itemOf(it).kind !== 'boost') { const r = Wallet.grant(w, it, tag); if (r.ok) (changes.granted = changes.granted || []).push(it) }
    for (const it of revoke) { const i = (w.owned || []).indexOf(it); if (i >= 0) { w.owned.splice(i, 1); for (const [s, v] of Object.entries(w.equipped || {})) if (v === it) delete w.equipped[s]; (changes.revoked = changes.revoked || []).push(it) } }
    if (boosts) for (const [k, v] of Object.entries(boosts)) { const n = int(v, 1e6); if ((w.boosts[k] || 0) !== n) { w.boosts[k] = n; if (w.armed[k] === undefined) w.armed[k] = true; (changes.boosts = changes.boosts || {})[k] = n } }
    // Career
    const c = stats.users[id] = Career.ensureCareer(stats.users[id] || { createdAt: social.users[id].createdAt });
    if (xp !== null && xp !== c.xp) { c.xp = xp; changes.xp = xp } else if (xp === null && level !== null && level !== Career.levelFromXp(c.xp).level) { c.xp = levelXp(Math.max(1, level)); changes.level = level }
    for (const [k, v] of [['trophies', trophies], ['currentStreak', cur], ['bestStreak', best], ['losses', losses], ['draws', draws]]) if (v !== null && c[k] !== v) { c[k] = v; changes[k] = v }
    for (const [k, o] of [['played', played], ['won', won]]) if (o) for (const [g, n] of Object.entries(o)) if ((c[k][g] || 0) !== n) { c[k][g] = n; (changes[k] = changes[k] || {})[g] = n }
    if (mastery) for (const [g, l] of Object.entries(mastery)) if (P.masteryLevel(c.masteryXp[g] || 0).level !== Math.max(1, l)) { c.masteryXp[g] = masteryXpAt(Math.max(1, l)); (changes.mastery = changes.mastery || {})[g] = l }
    // Season pass and login streak
    const u = progOf(id);
    if (sXp !== null && sXp !== u.season.xp) { u.season.xp = sXp; changes.seasonXp = sXp } else if (sXp === null && sLevel !== null && sLevel !== Season.levelOf(u.season.xp || 0).level) { u.season.xp = (Math.max(1, sLevel) - 1) * Season.config().xpPerLevel; changes.seasonLevel = sLevel }
    if (typeof b.seasonPremium === 'boolean' && b.seasonPremium !== !!u.season.premium) { u.season.premium = b.seasonPremium; changes.seasonPremium = b.seasonPremium }
    if (lStreak !== null && u.login.streak !== lStreak) { u.login.streak = lStreak; changes.loginStreak = lStreak }
    if (lBest !== null && u.login.best !== lBest) { u.login.best = lBest; changes.loginBest = lBest }
    // Ranked
    if (rk) for (const [g, p] of Object.entries(rk)) { const was = profileOf(g, id), next = Object.assign({}, was); let touched = false;
      for (const k of ['r', 'wins', 'losses', 'draws', 'games']) if (p[k] !== undefined && p[k] !== '' && Math.round(was[k]) !== int(p[k], 10000)) { next[k] = int(p[k], 10000); touched = true }
      if (touched) { if (next.r > (next.peak || 0)) next.peak = next.r; (ranked.data.games[g] = ranked.data.games[g] || {})[id] = next; (changes.ranked = changes.ranked || {})[g] = { r: next.r, wins: next.wins, losses: next.losses, draws: next.draws, games: next.games } } }
    if (!Object.keys(changes).length) return { ok: true, changes, note: 'Nothing changed.' };
    persistWallets(); persistStats(); prog.save(); ranked.save(); Admin.audit(adm, user.id, 'edit-player', { id, reason, changes }); adminStore.save();
    if (coinDelta) notifyUser(id, { t: 'coins', n: coinDelta, coins: w.coins, why: 'admin' });
    return { ok: true, changes };
  });
  route('post', '/api/admin/tournaments/:id/rule', { admin: true }, (req, user) => {
    const t = getT(req.params.id); if (!t) return { error: 'Not found.' };
    const b = req.body || {}, r = Tour.report(t, String(b.match || ''), b.winner ? String(b.winner) : null, Date.now(), { admin: user.id });
    if (r.error) return r; Admin.audit(adm, user.id, 'tournament-rule', { id: t.id, match: b.match, winner: b.winner }); adminStore.save(); afterTournamentChange(t, r.ready); return { ok: true };
  });
  route('post', '/api/admin/tournaments/:id/cancel', { admin: true }, (req, user) => { const t = getT(req.params.id); if (!t) return { error: 'Not found.' }; t.status = 'cancelled'; t.log.push({ at: Date.now(), text: 'Cancelled by an admin' }); Admin.audit(adm, user.id, 'tournament-cancel', { id: t.id }); tourStore.save(); adminStore.save(); return { ok: true } });
  route('post', '/api/admin/clans/:id/disband', { admin: true }, (req, user) => { const c = clanS.clans[req.params.id]; if (!c) return { error: 'Not found.' }; for (const m of Object.keys(c.members)) delete clanS.byUser[m]; delete clanS.clans[c.id]; Admin.audit(adm, user.id, 'clan-disband', { id: c.id, name: c.name }); community.save(); adminStore.save(); return { ok: true } });
  route('get', '/api/admin/clans', { admin: true }, () => ({ list: Object.values(clanS.clans).map(c => Object.assign(Clans.publicClan(c, nameOf), { leaderUser: brief(c.leader) })) }));

  // Client error reports from game pages (rate limited, nothing personal).
  const errRl = limiter(5, 60e3);
  route('post', '/api/telemetry/error', (req, user) => { if (!errRl.allow(user.id)) return { ok: true }; const g = String((req.body || {}).game || '').slice(0, 30); ana.count('client_errors'); if (GAMES.has(g)) ana.count('client_errors_' + g); return { ok: true } });

  // ---- Socket hooks ----
  function onConnect(ws) {
    const uid = ws.user.id; ana.active(uid, (social.users[uid] || {}).createdAt); ws.connectedAt = Date.now();
    // Reconnecting into a party or a pending ranked match.
    const p = Parties.partyOf(partyS, uid); if (p) setTimeout(() => pushParty(p), 50);
    const ann = activeAnnouncements(); if (ann.length) setTimeout(() => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'announce', list: ann })), 50);
    const u = prog.data.users[uid];
    if (u && u.inbox && u.inbox.length) { const list = u.inbox; u.inbox = []; prog.save(); setTimeout(() => { for (const n of list) notifyUser(uid, Object.assign({ t: 'gift:admin', wallet: wallets[uid] ? wallets[uid].coins : 0 }, n)) }, 400) }
  }
  function onClose(ws) { if (ws.inArcade && arcade.get(ws.user.id) && arcade.get(ws.user.id).ws === ws) arcade.delete(ws.user.id); if (ws.connectedAt) ana.timing('session_ms', Date.now() - ws.connectedAt); ana.count('ws_disconnects') }
  function onMessage(ws, msg) { if (typeof msg.t !== 'string') return false; if (msg.t.startsWith('arcade:')) return arcadeMsg(ws, msg); return false }

  // Daily backups of every data file.
  const backup = () => Store.backup(DATA_DIR, ['.wallet.json', '.stats.json', '.friends.json', '.progress.json', '.ranked.json', '.community.json', '.moderation.json', '.tournaments.json', '.admin.json', '.ledger.jsonl']);
  setTimeout(backup, 30e3).unref(); setInterval(backup, 3600e3).unref();
  setInterval(() => anaStore.save(), 30e3).unref();

  return { checkReport, allowAction, onResult, onConfirm, onStart, onLeave, onStripe, onConnect, onClose, onMessage, joinPolicy, spectatorDelay, roomExtra, filterRoomChat, chatVisible, mayInvite, banned, clanTag, profileExtra, checkAch, flag, isAdmin, flush: () => { anaStore.save(); Store.flushAll() }, stores: { prog, ranked, community, modStore, tourStore, adminStore } };
}
module.exports = { init };
