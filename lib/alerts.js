// Discord alerts through a channel webhook (DISCORD_ALERT_WEBHOOK). The webhook URL is a secret:
// it is never logged, never sent to browsers, and only real Discord webhook URLs are accepted.
const fs = require('fs');

const VALID = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;
const isWebhook = url => VALID.test(String(url || ''));

function create(url, { fetchImpl = (...a) => fetch(...a), name = 'Game Night Arcade', minGapMs = 3000 } = {}) {
  const configured = isWebhook(url);
  let last = 0;
  async function send(text, { force = false } = {}) {
    if (!configured) return { ok: false, configured: false };
    if (!force && Date.now() - last < minGapMs) return { ok: false, configured: true, throttled: true };
    last = Date.now();
    try {
      const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000),
        // No @everyone, @here or role pings, whatever the text says.
        body: JSON.stringify({ username: name, content: String(text).slice(0, 1900), allowed_mentions: { parse: [] } }) });
      return { ok: r.ok, configured: true, status: r.status };
    } catch { return { ok: false, configured: true, error: 'network' } }
  }
  return { configured, send };
}

// Crash detection: a marker file exists while the server runs and is removed on a clean shutdown.
// If it is still there at the next start, the last run ended without shutting down.
function startRun(file) { let unclean = false; try { unclean = fs.existsSync(file) } catch { } try { fs.writeFileSync(file, String(Date.now())) } catch { } return { unclean } }
function endRun(file) { try { fs.unlinkSync(file) } catch { } }

// "3 min", "2 h 5 min"
function duration(ms) { const m = Math.max(1, Math.round(ms / 60e3)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '') }

module.exports = { isWebhook, create, startRun, endRun, duration };
