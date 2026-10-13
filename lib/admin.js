'use strict';
// Admin configuration: feature flags, reward amounts, season settings, shop overrides and custom
// challenges. Admins are listed in the ADMIN_IDS environment variable (Discord user ids).
// Every admin change is written to the audit log.
const FLAGS = { challenges: true, login: true, achievements: true, mastery: true, ranked: true, season: true, dailyShop: true, gifting: true, clans: true, clanWars: true, parties: true, tournaments: true, communityTournaments: true, arcade3d: true, spectate: true, analytics: true, premiumPass: true };
function defaults() {
  return {
    flags: Object.assign({}, FLAGS),
    rewards: { coinMultiplier: 1, xpMultiplier: 1, seasonXpMultiplier: 1, pairDailyCap: 6 },
    season: { epoch: Date.parse('2026-10-01T00:00:00Z'), days: 30, xpPerLevel: 1000, premiumCents: 499, premiumCoins: 950 },
    mastery: { base: 20, step: 5 },
    shop: { pinned: [], retired: [] },
    challenges: { extra: [] },
    words: [],
    admins: [],
  };
}
function ensure(s) { const d = defaults(); s = s || {}; return Object.assign(s, { config: deepMerge(d, s.config || {}), audit: s.audit || [] }) }
function deepMerge(base, over) { for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? deepMerge(base[k], v) : v; return base }
const isAdmin = (s, envIds, uid) => !!uid && (envIds.includes(uid) || (s.config.admins || []).includes(uid));
function audit(s, by, action, detail) { s.audit.push({ at: Date.now(), by, action, detail }); if (s.audit.length > 5000) s.audit = s.audit.slice(-4000) }
// Apply a config patch. Only known keys with the right types are accepted.
function patch(s, by, x) {
  const c = s.config, changes = {};
  if (x.flags) for (const [k, v] of Object.entries(x.flags)) if (k in FLAGS && typeof v === 'boolean') { c.flags[k] = v; changes['flags.' + k] = v }
  if (x.rewards) for (const k of ['coinMultiplier', 'xpMultiplier', 'seasonXpMultiplier']) if (typeof x.rewards[k] === 'number' && x.rewards[k] >= 0 && x.rewards[k] <= 5) { c.rewards[k] = x.rewards[k]; changes['rewards.' + k] = x.rewards[k] }
  if (x.rewards && Number.isInteger(x.rewards.pairDailyCap) && x.rewards.pairDailyCap >= 1 && x.rewards.pairDailyCap <= 50) { c.rewards.pairDailyCap = x.rewards.pairDailyCap; changes['rewards.pairDailyCap'] = x.rewards.pairDailyCap }
  if (x.season) {
    if (Number.isInteger(x.season.days) && x.season.days >= 7 && x.season.days <= 120) { c.season.days = x.season.days; changes['season.days'] = x.season.days }
    if (Number.isInteger(x.season.xpPerLevel) && x.season.xpPerLevel >= 100 && x.season.xpPerLevel <= 10000) { c.season.xpPerLevel = x.season.xpPerLevel; changes['season.xpPerLevel'] = x.season.xpPerLevel }
    if (Number.isInteger(x.season.premiumCents) && x.season.premiumCents >= 99 && x.season.premiumCents <= 4999) { c.season.premiumCents = x.season.premiumCents; changes['season.premiumCents'] = x.season.premiumCents }
    if (Number.isInteger(x.season.premiumCoins) && x.season.premiumCoins >= 0 && x.season.premiumCoins <= 100000) { c.season.premiumCoins = x.season.premiumCoins; changes['season.premiumCoins'] = x.season.premiumCoins }
  }
  if (x.mastery) for (const k of ['base', 'step']) if (Number.isInteger(x.mastery[k]) && x.mastery[k] >= 1 && x.mastery[k] <= 1000) { c.mastery[k] = x.mastery[k]; changes['mastery.' + k] = x.mastery[k] }
  if (x.shop) for (const k of ['pinned', 'retired']) if (Array.isArray(x.shop[k])) { c.shop[k] = x.shop[k].filter(v => typeof v === 'string' && /^[\w-]{1,40}$/.test(v)).slice(0, 20); changes['shop.' + k] = c.shop[k] }
  if (Array.isArray(x.words)) { c.words = x.words.map(w => String(w).toLowerCase().trim()).filter(w => /^[\p{L}\d]{2,24}$/u.test(w)).slice(0, 300); changes.words = c.words.length + ' words' }
  if (x.challenges && Array.isArray(x.challenges.extra)) {
    // Custom challenge templates: { tpl, metric, base, text, coins, xp } where text may contain {n}.
    const ok = ['play', 'win_mp', 'distinct', 'friends', 'short', 'multi', 'ranked_play', 'ranked_win'];
    c.challenges.extra = x.challenges.extra.filter(t => t && ok.includes(t.metric) && Number.isInteger(t.base) && t.base >= 1 && t.base <= 50 && typeof t.text === 'string')
      .slice(0, 20).map((t, i) => ({ tpl: 'custom' + i, metric: t.metric, base: t.base, textTpl: String(t.text).replace(/[<>]/g, '').slice(0, 80), coins: Math.max(0, Math.min(500, t.coins | 0)), xp: Math.max(0, Math.min(5000, t.xp | 0)) }));
    changes['challenges.extra'] = c.challenges.extra.length;
  }
  if (Array.isArray(x.admins)) { c.admins = x.admins.filter(v => typeof v === 'string' && /^[\w-]{1,40}$/.test(v)).slice(0, 20); changes.admins = c.admins }
  if (Object.keys(changes).length) audit(s, by, 'config', changes);
  return { ok: true, changes };
}
module.exports = { FLAGS, defaults, ensure, isAdmin, audit, patch };
