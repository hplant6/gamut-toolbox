'use strict';
// Gamut ↔ Cued, the to-do list the Claude Companion phone app keeps (Personal / Work).
//
// The list lives on the relay; the Companion's PC agent passes it through on its link server
// (/gamut/cued, same port and token as companion-link.js). This keeps a copy in memory and in
// a cache file, long-polls for changes, and sends edits up. Edits made while the agent or the
// relay is out of reach wait in `pending` and go up later. Newest edit wins, as on the phone.
//
// An item (times are unix seconds):
//   { id (lowercase uuid), updated, title, notes, category: 'personal'|'work', folder, host,
//     created, status: 'cued'|'building'|'done', session, source, order (lowest first), doneAt }
//
// Plain Node (no Electron), so it can be tested on its own:
//   startCuedSync({ readLinkFile, cachePath, onChange, log }) → { list, status, change, stop }
//     readLinkFile: async () => ({ port, token }) | null
//     onChange:     (items, status) => void   — after every change, local or remote
//     change(c):    c = an item (all fields) or { id, deleted: true }; `updated` is set here

const fs = require('fs');

function startCuedSync({ readLinkFile, cachePath, onChange = () => {}, log = () => {} }) {
  let link = null, stopped = false, wake = null, pushing = null, pushAgain = false;
  let rev = 0;
  let status = 'connecting';       // connecting | live | offline | nolink
  const items = new Map();          // id → item
  const pending = new Map();        // id → the change still to send

  try {
    const c = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    rev = c.rev || 0;
    for (const it of c.items || []) items.set(it.id, it);
    for (const ch of c.pending || []) pending.set(ch.id, ch);
  } catch (_) {}

  const now = () => Date.now() / 1000;
  const list = () => [...items.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  let saveTimer = 0;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const tmp = cachePath + '.tmp';
      try {
        fs.writeFileSync(tmp, JSON.stringify({ rev, items: [...items.values()], pending: [...pending.values()] }));
        fs.renameSync(tmp, cachePath);
      } catch (e) { log('cache write failed: ' + e.message); }
    }, 200);
  }
  function changed() { save(); try { onChange(list(), status); } catch (_) {} }
  function setStatus(s) { if (s !== status) { status = s; changed(); } }

  async function call(method, path, body, timeoutMs = 15000) {
    if (!link) throw new Error('not linked');
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(`http://127.0.0.1:${link.port}${path}`, {
        method, signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', 'X-Companion-Token': link.token },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { const e = new Error(j.error || `HTTP ${res.status}`); e.status = res.status; throw e; }
      return j;
    } finally { clearTimeout(t); }
  }

  /** Fold relay items in. A pending edit newer than the relay's copy stays (it's on its way up). */
  function merge(incoming, reset) {
    if (reset) {
      const ids = new Set(incoming.map(w => w.id));
      for (const id of [...items.keys()]) if (!ids.has(id) && !pending.has(id)) items.delete(id);
    }
    for (const w of incoming) {
      const p = pending.get(w.id);
      if (p) {
        if (p.updated > w.updated) continue;
        pending.delete(w.id);
      }
      if (w.deleted) items.delete(w.id);
      else { const { rev: _r, ...it } = w; items.set(w.id, it); }
    }
  }

  async function push() {
    if (pushing) { pushAgain = true; return pushing; }
    pushing = (async () => {
      do {
        pushAgain = false;
        const batch = [...pending.values()].slice(0, 200);
        if (!batch.length || !link) break;
        try {
          const r = await call('POST', '/gamut/cued', { changes: batch });
          merge(r.items || [], false);
          changed();
        } catch (e) {
          if (e.status === 400) {        // the relay refused the batch: drop it rather than retry forever
            log('cued change refused: ' + e.message);
            for (const c of batch) pending.delete(c.id);
            changed();
          }
          break;
        }
        if (pending.size) pushAgain = true;
      } while (pushAgain);
    })();
    try { await pushing; } finally { pushing = null; }
  }

  async function loop() {
    let backoff = 2;
    while (!stopped) {
      try {
        if (!link) {
          link = await readLinkFile();
          if (!link || !link.port || !link.token) { link = null; setStatus('nolink'); await nap(15000); continue; }
        }
        await push();
        const r = await call('GET', `/gamut/cued?since=${rev}&wait=20`, undefined, 40000);
        if (stopped) break;
        const news = (r.items || []).length > 0 || !!r.reset;
        merge(r.items || [], !!r.reset);
        rev = r.rev || rev;
        if (news || status !== 'live') { status = 'live'; changed(); }
        backoff = 2;
      } catch (e) {
        if (stopped) break;
        if (e.status === 401) link = null;      // the agent restarted with a new token
        else if (!e.status) link = null;        // agent gone: re-read link.json next time
        setStatus('offline');
        await nap(backoff * 1000);
        backoff = Math.min(backoff * 2, 60);
      }
    }
  }

  function nap(ms) {
    return new Promise(resolve => {
      const t = setTimeout(done, ms);
      function done() { clearTimeout(t); wake = null; resolve(); }
      wake = done;
    });
  }

  loop();

  return {
    list,
    status: () => status,
    /** Apply edits here at once and queue them for the relay. Returns the new list. */
    change(changes) {
      const t = now();
      for (const c of [].concat(changes || [])) {
        if (!c || typeof c.id !== 'string' || !c.id) continue;
        const id = c.id.toLowerCase();
        if (c.deleted) {
          items.delete(id);
          pending.set(id, { id, updated: t, deleted: true });
        } else {
          const cur = items.get(id) || {};
          const it = { ...cur, ...c, id, updated: t };
          if (!it.created) it.created = t;
          if (it.status === 'done' && cur.status !== 'done') it.doneAt = t;
          if (it.status !== 'done') delete it.doneAt;
          if (typeof it.title !== 'string' || !it.title.trim()) continue;
          items.set(id, it);
          pending.set(id, it);
        }
      }
      changed();
      push().catch(() => {});
      return list();
    },
    /** Try again now (the panel opened, or the window came back into focus). */
    poke() { if (wake) wake(); },
    stop() { stopped = true; if (wake) wake(); },
  };
}

module.exports = { startCuedSync };
