// voice — renderer side of spoken updates: settings, the Voice panel, playback, and the
// announcer that turns chat events into spoken lines.
//
//   say(text, { voice, urgent, key })     queue a line (if spoken updates are on)
//   speak(text, { voice }) → Promise      say it now and wait (voice mode)
//   turnEnded / permission / errored      chat events → "mono: fixed the failing test…"
//   voiceFor(projectId) / setProjectVoice  each project has its own voice
//
// Synthesis: main (src/voice/tts.js). Queue: src/voice/speech-queue.js. Summaries: main
// (src/voice/summarize.js). Voice mode (talking back): src/voice/voice-mode.js.

const { IPC } = require('../ipc-channels');
const { ipcRenderer } = require('electron');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { VOICES, PEOPLE, DEFAULT_VOICE, voiceById } = require('./voices');
const { createSpeechQueue } = require('./speech-queue');
const { mouthFor, levelsOf } = require('./lip-sync');
const { listMics, pickMic } = require('./mic');

const LS_KEY = 'cathode-voice';
const DEFAULTS = {
  enabled: false,
  voice: DEFAULT_VOICE,        // fallback voice; projects get their own (projectVoices)
  volume: 0.9,
  speed: 1.05,
  sayProject: true,            // start each update with the project name
  onFinished: true,
  onApproval: true,
  onError: true,
  quietWhenWatching: true,     // a chat you're looking at doesn't announce itself
  talkingHead: true,           // voice mode: the 3D head while Claude works and speaks (when its model is here)
  sendOnPause: false,          // voice mode: off = you tap to send (long pauses are fine); on = a pause sends
  summaries: 'auto',           // auto (local → haiku → plain) | local | haiku | plain
  projectVoices: {},           // projectId → voice id
};

function loadSettings() {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}) }; } catch (_) { return { ...DEFAULTS }; }
}
function saveSettings(s) { try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch (_) {} }

const fileUrl = (p) => pathToFileURL(String(p)).href;

// Playback through Web Audio, so voice mode's visualizer gets the real speaking level.
let actx = null;
let speakLevel = 0;
let speakAnalyser = null;   // while something plays: the 3D visualizer reads its spectrum
let speakMouth = null;      // while something plays: () → the talking head's mouth right now
function playFile(file, volume, text = '') {
  const audio = new Audio(fileUrl(file));
  let finish, raf = 0, src = null, analyser = null, gain = null;
  // The mouth follows the line's own sound and words, read ahead from its file; what you hear is
  // a little behind the player (a Bluetooth headset, a lot), so the mouth waits for it.
  let shapes = null;
  const mouth = () => (shapes ? shapes(audio.currentTime - (actx.outputLatency || 0)) : null);
  const done = new Promise(r => { finish = () => { cancelAnimationFrame(raf); speakLevel = 0; if (speakAnalyser === analyser) speakAnalyser = null; if (speakMouth === mouth) speakMouth = null; try { src && src.disconnect(); } catch (_) {} r(); }; });
  try {
    actx = actx || new AudioContext();
    if (actx.state === 'suspended') actx.resume();
    src = actx.createMediaElementSource(audio);
    analyser = actx.createAnalyser(); analyser.fftSize = 2048; analyser.smoothingTimeConstant = 0.6;
    speakAnalyser = analyser;
    speakMouth = mouth;
    fs.promises.readFile(file)
      .then(b => actx.decodeAudioData(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))
      .then(a => { shapes = mouthFor({ text, ...levelsOf(a.getChannelData(0), a.sampleRate) }); })
      .catch(() => {});
    gain = actx.createGain(); gain.gain.value = volume;
    src.connect(analyser); analyser.connect(gain); gain.connect(actx.destination);
    const buf = new Float32Array(analyser.fftSize);
    const meter = () => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const db = 10 * Math.log10(sum / buf.length + 1e-12);
      speakLevel = Math.sqrt(Math.min(1, Math.max(0, (db + 45) / 30)));
      raf = requestAnimationFrame(meter);
    };
    raf = requestAnimationFrame(meter);
  } catch (_) { audio.volume = volume; }   // no Web Audio → plain element playback
  audio.addEventListener('ended', () => finish());
  audio.addEventListener('error', () => finish());
  try { const p = audio.play(); if (p && p.catch) p.catch(() => finish()); } catch (_) { finish(); }
  return {
    done,
    stop: () => { try { audio.pause(); } catch (_) {} finish(); },
    setVolume: (v) => { if (gain) gain.gain.value = v; else audio.volume = v; },
  };
}

// A project's default voice when none was picked: spread projects across the set, stable per id.
function hashVoice(id) {
  let h = 0;
  for (let i = 0; i < String(id).length; i++) h = (h * 31 + String(id).charCodeAt(i)) | 0;
  return PEOPLE[Math.abs(h) % PEOPLE.length].id;
}

function init({ wireModal, enhanceSelect, getApiKey = () => '', describe = () => ({}) } = {}) {
  let settings = loadSettings();
  let engine = { state: 'unknown', engine: true };
  const stateListeners = new Set();
  let voiceModeSession = null;   // the chat voice mode is talking to (it speaks for that one)

  const queue = createSpeechQueue({
    synth: async (item) => {
      const r = await ipcRenderer.invoke(IPC.VOICE_SYNTH, { text: item.text, sid: item.sid, robot: item.robot, speed: item.speed });
      if (!r || r.error) throw new Error((r && r.error) || 'synthesis failed');
      return r.file;
    },
    play: playFile,
    release: (file) => ipcRenderer.send(IPC.VOICE_RELEASE, file),
    onState: (st) => stateListeners.forEach(fn => { try { fn(st); } catch (_) {} }),
    onError: (err) => { console.warn('[voice]', err && err.message); setStatus(String((err && err.message) || err), 'error'); },
  });
  queue.setVolume(settings.volume);

  // One volume for everything spoken (and voice mode's sounds): the Voice settings slider
  // and voice mode's own volume control both set it, and each follows the other.
  const volumeListeners = new Set();
  function setVolume(v) {
    settings.volume = Math.max(0, Math.min(1, +v || 0));
    queue.setVolume(settings.volume);   // the line being spoken changes too
    saveSettings(settings);
    const el = document.getElementById('voice-volume');
    if (el && +el.value !== Math.round(settings.volume * 100)) { el.value = Math.round(settings.volume * 100); el.style.setProperty('--_pct', ((+el.value - +el.min) / ((+el.max - +el.min) || 1)) * 100 + '%'); }
    volumeListeners.forEach(fn => { try { fn(settings.volume); } catch (_) {} });
  }

  function voiceFor(projectId) {
    if (!projectId) return voiceById(settings.voice);
    return voiceById(settings.projectVoices[projectId] || hashVoice(projectId));
  }
  function setProjectVoice(projectId, voiceId) {
    if (!projectId) { settings.voice = voiceId; saveSettings(settings); return; }
    settings.projectVoices = { ...settings.projectVoices, [projectId]: voiceId };
    saveSettings(settings);
  }

  // Queue a line, if spoken updates are on (force: the Test button / voice mode).
  function say(text, { voice, projectId, urgent = false, key = '', force = false, onDone } = {}) {
    if (!force && !settings.enabled) { if (onDone) onDone(false); return false; }
    const v = voice ? voiceById(voice) : voiceFor(projectId);
    return queue.say({ text, sid: v.sid, robot: v.robot, speed: settings.speed, urgent, key, onDone });
  }
  // Say it now and resolve when it's been said (or skipped). Voice mode.
  function speak(text, { projectId, urgent = true } = {}) {
    return new Promise(resolve => say(text, { projectId, urgent, force: true, key: 'voice-mode', onDone: resolve }));
  }

  // ── announcer: chat events → spoken lines ────────────────────────
  // describe(session) → { projectId, project, chat, chatsInProject, visible }
  function opener(d) {
    if (!settings.sayProject || !d.project) return '';
    return d.chatsInProject > 1 && d.chat ? `${d.project}, ${d.chat}: ` : `${d.project}: `;
  }
  function quiet(s, d) {
    if (!settings.enabled) return true;
    if (voiceModeSession != null && s && s.id === voiceModeSession) return true;   // voice mode speaks for it
    if (settings.quietWhenWatching && d.visible && document.hasFocus() && !document.hidden) return true;
    return false;
  }
  async function turnEnded(s, { reply = '', steps = [] } = {}) {
    if (!settings.onFinished) return;
    const d = describe(s) || {};
    if (quiet(s, d)) return;
    let text = '';
    try {
      const r = await ipcRenderer.invoke(IPC.VOICE_SUMMARIZE, { kind: 'announce', reply, steps, backend: settings.summaries, apiKey: apiKeyFor() });
      text = (r && r.text) || '';
    } catch (_) {}
    if (!text) return;
    if (quiet(s, describe(s) || {})) return;   // you may have switched to it meanwhile
    say(opener(d) + text, { projectId: d.projectId, key: 'turn:' + (s && s.id) });
  }
  function permission(s, { verb = '', title = '' } = {}) {
    if (!settings.onApproval) return;
    const d = describe(s) || {};
    if (quiet(s, { ...d, visible: false })) return;   // approvals speak even for the chat on screen — they block it
    const what = title ? `${verb}: ${title}` : verb;
    say(`${d.project || 'A chat'} needs your approval to ${what}.`, { projectId: d.projectId, urgent: true, key: 'perm:' + (s && s.id) });
  }
  function errored(s, { limit = false } = {}) {
    if (!settings.onError) return;
    const d = describe(s) || {};
    if (quiet(s, d)) return;
    say(`${d.project || 'A chat'} ${limit ? 'reached the usage limit' : 'hit an error'}.`, { projectId: d.projectId, key: 'err:' + (s && s.id) });
  }
  function apiKeyFor() {
    if (settings.summaries !== 'auto' && settings.summaries !== 'haiku') return '';
    try { const k = String(getApiKey() || ''); return k.startsWith('sk-ant-') ? k : ''; } catch (_) { return ''; }
  }
  function warm(ears) {
    ipcRenderer.send(IPC.VOICE_WARM, { ears: !!ears });
  }

  // ── Voice panel (settings) ────────────────────────────────────────
  const modal = document.getElementById('voice-modal');
  const $ = (id) => document.getElementById(id);
  let modalCtl = null;
  let statusEl = null;
  function setStatus(text, state) {
    if (!statusEl) return;
    statusEl.textContent = text || '';
    if (state) statusEl.dataset.state = state; else delete statusEl.dataset.state;
  }
  function paintSlider(el) {
    const pct = ((+el.value - +el.min) / ((+el.max - +el.min) || 1)) * 100;
    el.style.setProperty('--_pct', pct + '%');
  }
  const LABEL = { kokoro: 'the voice (about 330 MB, once)', moonshine: 'speech recognition (about 250 MB, once)' };
  function paintEngine() {
    const desc = $('voice-engine-desc'), dl = $('voice-download'), bar = $('voice-download-bar'), dst = $('voice-download-status');
    if (!desc) return;
    const downloading = engine.state === 'downloading' || engine.downloadingModel;
    dl.hidden = !downloading;
    if (!engine.engine) {
      desc.textContent = 'The voice engine is missing from this install — run npm install (from Windows) and restart.';
    } else if (downloading) {
      desc.textContent = 'Downloading ' + (LABEL[engine.downloadingModel || 'kokoro']) + '…';
      bar.style.width = (engine.progress || 0) + '%';
      dst.textContent = engine.unpacking ? 'Unpacking…' : (engine.progress || 0) + '%';
    } else if (engine.state === 'error') {
      desc.textContent = 'The download failed: ' + (engine.error || 'unknown error') + '. Turn it on again to retry.';
    } else if (engine.state === 'ready') {
      desc.textContent = settings.enabled ? 'On — chats speak when they finish, need you, or fail.' : 'Off.';
    } else {
      desc.textContent = 'Turning this on downloads ' + LABEL.kokoro + '.';
    }
  }
  function paintSwitch(id, on) {
    const t = $(id); if (!t) return;
    t.classList.toggle('on', !!on);
    t.setAttribute('aria-checked', on ? 'true' : 'false');
  }
  async function refreshEngine() {
    try { engine = { ...engine, ...(await ipcRenderer.invoke(IPC.VOICE_INFO)), downloadingModel: engine.downloadingModel }; } catch (_) {}
    paintEngine();
  }
  ipcRenderer.on(IPC.VOICE_STATUS, (_, st) => {
    if (st.state === 'downloading') engine = { ...engine, downloadingModel: st.model, progress: st.progress, unpacking: st.unpacking };
    else engine = { ...engine, downloadingModel: null, progress: 0, unpacking: false };
    if (st.state === 'error') engine = { ...engine, state: 'error', error: st.error };
    if (st.state === 'ready' && (st.model || 'kokoro') === 'kokoro') engine = { ...engine, state: 'ready' };
    paintEngine();
    downloadListeners.forEach(fn => { try { fn(st); } catch (_) {} });
  });
  const downloadListeners = new Set();

  // Make sure a model is here (download with progress); resolves true when ready.
  async function ensureModel(model = 'kokoro') {
    const info = await ipcRenderer.invoke(IPC.VOICE_INFO).catch(() => null);
    if (info && !info.engine) return false;
    if (info && (model === 'kokoro' ? info.state : info.asr) === 'ready') return true;
    const r = await ipcRenderer.invoke(IPC.VOICE_PREPARE, model).catch(e => ({ ok: false, error: String(e) }));
    await refreshEngine();
    if (!r || !r.ok) { setStatus((r && r.error) || 'Download failed', 'error'); return false; }
    return true;
  }

  if (modal) {
    modalCtl = wireModal(modal);
    statusEl = $('voice-status');
    $('voice-close')?.addEventListener('click', () => modalCtl.close());

    const sel = $('voice-default');
    sel.innerHTML = VOICES.map(v => `<option value="${v.id}">${v.name} — ${v.desc}</option>`).join('');
    sel.value = settings.voice;
    if (enhanceSelect) { enhanceSelect(sel); sel.closest('.ct-select')?.classList.add('ua-ct'); }
    sel.addEventListener('change', () => { settings.voice = sel.value; saveSettings(settings); sample(); });

    const micSel = $('voice-mic');
    if (enhanceSelect) { enhanceSelect(micSel); micSel.closest('.ct-select')?.classList.add('ua-ct'); }
    micSel.addEventListener('change', () => { const o = micSel.selectedOptions[0]; pickMic(o && o.value ? { id: o.value, name: o.dataset.name } : null); });
    navigator.mediaDevices?.addEventListener('devicechange', () => { if (modal.classList.contains('open')) paintMics(); });

    const sum = $('voice-summaries');
    if (sum) {
      sum.value = settings.summaries;
      if (enhanceSelect) { enhanceSelect(sum); sum.closest('.ct-select')?.classList.add('ua-ct'); }
      sum.addEventListener('change', () => { settings.summaries = sum.value; saveSettings(settings); });
    }

    const vol = $('voice-volume'), spd = $('voice-speed');
    vol.value = Math.round(settings.volume * 100); paintSlider(vol);
    spd.value = Math.round(settings.speed * 100); paintSlider(spd);
    vol.addEventListener('input', () => setVolume(+vol.value / 100));
    spd.addEventListener('input', () => { paintSlider(spd); settings.speed = +spd.value / 100; saveSettings(settings); });

    // Small on/off switches: which events speak, wording, quiet rule.
    [['voice-say-project', 'sayProject'], ['voice-on-finished', 'onFinished'], ['voice-on-approval', 'onApproval'], ['voice-on-error', 'onError'], ['voice-quiet-watching', 'quietWhenWatching'], ['voice-send-on-pause', 'sendOnPause'], ['voice-head', 'talkingHead']]
      .forEach(([id, key]) => {
        const el = $(id); if (!el) return;
        el.addEventListener('click', () => { settings[key] = !settings[key]; saveSettings(settings); paintSwitch(id, settings[key]); });
      });

    $('voice-enabled').addEventListener('click', async () => {
      settings.enabled = !settings.enabled; saveSettings(settings);
      paintSwitch('voice-enabled', settings.enabled); paintEngine();
      if (!settings.enabled) { queue.clear(); setStatus(''); return; }
      setStatus('');
      if (await ensureModel('kokoro')) { warm(false); sample(); }
    });

    $('voice-test').addEventListener('click', async () => {
      setStatus('');
      if (!engine.engine) { setStatus('The voice engine is missing from this install.', 'error'); return; }
      if (engine.state !== 'ready') { setStatus('Getting the voice ready…'); if (!(await ensureModel('kokoro'))) return; setStatus(''); }
      sample();
    });
  }

  function sample(voiceId) {
    const v = voiceById(voiceId || settings.voice);
    queue.clear();
    say(`Hi, I'm ${v.robot ? `the ${v.name.toLowerCase()} robot` : v.name}. mono: fixed the failing chat test, and all 412 pass.`, { voice: v.id, force: true, key: 'sample' });
  }

  // The microphones here now, the system's default first; a picked one that's unplugged stays listed.
  async function paintMics() {
    const el = $('voice-mic');
    try {
      const { mics, system, picked, use, missing } = await listMics();
      const opt = (value, text, name = '') => { const o = document.createElement('option'); o.value = value; o.textContent = text; o.dataset.name = name; return o; };
      el.replaceChildren(opt('', system ? `System default: ${system}` : 'System default'), ...mics.map(m => opt(m.id, m.name, m.name)),
        ...(missing ? [opt(picked.id, `${picked.name} (not connected)`, picked.name)] : []));
      el.value = missing ? picked.id : use.id;
    } catch (_) {}
  }

  function openSettings() {
    if (!modalCtl) return;
    settings = loadSettings();
    paintSwitch('voice-enabled', settings.enabled);
    paintSwitch('voice-say-project', settings.sayProject);
    paintSwitch('voice-on-finished', settings.onFinished);
    paintSwitch('voice-on-approval', settings.onApproval);
    paintSwitch('voice-on-error', settings.onError);
    paintSwitch('voice-quiet-watching', settings.quietWhenWatching);
    paintSwitch('voice-send-on-pause', settings.sendOnPause);
    paintSwitch('voice-head', settings.talkingHead);
    ipcRenderer.invoke(IPC.VOICE_HEAD).then(m => { $('voice-head-field').hidden = !m; }).catch(() => {});   // only with the model here
    setStatus('');
    refreshEngine();
    paintMics();
    modalCtl.open();
  }

  refreshEngine();
  if (settings.enabled) setTimeout(() => warm(false), 4000);   // load the summary model once the app has settled

  return {
    say, speak, sample,
    skip: () => queue.skip(),
    stop: () => queue.clear(),
    openSettings,
    settings: () => ({ ...settings }),
    volume: () => settings.volume,
    setVolume,
    onVolume: (fn) => { volumeListeners.add(fn); return () => volumeListeners.delete(fn); },
    voiceFor, setProjectVoice,
    turnEnded, permission, errored,
    ensureModel, warm, apiKeyFor,
    summarize: (reply) => ipcRenderer.invoke(IPC.VOICE_SUMMARIZE, { kind: 'speak', reply, backend: settings.summaries, apiKey: apiKeyFor() }),
    setVoiceModeSession: (id) => { voiceModeSession = id; },
    speakingLevel: () => speakLevel,
    speakingMouth: () => (speakMouth ? speakMouth() : null),
    speakingAnalyser: () => (speakAnalyser && actx ? { node: speakAnalyser, sampleRate: actx.sampleRate } : null),
    onDownload: (fn) => { downloadListeners.add(fn); return () => downloadListeners.delete(fn); },
    onState: (fn) => { stateListeners.add(fn); return () => stateListeners.delete(fn); },
    speaking: () => queue.speaking(),
  };
}

module.exports = { init, fileUrl, hashVoice };
