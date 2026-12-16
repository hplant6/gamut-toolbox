// mic — voice mode's ears on the page side: opens the microphone once, reports a live level
// for the visualizer, and records one utterance at a time, deciding by loudness when you've
// finished. Transcription happens in main (src/voice/asr.js).
//
// End of speech, tuned the way vaporTV's listening was (and kept as plain numbers here):
//   • the first ~0.4 s of each listen measures the room (30th percentile of block loudness)
//   • speech starts when a block is ROOM+10 dB (and above −52 dBFS)
//   • it ends after END_SILENCE_MS below ROOM+6 dB, or MAX_MS in total
//   • nothing said within NO_SPEECH_MS → resolves null (the caller just listens again)
// Chromium's echo cancellation, noise suppression and auto gain are on.
//
// Manual mode (listen({ manual: true, onSegment })) records until you tap — pauses, however
// long, end nothing, and nor does time: only the tap does. It keeps every block from the first speech on; the recording is only
// split into pieces (for the transcriber, which wants short clips) at a pause, so each cut
// lands in silence and no word is dropped. Between pieces it keeps the last second, and any
// block louder than ROOM+6 dB (not +10) counts as speech, so a soft restart after a pause is
// kept too. The room level only ever adapts downward (it may have been measured while you
// were already talking). finishNow() resolves { tail } with the piece in progress (or null),
// cancel() resolves null, and clear() throws away the piece in progress and keeps listening.

const RATE = 16000;
const CALIBRATE_MS = 400;
const START_DB = 10, KEEP_DB = 6, FLOOR_DBFS = -52;
const END_SILENCE_MS = 1200;
const MAX_MS = 45000;
const NO_SPEECH_MS = 20000;
const PRE_ROLL_MS = 300;   // keep a little audio from before speech was detected (first syllable)
const MANUAL_PREROLL_MS = 1000;         // manual mode: quiet kept before a piece's first speech
const PIECE_SOFT_MS = 20000;            // manual mode: a long piece is cut at its next quiet block…
const PIECE_HARD_MS = 28000;            // …or here regardless (the transcriber takes ≤ 60 s)

const dbfs = (block) => {
  let sum = 0;
  for (let i = 0; i < block.length; i++) sum += block[i] * block[i];
  return 10 * Math.log10(sum / block.length + 1e-12);
};

// ── Which microphone ───────────────────────────────────────────────
// The one picked in Settings → Voice, kept on this computer, or whatever the system's default is.
// It's kept by name too: an id can change when a mic is plugged in again. A picked mic that isn't
// there falls back to the default until it's back.
const MIC_KEY = 'cathode-mic';
const open_ = new Set();   // mics open now: each moves along when the pick or the devices change

const micName = (label) => String(label || '').replace(/^(Default|Communications) - /, '').replace(/ \([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '')
  .replace(/\((\d+- )/, '(').replace(/\s+\)/g, ')').trim();
function pickedMic() { try { return JSON.parse(localStorage.getItem(MIC_KEY)) || null; } catch (_) { return null; } }
function pickMic(mic) {   // { id, name }, or null for the system's default
  try { mic ? localStorage.setItem(MIC_KEY, JSON.stringify({ id: mic.id, name: mic.name })) : localStorage.removeItem(MIC_KEY); } catch (_) {}
  open_.forEach(fn => fn());
}
// → { mics: [{ id, name }], system: the default's name, use: the one to open ({ id: '' } = the default), missing: the pick isn't here }
async function listMics() {
  const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
  const mics = all.filter(d => d.deviceId !== 'default' && d.deviceId !== 'communications').map(d => ({ id: d.deviceId, name: micName(d.label) || 'Microphone' }));
  const def = all.find(d => d.deviceId === 'default');
  const system = def ? micName(def.label) : mics.length ? mics[0].name : '';
  const want = pickedMic();
  const found = want && (mics.find(m => m.id === want.id) || mics.find(m => m.name === want.name));
  return { mics, system, picked: want, use: found || { id: '', name: system }, missing: !!want && !found };
}

let changeTimer = 0;
function watchDevices() {
  if (watchDevices.on) return;
  watchDevices.on = true;
  navigator.mediaDevices.addEventListener('devicechange', () => {   // comes in bursts
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => open_.forEach(fn => fn()), 400);
  });
}

const stopStream = (s) => { try { s && s.getTracks().forEach(t => t.stop()); } catch (_) {} };

// onDevice({ name, missing }): the mic in use, on opening and whenever it changes (name '' = none).
function createMic({ onLevel = () => {}, onDevice = () => {} } = {}) {
  let ctx = null, stream = null, node = null, source = null, analyser = null;
  let listening = null;   // the current listen: { blocks, ... }
  let muted = false;
  let piece = 0;          // counts the phrases, so a look at one (peek) can be told from the next
  let gen = 0;            // bumps on close(): an opening still on its way then lets go of its mic
  let opening = null, using = '';

  async function capture() {
    const { use, missing } = await listMics();
    const audio = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    const get = (more) => navigator.mediaDevices.getUserMedia({ audio: { ...audio, ...more } });
    if (!use.id) return { s: await get(), key: 'default ' + use.name, name: use.name, missing };
    try { return { s: await get({ deviceId: { exact: use.id } }), key: use.id, name: use.name, missing }; }
    catch (e) {   // gone or taken since it was listed
      const { system } = await listMics();
      return { s: await get(), key: 'default ' + system, name: system, missing: true };
    }
  }
  function attach(got) {
    const old = stream, was = source;
    stream = got.s; using = got.key;
    source = ctx.createMediaStreamSource(stream);
    source.connect(node);   // not connected onward: nothing is played back
    source.connect(analyser);
    try { was && was.disconnect(); } catch (_) {}
    stopStream(old);
    stream.getTracks().forEach(t => { t.onended = () => { if (stream === got.s) { using = ''; follow(); } }; });
    if (listening) { listening.room = null; listening.cal = []; listening.elapsed = 0; }   // another mic, another room level
    onDevice({ name: got.name || micName(stream.getAudioTracks()[0]?.label), missing: got.missing });
  }

  // One at a time, however often it's asked for; closed meanwhile, it rejects and leaves nothing open.
  function open() {
    if (ctx) return Promise.resolve();
    if (opening) return opening;
    const mine = gen;
    const p = (async () => {
      const got = await capture();
      let c = null;
      try {
        if (mine !== gen) throw new Error('closed');
        c = new AudioContext({ sampleRate: RATE });
        await c.audioWorklet.addModule(new URL('./voice/mic-worklet.js', document.baseURI).href);
        if (mine !== gen) throw new Error('closed');
      } catch (e) { stopStream(got.s); try { c && c.close(); } catch (_) {} throw e; }
      ctx = c;
      node = new AudioWorkletNode(ctx, 'gamut-mic-tap');
      node.port.onmessage = (e) => onBlock(e.data);
      analyser = ctx.createAnalyser();   // the 3D visualizer's ears (src/voice/viz3d.js)
      analyser.fftSize = 1024; analyser.smoothingTimeConstant = 0.6;
      attach(got);
      watchDevices();
      open_.add(follow);
      follow();   // picked another while this one opened
    })().finally(() => { if (opening === p) opening = null; });
    return (opening = p);
  }

  // The pick or the devices changed: move to the right mic, if it isn't this one already.
  let following = false, again = false;
  async function follow() {
    if (!ctx) return;
    if (following) { again = true; return; }
    following = true;
    const mine = gen;
    try {
      do {
        again = false;
        const { use, missing } = await listMics();
        if (mine !== gen) break;
        if ((use.id || 'default ' + use.name) === using) { onDevice({ name: use.name, missing }); continue; }
        const got = await capture();
        if (mine !== gen) { stopStream(got.s); break; }
        attach(got);
      } while (again);
    } catch (e) {
      if (mine === gen) { using = ''; onDevice({ name: '', missing: true }); }   // none to open: tried again when one's plugged in
    } finally {
      following = false;
      if (mine !== gen && ctx) follow();
    }
  }

  function close() {
    gen++;
    opening = null;
    open_.delete(follow);
    cancel();
    try { source && source.disconnect(); } catch (_) {}
    try { node && node.disconnect(); } catch (_) {}
    try { analyser && analyser.disconnect(); } catch (_) {}
    stopStream(stream);
    try { ctx && ctx.close(); } catch (_) {}
    ctx = stream = node = source = analyser = null;
    using = '';
    onLevel(0);
  }

  function onBlock(block) {
    const db = dbfs(block);
    // Visualizer level: −45…−15 dBFS → 0…1 with a square-root curve (the Companion app's mapping).
    onLevel(muted || !listening ? 0 : Math.sqrt(Math.min(1, Math.max(0, (db + 45) / 30))));
    const L = listening;
    if (!L || muted) return;
    const ms = (block.length / RATE) * 1000;
    L.elapsed += ms;
    L.blocks.push(block);
    if (L.elapsed <= CALIBRATE_MS) { L.cal.push(db); return; }
    if (L.room == null) {
      const s = L.cal.slice().sort((a, b) => a - b);
      L.room = s.length ? s[Math.floor(s.length * 0.3)] : -60;
    }
    if (L.manual) return manualBlock(L, db, ms);
    if (!L.speaking) {
      if (db > L.room + START_DB && db > FLOOR_DBFS) {
        L.speaking = true;
        L.silence = 0;
        const keep = Math.ceil(PRE_ROLL_MS / ms) + 1;   // pre-roll: drop everything before it
        L.blocks = L.blocks.slice(-keep);
        L.onStart && L.onStart();
      } else {
        // not talking yet: keep only the pre-roll window
        if (L.blocks.length > 20) L.blocks.splice(0, L.blocks.length - 20);
        if (L.elapsed > NO_SPEECH_MS) finish(null);
      }
      return;
    }
    L.silence = db < L.room + KEEP_DB ? L.silence + ms : 0;
    L.spoken += ms;
    if (L.silence >= END_SILENCE_MS || L.spoken >= MAX_MS) finish(samples(L));
  }

  // Tap to send: record until the tap. The block is already in L.blocks.
  function manualBlock(L, db, ms) {
    // The room level can't be louder than a quiet room (−50 dBFS with noise suppression on):
    // calibrated while you were already talking it would be, and then your voice would never
    // count as speech. Below that, it follows the room down.
    L.room = Math.max(Math.min(L.room, db, -50), -75);
    const loud = db > L.room + KEEP_DB && db > FLOOR_DBFS;
    if (loud) {
      if (!L.speaking) { L.speaking = true; L.onStart && L.onStart(); }
      L.silence = 0;
    } else if (L.speaking) L.silence += ms;
    if (L.speaking) L.spoken += ms;
    if (!L.speaking) {
      // Nothing in this piece yet — keep the last second of quiet, as lead-in.
      const keep = Math.ceil(MANUAL_PREROLL_MS / ms);
      if (L.blocks.length > keep) L.blocks.splice(0, L.blocks.length - keep);
    } else if (L.silence >= END_SILENCE_MS || (L.spoken >= PIECE_SOFT_MS && !loud) || L.spoken >= PIECE_HARD_MS) {
      // A pause (or a long stretch): hand this piece over and start the next. The cut is in
      // the quiet, and the next piece starts from here — the listen itself goes on.
      const seg = samples(L);
      L.blocks = []; L.speaking = false; L.silence = 0; L.spoken = 0; piece++;
      try { L.onSegment && L.onSegment(seg); } catch (_) {}
    }
  }

  function samples(L) {
    const n = L.blocks.reduce((a, b) => a + b.length, 0);
    const out = new Float32Array(n);
    let o = 0;
    for (const b of L.blocks) { out.set(b, o); o += b.length; }
    return out;
  }

  function finish(result) {
    const L = listening;
    if (!L) return;
    listening = null;
    onLevel(0);
    L.resolve(result);
  }

  // Record one utterance. Resolves a Float32Array of 16 kHz samples, or null when nothing
  // was said (or the listen was cancelled). onStart fires when speech is first detected.
  async function listen({ onStart, manual = false, onSegment } = {}) {
    const mine = gen;
    try { await open(); if (mine === gen && ctx.state === 'suspended') await ctx.resume(); }
    catch (e) { if (mine === gen) throw e; }
    if (mine !== gen) return null;   // closed meanwhile
    cancel();
    piece++;
    return new Promise((resolve) => {
      listening = { blocks: [], cal: [], room: null, elapsed: 0, spoken: 0, silence: 0, speaking: false, onStart, manual, onSegment, resolve };
    });
  }

  // "Send now": stop listening and hand over what's been said so far (if anything).
  function finishNow() {
    const L = listening;
    if (!L) return;
    const tail = L.speaking ? samples(L) : null;
    finish(L.manual ? { tail } : tail);
  }
  // Manual mode: drop the phrase in progress, keep listening.
  function clear() {
    const L = listening;
    if (!L) return;
    L.blocks = []; L.speaking = false; L.silence = 0; L.spoken = 0; piece++;
  }
  // What's been said of the phrase in progress, while it's still being said (null: nothing is).
  function peek() { const L = listening; return L && L.speaking && !muted ? { piece, samples: samples(L) } : null; }
  function cancel() { finish(null); }
  function setMuted(v) { muted = !!v; if (muted) onLevel(0); }

  return { analyser: () => (analyser ? { node: analyser, sampleRate: RATE } : null), open, close, listen, finishNow, cancel, clear, peek, piece: () => piece, setMuted, isMuted: () => muted, isListening: () => !!listening, heardSpeech: () => !!(listening && listening.speaking) };
}

module.exports = { createMic, RATE, listMics, pickMic };
