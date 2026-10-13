'use strict';
// Daily challenges, weekly missions, login rewards and streaks, achievements and per-game mastery.
// Everything here is a pure function of the stored progress and a verified match event, so the
// server alone decides progress and rewards. Claims are recorded in the progress itself (exactly once).
const G = require('./games');

// ---- Time: days and weeks are UTC so everyone resets at the same moment ----
const DAY = 864e5;
const dayKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
function weekKey(t = Date.now()) { const d = new Date(t); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10) }
const nextDay = (t = Date.now()) => { const d = new Date(t); d.setUTCHours(24, 0, 0, 0); return d.getTime() };
const nextWeek = (t = Date.now()) => Date.parse(weekKey(t) + 'T00:00:00Z') + 7 * DAY;
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);

// Deterministic randomness from a string (same player + same day → same challenges).
function rng(seed) { let h = 2166136261; for (const c of String(seed)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) } return () => { h += 0x6D2B79F5; let t = h; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
function pick(r, list, n) { const a = list.slice(), out = []; while (a.length && out.length < n) out.push(a.splice(Math.floor(r() * a.length), 1)[0]); return out }

// Games that report results (house games like Blackjack don't have a winner to report).
const RESULT_GAMES = G.GAMES.filter(g => !g.house).map(g => g.id);

// ---- Challenge templates ----
// metric(ev, item) → how much this match adds. Matches must be finished; wins only count against other people.
const M = {
  play: ev => 1,
  win_mp: ev => ev.won && ev.humans >= 2 ? 1 : 0,
  play_game: (ev, it) => ev.game === it.game ? 1 : 0,
  win_game: (ev, it) => ev.game === it.game && ev.won && ev.humans >= 2 ? 1 : 0,
  distinct: (ev, it) => { it.seen = it.seen || []; if (it.seen.includes(ev.game)) return 0; it.seen.push(ev.game); return 1 },
  friends: ev => ev.friends > 0 ? 1 : 0,
  short: ev => (G.byId[ev.game] || {}).short ? 1 : 0,
  ranked_play: ev => ev.ranked ? 1 : 0,
  ranked_win: ev => ev.ranked && ev.won ? 1 : 0,
  multi: ev => ev.humans >= 2 ? 1 : 0,
  daily_done: () => 0, // fed by completing daily challenges, not by matches
};
const DAILY_TEMPLATES = [
  { tpl: 'win_mp', metric: 'win_mp', base: 2, text: n => `Win ${n} multiplayer game${n > 1 ? 's' : ''}`, coins: 25, xp: 120 },
  { tpl: 'play', metric: 'play', base: 3, text: n => `Finish ${n} matches without leaving`, coins: 15, xp: 80 },
  { tpl: 'distinct', metric: 'distinct', base: 3, text: n => `Play ${n} different games`, coins: 20, xp: 100 },
  { tpl: 'friends', metric: 'friends', base: 2, text: n => `Play ${n} game${n > 1 ? 's' : ''} with a friend`, coins: 20, xp: 100 },
  { tpl: 'short', metric: 'short', base: 5, text: n => `Finish ${n} quick rounds (Connect 4, Dots and Boxes, Knockout or Shuffleboard)`, coins: 15, xp: 80 },
  { tpl: 'multi', metric: 'multi', base: 3, text: n => `Play ${n} games against other people`, coins: 20, xp: 90 },
  { tpl: 'win_game', metric: 'win_game', base: 1, perGame: true, text: (n, g) => `Win ${n > 1 ? n + ' games' : 'a game'} of ${G.nameOf(g)} against a person`, coins: 25, xp: 120 },
  { tpl: 'play_game', metric: 'play_game', base: 2, perGame: true, text: (n, g) => `Finish ${n} game${n > 1 ? 's' : ''} of ${G.nameOf(g)}`, coins: 15, xp: 80 },
];
const WEEKLY_TEMPLATES = [
  { tpl: 'w_win', metric: 'win_mp', base: 10, text: n => `Win ${n} multiplayer games`, coins: 80, xp: 600 },
  { tpl: 'w_play', metric: 'play', base: 25, text: n => `Finish ${n} matches`, coins: 60, xp: 500 },
  { tpl: 'w_distinct', metric: 'distinct', base: 6, text: n => `Play ${n} different games`, coins: 60, xp: 500 },
  { tpl: 'w_friends', metric: 'friends', base: 5, text: n => `Play ${n} games with friends`, coins: 60, xp: 500 },
  { tpl: 'w_daily', metric: 'daily_done', base: 10, text: n => `Complete ${n} daily challenges`, coins: 100, xp: 700 },
  { tpl: 'w_wingame', metric: 'win_game', base: 3, perGame: true, text: (n, g) => `Win ${n} games of ${G.nameOf(g)} against people`, coins: 80, xp: 600 },
  { tpl: 'w_ranked', metric: 'ranked_play', base: 3, ranked: true, text: n => `Play ${n} ranked matches`, coins: 70, xp: 550 },
  { tpl: 'w_rankwin', metric: 'ranked_win', base: 2, ranked: true, text: n => `Win ${n} ranked matches`, coins: 90, xp: 650 },
  { tpl: 'w_multi', metric: 'multi', base: 12, text: n => `Play ${n} games against other people`, coins: 70, xp: 550 },
];
// Bonus for finishing most of the week's missions.
const WEEKLY_BONUS = [{ need: 4, coins: 100, xp: 800, id: 'b4' }, { need: 6, coins: 200, xp: 1500, id: 'b6' }];

// Harder targets (and slightly bigger rewards) for experienced players.
function difficulty(level) { return level >= 30 ? 1.5 : level >= 12 ? 1.25 : level >= 4 ? 1 : 0.75 }
function scaled(base, d) { return Math.max(1, Math.round(base * d)) }

// Games to base game-specific challenges on: ones the player plays most, plus something new.
function favoriteGames(career, r) {
  const played = Object.entries((career && career.played) || {}).filter(([g]) => RESULT_GAMES.includes(g)).sort((a, b) => b[1] - a[1]).map(([g]) => g);
  const fresh = RESULT_GAMES.filter(g => !played.includes(g) && !(G.byId[g] || {}).party);
  return [...played.slice(0, 4), ...pick(r, fresh, 2)];
}
function makeItem(t, d, games, r, prefix) {
  const target = scaled(t.base, d), game = t.perGame ? games[Math.floor(r() * games.length)] || 'connect4' : null;
  return { id: prefix + t.tpl + (game ? ':' + game : ''), tpl: t.tpl, metric: t.metric, game, target, progress: 0, text: t.text(target, game), coins: Math.round(t.coins * (0.8 + d * 0.2)), xp: Math.round(t.xp * (0.8 + d * 0.2)), claimed: false, doneAt: null };
}
// Today's challenges (4, or 5 for higher levels). `extra` lets admins add their own templates.
function genDaily(uid, day, career, level, opts = {}) {
  const r = rng(uid + '|d|' + day), d = difficulty(level), games = favoriteGames(career, r);
  const pool = DAILY_TEMPLATES.concat(opts.extra || []).filter(t => !t.ranked || opts.ranked !== false);
  const n = level >= 10 ? 5 : 4;
  // Always one win challenge and one play challenge, then a mix.
  const must = [pool.find(t => t.tpl === 'win_mp'), pool.find(t => t.tpl === 'play')].filter(Boolean);
  const rest = pick(r, pool.filter(t => !must.includes(t)), n - must.length);
  return { day, list: [...must, ...rest].map(t => makeItem(t, d, games, r, 'd:')) };
}
function genWeekly(uid, week, career, level, opts = {}) {
  const r = rng(uid + '|w|' + week), d = difficulty(level), games = favoriteGames(career, r);
  const pool = WEEKLY_TEMPLATES.filter(t => !t.ranked || opts.ranked !== false);
  return { week, list: pick(r, pool, 6).map(t => makeItem(t, d, games, r, 'w:')), bonus: {} };
}
function ensureUser(p) {
  p = p || {};
  return Object.assign(p, {
    daily: p.daily || null, weekly: p.weekly || null, login: Object.assign({ last: null, streak: 0, best: 0, tz: null, tzAt: 0, graceWeek: null, total: 0, history: [] }, p.login),
    ach: p.ach || {}, mastery: p.mastery || {}, counters: Object.assign({ mpWins: 0, dailyDone: 0, weeklyDone: 0, weeklyAll: 0, parties: 0, rankedPlayed: 0, rankedWon: 0, tournamentsJoined: 0, tournamentMatchWins: 0, tournamentsWon: 0, gifts: 0, purchases: 0, friendGames: 0 }, p.counters),
    gameStreak: p.gameStreak || {}, claims: p.claims || {},
  });
}
// Make sure today's and this week's lists exist (old ones are replaced at the reset).
function refresh(p, uid, career, level, now = Date.now(), opts = {}) {
  ensureUser(p);
  const day = dayKey(now), week = weekKey(now);
  if (!p.daily || p.daily.day !== day) p.daily = genDaily(uid, day, career, level, opts);
  if (!p.weekly || p.weekly.week !== week) p.weekly = genWeekly(uid, week, career, level, opts);
  return p;
}
// Apply one finished, verified match. Returns the challenges that just completed.
function applyMatch(p, ev) {
  const done = [];
  const bump = (it, n) => { if (!n || it.doneAt) return; it.progress = Math.min(it.target, it.progress + n); if (it.progress >= it.target) { it.doneAt = Date.now(); done.push(it) } };
  for (const it of (p.daily && p.daily.list) || []) bump(it, (M[it.metric] || (() => 0))(ev, it));
  for (const it of (p.weekly && p.weekly.list) || []) bump(it, (M[it.metric] || (() => 0))(ev, it));
  // Counters used by achievements and missions.
  const c = p.counters;
  if (ev.won && ev.humans >= 2) c.mpWins++;
  if (ev.friends > 0) c.friendGames++;
  if (ev.party) c.parties++;
  if (ev.ranked) { c.rankedPlayed++; if (ev.won) c.rankedWon++ }
  if (ev.tournament && ev.won) c.tournamentMatchWins++;
  const gs = p.gameStreak; gs[ev.game] = ev.won ? (gs[ev.game] || 0) + 1 : 0;
  // A finished daily challenge counts toward the weekly "complete N daily challenges" mission.
  for (const it of done.filter(x => x.id.startsWith('d:'))) { c.dailyDone++; for (const w of (p.weekly && p.weekly.list) || []) if (w.metric === 'daily_done') bump(w, 1) }
  return done;
}
// Claim a finished challenge. Exactly once: the second call returns { dup: true } and no reward.
function claim(p, id) {
  const it = [...((p.daily && p.daily.list) || []), ...((p.weekly && p.weekly.list) || [])].find(x => x.id === id);
  if (!it) return { error: 'That challenge is not active any more.' };
  if (!it.doneAt) return { error: 'Finish the challenge first.' };
  if (it.claimed) return { ok: true, dup: true, coins: 0, xp: 0 };
  it.claimed = true; it.claimedAt = Date.now();
  if (id.startsWith('w:')) p.counters.weeklyDone++;
  return { ok: true, coins: it.coins, xp: it.xp, item: it };
}
function claimWeeklyBonus(p, bonusId) {
  const b = WEEKLY_BONUS.find(x => x.id === bonusId);
  if (!b || !p.weekly) return { error: 'Unknown bonus.' };
  const finished = p.weekly.list.filter(x => x.doneAt).length;
  if (finished < b.need) return { error: 'Finish ' + b.need + ' missions first.' };
  if (p.weekly.bonus[b.id]) return { ok: true, dup: true, coins: 0, xp: 0 };
  p.weekly.bonus[b.id] = Date.now();
  if (b.need >= p.weekly.list.length) p.counters.weeklyAll++;
  return { ok: true, coins: b.coins, xp: b.xp };
}

// ---- Login rewards: a 7-day calendar ----
const CALENDAR = [10, 20, 30, 50, 75, 100, 150];
const STREAK_BADGES = [7, 30, 90, 365];
// tz: minutes from Date#getTimezoneOffset(). It can change at most once a week, so nobody can
// hop time zones to claim two days in one. Missing one day is forgiven once a week.
function checkIn(p, now = Date.now(), tz = 0) {
  ensureUser(p);
  const L = p.login;
  tz = Math.max(-840, Math.min(720, Math.round(Number(tz) || 0)));
  if (L.tz === null || (tz !== L.tz && now - (L.tzAt || 0) > 7 * DAY)) { if (L.tz !== tz) L.tzAt = now; L.tz = tz }
  const today = dayKey(now - L.tz * 60e3);
  if (L.last === today) return { ok: true, dup: true, streak: L.streak, day: ((L.streak - 1) % 7) + 1, coins: 0 };
  const gap = L.last ? daysBetween(L.last, today) : null;
  let grace = false;
  if (gap === 1) L.streak++;
  else if (gap === 2 && L.graceWeek !== weekKey(now)) { L.streak++; L.graceWeek = weekKey(now); grace = true }
  else L.streak = 1;
  L.last = today; L.total++; L.best = Math.max(L.best, L.streak);
  const day = ((L.streak - 1) % 7) + 1, coins = CALENDAR[day - 1];
  L.history = (L.history || []).concat({ day: today, streak: L.streak, coins }).slice(-30);
  const badges = STREAK_BADGES.filter(n => L.streak === n);
  return { ok: true, streak: L.streak, day, coins, grace, item: day === 7 ? 'frame_streak' : null, badges };
}
// What the calendar looks like right now (for the UI).
function loginView(p, now = Date.now()) {
  const L = ensureUser(p).login, today = dayKey(now - (L.tz || 0) * 60e3);
  const claimedToday = L.last === today;
  const alive = claimedToday || (L.last && daysBetween(L.last, today) <= 1) || (L.last && daysBetween(L.last, today) === 2 && L.graceWeek !== weekKey(now));
  const streak = alive ? L.streak : 0, day = claimedToday ? ((streak - 1) % 7) + 1 : (streak % 7) + 1;
  return { calendar: CALENDAR, day, streak, best: L.best, claimedToday, total: L.total, badges: STREAK_BADGES.map(n => ({ days: n, earned: L.best >= n })) };
}

// ---- Mastery: levels 1–100 for every game ----
let MASTERY_BASE = 20, MASTERY_STEP = 5;
function setMasteryCurve(base, step) { MASTERY_BASE = base; MASTERY_STEP = step }
const masteryXpFor = level => MASTERY_BASE + MASTERY_STEP * level;
function masteryLevel(xp) { let level = 1, left = Math.max(0, Number(xp) || 0); while (level < 100 && left >= masteryXpFor(level)) left -= masteryXpFor(level++); return { level, current: left, next: level >= 100 ? 0 : masteryXpFor(level) } }
const MASTERY_TIERS = [
  { level: 5, coins: 25 },
  { level: 10, title: 'Adept', coins: 25 },
  { level: 25, title: 'Expert', coins: 50 },
  { level: 50, title: 'Master', banner: true, coins: 100 },
  { level: 75, title: 'Grandmaster', coins: 150 },
  { level: 100, title: 'Legend', victory: true, coins: 250 },
];
// Mastery cosmetics are generated per game: mt_<game>_<level>, mb_<game> (banner), mv_<game> (victory effect).
function masteryItem(id) {
  let m = /^mt_([\w-]+)_(\d+)$/.exec(id);
  if (m && G.byId[m[1]]) { const t = MASTERY_TIERS.find(x => x.level === +m[2] && x.title); if (t) return { id, slot: 'title', name: G.nameOf(m[1]) + ' ' + t.title, text: G.iconOf(m[1]) + ' ' + G.nameOf(m[1]) + ' ' + t.title, icon: G.iconOf(m[1]), desc: 'Reach ' + G.nameOf(m[1]) + ' mastery level ' + t.level, rarity: t.level >= 75 ? 'legendary' : t.level >= 50 ? 'epic' : 'rare', source: 'mastery' } }
  m = /^mb_([\w-]+)$/.exec(id);
  if (m && G.byId[m[1]]) return { id, slot: 'banner', name: G.nameOf(m[1]) + ' banner', style: 'mastery', icon: G.iconOf(m[1]), emblem: G.iconOf(m[1]), desc: 'Reach ' + G.nameOf(m[1]) + ' mastery level 50', rarity: 'epic', source: 'mastery' };
  m = /^mv_([\w-]+)$/.exec(id);
  if (m && G.byId[m[1]]) return { id, slot: 'victory', name: G.nameOf(m[1]) + ' legend win', style: 'mastery', burst: [G.iconOf(m[1]), '🏆', '✨'], icon: '🏆', desc: 'Reach ' + G.nameOf(m[1]) + ' mastery level 100', rarity: 'legendary', source: 'mastery' };
  return null;
}
// Rewards for mastery levels reached and not yet given. Records them so they're given once.
function masteryRewards(p, game, xp) {
  ensureUser(p);
  const st = p.mastery[game] || (p.mastery[game] = { got: [] }), lv = masteryLevel(xp).level, out = [];
  for (const t of MASTERY_TIERS) if (lv >= t.level && !st.got.includes(t.level)) {
    st.got.push(t.level);
    const items = [];
    if (t.title) items.push('mt_' + game + '_' + t.level);
    if (t.banner) items.push('mb_' + game);
    if (t.victory) items.push('mv_' + game);
    out.push({ game, level: t.level, coins: t.coins, items });
  }
  return out;
}

// ---- Achievements: 100+ definitions, checked after every verified event ----
// ctx: { career, counters, login, ranked: { best }, clan, friends, shop: { purchases, owned }, season: { level }, tournaments }
const ACH = [];
const add = (id, icon, name, desc, group, test, prog, coins = 10) => ACH.push({ id, icon, name, desc, group, test, prog, coins });
const sum = o => Object.values(o || {}).reduce((a, b) => a + b, 0);
const lvl = ctx => (ctx.career && ctx.career.level) || 1;
// Global
add('first_win', '🥇', 'First Victory', 'Win any game', 'Global', c => sum(c.career.won) >= 1, c => [sum(c.career.won), 1]);
for (const [n, coins] of [[10, 20], [100, 60], [500, 150]]) add('mp_win_' + n, '🏅', n + ' Multiplayer Wins', 'Win ' + n + ' games against other people', 'Global', c => c.counters.mpWins >= n, c => [c.counters.mpWins, n], coins);
for (const [n, coins] of [[10, 10], [100, 40], [1000, 200]]) add('played_' + n, '🎮', n.toLocaleString('en-US') + ' Games Played', 'Finish ' + n.toLocaleString('en-US') + ' games', 'Global', c => sum(c.career.played) >= n, c => [sum(c.career.played), n], coins);
add('explorer_5', '🧭', 'Explorer', 'Play 5 different games', 'Global', c => Object.keys(c.career.played).length >= 5, c => [Object.keys(c.career.played).length, 5]);
add('explorer_12', '🗺️', 'Globetrotter', 'Play 12 different games', 'Global', c => Object.keys(c.career.played).length >= 12, c => [Object.keys(c.career.played).length, 12], 30);
add('every_game', '🌐', 'Play Every Game', 'Play every game that has a winner', 'Global', c => RESULT_GAMES.every(g => c.career.played[g]), c => [RESULT_GAMES.filter(g => c.career.played[g]).length, RESULT_GAMES.length], 100);
for (const [n, coins] of [[3, 10], [5, 25], [10, 100]]) add('streak_' + n, '🔥', 'Win ' + n + ' in a Row', 'Win ' + n + ' games in a row', 'Global', c => c.career.bestStreak >= n, c => [c.career.bestStreak, n], coins);
for (const [n, coins] of [[5, 15], [10, 30], [25, 80], [50, 200]]) add('level_' + n, '⭐', 'Level ' + n, 'Reach player level ' + n, 'Global', c => lvl(c) >= n, c => [lvl(c), n], coins);
// Challenges and streaks
for (const [n, coins] of [[1, 10], [25, 50], [100, 150]]) add('daily_' + n, '📅', n === 1 ? 'Daily Starter' : n + ' Daily Challenges', 'Complete ' + n + ' daily challenge' + (n > 1 ? 's' : ''), 'Challenges', c => c.counters.dailyDone >= n, c => [c.counters.dailyDone, n], coins);
add('weekly_1', '🗓️', 'Complete a Weekly Challenge', 'Claim a weekly mission', 'Challenges', c => c.counters.weeklyDone >= 1, c => [c.counters.weeklyDone, 1], 20);
add('weekly_all', '🏆', 'Perfect Week', 'Finish every weekly mission in one week', 'Challenges', c => c.counters.weeklyAll >= 1, c => [c.counters.weeklyAll, 1], 100);
for (const n of [7, 30, 90, 365]) add('login_' + n, '📆', n + '-Day Streak', 'Log in ' + n + ' days in a row', 'Challenges', c => (c.login.best || 0) >= n, c => [c.login.best || 0, n], n >= 90 ? 200 : n >= 30 ? 80 : 20);
// Social
add('friend_1', '🤝', 'Friendly', 'Add your first friend', 'Social', c => (c.friends || 0) >= 1, c => [c.friends || 0, 1]);
add('friend_10', '👥', 'Popular', 'Have 10 friends', 'Social', c => (c.friends || 0) >= 10, c => [c.friends || 0, 10], 30);
add('friend_games_10', '🎉', 'Game Night', 'Play 10 games with friends', 'Social', c => c.counters.friendGames >= 10, c => [c.counters.friendGames, 10], 30);
add('party_1', '🥳', 'Party Starter', 'Play a game with your party', 'Social', c => c.counters.parties >= 1, c => [c.counters.parties, 1]);
add('clan_join', '🛡️', 'Join a Clan', 'Become a member of a clan', 'Social', c => !!c.clan, c => [c.clan ? 1 : 0, 1]);
add('clan_lead', '👑', 'Clan Founder', 'Create a clan', 'Social', c => !!(c.clan && c.clan.leader), c => [c.clan && c.clan.leader ? 1 : 0, 1], 20);
add('clan_lvl5', '🏰', 'Clan Level 5', 'Be in a clan that reaches level 5', 'Social', c => !!(c.clan && c.clan.level >= 5), c => [c.clan ? c.clan.level : 0, 5], 50);
add('gift_1', '🎁', 'Generous', 'Gift a cosmetic to a friend', 'Social', c => c.counters.gifts >= 1, c => [c.counters.gifts, 1], 20);
// Ranked
add('ranked_1', '⚔️', 'Ranked Debut', 'Play a ranked match', 'Ranked', c => c.counters.rankedPlayed >= 1, c => [c.counters.rankedPlayed, 1]);
add('ranked_win_10', '🗡️', 'Ranked Contender', 'Win 10 ranked matches', 'Ranked', c => c.counters.rankedWon >= 10, c => [c.counters.rankedWon, 10], 50);
for (const [div, i, coins] of [['Gold', 2, 40], ['Platinum', 3, 60], ['Diamond', 4, 100], ['Master', 5, 200]]) add('rank_' + div.toLowerCase(), '💠', 'Reach ' + div + ' Rank', 'Reach ' + div + ' in any ranked game', 'Ranked', c => ((c.ranked && c.ranked.best) || 0) >= i, c => [Math.min(i, (c.ranked && c.ranked.best) || 0), i], coins);
// Tournaments
add('tourney_join', '🎟️', 'Tournament Rookie', 'Join a tournament', 'Tournaments', c => c.counters.tournamentsJoined >= 1, c => [c.counters.tournamentsJoined, 1]);
add('tourney_match', '🥊', 'Bracket Buster', 'Win a tournament match', 'Tournaments', c => c.counters.tournamentMatchWins >= 1, c => [c.counters.tournamentMatchWins, 1], 20);
add('tourney_win', '🏆', 'Win a Tournament', 'Finish first in a tournament', 'Tournaments', c => c.counters.tournamentsWon >= 1, c => [c.counters.tournamentsWon, 1], 150);
// Shop and season
add('shop_1', '🛍️', 'First Purchase', 'Buy something in the shop', 'Collection', c => (c.shop && c.shop.purchases) >= 1, c => [(c.shop && c.shop.purchases) || 0, 1]);
add('collector_10', '🎨', 'Collector', 'Own 10 cosmetics', 'Collection', c => (c.shop && c.shop.owned) >= 10, c => [(c.shop && c.shop.owned) || 0, 10], 40);
add('season_10', '🎫', 'Season Regular', 'Reach season level 10', 'Collection', c => (c.season && c.season.level) >= 10, c => [(c.season && c.season.level) || 0, 10], 30);
add('season_50', '🌟', 'Season Completionist', 'Reach season level 50', 'Collection', c => (c.season && c.season.level) >= 50, c => [(c.season && c.season.level) || 0, 50], 150);
// Per game: Rookie (play), Winner (win 1), Pro (win 10), Champion (win 50).
for (const g of RESULT_GAMES) {
  const nm = G.nameOf(g), ic = G.iconOf(g), w = c => (c.career.won[g] || 0), pl = c => (c.career.played[g] || 0);
  add(g + '_play', ic, nm + ' Rookie', 'Finish a game of ' + nm, nm, c => pl(c) >= 1, c => [pl(c), 1], 5);
  add(g + '_win', ic, nm + ' Winner', 'Win a game of ' + nm, nm, c => w(c) >= 1, c => [w(c), 1], 10);
  add(g + '_pro', ic, nm + ' Pro', 'Win 10 games of ' + nm, nm, c => w(c) >= 10, c => [w(c), 10], 30);
  add(g + '_champ', ic, nm + ' Champion', 'Win 50 games of ' + nm, nm, c => w(c) >= 50, c => [w(c), 50], 100);
}
const ACH_BY_ID = Object.fromEntries(ACH.map(a => [a.id, a]));
// Unlock whatever is newly earned. Returns the new achievements (each one exactly once).
function checkAchievements(p, ctx) {
  ensureUser(p);
  const full = Object.assign({ counters: p.counters, login: p.login }, ctx);
  full.career = Object.assign({ played: {}, won: {}, bestStreak: 0, level: 1 }, full.career);
  const out = [];
  for (const a of ACH) if (!p.ach[a.id]) { let ok = false; try { ok = a.test(full) } catch { } if (ok) { p.ach[a.id] = Date.now(); out.push(a) } }
  return out;
}
function achievementList(p, ctx, rarity = {}) {
  ensureUser(p);
  const full = Object.assign({ counters: p.counters, login: p.login }, ctx);
  full.career = Object.assign({ played: {}, won: {}, bestStreak: 0, level: 1 }, full.career);
  return ACH.map(a => { let pr = [0, 1]; try { pr = a.prog(full) } catch { } return { id: a.id, icon: a.icon, name: a.name, desc: a.desc, group: a.group, coins: a.coins, at: p.ach[a.id] || null, progress: Math.min(pr[0], pr[1]), target: pr[1], rarity: rarity[a.id] ?? null } });
}

module.exports = { DAY, dayKey, weekKey, nextDay, nextWeek, daysBetween, rng, RESULT_GAMES, DAILY_TEMPLATES, WEEKLY_TEMPLATES, WEEKLY_BONUS, M, ensureUser, refresh, genDaily, genWeekly, applyMatch, claim, claimWeeklyBonus, CALENDAR, STREAK_BADGES, checkIn, loginView, masteryLevel, masteryXpFor, setMasteryCurve, MASTERY_TIERS, masteryItem, masteryRewards, ACH, ACH_BY_ID, checkAchievements, achievementList };
