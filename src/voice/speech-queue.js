// speech-queue — what Gamut says, in what order. Renderer side; synthesis happens in main
// (src/voice/tts.js) and playback is injected, so this is plain logic (and unit-tested).
//
// • One voice at a time. Urgent items (an approval request) go ahead of everything not yet
//   playing; otherwise first come, first said.
// • Each line is spoken in pieces — sentences, the first one kept short — and each piece is
//   synthesized while the one before it plays. Speech starts as soon as the first piece is
//   ready instead of after the whole paragraph (Kokoro: ~1.7 s for 50 words, ~0.5 s for 12).
// • Bounded: past MAX_QUEUED the oldest non-urgent line is dropped — a burst of finished
//   chats shouldn't leave you listening for a minute.
// • An identical line already waiting (same key + text) isn't queued twice.
// • Each line may carry onDone(played: boolean) — called once, whether it was said, skipped,
//   dropped or failed (voice mode waits on it before listening again). Skip skips the line,
//   not just the piece being said.

const MAX_QUEUED = 6;
const FIRST_MAX_WORDS = 14;   // past this the first piece is cut at a comma, so speech starts sooner
const TINY_WORDS = 4;         // pieces shorter than this ride with a neighbour ("e.g.", "Done.")

const words = (s) => (String(s).trim().match(/\S+/g) || []).length;

// A line → the pieces it's spoken in. Sentence ends need a space after them, so "3.5" and
// "v1.2" stay whole; tiny pieces join the next one (or the last one, at the end).
function splitSpeech(text) {
  const raw = String(text || '').trim().split(/(?<=[.!?…]["'”’)]*)\s+(?=\S)/).map(x => x.trim()).filter(Boolean);
  // "e.g." / "Dr." / an initial isn't the end of a sentence: glue it to what follows.
  const ABBR = /(?:\b(?:e\.g|i\.e|etc|vs|approx|mr|mrs|ms|dr|st|no|fig)|(?:^|\s)[A-Za-z])\.$/i;
  for (let i = raw.length - 2; i >= 0; i--) if (ABBR.test(raw[i])) raw.splice(i, 2, raw[i] + ' ' + raw[i + 1]);
  const out = [];
  let carry = '';
  for (const piece of raw) {
    const p = carry ? carry + ' ' + piece : piece;
    if (words(p) < TINY_WORDS) { carry = p; continue; }
    out.push(p); carry = '';
  }
  if (carry) { if (out.length) out[out.length - 1] += ' ' + carry; else out.push(carry); }
  // A long first sentence: cut at the first comma/semicolon/dash past 5 words, if what's
  // left is still a phrase of its own.
  if (out.length && words(out[0]) > FIRST_MAX_WORDS) {
    const re = /[,;:—–]\s+/g;
    let m;
    while ((m = re.exec(out[0]))) {
      const head = out[0].slice(0, m.index + 1).trim(), tail = out[0].slice(m.index + m[0].length).trim();
      if (words(head) >= 5 && words(tail) >= TINY_WORDS) { out.splice(0, 1, head, tail); break; }
    }
  }
  return out;
}

function createSpeechQueue({ synth, play, release = () => {}, onState = () => {}, onError = () => {} }) {
  const queue = [];          // lines waiting: { text, sid, robot, speed, urgent, key, onDone, parts: [{ text, file? (Promise) }] }
  let current = null;        // { line, handle }
  let muted = false;
  let volume = 1;
  let gen = 0;               // bumps on clear() — late synth results from before are dropped

  const speaking = () => !!current;
  const done = (line, played) => { if (line && line.onDone && !line.doneCalled) { line.doneCalled = true; try { line.onDone(played); } catch (_) {} } };
  const notify = () => { try { onState({ speaking: speaking(), queued: queue.length }); } catch (_) {} };

  function prefetch(line, part) {
    if (!line || !part || part.file) return;
    part.file = Promise.resolve().then(() => synth({ text: part.text, sid: line.sid, robot: line.robot, speed: line.speed, key: line.key, urgent: line.urgent }))
      .catch(err => { onError(err, line); return null; });
  }
  // Pieces synthesized ahead that will never play: give their files back.
  function releaseFrom(line, i) {
    for (const part of line.parts.slice(i)) if (part.file) part.file.then(f => { if (f) release(f); });
  }

  async function pump() {
    if (current || !queue.length) { notify(); return; }
    const line = queue.shift();
    const myGen = gen;
    current = { line, handle: null };
    notify();
    const stale = () => myGen !== gen || !current || current.line !== line;
    let played = false;
    for (let i = 0; i < line.parts.length; i++) {
      prefetch(line, line.parts[i]);
      const file = await line.parts[i].file;
      if (stale() || line.skipped) { if (file) release(file); releaseFrom(line, i + 1); if (stale()) { done(line, false); return; } break; }
      if (!file) continue;   // this piece failed (onError said why) — go on with the rest
      // Get the next piece ready while this one plays: the rest of this line, else the next line.
      if (i + 1 < line.parts.length) prefetch(line, line.parts[i + 1]);
      else if (queue[0]) prefetch(queue[0], queue[0].parts[0]);
      let handle;
      try { handle = play(file, volume, line.parts[i].text); } catch (err) { onError(err, line); release(file); continue; }
      current.handle = handle;
      try { await handle.done; } catch (_) {}
      release(file);
      played = true;
      if (stale()) { releaseFrom(line, i + 1); done(line, false); return; }
      current.handle = null;
      if (line.skipped) { releaseFrom(line, i + 1); break; }
    }
    done(line, played);
    if (current && current.line === line) current = null;
    pump();
  }

  function say({ text, sid, robot, speed = 1, urgent = false, key = '', onDone } = {}) {
    text = String(text || '').trim();
    const refuse = () => { if (onDone) try { onDone(false); } catch (_) {} return false; };
    if (!text || muted) return refuse();
    if (queue.some(q => q.key === key && q.text === text) || (current && current.line.key === key && current.line.text === text)) return refuse();
    const parts = splitSpeech(text).map(t => ({ text: t }));
    const line = { text, sid, robot, speed, urgent: !!urgent, key, onDone, parts: parts.length ? parts : [{ text }] };
    if (line.urgent) {
      const at = queue.findIndex(q => !q.urgent);
      queue.splice(at < 0 ? queue.length : at, 0, line);
    } else {
      queue.push(line);
    }
    while (queue.length > MAX_QUEUED) {
      const drop = queue.findIndex(q => !q.urgent);
      const gone = queue.splice(drop < 0 ? 0 : drop, 1)[0];
      releaseFrom(gone, 0);
      done(gone, false);
    }
    pump();
    return true;
  }

  // Skip what's being said — the whole line, not just the piece.
  function skip() {
    if (!current) return;
    current.line.skipped = true;
    if (current.handle) { try { current.handle.stop(); } catch (_) {} }
  }

  function clear() {
    gen++;
    const dropped = queue.splice(0);
    const c = current;
    current = null;
    if (c && c.handle) { try { c.handle.stop(); } catch (_) {} }
    if (c) done(c.line, false);
    dropped.forEach(l => { releaseFrom(l, 0); done(l, false); });
    notify();
  }

  function setMuted(v) { muted = !!v; if (muted) clear(); }
  function setVolume(v) { volume = Math.max(0, Math.min(1, +v || 0)); if (current && current.handle && current.handle.setVolume) current.handle.setVolume(volume); }

  return { say, skip, clear, setMuted, setVolume, isMuted: () => muted, speaking, size: () => queue.length };
}

module.exports = { createSpeechQueue, splitSpeech, MAX_QUEUED };
