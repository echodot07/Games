'use strict';
// Persistence for the arcade's JSON data files.
// Writes are debounced, go to a temp file first and are renamed into place, so a crash or
// power cut mid-write never leaves a half-written file. Every store is flushed on shutdown.
// Money and rewards also go to an append-only ledger (one JSON line per change) that is never rewritten.
const fs = require('fs');
const path = require('path');

const stores = new Set();

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
function writeAtomic(file, text) { const tmp = file + '.tmp'; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file) }

// A JSON file loaded into memory. `data` is the live object; call save() after changing it.
function open(file, defaults = {}, delay = 500) {
  const loaded = readJson(file);
  const s = {
    file,
    data: Object.assign(typeof defaults === 'function' ? defaults() : JSON.parse(JSON.stringify(defaults)), loaded || {}),
    timer: null,
    dirty: false,
    save() {
      s.dirty = true;
      if (s.timer) return;
      s.timer = setTimeout(() => { s.timer = null; s.flush() }, delay);
    },
    flush() {
      clearTimeout(s.timer); s.timer = null;
      if (!s.dirty) return;
      s.dirty = false;
      try { writeAtomic(file, JSON.stringify(s.data)) } catch (e) { s.dirty = true; console.error('Could not save ' + path.basename(file) + ':', e.message) }
    },
  };
  stores.add(s);
  return s;
}
function flushAll() { for (const s of stores) s.flush() }

// Append-only ledger. Each entry: { at, uid, kind, delta, balance, ref, ... }.
function ledger(file) {
  return {
    file,
    append(entry) {
      const line = JSON.stringify(Object.assign({ at: Date.now() }, entry)) + '\n';
      try { fs.appendFileSync(file, line) } catch (e) { console.error('Ledger write failed:', e.message) }
    },
    // Read back (newest last). Used by admin tools; fine for the sizes this arcade has.
    read(filter, limit = 500) {
      let lines = [];
      try { lines = fs.readFileSync(file, 'utf8').split('\n') } catch { return [] }
      const out = [];
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        if (!lines[i]) continue;
        let e; try { e = JSON.parse(lines[i]) } catch { continue }
        if (!filter || filter(e)) out.push(e);
      }
      return out.reverse();
    },
  };
}

// Daily copies of the data files, kept for two weeks.
function backup(dataDir, files, keep = 14) {
  const dir = path.join(dataDir, 'backups'), day = new Date().toISOString().slice(0, 10), target = path.join(dir, day);
  try {
    if (fs.existsSync(target)) return false;
    fs.mkdirSync(target, { recursive: true });
    for (const f of files) { const src = path.join(dataDir, f); if (fs.existsSync(src)) fs.copyFileSync(src, path.join(target, f)) }
    const days = fs.readdirSync(dir).filter(d => /^\d{4}-\d\d-\d\d$/.test(d)).sort();
    while (days.length > keep) fs.rmSync(path.join(dir, days.shift()), { recursive: true, force: true });
    return true;
  } catch (e) { console.error('Backup failed:', e.message); return false }
}

module.exports = { open, flushAll, ledger, backup, readJson, writeAtomic };
