'use strict';
// Season pass: 50 levels per season with a free track and a premium track.
// Seasons are numbered from a fixed start date (default 30 days each, configurable). Season XP comes only
// from finished matches and challenges. Premium never changes gameplay: it only unlocks cosmetics and coins.
const DAY = 864e5;
const THEMES = [
  { key: 'neon', name: 'Neon Nights', emoji: '🌃', c1: '#ff2fd6', c2: '#27e1ff', token: '🕹️', emotes: ['🌃', '🕺', '🪩', '⚡', '😎', '🎧'] },
  { key: 'frost', name: 'Frostbite', emoji: '❄️', c1: '#9be7ff', c2: '#e8f7ff', token: '⛄', emotes: ['❄️', '⛄', '🥶', '🧊', '☃️', '🏂'] },
  { key: 'jungle', name: 'Jungle Fever', emoji: '🌴', c1: '#2ed573', c2: '#ffd32a', token: '🦜', emotes: ['🌴', '🦜', '🐒', '🐍', '🍌', '🌺'] },
  { key: 'solar', name: 'Solar Flare', emoji: '☀️', c1: '#ff9f1a', c2: '#ff3838', token: '🔥', emotes: ['☀️', '🔥', '🌋', '😤', '🌶️', '💥'] },
  { key: 'deep', name: 'Deep Sea', emoji: '🌊', c1: '#1e90ff', c2: '#17c0eb', token: '🐙', emotes: ['🌊', '🐙', '🦈', '🐠', '🧜', '⚓'] },
  { key: 'galaxy', name: 'Galaxy Quest', emoji: '🪐', c1: '#7d5fff', c2: '#ff6bcb', token: '👾', emotes: ['🪐', '👾', '🚀', '🌠', '👽', '🛸'] },
];
let CONFIG = { epoch: Date.parse('2026-10-01T00:00:00Z'), days: 30, xpPerLevel: 1000, levels: 50, premiumCents: 499, premiumCoins: 950 };
function configure(c) { CONFIG = Object.assign({}, CONFIG, c || {}) }
const config = () => CONFIG;

function current(now = Date.now()) {
  const len = CONFIG.days * DAY, n = Math.max(1, Math.floor((now - CONFIG.epoch) / len) + 1), start = CONFIG.epoch + (n - 1) * len;
  const theme = THEMES[(n - 1) % THEMES.length];
  return { n, start, end: start + len, theme, levels: CONFIG.levels, xpPerLevel: CONFIG.xpPerLevel, premiumCents: CONFIG.premiumCents, premiumCoins: CONFIG.premiumCoins };
}
const themeOf = n => THEMES[(n - 1) % THEMES.length];

// Season cosmetics: s<N>_<kind>. Free kinds: name, frame, banner, title. Premium: token, dice, emote, pframe, pbanner, victory, pname, ptitle.
function seasonItem(id) {
  const m = /^s(\d+)_(\w+)$/.exec(id); if (!m) return null;
  const n = +m[1], k = m[2], t = themeOf(n), tag = ' · Season ' + n;
  const base = { id, season: n, source: 'season' };
  const defs = {
    name: { slot: 'name', name: t.name + ' name', style: 'season-' + t.key, icon: t.emoji, rarity: 'rare', desc: 'Season name color' + tag },
    frame: { slot: 'frame', name: t.name + ' frame', style: 'season-' + t.key, icon: t.emoji, rarity: 'rare', desc: 'Season avatar frame' + tag },
    banner: { slot: 'banner', name: t.name + ' banner', style: 'season-' + t.key, icon: t.emoji, rarity: 'epic', desc: 'Season profile background' + tag },
    title: { slot: 'title', name: 'Season ' + n + ' Veteran', text: t.emoji + ' S' + n + ' Veteran', icon: '🎖️', rarity: 'epic', desc: 'Reach level 50 in season ' + n },
    token: { slot: 'token', name: t.name + ' token', emoji: t.token, icon: t.token, rarity: 'rare', desc: 'Season Monopoly piece' + tag },
    dice: { slot: 'dice', name: t.name + ' dice', color: t.c1, pip: '#ffffff', icon: '🎲', rarity: 'rare', desc: 'Season dice skin' + tag },
    emote: { slot: null, name: t.name + ' emotes', emotes: t.emotes, icon: t.emotes[0], rarity: 'rare', desc: 'Reactions: ' + t.emotes.join(' ') + tag },
    pframe: { slot: 'frame', name: t.name + ' elite frame', style: 'seasonp-' + t.key, icon: '💫', rarity: 'legendary', desc: 'Animated premium frame' + tag },
    pbanner: { slot: 'banner', name: t.name + ' elite banner', style: 'seasonp-' + t.key, icon: '🌌', rarity: 'legendary', desc: 'Animated premium banner' + tag },
    victory: { slot: 'victory', name: t.name + ' victory', burst: [t.emoji, t.token, '✨'], icon: '🎆', rarity: 'epic', desc: 'Your win celebration' + tag },
    pname: { slot: 'name', name: t.name + ' animated name', style: 'seasonp-' + t.key, icon: '🌈', rarity: 'legendary', desc: 'Animated premium name' + tag },
    ptitle: { slot: 'title', name: 'Season ' + n + ' Legend', text: '👑 S' + n + ' Legend', icon: '👑', rarity: 'legendary', desc: 'Premium level 50' + tag },
  };
  return defs[k] ? Object.assign(base, defs[k]) : null;
}
// What each level gives. Free players get something every level too (mostly coins, cosmetics every 10).
function rewardsFor(n, level) {
  const free = { 10: { item: 's' + n + '_name' }, 20: { item: 's' + n + '_frame' }, 30: { boost: 3 }, 40: { item: 's' + n + '_banner' }, 50: { item: 's' + n + '_title', coins: 100 } }[level] || { coins: level % 5 === 0 ? 25 : 10 };
  const premium = { 1: { item: 's' + n + '_token' }, 5: { item: 's' + n + '_dice' }, 10: { item: 's' + n + '_emote' }, 15: { item: 's' + n + '_pframe' }, 20: { boost: 5 }, 25: { item: 's' + n + '_pbanner' }, 35: { item: 's' + n + '_victory' }, 45: { item: 's' + n + '_pname' }, 50: { item: 's' + n + '_ptitle', coins: 250 } }[level] || { coins: level % 2 ? 20 : 30 };
  return { free, premium };
}
function track(n) { const out = []; for (let l = 1; l <= CONFIG.levels; l++) out.push(Object.assign({ level: l }, rewardsFor(n, l))); return out }

// A player's progress in the current season. Moving into a new season archives the old one.
function ensure(sp, now = Date.now()) {
  const s = current(now);
  sp = sp || {};
  if (sp.n !== s.n) {
    const history = (sp.history || []).slice(-11);
    if (sp.n) history.push({ n: sp.n, level: levelOf(sp.xp || 0).level, premium: !!sp.premium, xp: sp.xp || 0 });
    return { n: s.n, xp: 0, premium: false, premiumRef: null, claimed: {}, boost: 0, history };
  }
  return Object.assign({ xp: 0, premium: false, claimed: {}, boost: 0, history: [] }, sp);
}
function levelOf(xp) { const l = Math.min(CONFIG.levels, Math.floor(xp / CONFIG.xpPerLevel) + 1); return { level: l, current: l >= CONFIG.levels ? CONFIG.xpPerLevel : xp % CONFIG.xpPerLevel, next: CONFIG.xpPerLevel, max: l >= CONFIG.levels } }
// Season XP for a match or challenge. A booster adds 50% to the next few matches (cosmetic progress only).
const XP = { match: 60, win: 60, daily: 150, weekly: 400 };
function addXp(sp, amount, useBoost) {
  let n = Math.max(0, Math.floor(amount));
  if (useBoost && sp.boost > 0) { n = Math.floor(n * 1.5); sp.boost-- }
  const before = levelOf(sp.xp).level; sp.xp += n; const after = levelOf(sp.xp).level;
  return { xp: n, before, after, levelUp: after > before };
}
// Claim one level's reward on one track. Exactly once per season, level and track.
function claim(sp, level, trackName) {
  level = Number(level);
  if (!Number.isInteger(level) || level < 1 || level > CONFIG.levels) return { error: 'Unknown level.' };
  if (!['free', 'premium'].includes(trackName)) return { error: 'Unknown track.' };
  if (levelOf(sp.xp).level < level) return { error: 'Reach level ' + level + ' first.' };
  if (trackName === 'premium' && !sp.premium) return { error: 'This reward is on the premium track.' };
  const key = (trackName === 'free' ? 'f' : 'p') + level;
  if (sp.claimed[key]) return { ok: true, dup: true };
  sp.claimed[key] = Date.now();
  return { ok: true, reward: rewardsFor(sp.n, level)[trackName] };
}

module.exports = { THEMES, configure, config, current, themeOf, seasonItem, rewardsFor, track, ensure, levelOf, XP, addXp, claim };
