'use strict';
// Player safety: blocking, muting, reports, chat filtering, privacy settings and account sanctions.
const BASE_WORDS = ['fuck', 'shit', 'bitch', 'cunt', 'dick', 'pussy', 'asshole', 'bastard', 'whore', 'slut', 'fag', 'retard', 'nigger', 'nigga', 'kys'];
let extraWords = [];
function setWords(list) { extraWords = (list || []).map(w => String(w).toLowerCase().trim()).filter(Boolean) }
const PRIVACY_DEFAULT = { invites: 'everyone', profile: 'public', leaderboard: true, gifts: true, spectate: true, party: 'friends' };
const REASONS = ['harassment', 'cheating', 'spam', 'inappropriate name', 'hate speech', 'other'];

function ensure(s) { s = s || {}; return Object.assign(s, { blocks: s.blocks || {}, mutes: s.mutes || {}, reports: s.reports || [], sanctions: s.sanctions || {}, privacy: s.privacy || {}, flags: s.flags || [], seq: s.seq || 0 }) }
const isBlocked = (s, a, b) => (s.blocks[a] || []).includes(b) || (s.blocks[b] || []).includes(a);
function block(s, uid, target, on) { const l = new Set(s.blocks[uid] || []); on ? l.add(target) : l.delete(target); s.blocks[uid] = [...l].slice(0, 500); return { ok: true } }
function mute(s, uid, target, on) { const l = new Set(s.mutes[uid] || []); on ? l.add(target) : l.delete(target); s.mutes[uid] = [...l].slice(0, 500); return { ok: true } }
const hasMuted = (s, uid, target) => (s.mutes[uid] || []).includes(target) || (s.blocks[uid] || []).includes(target);
function privacyOf(s, uid) { return Object.assign({}, PRIVACY_DEFAULT, s.privacy[uid]) }
function setPrivacy(s, uid, x) {
  const p = privacyOf(s, uid);
  if (['everyone', 'friends', 'nobody'].includes(x.invites)) p.invites = x.invites;
  if (['public', 'friends'].includes(x.profile)) p.profile = x.profile;
  if (['friends', 'nobody', 'everyone'].includes(x.party)) p.party = x.party;
  for (const k of ['leaderboard', 'gifts', 'spectate']) if (k in x) p[k] = !!x[k];
  s.privacy[uid] = p; return { ok: true, privacy: p };
}
// Can `from` invite `to` to a game, party or clan?
function mayInvite(s, from, to, friends) { if (isBlocked(s, from, to)) return false; const p = privacyOf(s, to); return p.invites === 'everyone' || (p.invites === 'friends' && friends) }

function report(s, from, target, reason, details, context) {
  if (!REASONS.includes(reason)) return { error: 'Pick a reason.' };
  if (from === target) return { error: 'You can\'t report yourself.' };
  const recent = s.reports.filter(r => r.from === from && Date.now() - r.at < 3600e3);
  if (recent.length >= 10) return { error: 'You have sent a lot of reports. Please wait a while.' };
  if (recent.some(r => r.target === target && r.reason === reason)) return { ok: true, dup: true };
  const r = { id: 'r' + (++s.seq), from, target, reason, details: String(details || '').replace(/[<>]/g, '').slice(0, 500), context: context || null, at: Date.now(), status: 'open' };
  s.reports.push(r); if (s.reports.length > 2000) s.reports = s.reports.filter(x => x.status === 'open').concat(s.reports.filter(x => x.status !== 'open').slice(-500));
  return { ok: true, report: r };
}
// Admin actions: chat ban or full suspension until a time (or lift with 0).
function sanction(s, uid, kind, until, reason, by) {
  const x = s.sanctions[uid] || {};
  if (kind === 'chat') x.chatUntil = until; else if (kind === 'ban') x.banUntil = until; else if (kind === 'ranked') x.rankedUntil = until; else return { error: 'Unknown sanction.' };
  x.reason = String(reason || '').slice(0, 200); x.by = by; x.at = Date.now();
  s.sanctions[uid] = x; return { ok: true, sanction: x };
}
const active = (s, uid, kind, now = Date.now()) => { const x = s.sanctions[uid]; if (!x) return false; return (kind === 'chat' ? (x.chatUntil > now || x.banUntil > now) : kind === 'ranked' ? (x.rankedUntil > now || x.banUntil > now) : x.banUntil > now) };
// A suspicious-activity flag for admins to review (never punishes on its own).
function flag(s, kind, info) { s.flags.push(Object.assign({ id: 'f' + (++s.seq), kind, at: Date.now(), status: 'open' }, info)); if (s.flags.length > 2000) s.flags = s.flags.slice(-1500) }

// Chat filter: masks bad words, drops links and repeated spam. Returns { text } or { error }.
function filterChat(text, recent = []) {
  let t = String(text || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!t) return { error: 'empty' };
  if (/(https?:\/\/|www\.|discord\.gg\/)\S+/i.test(t)) return { error: 'Links aren\'t allowed in chat.' };
  if (recent.filter(x => x === t.toLowerCase()).length >= 2) return { error: 'Please don\'t repeat the same message.' };
  const words = BASE_WORDS.concat(extraWords);
  // Matches words even with repeated letters or l33t swaps (f.u.c.k, sh1t).
  const swap = { a: '[a@4]', e: '[e3]', i: '[i1!l]', o: '[o0]', s: '[s$5]', t: '[t7]' };
  for (const w of words) {
    const re = new RegExp('(^|[^a-z])(' + w.split('').map(ch => (swap[ch] || ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) + '+[^a-z0-9]?').join('') + ')(?=$|[^a-z])', 'gi');
    t = t.replace(re, (m, pre, word) => pre + word[0] + '*'.repeat(Math.max(2, word.length - 1)));
  }
  // Mostly-caps shouting gets lowered.
  if (t.length > 12 && t.replace(/[^A-Z]/g, '').length > t.replace(/[^a-zA-Z]/g, '').length * 0.8) t = t.toLowerCase();
  return { text: t };
}
module.exports = { REASONS, PRIVACY_DEFAULT, setWords, ensure, isBlocked, block, mute, hasMuted, privacyOf, setPrivacy, mayInvite, report, sanction, active, flag, filterChat };
