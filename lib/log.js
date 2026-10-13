'use strict';
// Structured logs: one JSON object per line. Keys that look like secrets are replaced before printing.
const SECRET = /secret|token|password|cookie|authorization|sid|key$/i;
function scrub(v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 4) return typeof v === 'string' && /^(sk|whsec|rk)_/.test(v) ? '[redacted]' : v;
  const out = Array.isArray(v) ? [] : {};
  for (const [k, x] of Object.entries(v)) out[k] = SECRET.test(k) ? '[redacted]' : scrub(x, depth + 1);
  return out;
}
function write(level, msg, data) { const line = JSON.stringify(Object.assign({ t: new Date().toISOString(), level, msg }, scrub(data || {}))); (level === 'error' ? console.error : console.log)(line) }
module.exports = { info: (m, d) => write('info', m, d), warn: (m, d) => write('warn', m, d), error: (m, d) => write('error', m, d), scrub };
