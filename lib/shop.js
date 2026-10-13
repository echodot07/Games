'use strict';
// Rotating shop: daily deals (reset at 00:00 UTC) and a weekly featured bundle (reset Monday 00:00 UTC).
// Offers are worked out from the date, so every server and every player sees the same shop, and prices
// always come from here. Gifting rules live here too.
const Wallet = require('./wallet');
const P = require('./progression');

const RARITY_ORDER = ['common', 'rare', 'epic', 'legendary'];
const forSale = () => Wallet.CATALOG.filter(it => it.kind !== 'boost' && !it.retired);
const discountFor = rarity => ({ common: 20, rare: 25, epic: 30, legendary: 35 }[rarity] || 20);

// 4 daily deals (always including at least one rotation-only item) and one weekly bundle of 3.
function daily(now = Date.now(), opts = {}) {
  const day = P.dayKey(now), r = P.rng('shop|' + day), pool = forSale().filter(it => !(opts.retired || []).includes(it.id));
  const rot = pool.filter(it => it.rotation), perm = pool.filter(it => !it.rotation);
  const pick = (list, n) => { const a = list.slice(), out = []; while (a.length && out.length < n) out.push(a.splice(Math.floor(r() * a.length), 1)[0]); return out };
  const pinned = (opts.pinned || []).map(id => Wallet.itemOf(id)).filter(it => it && !it.reward);
  const deals = [...pinned, ...pick(rot, 2), ...pick(perm, 2)].filter((it, i, a) => a.findIndex(x => x.id === it.id) === i).slice(0, Math.max(4, pinned.length));
  const offers = deals.map(it => { const off = discountFor(it.rarity); return { offer: 'd:' + day + ':' + it.id, item: it.id, price: Math.max(1, Math.round(it.price * (100 - off) / 100)), was: it.price, off, ends: P.nextDay(now) } });
  const week = P.weekKey(now), rw = P.rng('bundle|' + week), wpool = rot.slice(), b = [];
  while (wpool.length && b.length < 3) b.push(wpool.splice(Math.floor(rw() * wpool.length), 1)[0]);
  const full = b.reduce((s, it) => s + it.price, 0);
  const bundle = b.length ? { offer: 'w:' + week, items: b.map(it => it.id), price: Math.round(full * 0.6), was: full, off: 40, ends: P.nextWeek(now), name: 'Weekly featured bundle' } : null;
  return { day, offers, bundle, resetsAt: P.nextDay(now) };
}
// Look up a live offer by id. Returns null when it has expired.
function findOffer(offerId, now = Date.now(), opts = {}) {
  const d = daily(now, opts);
  if (d.bundle && d.bundle.offer === offerId) return Object.assign({ kind: 'bundle' }, d.bundle);
  const o = d.offers.find(x => x.offer === offerId);
  return o ? Object.assign({ kind: 'deal' }, o) : null;
}
// Buy a bundle: one charge for everything not already owned (the price drops for owned parts).
function buyBundle(w, bundle, key) {
  if (key && w.keys.includes(key)) return { ok: true, dup: true };
  const missing = bundle.items.filter(id => !w.owned.includes(id));
  if (!missing.length) return { error: 'You already own everything in this bundle.' };
  const price = Math.round(bundle.price * missing.length / bundle.items.length);
  if (w.coins < price) return { error: 'You need ' + (price - w.coins) + ' more coins.' };
  Wallet.debit(w, price, 'buy', bundle.offer); Wallet.remember(w, key);
  for (const id of missing) { w.owned.push(id); const it = Wallet.itemOf(id); if (it.slot && !w.equipped[it.slot]) w.equipped[it.slot] = id }
  Wallet.pushHistory(w, { kind: 'buy', item: missing.join(','), price, offer: bundle.offer });
  return { ok: true, price, items: missing };
}

// ---- Gifting cosmetics to friends ----
// Rules: only cosmetics (no coins, no boosts), only to friends, never something they already own,
// sender's account must be at least 3 days old with 5 finished games, and 3 gifts a day at most.
const GIFT_RULES = { minAccountDays: 3, minGames: 5, perDay: 3 };
function canGift({ sender, recipient, item, areFriends, senderAgeDays, senderGames, giftsToday, recipientAllows = true }) {
  if (!item || item.reward || item.kind === 'boost') return { error: 'That item can\'t be gifted.' };
  if (!sender || !recipient || sender === recipient) return { error: 'Pick a friend to send the gift to.' };
  if (!areFriends) return { error: 'You can only send gifts to friends.' };
  if (!recipientAllows) return { error: 'That player isn\'t accepting gifts.' };
  if (senderAgeDays < GIFT_RULES.minAccountDays) return { error: 'Gifting unlocks once your account is ' + GIFT_RULES.minAccountDays + ' days old.' };
  if (senderGames < GIFT_RULES.minGames) return { error: 'Finish ' + GIFT_RULES.minGames + ' games to unlock gifting.' };
  if (giftsToday >= GIFT_RULES.perDay) return { error: 'You can send ' + GIFT_RULES.perDay + ' gifts a day.' };
  return { ok: true };
}
// Pay for the gift and deliver it, once per key.
function gift(from, to, item, price, key, offer) {
  if (key && from.keys.includes(key)) return { ok: true, dup: true };
  if (to.owned.includes(item.id)) return { error: 'They already own that.' };
  if (from.coins < price) return { error: 'You need ' + (price - from.coins) + ' more coins.' };
  Wallet.debit(from, price, 'gift', 'gift:' + item.id + ':' + to.uid); Wallet.remember(from, key);
  to.owned.push(item.id);
  Wallet.pushHistory(from, { kind: 'gift-sent', item: item.id, price, to: to.uid, offer: offer || null, ref: key });
  Wallet.pushHistory(to, { kind: 'gift-received', item: item.id, from: from.uid, ref: key });
  return { ok: true, price };
}

module.exports = { RARITY_ORDER, daily, findOffer, buyBundle, GIFT_RULES, canGift, gift, discountFor };
