// speech-queue — what Gamut says, in what order. Renderer side; synthesis happens in main
// (src/voice/tts.js) and playback is injected, so this is plain logic (and unit-tested).
//
// • One voice at a time. Urgent items (an approval request) go ahead of everything not yet
//   playing; otherwise first come, first said.
// • The next item is synthesized while the current one plays, so there's no gap.
// • Bounded: past MAX_QUEUED the oldest non-urgent item is dropped — a burst of finished
//   chats shouldn't leave you listening for a minute.
// • An identical line already waiting (same key + text) isn't queued twice.

const MAX_QUEUED = 6;

function createSpeechQueue({ synth, play, release = () => {}, onState = () => {}, onError = () => {} }) {
  const queue = [];          // waiting: { text, sid, speed, urgent, key, file? (Promise) }
  let current = null;        // { item, handle }
  let muted = false;
  let volume = 1;
  let gen = 0;               // bumps on clear() — late synth results from before are dropped

  const speaking = () => !!current;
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
    if (myGen !== gen || !current || current.item !== item) { if (file) release(file); return; }
    if (!file) { current = null; pump(); return; }
    prefetch(queue[0]);   // get the next one ready while this one plays
    let handle;
    try { handle = play(file, volume); } catch (err) { onError(err, item); release(file); current = null; pump(); return; }
    current.handle = handle;
    try { await handle.done; } catch (_) {}
    release(file);
    if (current && current.item === item) current = null;
    pump();
  }

  function say({ text, sid, speed = 1, urgent = false, key = '' } = {}) {
    text = String(text || '').trim();
    if (!text || muted) return false;
    if (queue.some(q => q.key === key && q.text === text) || (current && current.item.key === key && current.item.text === text)) return false;
    const item = { text, sid, speed, urgent: !!urgent, key };
    if (item.urgent) {
      const at = queue.findIndex(q => !q.urgent);
      queue.splice(at < 0 ? queue.length : at, 0, item);
    } else {
      queue.push(item);
    }
    while (queue.length > MAX_QUEUED) {
      const drop = queue.findIndex(q => !q.urgent);
      queue.splice(drop < 0 ? 0 : drop, 1);
    }
    pump();
    return true;
  }

  function skip() {
    if (current && current.handle) { try { current.handle.stop(); } catch (_) {} }
  }

  function clear() {
    gen++;
    queue.length = 0;
    const c = current;
    current = null;
    if (c && c.handle) { try { c.handle.stop(); } catch (_) {} }
    notify();
  }

  function setMuted(v) { muted = !!v; if (muted) clear(); }
  function setVolume(v) { volume = Math.max(0, Math.min(1, +v || 0)); if (current && current.handle && current.handle.setVolume) current.handle.setVolume(volume); }

  return { say, skip, clear, setMuted, setVolume, isMuted: () => muted, speaking, size: () => queue.length };
}

module.exports = { createSpeechQueue, MAX_QUEUED };
