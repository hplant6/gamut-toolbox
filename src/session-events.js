// session-events — one place that says "a chat changed state".
//
// Chat sessions move between working / finished / needs-approval / error in several
// places in renderer.js. Rather than have every consumer (project tab dots now, voice
// announcements later) hook each of those spots, they all call changed() and consumers
// subscribe here. Notifications are coalesced to one per animation frame, since a
// streaming turn can flip state many times in a burst.

const listeners = new Set();
let queued = false;

function flush() {
  queued = false;
  for (const fn of listeners) { try { fn(); } catch (e) { console.error('[session-events]', e); } }
}

function changed() {
  if (queued) return;
  queued = true;
  (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : setTimeout)(flush);
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// The roll-up state of a group of sessions, most urgent first:
// needs (approval pending) > error > working > done (unseen reply) > idle.
function rollup(sessions) {
  let working = false, done = false, error = false;
  for (const s of sessions) {
    if (s._alert === 'permission') return 'needs';
    if (s._alert === 'error' || s.status === 'error') error = true;
    if (s.status === 'thinking') working = true;
    if (s._alert === 'message') done = true;
  }
  return error ? 'error' : working ? 'working' : done ? 'done' : 'idle';
}

module.exports = { changed, subscribe, rollup };
