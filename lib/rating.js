'use strict';
// Ranked ratings: Glicko-2 (Glickman, 2012). Each player has a rating r, a deviation rd (how sure we are)
// and a volatility σ. Rating periods are single matches, which is the usual choice for online games.
//
// - Draws score 0.5. Forfeits are losses for the player who left.
// - Team games: each player is rated against the average of the other team (composite opponent).
// - Free-for-all (3+ sides): every pair of sides is a separate result, then combined in one update.
// - Inactivity: rd grows back toward 350 for each idle week, so returning players move faster.
// - Season reset: ratings are pulled halfway back to 1500 and rd is raised.
const SCALE = 173.7178, TAU = 0.5, EPS = 1e-6;
const DEFAULT = () => ({ r: 1500, rd: 350, vol: 0.06, games: 0, wins: 0, losses: 0, draws: 0, last: null, peak: 1500 });
const g = phi => 1 / Math.sqrt(1 + 3 * phi * phi / (Math.PI * Math.PI));
const E = (mu, muj, phij) => 1 / (1 + Math.exp(-g(phij) * (mu - muj)));

// One Glicko-2 update. results: [{ r, rd, score }] against opponents. Returns the new { r, rd, vol }.
function update(p, results) {
  const mu = (p.r - 1500) / SCALE, phi = p.rd / SCALE, sigma = p.vol;
  if (!results.length) { const phiStar = Math.sqrt(phi * phi + sigma * sigma); return { r: p.r, rd: Math.min(350, phiStar * SCALE), vol: sigma } }
  let vInv = 0, dSum = 0;
  for (const o of results) {
    const muj = (o.r - 1500) / SCALE, phij = o.rd / SCALE, e = E(mu, muj, phij), gj = g(phij);
    vInv += gj * gj * e * (1 - e); dSum += gj * (o.score - e);
  }
  const v = 1 / vInv, delta = v * dSum;
  // Volatility by the Illinois algorithm (step 5 of the paper).
  const a = Math.log(sigma * sigma), f = x => { const ex = Math.exp(x); return ex * (delta * delta - phi * phi - v - ex) / (2 * Math.pow(phi * phi + v + ex, 2)) - (x - a) / (TAU * TAU) };
  let A = a, B;
  if (delta * delta > phi * phi + v) B = Math.log(delta * delta - phi * phi - v);
  else { let k = 1; while (f(a - k * TAU) < 0) k++; B = a - k * TAU }
  let fA = f(A), fB = f(B);
  for (let i = 0; Math.abs(B - A) > EPS && i < 100; i++) { const C = A + (A - B) * fA / (fB - fA), fC = f(C); if (fC * fB <= 0) { A = B; fA = fB } else fA /= 2; B = C; fB = fC }
  const newSigma = Math.exp(A / 2), phiStar = Math.sqrt(phi * phi + newSigma * newSigma);
  const newPhi = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v), newMu = mu + newPhi * newPhi * dSum;
  return { r: newMu * SCALE + 1500, rd: Math.max(30, Math.min(350, newPhi * SCALE)), vol: newSigma };
}
// Idle weeks raise rd (we know less about someone who hasn't played).
function decay(p, now = Date.now()) {
  if (!p.last) return p;
  const weeks = Math.floor((now - p.last) / (7 * 864e5));
  let out = p;
  for (let i = 0; i < Math.min(weeks, 30); i++) out = Object.assign({}, out, update(out, []));
  return out;
}
// Rate a finished match. sides: [{ ids: [uid…], place }] — place 1 is best, equal places are draws.
// profiles: uid → profile. weights: uid → 0..1 multiplier (anti-farming: repeated pairings count less).
function rateMatch(sides, profiles, weights = {}, now = Date.now()) {
  const avg = ids => { const ps = ids.map(id => decay(profiles[id] || DEFAULT(), now)); return { r: ps.reduce((s, p) => s + p.r, 0) / ps.length, rd: Math.sqrt(ps.reduce((s, p) => s + p.rd * p.rd, 0) / ps.length) } };
  const out = {};
  for (const side of sides) for (const id of side.ids) {
    const before = decay(Object.assign(DEFAULT(), profiles[id]), now), results = [];
    for (const other of sides) if (other !== side) { const o = avg(other.ids); results.push({ r: o.r, rd: o.rd, score: side.place < other.place ? 1 : side.place > other.place ? 0 : 0.5 }) }
    const next = update(before, results), w = weights[id] ?? 1;
    const p = Object.assign({}, before, { r: before.r + (next.r - before.r) * w, rd: w ? next.rd : before.rd, vol: w ? next.vol : before.vol, last: now, games: before.games + 1 });
    const best = Math.min(...sides.map(s => s.place)), won = side.place === best && sides.filter(s => s.place === best).length === 1, draw = sides.filter(s => s.place === side.place).length > 1;
    if (won) p.wins++; else if (draw) p.draws++; else p.losses++;
    p.peak = Math.max(p.peak || 1500, p.r);
    out[id] = { before: { r: before.r, rd: before.rd }, after: p, delta: Math.round(p.r - before.r) };
  }
  return out;
}
// Halfway back to 1500 at the start of a new ranked season.
function seasonReset(p) { return Object.assign(DEFAULT(), { r: 1500 + (p.r - 1500) / 2, rd: Math.max(p.rd, 200), vol: 0.06 }) }

// ---- Divisions ----
// Bronze → Grandmaster have subdivisions III, II, I. Champion is the top of the ladder (2400+).
const DIVISIONS = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Master', 'Grandmaster', 'Champion'];
const FLOORS = [0, 1200, 1400, 1600, 1800, 2000, 2200, 2400];
const ICONS = ['🥉', '🥈', '🥇', '💠', '💎', '🔮', '👑', '🏆'];
const PLACEMENT = 5;
// Rating shown on the ladder is conservative while rd is high (r − rd/2 during placements).
function division(p) {
  p = p || DEFAULT();
  if ((p.games || 0) < PLACEMENT) return { index: -1, name: 'Unranked', sub: '', label: 'Placement ' + (p.games || 0) + '/' + PLACEMENT, icon: '❔', placement: true };
  const r = p.r;
  let i = FLOORS.length - 1; while (i > 0 && r < FLOORS[i]) i--;
  if (i === DIVISIONS.length - 1) return { index: i, name: 'Champion', sub: '', label: 'Champion', icon: ICONS[i], progress: 1 };
  const hi = FLOORS[i + 1], lo = i === 0 ? hi - 300 : FLOORS[i], step = (hi - lo) / 3, k = Math.max(0, Math.min(2, Math.floor((r - lo) / step))), sub = ['III', 'II', 'I'][k];
  return { index: i, name: DIVISIONS[i], sub, label: DIVISIONS[i] + ' ' + sub, icon: ICONS[i], progress: Math.max(0, (r - lo - k * step) / step) };
}

module.exports = { DEFAULT, update, decay, rateMatch, seasonReset, DIVISIONS, FLOORS, ICONS, PLACEMENT, division };
