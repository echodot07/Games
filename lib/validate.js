'use strict';
// Small request validation and rate limiting helpers (no extra dependencies).
//
// shape(body, { name: V.str(3, 24), open: V.bool(), size: V.int(4, 64) }) → { ok, value } or { error }.
const V = {
  str: (min = 0, max = 200, re) => (v, k) => {
    if (typeof v !== 'string') return { error: k + ' must be text.' };
    const s = v.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
    if (s.length < min || s.length > max) return { error: k + ' needs ' + min + ' to ' + max + ' characters.' };
    if (re && !re.test(s)) return { error: k + ' has characters that are not allowed.' };
    return { value: s };
  },
  int: (min, max) => (v, k) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? { value: n } : { error: k + ' must be a whole number from ' + min + ' to ' + max + '.' } },
  bool: () => v => ({ value: !!v }),
  oneOf: list => (v, k) => list.includes(v) ? { value: v } : { error: k + ' must be one of: ' + list.join(', ') + '.' },
  id: () => (v, k) => typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? { value: v } : { error: 'Invalid ' + k + '.' },
  opt: f => (v, k) => v === undefined || v === null || v === '' ? { value: undefined } : f(v, k),
};
function shape(body, spec) {
  const out = {};
  body = body && typeof body === 'object' ? body : {};
  for (const [k, f] of Object.entries(spec)) {
    const r = f(body[k], k);
    if (r.error) return { error: r.error };
    if (r.value !== undefined) out[k] = r.value;
  }
  return { ok: true, value: out };
}
// Escapes text for safe use inside HTML (server-rendered strings and tests).
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Sliding-window limiter: allow(key) is false once `max` calls happen within `ms`.
function limiter(max, ms) {
  const hits = new Map();
  const allow = (key, now = Date.now()) => {
    const list = (hits.get(key) || []).filter(t => now - t < ms);
    if (list.length >= max) { hits.set(key, list); return false }
    list.push(now); hits.set(key, list); return true;
  };
  // Forget idle keys now and then so the map can't grow without bound.
  const sweep = setInterval(() => { const now = Date.now(); for (const [k, l] of hits) if (!l.some(t => now - t < ms)) hits.delete(k) }, Math.max(ms, 60e3));
  if (sweep.unref) sweep.unref();
  return { allow };
}

module.exports = { V, shape, esc, limiter };
