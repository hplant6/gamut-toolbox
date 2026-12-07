// voice-mode — talk with the active chat, like the Companion app's voice screen. The footer
// button left of the bookmark swaps the text input for the voice panel, and the footer's
// typing controls for voice ones:
//
//   [ wave visualizer (theme graph colours) with the talk ring over it ]
//   STATE LABEL
//   "what you said" (dashed, while it's on its way)
//   footer:  VOICE ▸ … [stop] [clear] [mic] [voice mode] [ DONE ]
//
// By default nothing is sent on a pause: tap the ring to send (Voice settings → "send when I
// pause" brings back the automatic send). Clear throws away what it has heard so far.
//
// You talk; when you stop (or tap the ring) it's transcribed on this machine and sent to the
// chat. When the turn ends, a spoken version of the reply is read out in this project's
// voice, then it listens again. Approvals are read out and answered by voice. The loop lives
// in src/voice/conversation.js; this file is the wiring and the panel.

const { IPC } = require('../ipc-channels');
const { ipcRenderer } = require('electron');
const { VOICES } = require('./voices');
const { createSfx } = require('./sfx');
const { createMic } = require('./mic');
const { createConversation } = require('./conversation');
const { parseCue } = require('./cue-intent');
const { createWave } = require('./wave');
const { createViz3d } = require('./viz3d');

const ICON = {
  keyboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M7 14h10"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  micOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3"/><path d="M5 11a7 7 0 0 0 11.5 5.4M19 11a7 7 0 0 1-.4 2.3M12 18v3M3 3l18 18"/></svg>',
  wave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/></svg>',
  speaker: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 9h3l5-4v14l-5-4H4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  question: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M9 9a3 3 0 1 1 4.2 2.8c-.8.4-1.2 1-1.2 1.9V15"/><circle cx="12" cy="19" r="0.6" fill="currentColor"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17v.5"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>',
  // volume control: off / low / high
  volOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h3l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>',
  volLow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h3l5-4v14l-5-4H4z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6"/></svg>',
  volHigh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h3l5-4v14l-5-4H4z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6M18.5 6a8.5 8.5 0 0 1 0 12"/></svg>',
  loader: '<span class="vp-loader"><i></i><i></i><i></i><i></i></span>',
};

// Theme colours for the visualizer: the graph ramp (Graph 1 → Graph 2, as the usage and
// system graphs draw it), the text colour for the core line, and whether the ground is
// dark (additive glow) or light. Read from the CSS variables, so every theme — and a
// theme change while voice mode is open — just works. Re-read at most twice a second.
function themePalette(el) {
  let cache = null, at = 0;
  const probe = document.createElement('span');
  probe.style.display = 'none';
  const rgb = (css, fb) => {
    probe.style.color = ''; probe.style.color = css || fb;
    if (!probe.isConnected) el.appendChild(probe);
    const m = getComputedStyle(probe).color.match(/[\d.]+/g) || [];
    return m.length >= 3 ? m.slice(0, 3).map(v => Math.min(1, +v / 255)) : rgb(fb, '#ffffff');
  };
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  return () => {
    const now = performance.now();
    if (cache && now - at < 500) return cache;
    const cs = getComputedStyle(el);
    const v = (n) => cs.getPropertyValue(n).trim();
    const g1 = rgb(v('--spec-graph-1') || v('--spec-accent'), '#FF5720');
    const g2 = rgb(v('--spec-graph-2'), '#FFE16B');
    const bg = rgb(v('--spec-header-bg') || v('--bg-base'), '#111113');
    const dark = (0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2]) < 0.5;
    const mid = mix(g1, g2, 0.5);
    cache = { you: [g1, mid, g2], claude: [g2, mid, g1], core: dark ? [1, 1, 1] : rgb(v('--spec-text'), '#222222'), dark, g1, g2 };
    at = now;
    return cache;
  };
}

const LABEL = {
  starting: 'Starting',
  listening: 'Listening',
  transcribing: 'Getting that down',
  working: 'Claude is working · mic off',
  speaking: 'Speaking · tap to skip',
  asking: 'Your answer?',
  failed: 'Problem',
};

function init({ voice, enhanceSelect, getSession, describe, sendText, interrupt, answerPermission, soundsOn = () => true, addCued = null,
  attachments = () => [], removeAttachment = () => {} }) {
  const area = document.getElementById('ui-input-area');
  const panel = document.getElementById('voice-panel');
  const btn = document.getElementById('btn-voice-mode');
  if (!area || !panel || !btn || !voice) return null;
  const ring = panel.querySelector('.vp-ring');
  const ringIcon = panel.querySelector('.vp-ring-icon');
  const label = panel.querySelector('.vp-label');
  const heardEl = panel.querySelector('.vp-heard');
  const voiceBtn = document.getElementById('vp-voice');
  const voiceLabel = document.getElementById('vp-voice-label');
  const voiceMenu = document.getElementById('vp-voice-menu');
  const muteBtn = document.getElementById('vp-mute');
  const stopBtn = document.getElementById('vp-stop');
  const endBtn = document.getElementById('vp-end');
  const clearBtn = document.getElementById('vp-clear');
  const exitBtn = document.getElementById('vp-exit');
  const attachEl = panel.querySelector('.vp-attach');
  stopBtn.innerHTML = ICON.stop;
  if (exitBtn) exitBtn.innerHTML = ICON.keyboard;

  let on = false, phase = 'off', muted = false, sessionId = null, micLevel = 0, held = '';
  const manual = () => !(voice.settings && voice.settings().sendOnPause);

  // The phone app's interface sounds, for the moments the chat's own alerts don't cover.
  const sfx = createSfx({ enabled: soundsOn, volume: () => (voice.volume ? voice.volume() : 1) });
  sfx.preload();
  const stopAgent = () => { sfx.play('stopped'); interrupt(); };

  const mic = createMic({ onLevel: (l) => { micLevel = l; } });
  const wave = createWave(panel.querySelector('.vp-wave'), () => {
    if (phase === 'listening' || phase === 'asking') return { source: 'mic', level: micLevel };
    if (phase === 'speaking') return { source: 'claude', level: voice.speakingLevel() };
    if (phase === 'working' || phase === 'transcribing') return { source: 'working' };
    return { source: 'none' };
  }, themePalette(panel));
  // The visualizer: vaporTV's Wave, in the theme's graph colours. It hears the mic while you
  // talk and Claude's voice while it speaks; between, it drifts. The 2D strands keep running
  // underneath, unseen (the ring's pulse reads their smoothed level), and show instead when
  // there's no WebGL.
  const palette = themePalette(panel);
  let viz = null;
  const hearing = () => (phase === 'speaking' ? voice.speakingAnalyser?.() : (phase === 'listening' || phase === 'asking') && !muted ? mic.analyser() : null);
  function startViz() {
    stopViz();
    // Behind the whole panel, the label and what you said included, not just the ring's strip:
    // more room for it to rise into.
    viz = createViz3d(panel, { analyser: hearing, active: () => !!hearing(), colors: palette });
    if (!viz.start()) { viz = null; return; }   // no WebGL: the strands it is
    panel.classList.add('viz3d');
  }
  function stopViz() {
    if (viz) viz.stop();
    viz = null;
    panel.classList.remove('viz3d');
  }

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
    send: (text) => { sfx.play('sent'); showHeard(text); sendText(text); paintAttach(); setTimeout(() => showHeard(''), 1500); },
    hasAttachments: () => attachments().length > 0,
    speak: (text) => voice.speak(text, { projectId: projectId() }),
    skipSpeech: () => voice.skip(),
    spokenVersion: async (reply) => { const r = await voice.summarize(reply); return (r && r.text) || ''; },
    interrupt: stopAgent,
    answerPermission: (approve) => { sfx.play(approve ? 'approved' : 'denied'); const s = getSession(); if (s) answerPermission(s, approve); },
    manualSend: manual,
    // "remind me to …" / "add … to my to-do list" → Cued instead of the chat
    intercept: (text) => {
      const cue = addCued && parseCue(text);
      if (!cue) return null;
      const item = addCued(cue.text, cue.category, getSession());
      if (!item) return null;
      sfx.play('cued');
      showHeard(text); setTimeout(() => showHeard(''), 1500);
      return `Cued for ${item.category === 'work' ? 'work' : 'later'}: ${item.title}.`;
    },
    onPhase: (p) => paint(p),
  });

  // Live transcript: one line per phrase, newest on top. A phrase that extends the list pops in
  // and pushes the older ones down; anything else (cleared, sent, held) just repaints.
  let shown = [];
  function showHeard(text, list) {
    const next = list ? list.filter(Boolean) : (text ? [text] : []);
    const grew = next.length === shown.length + 1 && shown.every((t, i) => t === next[i]);
    if (grew) {
      const el = document.createElement('div');
      el.className = 'vp-phrase vp-phrase-new';
      el.textContent = next[next.length - 1];
      heardEl.prepend(el);
    } else {
      heardEl.replaceChildren(...next.slice().reverse().map((t) => {
        const el = document.createElement('div'); el.className = 'vp-phrase'; el.textContent = t; return el;
      }));
    }
    shown = next;
  }

  function paint(p = {}) {
    if (p.phase) phase = p.phase;
    panel.dataset.phase = phase;
    let text = LABEL[phase] || '';
    if (phase === 'listening' && manual()) text = 'Listening · tap to send';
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
    // Send: what you've said so far (the ring's tap, when listening); nothing to send otherwise.
    endBtn.disabled = !(phase === 'listening' || phase === 'asking');
    stopBtn.hidden = phase !== 'working';
    if ('held' in p) held = p.held || '';
    if (phase !== 'working') held = '';
    clearBtn.hidden = !((phase === 'listening' && manual()) || (phase === 'working' && held));
    if (phase === 'working') closeVoiceMenu();
    const micOff = muted || phase === 'working';   // the mic is off while Claude works
    muteBtn.innerHTML = micOff ? ICON.micOff : ICON.mic;
    muteBtn.classList.toggle('on', micOff);
    muteBtn.disabled = phase === 'working';
    muteBtn.title = phase === 'working' ? 'The mic is off while Claude works'
      : muted ? 'Unmute the microphone' : 'Mute the microphone';
    if (p.held) showHeard(p.held);
    if (p.live) showHeard(p.heard || '', p.pieces);   // tap to send: what it has heard so far (cleared → hidden)
  }

  // Voice picker — a footer pill like the permission-mode one, its menu opening upward.
  function paintVoices() {
    const v = voice.voiceFor(projectId());
    voiceLabel.textContent = v ? v.name : 'Voice';
    voiceBtn.title = `Voice for this project: ${v ? v.name + ' — ' + v.desc : ''}`;
  }
  function closeVoiceMenu() { voiceMenu.classList.remove('open'); voiceBtn.classList.remove('open'); }
  function openVoiceMenu() {
    const current = voice.voiceFor(projectId()).id;
    voiceMenu.innerHTML = '';
    VOICES.forEach(v => {
      const item = document.createElement('div');
      item.className = 'mode-item' + (v.id === current ? ' selected' : '');
      const l = document.createElement('div'); l.className = 'mode-item-label'; l.textContent = v.name;
      const d = document.createElement('div'); d.className = 'mode-item-desc'; d.textContent = v.desc;
      item.append(l, d);
      item.addEventListener('click', () => {
        closeVoiceMenu();
        if (v.id === current) return;
        voice.setProjectVoice(projectId(), v.id);
        paintVoices();
        convo.aside(`This is ${v.name}.`);   // a short sample, then back to listening
      });
      voiceMenu.appendChild(item);
    });
    voiceMenu.classList.add('open'); voiceBtn.classList.add('open');
  }
  voiceBtn.addEventListener('click', (e) => { e.stopPropagation(); voiceMenu.classList.contains('open') ? closeVoiceMenu() : openVoiceMenu(); });
  document.addEventListener('click', (e) => { if (!voiceMenu.contains(e.target)) closeVoiceMenu(); });

  // Volume — Claude's spoken replies and these sounds. The same setting as the Voice
  // settings slider (voice.setVolume keeps the two in step). Click for the slider, which
  // opens upward like the voice menu; the wheel over the button nudges it by 5%.
  const volWrap = document.getElementById('vp-volume-wrap');
  const volBtn = document.getElementById('vp-volume');
  const volPop = document.getElementById('vp-volume-pop');
  const volSlider = document.getElementById('vp-volume-slider');
  const volPct = document.getElementById('vp-volume-pct');
  function paintVolume() {
    if (!volBtn || !voice.volume) return;
    const pct = Math.round(voice.volume() * 100);
    volBtn.innerHTML = pct === 0 ? ICON.volOff : pct < 50 ? ICON.volLow : ICON.volHigh;
    volBtn.title = `Volume · ${pct}%`;
    volSlider.value = pct;
    volSlider.style.setProperty('--_pct', pct + '%');
    volPct.textContent = pct + '%';
  }
  function closeVolume() { volPop?.classList.remove('open'); volBtn?.classList.remove('open'); volBtn?.setAttribute('aria-expanded', 'false'); }
  if (volBtn && volPop && volSlider && voice.setVolume) {
    paintVolume();
    voice.onVolume?.(paintVolume);
    volBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (volPop.classList.contains('open')) { closeVolume(); return; }
      closeVoiceMenu();
      paintVolume();
      volPop.classList.add('open'); volBtn.classList.add('open'); volBtn.setAttribute('aria-expanded', 'true');
      volSlider.focus();
    });
    volSlider.addEventListener('input', () => voice.setVolume(+volSlider.value / 100));
    volBtn.addEventListener('wheel', (e) => {
      e.preventDefault();
      const next = Math.round(voice.volume() * 100) + (e.deltaY < 0 ? 5 : -5);
      voice.setVolume(Math.max(0, Math.min(100, next)) / 100);
    }, { passive: false });
    volPop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeVolume(); volBtn.focus(); } });
    document.addEventListener('click', (e) => { if (!volWrap.contains(e.target)) closeVolume(); });
  }

  async function enter() {
    if (on) return;
    const s = getSession();
    if (!s || s.type !== 'acp') { showToastSafe('Voice mode works with chat sessions — open a chat first.'); return; }
    on = true;
    sessionId = s.id;
    voice.setVoiceModeSession(sessionId);
    area.classList.add('voice-on');
    panel.hidden = false;
    paintAttach();   // images already attached in the composer go with what you say
    btn.classList.add('active'); btn.setAttribute('aria-pressed', 'true');
    btn.title = 'Back to typing';
    paintVoices();
    paintVolume();
    paint({ phase: 'starting' });
    wave.start();
    startViz();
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
    stopViz();
    cancelAnimationFrame(ringRaf); ringRaf = 0;
    voice.setVoiceModeSession(null);
    sessionId = null;
    area.classList.remove('voice-on');
    panel.hidden = true;
    showHeard('');
    paintAttach();
    btn.classList.remove('active'); btn.setAttribute('aria-pressed', 'false');
    btn.title = 'Voice mode — talk with this chat';
    closeVoiceMenu();
    closeVolume();
    phase = 'off';
  }

  function showToastSafe(t) { try { (window.showToast || (() => {}))(t, { duration: 4000 }); } catch (_) {} }

  btn.addEventListener('click', () => (on ? exit() : enter()));
  endBtn.addEventListener('click', () => { if (phase === 'listening' || phase === 'asking') convo.tap(); });
  exitBtn?.addEventListener('click', exit);

  // Images dropped on voice mode: the composer's own drop (renderer.js) attaches them to the
  // next message; here they show as thumbnails you can take off again.
  function paintAttach() {
    if (!attachEl) return;
    const list = on ? attachments() : [];
    attachEl.hidden = !list.length;
    attachEl.replaceChildren(...list.map((p) => {
      const item = document.createElement('span');
      item.className = 'vp-attach-item';
      item.title = p;
      const img = document.createElement('img');
      img.alt = '';
      img.src = 'file:///' + encodeURI(String(p).replace(/\\/g, '/').replace(/^\/+/, '')).replace(/#/g, '%23');
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'vp-attach-x'; x.setAttribute('aria-label', 'Remove'); x.textContent = '×';
      x.addEventListener('click', () => { removeAttachment(p); paintAttach(); });
      item.append(img, x);
      return item;
    }));
  }
  // After the composer's drop handler has added them.
  area.addEventListener('drop', () => { if (on) setTimeout(paintAttach, 0); });
  ring.addEventListener('click', () => convo.tap());
  stopBtn.addEventListener('click', stopAgent);
  clearBtn.addEventListener('click', () => { sfx.play('denied'); convo.clear(); });
  muteBtn.addEventListener('click', () => { sfx.play('micToggle'); muted = !muted; convo.setMuted(muted); paint({}); });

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
