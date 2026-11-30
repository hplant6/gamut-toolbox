// voice-mode — talk with the active chat, like the Companion app's voice screen. The footer
// button left of the bookmark swaps the text input for the voice panel:
//
//   [ strands visualizer with the talk ring over it ]
//   STATE LABEL
//   "what you said" (dashed, while it's on its way)
//   [ voice ▾ ]  [ mic ]  [ stop ]  [ done ]
//
// You talk; when you stop (or tap the ring) it's transcribed on this machine and sent to the
// chat. When the turn ends, a spoken version of the reply is read out in this project's
// voice, then it listens again. Approvals are read out and answered by voice. The loop lives
// in src/voice/conversation.js; this file is the wiring and the panel.

const { IPC } = require('../ipc-channels');
const { ipcRenderer } = require('electron');
const { VOICES } = require('./voices');
const { createMic } = require('./mic');
const { createConversation } = require('./conversation');
const { createWave } = require('./wave');

const ICON = {
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  micOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3"/><path d="M5 11a7 7 0 0 0 11.5 5.4M19 11a7 7 0 0 1-.4 2.3M12 18v3M3 3l18 18"/></svg>',
  wave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/></svg>',
  speaker: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 9h3l5-4v14l-5-4H4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  question: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M9 9a3 3 0 1 1 4.2 2.8c-.8.4-1.2 1-1.2 1.9V15"/><circle cx="12" cy="19" r="0.6" fill="currentColor"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17v.5"/></svg>',
  loader: '<span class="vp-loader"><i></i><i></i><i></i><i></i></span>',
};

const LABEL = {
  starting: 'Starting',
  listening: 'Listening',
  transcribing: 'Getting that down',
  working: 'Claude is working',
  speaking: 'Speaking · tap to skip',
  asking: 'Your answer?',
  failed: 'Problem',
};

function init({ voice, enhanceSelect, getSession, describe, sendText, interrupt, answerPermission }) {
  const area = document.getElementById('ui-input-area');
  const panel = document.getElementById('voice-panel');
  const btn = document.getElementById('btn-voice-mode');
  if (!area || !panel || !btn || !voice) return null;
  const ring = panel.querySelector('.vp-ring');
  const ringIcon = panel.querySelector('.vp-ring-icon');
  const label = panel.querySelector('.vp-label');
  const heardEl = panel.querySelector('.vp-heard');
  const voiceSel = panel.querySelector('#vp-voice');
  const muteBtn = panel.querySelector('#vp-mute');
  const stopBtn = panel.querySelector('#vp-stop');
  const endBtn = panel.querySelector('#vp-end');

  let on = false, phase = 'off', muted = false, sessionId = null, micLevel = 0;

  const mic = createMic({ onLevel: (l) => { micLevel = l; } });
  const wave = createWave(panel.querySelector('.vp-wave'), () => {
    if (phase === 'listening' || phase === 'asking') return { source: 'mic', level: micLevel };
    if (phase === 'speaking') return { source: 'claude', level: voice.speakingLevel() };
    if (phase === 'working' || phase === 'transcribing') return { source: 'working' };
    return { source: 'none' };
  });
  // The ring's outer pulse follows the same level (smoothed by the wave).
  let ringRaf = 0;
  const ringLoop = () => { panel.style.setProperty('--vp-level', String(Math.min(1, wave.level()))); ringRaf = requestAnimationFrame(ringLoop); };

  const projectId = () => { const s = getSession(); return s ? (describe(s) || {}).projectId : null; };

  const convo = createConversation({
    mic,
    transcribe: async (samples) => {
      const r = await ipcRenderer.invoke(IPC.VOICE_TRANSCRIBE, { samples: samples.buffer, sampleRate: 16000 });
      if (r && r.error) throw new Error(r.error);
      return (r && r.text) || '';
    },
    send: (text) => { showHeard(text); sendText(text); setTimeout(() => showHeard(''), 1500); },
    speak: (text) => voice.speak(text, { projectId: projectId() }),
    skipSpeech: () => voice.skip(),
    spokenVersion: async (reply) => { const r = await voice.summarize(reply); return (r && r.text) || ''; },
    interrupt: () => interrupt(),
    answerPermission: (approve) => { const s = getSession(); if (s) answerPermission(s, approve); },
    onPhase: (p) => paint(p),
  });

  function showHeard(text) {
    heardEl.textContent = text || '';
    heardEl.hidden = !text;
  }

  function paint(p = {}) {
    if (p.phase) phase = p.phase;
    panel.dataset.phase = phase;
    let text = LABEL[phase] || '';
    if ((phase === 'listening' || phase === 'asking') && muted) text = 'Mic off · tap the mic to talk';
    if (phase === 'failed' && p.error) text = 'Problem: ' + p.error;
    if (p.note) text = p.note;
    if (p.download) text = p.download;
    label.textContent = text;
    let icon = ICON.mic;
    if (muted && (phase === 'listening' || phase === 'asking')) icon = ICON.micOff;
    else if (phase === 'listening') icon = ICON.wave;
    else if (phase === 'working' || phase === 'transcribing') icon = ICON.loader;
    else if (phase === 'speaking') icon = ICON.speaker;
    else if (phase === 'asking') icon = ICON.question;
    else if (phase === 'failed') icon = ICON.warn;
    ringIcon.innerHTML = icon;
    ring.disabled = !(phase === 'listening' || phase === 'speaking' || phase === 'asking');
    ring.setAttribute('aria-label', phase === 'speaking' ? 'Skip' : 'Send');
    stopBtn.hidden = phase !== 'working';
    muteBtn.innerHTML = muted ? ICON.micOff : ICON.mic;
    muteBtn.classList.toggle('on', muted);
    muteBtn.title = muted ? 'Unmute the microphone' : 'Mute the microphone';
    if (p.held) showHeard(p.held);
  }

  function paintVoices() {
    const pid = projectId();
    const current = voice.voiceFor(pid).id;
    voiceSel.innerHTML = VOICES.map(v => `<option value="${v.id}">${v.name} — ${v.desc}</option>`).join('');
    voiceSel.value = current;
  }
  if (enhanceSelect) enhanceSelect(voiceSel);
  voiceSel.addEventListener('change', () => {
    voice.setProjectVoice(projectId(), voiceSel.value);
    const v = VOICES.find(x => x.id === voiceSel.value);
    convo.aside(`This is ${v ? v.name : 'the new voice'}.`);   // a short sample, then back to listening
  });

  async function enter() {
    if (on) return;
    const s = getSession();
    if (!s || s.type !== 'acp') { showToastSafe('Voice mode works with chat sessions — open a chat first.'); return; }
    on = true;
    sessionId = s.id;
    voice.setVoiceModeSession(sessionId);
    area.classList.add('voice-on');
    panel.hidden = false;
    btn.classList.add('active'); btn.setAttribute('aria-pressed', 'true');
    paintVoices();
    paint({ phase: 'starting' });
    wave.start();
    if (!ringRaf) ringRaf = requestAnimationFrame(ringLoop);

    // The voice + the ears, downloaded on first use (with progress on the label).
    const offDl = voice.onDownload((st) => {
      if (st.state === 'downloading') paint({ download: `Downloading ${st.model === 'moonshine' ? 'speech recognition' : 'the voice'} · ${st.unpacking ? 'unpacking' : (st.progress || 0) + '%'}` });
    });
    try {
      if (!(await ipcRenderer.invoke(IPC.VOICE_MIC_ACCESS))) throw new Error('microphone access was denied');
      if (!(await voice.ensureModel('kokoro'))) throw new Error('the voice isn’t available');
      if (!(await voice.ensureModel('moonshine'))) throw new Error('speech recognition isn’t available');
      voice.warm(true);
      await mic.open();
    } catch (e) {
      offDl();
      if (!on) return;
      paint({ phase: 'failed', error: String((e && e.message) || e) });
      return;
    }
    offDl();
    if (!on) return;
    convo.start();
  }

  function exit() {
    if (!on) return;
    on = false;
    convo.stop();
    mic.close();
    wave.stop();
    cancelAnimationFrame(ringRaf); ringRaf = 0;
    voice.setVoiceModeSession(null);
    sessionId = null;
    area.classList.remove('voice-on');
    panel.hidden = true;
    showHeard('');
    btn.classList.remove('active'); btn.setAttribute('aria-pressed', 'false');
    phase = 'off';
  }

  function showToastSafe(t) { try { (window.showToast || (() => {}))(t, { duration: 4000 }); } catch (_) {} }

  btn.addEventListener('click', () => (on ? exit() : enter()));
  endBtn.addEventListener('click', exit);
  ring.addEventListener('click', () => convo.tap());
  stopBtn.addEventListener('click', () => interrupt());
  muteBtn.addEventListener('click', () => { muted = !muted; convo.setMuted(muted); paint({}); });

  // ── chat events (from renderer.js) ─────────────────────────────────
  const mine = (s) => on && s && s.id === sessionId;
  return {
    toggle: () => (on ? exit() : enter()),
    exit,
    isOn: () => on,
    sessionId: () => sessionId,
    // The active chat changed: voice mode follows it (and its project's voice).
    sessionChanged(s) {
      if (!on) return;
      if (!s || s.type !== 'acp') { exit(); return; }
      if (s.id === sessionId) return;
      sessionId = s.id;
      voice.setVoiceModeSession(sessionId);
      paintVoices();
    },
    turnEnded(s, reply) { if (mine(s)) convo.turnEnded(reply); },
    permission(s, text) { if (mine(s)) convo.permission(text); },
    permissionSettled(s) { if (mine(s)) convo.permissionSettled(); },
    errored(s, message) { if (mine(s)) convo.errored(message); },
  };
}

module.exports = { init };
