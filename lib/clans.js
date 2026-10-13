'use strict';
// Clans: named groups with a unique tag, roles, invites and join requests, clan XP and levels,
// an activity feed, achievements and weekly clan wars scored from members' verified wins.
const P = require('./progression');
const MAX_MEMBERS = 30, EMBLEMS = ['🛡️', '🐉', '🦁', '🐺', '🦅', '🔥', '⚡', '💀', '👑', '🌙', '⭐', '🍀', '🎯', '🚀', '🐙', '🦈'];
const ROLES = ['member', 'officer', 'leader'];
const rank = r => ROLES.indexOf(r);

function ensure(s) { s = s || {}; return Object.assign(s, { clans: s.clans || {}, byUser: s.byUser || {}, wars: s.wars || {}, seq: s.seq || 0 }) }
const clanOf = (s, uid) => { const id = s.byUser[uid]; return id ? s.clans[id] || null : null };
const roleOf = (c, uid) => (c && c.members[uid] && c.members[uid].role) || null;
function feed(c, text) { c.activity.unshift({ at: Date.now(), text }); c.activity = c.activity.slice(0, 50) }

// Clan level from XP: level L needs 500·L more XP than the one before.
function levelOf(xp) { let l = 1, left = xp; while (l < 50 && left >= 500 * l) left -= 500 * l++; return { level: l, current: left, next: 500 * l } }

function validInfo(x, s, selfId) {
  const name = String(x.name || '').replace(/\s+/g, ' ').trim(), tag = String(x.tag || '').toUpperCase().trim();
  if (name.length < 3 || name.length > 24 || /[<>]/.test(name)) return { error: 'Clan names need 3 to 24 characters.' };
  if (!/^[A-Z0-9]{2,5}$/.test(tag)) return { error: 'Tags are 2 to 5 letters or numbers.' };
  for (const c of Object.values(s.clans)) if (c.id !== selfId) {
    if (c.tag === tag) return { error: 'That tag is taken.' };
    if (c.name.toLowerCase() === name.toLowerCase()) return { error: 'That name is taken.' };
  }
  const desc = String(x.desc || '').replace(/[<>]/g, '').slice(0, 200).trim();
  const emblem = EMBLEMS.includes(x.emblem) ? x.emblem : EMBLEMS[0];
  const color = /^#[0-9a-f]{6}$/i.test(x.color || '') ? x.color : '#7c5cff';
  return { ok: true, name, tag, desc, emblem, color, open: x.open !== false };
}
function create(s, uid, x) {
  if (clanOf(s, uid)) return { error: 'Leave your current clan first.' };
  const v = validInfo(x, s); if (v.error) return v;
  const id = 'c' + (++s.seq).toString(36) + Date.now().toString(36).slice(-4);
  const c = { id, name: v.name, tag: v.tag, desc: v.desc, emblem: v.emblem, color: v.color, open: v.open, leader: uid, members: { [uid]: { role: 'leader', joinedAt: Date.now() } }, invites: {}, requests: {}, xp: 0, weekly: {}, activity: [], created: Date.now(), ach: {}, warWins: 0, warOptIn: true };
  s.clans[id] = c; s.byUser[uid] = id; feed(c, 'Clan founded');
  return { ok: true, clan: c };
}
function edit(s, uid, x) {
  const c = clanOf(s, uid); if (!c || rank(roleOf(c, uid)) < 1) return { error: 'Only officers can edit the clan.' };
  const v = validInfo(Object.assign({ name: c.name, tag: c.tag, emblem: c.emblem, color: c.color, desc: c.desc, open: c.open }, x), s, c.id); if (v.error) return v;
  Object.assign(c, { name: v.name, tag: v.tag, desc: v.desc, emblem: v.emblem, color: v.color, open: v.open });
  if ('warOptIn' in x) c.warOptIn = !!x.warOptIn;
  return { ok: true, clan: c };
}
function addMember(s, c, uid, name) {
  if (Object.keys(c.members).length >= MAX_MEMBERS) return { error: 'That clan is full.' };
  c.members[uid] = { role: 'member', joinedAt: Date.now() }; s.byUser[uid] = c.id; delete c.invites[uid]; delete c.requests[uid];
  feed(c, (name || 'A player') + ' joined'); return { ok: true, clan: c };
}
// Join an open clan, accept an invite, or ask to join a closed one.
function join(s, uid, clanId, name) {
  const c = s.clans[clanId]; if (!c) return { error: 'Clan not found.' };
  if (clanOf(s, uid)) return { error: 'Leave your current clan first.' };
  if (c.open || c.invites[uid]) return addMember(s, c, uid, name);
  c.requests[uid] = Date.now(); return { ok: true, requested: true };
}
function invite(s, uid, target, blocked) {
  const c = clanOf(s, uid); if (!c || rank(roleOf(c, uid)) < 1) return { error: 'Only officers can invite.' };
  if (clanOf(s, target)) return { error: 'That player is already in a clan.' };
  if (blocked) return { error: 'You can\'t invite that player.' };
  c.invites[target] = { by: uid, at: Date.now() }; return { ok: true, clan: c };
}
function answerRequest(s, uid, target, accept, name) {
  const c = clanOf(s, uid); if (!c || rank(roleOf(c, uid)) < 1) return { error: 'Only officers can answer requests.' };
  if (!c.requests[target]) return { error: 'No request from that player.' };
  delete c.requests[target];
  if (!accept) return { ok: true };
  if (clanOf(s, target)) return { error: 'That player joined another clan.' };
  return addMember(s, c, target, name);
}
function setRole(s, uid, target, role) {
  const c = clanOf(s, uid); if (!c || roleOf(c, uid) !== 'leader') return { error: 'Only the leader can change roles.' };
  if (!c.members[target] || target === uid) return { error: 'Pick another member.' };
  if (role === 'leader') { c.members[uid].role = 'officer'; c.members[target].role = 'leader'; c.leader = target; feed(c, 'Leadership passed on'); return { ok: true } }
  if (!['member', 'officer'].includes(role)) return { error: 'Unknown role.' };
  c.members[target].role = role; return { ok: true };
}
function kick(s, uid, target) {
  const c = clanOf(s, uid); if (!c || !c.members[target] || target === uid) return { error: 'Pick another member.' };
  if (rank(roleOf(c, uid)) <= rank(roleOf(c, target))) return { error: 'You can only remove members below your role.' };
  delete c.members[target]; delete s.byUser[target]; feed(c, 'A member was removed'); return { ok: true };
}
function leave(s, uid) {
  const c = clanOf(s, uid); if (!c) return { error: 'You are not in a clan.' };
  delete c.members[uid]; delete s.byUser[uid];
  const left = Object.entries(c.members);
  if (!left.length) { delete s.clans[c.id]; return { ok: true, disbanded: true } }
  if (c.leader === uid) { left.sort((a, b) => rank(b[1].role) - rank(a[1].role) || a[1].joinedAt - b[1].joinedAt); c.leader = left[0][0]; c.members[c.leader].role = 'leader'; feed(c, 'New leader chosen') }
  feed(c, 'A member left'); return { ok: true };
}
function disband(s, uid) {
  const c = clanOf(s, uid); if (!c || roleOf(c, uid) !== 'leader') return { error: 'Only the leader can disband the clan.' };
  for (const m of Object.keys(c.members)) delete s.byUser[m];
  delete s.clans[c.id]; return { ok: true };
}
// Clan XP from a member's verified match: 3 for playing, +10 for a win against people. Capped at 60 per member per day.
function addMatch(s, uid, ev, now = Date.now()) {
  const c = clanOf(s, uid); if (!c) return null;
  const day = P.dayKey(now), m = c.members[uid];
  if (m.day !== day) { m.day = day; m.dayXp = 0 }
  const xp = Math.min(60 - m.dayXp, 3 + (ev.won && ev.humans >= 2 ? 10 : 0)); if (xp <= 0) return null;
  m.dayXp += xp; m.xp = (m.xp || 0) + xp;
  const before = levelOf(c.xp).level; c.xp += xp; const wk = P.weekKey(now); c.weekly[wk] = (c.weekly[wk] || 0) + xp;
  for (const k of Object.keys(c.weekly).sort().slice(0, -8)) delete c.weekly[k];
  const after = levelOf(c.xp).level;
  if (after > before) feed(c, 'Reached clan level ' + after + '!');
  // Clan war score: verified wins against people.
  const war = s.wars[wk];
  if (war && ev.won && ev.humans >= 2 && war.scores[c.id] !== undefined && (m.warDay !== day || (m.warDayWins || 0) < 10)) {
    if (m.warDay !== day) { m.warDay = day; m.warDayWins = 0 }
    m.warDayWins++; war.scores[c.id]++;
  }
  // Clan achievements.
  const ach = [];
  for (const [id, name, test] of CLAN_ACH) if (!c.ach[id] && test(c)) { c.ach[id] = now; ach.push(name); feed(c, 'Achievement: ' + name) }
  return { clan: c, xp, levelUp: after > before ? after : null, ach };
}
const CLAN_ACH = [['lvl2', 'Getting started (level 2)', c => levelOf(c.xp).level >= 2], ['lvl5', 'Rising clan (level 5)', c => levelOf(c.xp).level >= 5], ['lvl10', 'Powerhouse (level 10)', c => levelOf(c.xp).level >= 10], ['m10', 'Ten strong (10 members)', c => Object.keys(c.members).length >= 10], ['war1', 'War winners', c => c.warWins >= 1]];

// Weekly clan wars: clans that opted in are paired by level when the week starts; the pair with more
// verified wins that week wins. Last week's wars are settled lazily the first time anyone looks.
function settleWars(s, now = Date.now()) {
  const wk = P.weekKey(now), out = [];
  for (const [k, w] of Object.entries(s.wars)) if (k < wk && !w.settled) {
    w.settled = true;
    for (const [a, b] of w.pairs) {
      const sa = w.scores[a] || 0, sb = w.scores[b] || 0, win = sa === sb ? null : sa > sb ? a : b;
      w.results = (w.results || []).concat({ a, b, sa, sb, winner: win });
      if (win && s.clans[win]) { s.clans[win].warWins++; s.clans[win].xp += 300; feed(s.clans[win], 'Won the clan war ' + Math.max(sa, sb) + '–' + Math.min(sa, sb)); out.push(win) }
    }
  }
  if (!s.wars[wk]) {
    const list = Object.values(s.clans).filter(c => c.warOptIn && Object.keys(c.members).length >= 2).sort((a, b) => b.xp - a.xp);
    const pairs = [];
    for (let i = 0; i + 1 < list.length; i += 2) pairs.push([list[i].id, list[i + 1].id]);
    s.wars[wk] = { pairs, scores: Object.fromEntries(pairs.flat().map(id => [id, 0])), started: now };
  }
  for (const k of Object.keys(s.wars).sort().slice(0, -6)) delete s.wars[k];
  return out;
}
function publicClan(c, nameOf, full) {
  const lv = levelOf(c.xp), wk = P.weekKey();
  const out = { id: c.id, name: c.name, tag: c.tag, desc: c.desc, emblem: c.emblem, color: c.color, open: c.open, leader: c.leader, members: Object.keys(c.members).length, max: MAX_MEMBERS, xp: c.xp, level: lv.level, levelXp: lv.current, levelNext: lv.next, weekXp: c.weekly[wk] || 0, warWins: c.warWins, warOptIn: c.warOptIn, ach: Object.keys(c.ach) };
  if (full) {
    out.roster = Object.entries(c.members).map(([id, m]) => Object.assign(nameOf(id), { role: m.role, joinedAt: m.joinedAt, xp: m.xp || 0 })).sort((a, b) => rank(b.role) - rank(a.role) || b.xp - a.xp);
    out.activity = c.activity.slice(0, 20);
    out.requests = Object.keys(c.requests).map(nameOf);
    out.invited = Object.keys(c.invites).map(nameOf);
  }
  return out;
}
module.exports = { MAX_MEMBERS, EMBLEMS, ROLES, ensure, clanOf, roleOf, levelOf, create, edit, join, invite, answerRequest, setRole, kick, leave, disband, addMatch, settleWars, publicClan };
