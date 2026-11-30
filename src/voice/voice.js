// voice — renderer side of spoken updates: settings, the Voice panel, and playback.
//
// Other code calls say(text, { voice, urgent, key }); this decides whether to speak (on/off,
// engine ready), queues it (src/voice/speech-queue.js), has main synthesize it
// (src/voice/tts.js) and plays the WAV. What gets said and when — turn summaries, approval
// and error lines, per-project voices — is built on top of this.

const { IPC } = require('../ipc-channels');
const { ipcRenderer } = require('electron');
const { VOICES, DEFAULT_VOICE, voiceById } = require('./voices');
const { createSpeechQueue } = require('./speech-queue');

const LS_KEY = 'cathode-voice';
const DEFAULTS = {
  enabled: false,
  voice: DEFAULT_VOICE,   // default voice id (projects get their own later)
  volume: 0.9,
  speed: 1.05,
};

function loadSettings() {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}) }; } catch (_) { return { ...DEFAULTS }; }
}
function saveSettings(s) { try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch (_) {} }

const { pathToFileURL } = require('url');
const fileUrl = (p) => pathToFileURL(String(p)).href;

// Plays one WAV; resolves `done` when it ends, errors, or is stopped.
function playFile(file, volume) {
  const audio = new Audio(fileUrl(file));
  audio.volume = volume;
  let finish;
  const done = new Promise(r => { finish = r; });
  audio.addEventListener('ended', () => finish());
  audio.addEventListener('error', () => finish());
  audio.play().catch(() => finish());
  return {
    done,
    stop: () => { try { audio.pause(); } catch (_) {} finish(); },
    setVolume: (v) => { audio.volume = v; },
  };
}

function init({ wireModal, enhanceSelect, showToast } = {}) {
  let settings = loadSettings();
  let engine = { state: 'unknown', engine: true };
  const stateListeners = new Set();

  const queue = createSpeechQueue({
    synth: async (item) => {
      const r = await ipcRenderer.invoke(IPC.VOICE_SYNTH, { text: item.text, sid: item.sid, speed: item.speed });
      if (!r || r.error) throw new Error((r && r.error) || 'synthesis failed');
      return r.file;
    },
    play: playFile,
    release: (file) => ipcRenderer.send(IPC.VOICE_RELEASE, file),
    onState: (st) => stateListeners.forEach(fn => { try { fn(st); } catch (_) {} }),
    onError: (err) => { console.warn('[voice]', err && err.message); setStatus(String((err && err.message) || err), 'error'); },
  });
  queue.setVolume(settings.volume);

  // Speak, if spoken updates are on. Returns false when it won't.
  function say(text, { voice, urgent = false, key = '', force = false } = {}) {
    if (!force && !settings.enabled) return false;
    const v = voiceById(voice || settings.voice);
    return queue.say({ text, sid: v.sid, speed: settings.speed, urgent, key });
  }

  // ── Voice panel ───────────────────────────────────────────────────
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

  function paintEngine() {
    const desc = $('voice-engine-desc'), dl = $('voice-download'), bar = $('voice-download-bar'), dst = $('voice-download-status');
    if (!desc) return;
    dl.hidden = engine.state !== 'downloading';
    if (!engine.engine) {
      desc.textContent = 'The voice engine is missing from this install — run npm install (from Windows) and restart.';
    } else if (engine.state === 'ready') {
      desc.textContent = settings.enabled ? 'On — chats will speak when they finish or need you.' : 'Off.';
    } else if (engine.state === 'downloading') {
      desc.textContent = 'Downloading the voice (about 330 MB, once)…';
      bar.style.width = (engine.progress || 0) + '%';
      dst.textContent = engine.unpacking ? 'Unpacking…' : (engine.progress || 0) + '%';
    } else if (engine.state === 'error') {
      desc.textContent = 'The voice download failed: ' + (engine.error || 'unknown error') + '. Turn it on again to retry.';
    } else {
      desc.textContent = 'Turning this on downloads the voice (about 330 MB, once).';
    }
  }
  function paintToggle() {
    const t = $('voice-enabled');
    if (!t) return;
    t.classList.toggle('on', !!settings.enabled);
    t.setAttribute('aria-checked', settings.enabled ? 'true' : 'false');
  }

  async function refreshEngine() {
    try { engine = await ipcRenderer.invoke(IPC.VOICE_INFO); } catch (_) {}
    paintEngine();
  }
  ipcRenderer.on(IPC.VOICE_STATUS, (_, st) => {
    engine = { ...engine, ...st };
    paintEngine();
    if (st.state === 'ready' && settings.enabled && modal && modal.classList.contains('open')) setStatus('Voice ready.');
  });

  async function ensureModel() {
    if (engine.state === 'ready') return true;
    const r = await ipcRenderer.invoke(IPC.VOICE_PREPARE);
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
    sel.addEventListener('change', () => {
      settings.voice = sel.value; saveSettings(settings);
      sample();
    });

    const vol = $('voice-volume'), spd = $('voice-speed');
    vol.value = Math.round(settings.volume * 100); paintSlider(vol);
    spd.value = Math.round(settings.speed * 100); paintSlider(spd);
    vol.addEventListener('input', () => { paintSlider(vol); settings.volume = +vol.value / 100; queue.setVolume(settings.volume); saveSettings(settings); });
    spd.addEventListener('input', () => { paintSlider(spd); settings.speed = +spd.value / 100; saveSettings(settings); });

    $('voice-enabled').addEventListener('click', async () => {
      settings.enabled = !settings.enabled; saveSettings(settings);
      paintToggle(); paintEngine();
      if (!settings.enabled) { queue.clear(); setStatus(''); return; }
      setStatus('');
      if (await ensureModel()) sample();
    });

    $('voice-test').addEventListener('click', async () => {
      setStatus('');
      if (!engine.engine) { setStatus('The voice engine is missing from this install.', 'error'); return; }
      if (engine.state !== 'ready') { setStatus('Getting the voice ready…'); if (!(await ensureModel())) return; setStatus(''); }
      sample();
    });
  }

  function sample() {
    const v = voiceById(settings.voice);
    queue.clear();
    say(`Hi, I'm ${v.name}. Your chat in mono finished: the failing test is fixed and everything passes.`, { force: true, key: 'sample' });
  }

  function openSettings() {
    if (!modalCtl) return;
    settings = loadSettings();
    paintToggle();
    setStatus('');
    refreshEngine();
    modalCtl.open();
  }

  refreshEngine();

  return {
    say,
    skip: () => queue.skip(),
    stop: () => queue.clear(),
    openSettings,
    settings: () => ({ ...settings }),
    onState: (fn) => { stateListeners.add(fn); return () => stateListeners.delete(fn); },
    speaking: () => queue.speaking(),
  };
}

module.exports = { init, fileUrl };
