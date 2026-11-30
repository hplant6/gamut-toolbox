'use strict';
// Gamut ↔ Claude Companion (the phone app).
//
// The Companion's PC agent runs a small server on localhost and writes its port and a token
// to ~/.config/claude-companion/link.json (inside WSL on Windows — Windows reaches WSL's
// localhost — or in the home folder on a Mac). Gamut reads that file, tells the agent which
// Claude sessions its chats are running, and long-polls for the phone's commands for them:
// a message, Stop, Approve / Deny. It also reports its permission prompts, so the phone can
// show them and push. When the agent isn't there, this quietly retries.
//
// Plain Node (no Electron), so it can be tested on its own:
//   startCompanionLink({ readLinkFile, getSessions, getDesk, onCommand, log }) → { event, refresh, stop }
//     readLinkFile: async () => ({ port, token }) | null
//     getSessions:  () => [{ id: <Claude session id>, cwd, title }]
//     getDesk:      async () => ({ project: { id, name, dir, branch }, servers: [{ name, role, port, up }],
//                                  projects: [{ id, name, dir }] })   — what the phone's desktop card shows
//     onCommand:    async ({ seq, kind, data }) => ({ ok, error, session, extra })
//                   (session: a chat it started; extra: { loop, note } after a hand-off)

const sleep = ms => new Promise(r => setTimeout(r, ms));

function startCompanionLink({ readLinkFile, getSessions, getDesk = async () => null, onCommand, log = () => {} }) {
  let link = null, stopped = false, backoff = 1, wake = null;

  async function call(method, path, body, timeoutMs = 10000) {
    if (!link) throw new Error('not linked');
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(`http://127.0.0.1:${link.port}${path}`, {
        method, signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', 'X-Companion-Token': link.token },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally { clearTimeout(t); }
  }

  async function hello() {
    let desk = null;
    try { desk = await getDesk(); } catch (_) {}
    return call('POST', '/gamut/hello', { sessions: getSessions(), ...(desk ? { desk } : {}) });
  }

  async function loop() {
    while (!stopped) {
      try {
        if (!link) {
          link = await readLinkFile();
          if (!link || !link.port || !link.token) { link = null; await nap(15000); continue; }
          await hello();
          log(`linked to the Companion agent on :${link.port}`);
        } else {
          await hello();
        }
        const r = await call('GET', '/gamut/next?wait=20', undefined, 30000);
        for (const c of (r && r.commands) || []) {
          let res;
          try { res = (await onCommand(c)) || { ok: true }; }
          catch (e) { res = { ok: false, error: e.message || String(e) }; }
          await call('POST', '/gamut/done', { seq: c.seq, ok: !!res.ok, error: res.error || null, session: res.session || null, extra: res.extra || null }).catch(() => {});
        }
        backoff = 1;
      } catch (e) {
        if (stopped) break;
        if (link) log(`link lost (${e.message}); retrying`);
        link = null;                       // re-read link.json: the agent may have restarted (new token)
        await nap(Math.min(30, backoff) * 1000);
        backoff = Math.min(backoff * 2, 30);
      }
    }
  }

  // a sleep that refresh() can cut short
  function nap(ms) {
    return new Promise(resolve => {
      const t = setTimeout(done, ms);
      function done() { clearTimeout(t); wake = null; resolve(); }
      wake = done;
    });
  }

  loop();

  return {
    /** Tell the phone something about one of our chats (a permission prompt, its answer). */
    event(kind, session, data = {}) {
      if (!link || !session) return;
      call('POST', '/gamut/event', { kind, session, data }).catch(() => {});
    },
    /** The chats changed (one opened or closed): tell the agent now, not on the next poll. */
    refresh() {
      if (link) hello().catch(() => {});
      else if (wake) wake();
    },
    stop() { stopped = true; if (wake) wake(); },
  };
}

module.exports = { startCompanionLink, sleep };
