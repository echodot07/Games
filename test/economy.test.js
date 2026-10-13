const test = require('node:test'); const assert = require('node:assert/strict'); const W = require('../lib/wallet'); const S = require('../lib/season'); const Shop = require('../lib/shop'); const P = require('../lib/progression');
W.addResolver(S.seasonItem); W.addResolver(P.masteryItem);
const T0 = Date.parse('2026-10-12T10:00:00Z');

test('every coin change goes to the ledger with the balance after it', () => {
  const log = []; W.setLedger(e => log.push(e));
  const w = W.ensure({ coins: 50 }, 'u1'); W.buy(w, 'name_gold'); W.award(w, 'chess');
  W.setLedger(null);
  assert.deepEqual(log.map(e => [e.uid, e.kind, e.delta, e.balance]), [['u1', 'buy', -15, 35], ['u1', 'win', 2, 37]]);
});
test('purchases with the same idempotency key charge once', () => {
  const w = W.ensure({ coins: 100 });
  assert.ok(W.buy(w, 'b_chips', { key: 'k1' }).ok); assert.ok(W.buy(w, 'b_chips', { key: 'k1' }).dup);
  assert.equal(w.coins, 94); assert.equal(w.boosts.b_chips, 1);
});
test('balances never go negative and reward items can not be bought', () => {
  const w = W.ensure({ coins: 5 });
  assert.equal(W.debit(w, 10, 'buy'), false); assert.equal(w.coins, 5);
  assert.match(W.buy(w, 's1_frame').error, /does not exist/);
  assert.match(W.buy(w, 'name_sunset').error, /rotation/);
});
test('unknown owned ids are kept, not deleted', () => {
  const w = W.ensure({ owned: ['some_future_item', 'name_gold'] });
  assert.deepEqual(w.owned, ['some_future_item', 'name_gold']);
});
test('grants are exactly-once per reference', () => {
  const w = W.ensure();
  assert.ok(W.grant(w, 's1_frame', 'season:1:f20').ok); assert.ok(W.grant(w, 's1_frame', 'season:1:f20').dup);
  assert.equal(w.owned.filter(x => x === 's1_frame').length, 1);
  assert.equal(W.publicCos(w).frame, 'season-neon');
});
test('refunds take coins back and leave a debt that future coins repay', () => {
  const w = W.ensure();
  W.creditPack(w, 'cs_9', 'p100'); W.debit(w, 80, 'buy', 'x');
  W.reversePayment(w, 'cs_9', 'refunded');
  assert.equal(w.coins, 0); assert.equal(w.debt, 80);
  W.credit(w, 30, 'reward'); assert.equal(w.coins, 0); assert.equal(w.debt, 50);
  assert.ok(W.reversePayment(w, 'cs_9', 'refunded').dup);
});
test('season numbers, themes and the 50-level track', () => {
  S.configure({ epoch: Date.parse('2026-10-01T00:00:00Z'), days: 30 });
  const s = S.current(T0); assert.equal(s.n, 1); assert.equal(s.theme.key, 'neon');
  assert.equal(S.current(Date.parse('2026-11-01T00:00:00Z')).n, 2);
  const tr = S.track(1); assert.equal(tr.length, 50);
  assert.ok(tr.every(l => l.free && l.premium));
  assert.equal(tr[49].free.item, 's1_title'); assert.equal(tr[0].premium.item, 's1_token');
});
test('season rewards: level gates, premium gates, exactly once', () => {
  const sp = S.ensure(null, T0);
  assert.match(S.claim(sp, 2, 'free').error, /Reach level 2/);
  S.addXp(sp, 2500); assert.equal(S.levelOf(sp.xp).level, 3);
  assert.ok(S.claim(sp, 2, 'free').ok); assert.ok(S.claim(sp, 2, 'free').dup);
  assert.match(S.claim(sp, 1, 'premium').error, /premium/);
  sp.premium = true; assert.equal(S.claim(sp, 1, 'premium').reward.item, 's1_token');
});
test('a new season archives the old one and keeps nothing else', () => {
  const sp = S.ensure(null, T0); S.addXp(sp, 12000); sp.premium = true;
  const next = S.ensure(sp, Date.parse('2026-11-02T00:00:00Z'));
  assert.equal(next.n, 2); assert.equal(next.xp, 0); assert.equal(next.premium, false);
  assert.deepEqual(next.history[0], { n: 1, level: 13, premium: true, xp: 12000 });
});
test('daily deals are the same for everyone today, discounted, and change tomorrow', () => {
  const a = Shop.daily(T0), b = Shop.daily(T0 + 3600e3), c = Shop.daily(T0 + 864e5);
  assert.deepEqual(a.offers.map(o => o.offer), b.offers.map(o => o.offer));
  assert.notDeepEqual(a.offers.map(o => o.item), c.offers.map(o => o.item));
  assert.ok(a.offers.length >= 4); assert.ok(a.offers.every(o => o.price < o.was));
  assert.ok(a.offers.some(o => W.itemOf(o.item).rotation));
  assert.equal(Shop.findOffer(a.offers[0].offer, T0 + 864e5), null); // expired tomorrow
});
test('bundles charge only for parts you do not own yet', () => {
  const d = Shop.daily(T0); const w = W.ensure({ coins: 1000, owned: [d.bundle.items[0]] });
  const r = Shop.buyBundle(w, d.bundle, 'kb'); assert.equal(r.items.length, 2);
  assert.equal(r.price, Math.round(d.bundle.price * 2 / 3)); assert.ok(Shop.buyBundle(w, d.bundle, 'kb').dup);
});
test('gift rules: friends only, cosmetics only, account age, daily limit, no duplicates', () => {
  const base = { sender: 'a', recipient: 'b', item: W.itemOf('name_gold'), areFriends: true, senderAgeDays: 10, senderGames: 10, giftsToday: 0 };
  assert.ok(Shop.canGift(base).ok);
  assert.ok(Shop.canGift(Object.assign({}, base, { areFriends: false })).error);
  assert.ok(Shop.canGift(Object.assign({}, base, { item: W.itemOf('b_chips') })).error);
  assert.ok(Shop.canGift(Object.assign({}, base, { senderAgeDays: 1 })).error);
  assert.ok(Shop.canGift(Object.assign({}, base, { giftsToday: 3 })).error);
  const from = W.ensure({ coins: 100 }, 'a'), to = W.ensure({}, 'b');
  assert.ok(Shop.gift(from, to, W.itemOf('name_gold'), 15, 'g1').ok);
  assert.ok(Shop.gift(from, to, W.itemOf('name_gold'), 15, 'g1').dup);
  assert.match(Shop.gift(from, to, W.itemOf('name_gold'), 15, 'g2').error, /already own/);
  assert.equal(from.coins, 85); assert.deepEqual(to.owned, ['name_gold']);
});
