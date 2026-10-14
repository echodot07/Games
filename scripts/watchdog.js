// Downtime alerts. Run once a minute by a systemd timer (deploy/game-night-arcade-watchdog.*), outside
// the game server, so it still works when the server is down. It checks BASE_URL/healthz and posts to
// the Discord webhook in DISCORD_ALERT_WEBHOOK when the site goes down, every 30 minutes while it stays
// down, and when it comes back.
const fs = require('fs'), path = require('path');
const Alerts = require('../lib/alerts');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:' + (process.env.PORT || 3000)).replace(/\/$/, '');
const STATE = process.env.WATCHDOG_STATE || path.join(process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..'), '.watchdog.json');
const FAILS_BEFORE_ALERT = 2, REMIND_MS = 30 * 60e3;
const alerts = Alerts.create(process.env.DISCORD_ALERT_WEBHOOK);

const LOCAL = 'http://' + (process.env.HOST || '127.0.0.1') + ':' + (process.env.PORT || 3000);
const get = url => fetch(url + '/healthz', { signal: AbortSignal.timeout(10e3), headers: { 'user-agent': 'arcade-watchdog' } });
const why = e => e.name === 'TimeoutError' ? 'no answer in 10 s' : 'unreachable';
// The game server itself is checked directly. The public address is checked too, but Cloudflare
// challenges requests from the server's own address (403), so only real outages count there:
// 5xx errors (52x: Cloudflare can't reach the server) or no connection at all.
async function check() {
  try { const r = await get(LOCAL); if (!r.ok) return 'game server answered HTTP ' + r.status; const j = await r.json(); if (!(j && j.ok)) return 'game server unhealthy' }
  catch (e) { return 'game server ' + why(e) }
  if (BASE !== LOCAL) {
    try { const r = await get(BASE); if (r.status >= 500) return 'public site answered HTTP ' + r.status }
    catch (e) { return 'public site ' + why(e) }
  }
  return null;
}

(async () => {
  let s = { fails: 0, downSince: null, alerted: false, lastAlert: 0 };
  try { s = Object.assign(s, JSON.parse(fs.readFileSync(STATE, 'utf8'))) } catch { }
  const problem = await check(), now = Date.now();
  if (problem) {
    s.fails++; if (!s.downSince) s.downSince = now;
    if (s.fails >= FAILS_BEFORE_ALERT && (!s.alerted || now - s.lastAlert > REMIND_MS)) {
      await alerts.send((s.alerted ? '🔴 Still down' : '🔴 **' + BASE.replace(/^https?:\/\//, '') + ' is down**') + ' (' + problem + ') for ' + Alerts.duration(now - s.downSince) + '.', { force: true });
      s.alerted = true; s.lastAlert = now;
    }
  } else {
    if (s.alerted) await alerts.send('🟢 **' + BASE.replace(/^https?:\/\//, '') + ' is back up** after ' + Alerts.duration(now - s.downSince) + '.', { force: true });
    s = { fails: 0, downSince: null, alerted: false, lastAlert: 0 };
  }
  try { fs.writeFileSync(STATE, JSON.stringify(s)) } catch { }
  if (!alerts.configured) console.log('DISCORD_ALERT_WEBHOOK is not set; checked ' + BASE + ': ' + (problem || 'ok'));
})();
