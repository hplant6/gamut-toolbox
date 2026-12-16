// speech-queue — what Gamut says, in what order. Renderer side; synthesis happens in main
// (src/voice/tts.js) and playback is injected, so this is plain logic (and unit-tested).
//
// • One voice at a time. Urgent items (an approval request) go ahead of everything not yet
//   playing; otherwise first come, first said.
// • The next item is synthesized while the current one plays, so there's no gap.
// • Bounded: past MAX_QUEUED the oldest non-urgent item is dropped — a burst of finished
//   chats shouldn't leave you listening for a minute.
// • An identical line already waiting (same key + text) isn't queued twice.
// • Each item may carry onDone(played: boolean) — called once, whether it was said, skipped,
//   dropped or failed (voice mode waits on it before listening again).

const MAX_QUEUED = 6;

function createSpeechQueue({ synth, play, release = () => {}, onState = () => {}, onError = () => {} }) {
  const queue = [];          // waiting: { text, sid, robot, speed, urgent, key, file? (Promise) }
  let current = null;        // { item, handle }
  let muted = false;
  let volume = 1;
  let gen = 0;               // bumps on clear() — late synth results from before are dropped

  const speaking = () => !!current;
  const done = (item, played) => { if (item && item.onDone && !item.doneCalled) { item.doneCalled = true; try { item.onDone(played); } catch (_) {} } };
  const notify = () => { try { onState({ speaking: speaking(), queued: queue.length }); } catch (_) {} };

  function prefetch(item) {
    if (!item || item.file) return;
    item.file = Promise.resolve().then(() => synth(item)).catch(err => { onError(err, item); return null; });
  }

  async function pump() {
    if (current || !queue.length) { notify(); return; }
    const item = queue.shift();
    const myGen = gen;
    current = { item, handle: null };
    notify();
    prefetch(item);
    const file = await item.file;
    if (myGen !== gen || !current || current.item !== item) { if (file) release(file); done(item, false); return; }
    if (!file) { current = null; done(item, false); pump(); return; }
    prefetch(queue[0]);   // get the next one ready while this one plays
    let handle;
    try { handle = play(file, volume, item.text); } catch (err) { onError(err, item); release(file); current = null; done(item, false); pump(); return; }
    current.handle = handle;
    try { await handle.done; } catch (_) {}
    release(file);
    done(item, true);
    if (current && current.item === item) current = null;
    pump();
  }

  function say({ text, sid, robot, speed = 1, urgent = false, key = '', onDone } = {}) {
    text = String(text || '').trim();
    const refuse = () => { if (onDone) try { onDone(false); } catch (_) {} return false; };
    if (!text || muted) return refuse();
    if (queue.some(q => q.key === key && q.text === text) || (current && current.item.key === key && current.item.text === text)) return refuse();
    const item = { text, sid, robot, speed, urgent: !!urgent, key, onDone };
    if (item.urgent) {
      const at = queue.findIndex(q => !q.urgent);
      queue.splice(at < 0 ? queue.length : at, 0, item);
    } else {
      queue.push(item);
    }
    while (queue.length > MAX_QUEUED) {
      const drop = queue.findIndex(q => !q.urgent);
      done(queue.splice(drop < 0 ? 0 : drop, 1)[0], false);
    }
    pump();
    return true;
  }

  function skip() {
    if (current && current.handle) { try { current.handle.stop(); } catch (_) {} }
  }

  function clear() {
    gen++;
    const dropped = queue.splice(0);
    const c = current;
    current = null;
    if (c && c.handle) { try { c.handle.stop(); } catch (_) {} }
    if (c) done(c.item, false);
    dropped.forEach(it => done(it, false));
    notify();
  }

  function setMuted(v) { muted = !!v; if (muted) clear(); }
  function setVolume(v) { volume = Math.max(0, Math.min(1, +v || 0)); if (current && current.handle && current.handle.setVolume) current.handle.setVolume(volume); }

  return { say, skip, clear, setMuted, setVolume, isMuted: () => muted, speaking, size: () => queue.length };
}

module.exports = { createSpeechQueue, MAX_QUEUED };
