'use strict';
// Parties: 2–8 players who move between games together. The leader picks a game; when everyone is
// ready the server opens a private room for the party and sends everyone into it.
// Parties live in memory and are saved with the other data so a restart doesn't break them up.
const crypto = require('crypto');
const MAX = 8;
function ensure(s) { s = s || {}; return Object.assign(s, { parties: s.parties || {}, byUser: s.byUser || {} }) }
const partyOf = (s, uid) => { const id = s.byUser[uid]; return id ? s.parties[id] || null : null };
function code(s) { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c; do c = Array.from({ length: 6 }, () => A[crypto.randomInt(A.length)]).join(''); while (Object.values(s.parties).some(p => p.code === c)); return c }
function create(s, uid) {
  const old = partyOf(s, uid); if (old) return { ok: true, party: old };
  const id = 'p' + crypto.randomBytes(6).toString('hex');
  const p = { id, code: code(s), leader: uid, members: [uid], ready: {}, invites: {}, open: false, game: null, chat: [], created: Date.now() };
  s.parties[id] = p; s.byUser[uid] = id; return { ok: true, party: p };
}
// Join by invite, or by the party code/link if the party is open (or the joiner was invited).
function join(s, uid, codeOrId, canJoin = true) {
  const p = s.parties[codeOrId] || Object.values(s.parties).find(x => x.code === String(codeOrId || '').toUpperCase());
  if (!p) return { error: 'That party has ended.' };
  if (p.members.includes(uid)) return { ok: true, party: p };
  if (!p.open && !p.invites[uid] && !canJoin) return { error: 'You need an invite to join that party.' };
  if (p.members.length >= MAX) return { error: 'That party is full.' };
  leave(s, uid);
  p.members.push(uid); delete p.invites[uid]; s.byUser[uid] = p.id; p.ready = {};
  return { ok: true, party: p };
}
function invite(s, uid, target) {
  const p = partyOf(s, uid); if (!p) return { error: 'Start a party first.' };
  if (p.members.includes(target)) return { error: 'They are already in your party.' };
  p.invites[target] = { by: uid, at: Date.now() }; return { ok: true, party: p };
}
function leave(s, uid) {
  const p = partyOf(s, uid); if (!p) return { ok: true };
  p.members = p.members.filter(x => x !== uid); delete p.ready[uid]; delete s.byUser[uid];
  if (!p.members.length) { delete s.parties[p.id]; return { ok: true, ended: true } }
  if (p.leader === uid) p.leader = p.members[0];
  return { ok: true, party: p };
}
function kick(s, uid, target) { const p = partyOf(s, uid); if (!p || p.leader !== uid) return { error: 'Only the leader can remove players.' }; if (target === uid || !p.members.includes(target)) return { error: 'Pick another member.' }; return leave(s, target) }
function setReady(s, uid, on) { const p = partyOf(s, uid); if (!p) return { error: 'You are not in a party.' }; p.ready[uid] = !!on; return { ok: true, party: p } }
function setGame(s, uid, game, valid) { const p = partyOf(s, uid); if (!p || p.leader !== uid) return { error: 'Only the leader picks the game.' }; if (!valid(game)) return { error: 'Unknown game.' }; p.game = game; p.ready = { [uid]: true }; return { ok: true, party: p } }
function setOpen(s, uid, open) { const p = partyOf(s, uid); if (!p || p.leader !== uid) return { error: 'Only the leader can change this.' }; p.open = !!open; return { ok: true, party: p } }
const allReady = p => p.members.every(id => p.ready[id] || id === p.leader);
function chat(s, uid, text) { const p = partyOf(s, uid); if (!p) return { error: 'You are not in a party.' }; const m = { id: uid, text, ts: Date.now() }; p.chat = p.chat.concat(m).slice(-50); return { ok: true, party: p, m } }
// Parties nobody has touched for 12 hours are cleaned up.
function sweep(s, now = Date.now(), isOnline = () => false) { for (const p of Object.values(s.parties)) if (now - (p.touched || p.created) > 12 * 3600e3 && !p.members.some(isOnline)) { for (const m of p.members) delete s.byUser[m]; delete s.parties[p.id] } }
module.exports = { MAX, ensure, partyOf, create, join, invite, leave, kick, setReady, setGame, setOpen, allReady, chat, sweep };
