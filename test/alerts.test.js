const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const Alerts = require('../lib/alerts');

test('only real Discord webhook URLs are accepted', () => {
  assert.equal(Alerts.isWebhook('https://discord.com/api/webhooks/123456/abc_DEF-ghi'), true);
  assert.equal(Alerts.isWebhook('https://canary.discord.com/api/webhooks/1/x'), true);
  for (const bad of ['', null, 'http://discord.com/api/webhooks/1/x', 'https://evil.com/api/webhooks/1/x', 'https://discord.com.evil.com/api/webhooks/1/x', 'https://discord.com/api/webhooks/1/x?wait=1#', 'https://discord.com/api/webhooks/abc/x'])
    assert.equal(Alerts.isWebhook(bad), false, String(bad));
});

test('alerts post plain text with every ping disabled, and do nothing when not configured', async () => {
  const calls = [], fake = async (url, opt) => { calls.push({ url, body: JSON.parse(opt.body) }); return { ok: true, status: 204 } };
  const off = Alerts.create('', { fetchImpl: fake });
  assert.equal(off.configured, false); assert.deepEqual(await off.send('x'), { ok: false, configured: false }); assert.equal(calls.length, 0);
  const on = Alerts.create('https://discord.com/api/webhooks/1/tok', { fetchImpl: fake, minGapMs: 60e3 });
  assert.equal((await on.send('@everyone site down')).ok, true);
  assert.deepEqual(calls[0].body.allowed_mentions, { parse: [] }); assert.equal(calls[0].body.content, '@everyone site down');
  // Too soon after the last one: dropped, unless forced.
  assert.equal((await on.send('again')).throttled, true); assert.equal((await on.send('again', { force: true })).ok, true);
  const broken = Alerts.create('https://discord.com/api/webhooks/1/tok', { fetchImpl: async () => { throw new Error('offline') } });
  assert.deepEqual(await broken.send('x'), { ok: false, configured: true, error: 'network' });
});

test('the run marker tells a crash from a clean shutdown', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'alerts-')), '.running');
  assert.equal(Alerts.startRun(f).unclean, false);
  assert.equal(Alerts.startRun(f).unclean, true); // never ended: a crash
  Alerts.endRun(f); assert.equal(Alerts.startRun(f).unclean, false);
  assert.equal(Alerts.duration(30e3), '1 min'); assert.equal(Alerts.duration(125 * 60e3), '2 h 5 min');
});
