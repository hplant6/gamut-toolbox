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
// Open one of the page tools (Box select, Move, Screenshot…) and voice mode comes along: the panel
// moves to the bottom of the tool's column, what you say is written into the tool's instruction
// (beside its selection chips), and Send sends the tool. It goes back when the tool closes.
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
const ChipEditor = require('../chip-editor');

const ICON = {
  figma: '<svg class="figma-glyph" viewBox="0 0 38 57" xmlns="http://www.w3.org/2000/svg"><path fill="#1abcfe" d="M19 28.5a9.5 9.5 0 1 1 19 0 9.5 9.5 0 1 1-19 0z"/><path fill="#0acf83" d="M0 47.5A9.5 9.5 0 0 1 9.5 38H19v9.5a9.5 9.5 0 1 1-19 0z"/><path fill="#ff7262" d="M19 0v19h9.5a9.5 9.5 0 1 0 0-19H19z"/><path fill="#f24e1e" d="M0 9.5A9.5 9.5 0 0 0 9.5 19H19V0H9.5A9.5 9.5 0 0 0 0 9.5z"/><path fill="#a259ff" d="M0 28.5A9.5 9.5 0 0 0 9.5 38H19V19H9.5A9.5 9.5 0 0 0 0 28.5z"/></svg>',
  replay: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>',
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

// No words for this long and the mic mutes itself, so it isn't left open to the room. Words, not
// sound: a room is never silent. Something being said right then gets a little longer.
const IDLE_MUTE_MS = 2 * 60 * 1000;
const IDLE_GRACE_MS = 30 * 1000;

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
  attachments = () => [], removeAttachment = () => {}, chatBusy = () => true }) {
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
  const replayBtn = document.getElementById('vp-replay');
  const attachEl = panel.querySelector('.vp-attach');
  stopBtn.innerHTML = ICON.stop;
  if (replayBtn) replayBtn.innerHTML = ICON.replay;

  let on = false, phase = 'off', muted = false, sessionId = null, micLevel = 0, held = '';
  const figmaLinks = [];   // Figma URLs pasted in, sent with the next message
  const manual = () => !(voice.settings && voice.settings().sendOnPause);

  // The phone app's interface sounds, for the moments the chat's own alerts don't cover.
  const sfx = createSfx({ enabled: soundsOn, volume: () => (voice.volume ? voice.volume() : 1) });
  sfx.preload();
  const stopAgent = () => { sfx.play('stopped'); interrupt(); };

  const micNameBtn = document.getElementById('vp-mic');
  const mic = createMic({
    onLevel: (l) => { micLevel = l; },
    onDevice: ({ name, missing }) => {   // which mic it's hearing you with; a click goes to the picker
      micNameBtn.textContent = name || 'No microphone';
      micNameBtn.classList.toggle('missing', missing);
      micNameBtn.title = !name ? 'No microphone found. Plug one in, or pick one in Voice settings' : missing ? `The microphone you picked isn’t connected, so this is the system’s default: ${name}` : `Listening with ${name}. Click to change it`;
      micNameBtn.hidden = !on;
    },
  });
  micNameBtn.addEventListener('click', () => voice.openSettings());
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

  // The talking head (head.mjs), when its model is on this machine: up in the ring's place while
  // Claude works, speaks or asks. Loaded on the first open, after the visualizer; until it's
  // ready (or without it) the ring stays.
  let head = null, headLoad = 0;
  let headTurn = false;   // it's Claude's turn: working, speaking, asking (and while your answer to it is transcribed)
  const headUp = () => !!head && headTurn && voice.settings().talkingHead;
  async function startHead() {
    const mine = ++headLoad;
    if (!voice.settings().talkingHead || !window.loadTalkingHead) return;
    try {
      const bytes = await ipcRenderer.invoke(IPC.VOICE_HEAD);
      if (!bytes || mine !== headLoad) return;
      const { createHead } = await window.loadTalkingHead();
      const made = await createHead(panel, {
        model: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        state: () => ({ mood: phase === 'transcribing' ? 'working' : phase, up: headUp(), mouth: voice.speakingMouth() }),
      });
      if (mine !== headLoad) { made.dispose(); return; }   // voice mode closed meanwhile
      head = made;
      paintHead();
    } catch (e) { console.warn('[voice] the talking head:', e); }
  }
  function stopHead() {
    headLoad++;
    if (head) head.dispose();
    head = null;
    paintHead();
  }
  function paintHead() {
    if (phase !== 'transcribing') headTurn = phase === 'working' || phase === 'speaking' || phase === 'asking';
    panel.classList.toggle('head-up', headUp());
  }

  // The ring's outer pulse follows the same level (smoothed by the wave).
  let ringRaf = 0;
  const ringLoop = () => { panel.style.setProperty('--vp-level', String(Math.min(1, wave.level()))); ringRaf = requestAnimationFrame(ringLoop); };

  const projectId = () => { const s = getSession(); return s ? (describe(s) || {}).projectId : null; };

  let convoReady = false;   // paint() can run (via onPhase) before `convo` exists
  const convo = createConversation({
    mic,
    transcribe: async (samples) => {
      const r = await ipcRenderer.invoke(IPC.VOICE_TRANSCRIBE, { samples: samples.buffer, sampleRate: 16000 });
      if (r && r.error) throw new Error(r.error);
      return (r && r.text) || '';
    },
    send: (text) => {
      sfx.play('sent'); showHeard(text);
      const links = figmaLinks.splice(0);   // Figma links ride along, one per line, for the Figma MCP
      sendText([text, ...links].filter(Boolean).join('\n'));
      voice.warm(false);   // the voice + summary model stay loaded through the turn
      paintAttach(); setTimeout(() => showHeard(''), 1500);
    },
    hasAttachments: () => attachments().length > 0 || figmaLinks.length > 0,
    speak: (text) => voice.speak(text, { projectId: projectId() }),
    skipSpeech: () => voice.skip(),
    // The voice loads alongside the summary, in case it went idle during a long turn.
    spokenVersion: async (reply) => { voice.warm(false); const r = await voice.summarize(reply); return (r && r.text) || ''; },
    interrupt: stopAgent,
    answerPermission: (approve) => { sfx.play(approve ? 'approved' : 'denied'); const s = getSession(); if (s) answerPermission(s, approve); },
    manualSend: manual,
    tool: () => dock,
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
    onDraft: (text, becomes) => { if (text) quietSince = performance.now(); showDraft(text, becomes); },
  });
  convoReady = true;

  // Live transcript: one line per phrase, newest on top. A phrase that extends the list pops in
  // and pushes the older ones down; anything else (cleared, sent, held) just repaints.
  let shown = [];
  // Tap to send, while listening: each phrase can be clicked into and edited (or emptied)
  // in place, same look — the edits are what gets sent.
  let list_editable = false;
  const phrasesEditable = () => list_editable;
  function makePhrase(t, cls) {
    const el = document.createElement('div');
    el.className = cls;
    el.textContent = t;
    if (list_editable) { el.contentEditable = 'plaintext-only'; el.spellcheck = false; }
    return el;
  }
  function showHeard(text, list) {
    list_editable = !!list && phase === 'listening' && manual();
    const next = list ? [...list] : (text ? [text] : []);
    const was = draftBecomes;
    draftBecomes = false;
    const grew = next.length === shown.length + 1 && shown.every((t, i) => t === next[i]);
    if (grew) heardEl.prepend(makePhrase(next[next.length - 1], was ? 'vp-phrase' : 'vp-phrase vp-phrase-new'));   // was on screen already, as a draft
    else heardEl.replaceChildren(...next.slice().reverse().map((t) => makePhrase(t, 'vp-phrase')));
    shown = next;
    paintHeardScroll();
  }
  // The phrase you're in the middle of, on top: not editable, and redrawn as more is heard.
  let draftBecomes = false;
  function showDraft(text, becomes = false) {
    const el = heardEl.querySelector('.vp-draft');
    draftBecomes = !!el && becomes;
    if (!text) { el?.remove(); paintHeardScroll(); return; }
    if (el) el.textContent = text + '\u00a0…';
    else {
      const d = document.createElement('div');
      d.className = 'vp-phrase vp-draft vp-phrase-new';
      d.textContent = text + '\u00a0…';
      heardEl.prepend(d);
      heardEl.scrollTop = 0;
    }
    paintHeardScroll();
  }
  // On screen newest is on top; the conversation keeps them oldest first.
  const phraseEls = () => [...heardEl.querySelectorAll('.vp-phrase:not(.vp-draft)')].reverse();
  function syncEdits() {
    const list = phraseEls().map((el) => el.textContent);
    if (convo.editPieces(list)) shown = list;
  }
  heardEl.addEventListener('input', () => { if (phrasesEditable()) { syncEdits(); paintHeardScroll(); } });
  heardEl.addEventListener('focusout', (e) => {
    const el = e.target;
    if (!phrasesEditable() || !el.classList?.contains('vp-phrase') || el.textContent.trim()) return;
    el.remove();                                   // emptied → gone
    syncEdits();
    paintHeardScroll();
  });
  heardEl.addEventListener('keydown', (e) => {
    if (!phrasesEditable() || !e.target.classList?.contains('vp-phrase')) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.target.blur(); tap(); }   // Enter sends, as elsewhere
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.target.blur(); }  // Esc leaves editing
  });
  // Scrolls when it outgrows the box; the fade at the bottom shows only while there's more below.
  function paintHeardScroll() {
    heardEl.classList.toggle('more-below', heardEl.scrollHeight - heardEl.scrollTop - heardEl.clientHeight > 2);
  }
  heardEl.addEventListener('scroll', paintHeardScroll, { passive: true });

  // ── In a page tool ──────────────────────────────────────────────────
  // dock = the tool whose column voice mode is in now, or null (its own place, the composer).
  let dock = null;
  const toolPanels = [...document.querySelectorAll('.tool-panel')].filter(p => p.querySelector('.tp-foot .chip-editor'));
  const strip = document.createElement('div');
  strip.className = 'vp-dock';
  const controls = document.createElement('div');   // Stop / Clear / mute / voice off, from the composer's footer
  controls.className = 'vp-dock-ctl';
  // In a tool, voice mode looks like it does in the chat: the panel takes the instruction box's
  // place, and its buttons sit in the send bar beside Send. The composer's voice button stays
  // where it is, so the tool gets its own way out of voice mode.
  const offBtn = document.createElement('button');
  offBtn.type = 'button'; offBtn.className = 'vp-foot vp-fbtn active'; offBtn.id = 'vp-dock-off';
  offBtn.title = 'Back to typing'; offBtn.setAttribute('aria-label', 'Back to typing');
  offBtn.innerHTML = btn.innerHTML;
  offBtn.addEventListener('click', () => { if (on) exit(); });
  const homes = [panel, stopBtn, clearBtn, muteBtn].map((el) => {   // where each goes back to
    const mark = document.createComment('voice mode');
    el.before(mark);
    return { el, mark };
  });

  function makeDock(tool) {
    const foot = tool.querySelector('.tp-foot');
    const editor = foot.querySelector('.chip-editor');
    const sendBtn = foot.querySelector('.pp-btn-primary');
    const d = {
      tool, foot, editor, sendBtn,
      spoken: [],          // the text nodes it wrote, so Clear takes out what was said and nothing else
      carried: [],         // said before the tool opened: given back if it closes unsent
      sent: false, sending: false,
      hasSpoken: () => d.spoken.some(n => editor.contains(n) && n.data.trim()),
      write(text) { d.spoken.push(ChipEditor.insertText(editor, text)); },
      clear() {
        d.spoken.forEach(n => { if (editor.contains(n)) n.remove(); });
        d.spoken = []; d.carried = [];
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      },
      async submit() {
        if (tool.hidden) return 'That tool closed';
        if (sendBtn.disabled) return 'Nothing to send here yet';
        for (const url of figmaLinks.splice(0)) d.write('\n' + url);
        d.sent = d.sending = true;
        sendBtn.click();
        d.sending = false;
        for (let i = 0; i < 15 && !tool.hidden; i++) await new Promise(r => setTimeout(r, 100));   // the component tool looks its story up first
        if (!tool.hidden) { d.sent = false; return 'Not sent yet · see the tool'; }
        sfx.play('sent');
        watchStart();
        return true;
      },
    };
    return d;
  }
  // A tool can end up sending nothing (no selection left, an empty report), and then no turn ever
  // ends: don't sit there "working" with the mic off.
  function watchStart() {
    const t0 = performance.now(), run = entry;
    const timer = setInterval(() => {
      if (!on || run !== entry || phase !== 'working' || chatBusy(getSession())) { clearInterval(timer); return; }
      if (performance.now() - t0 > 12000) { clearInterval(timer); convo.notStarted('That didn’t reach the chat · try again'); }
    }, 250);
  }
  // The tool's own Send button, and Enter in its instruction, finish the phrase you're on first.
  const takesSend = (d) => d && d === dock && !d.sending && (phase === 'listening' || phase === 'transcribing');
  for (const tool of toolPanels) {
    const foot = tool.querySelector('.tp-foot');
    foot.addEventListener('click', (e) => {
      if (!dock || dock.tool !== tool || !e.target.closest('.pp-btn-primary')) return;
      if (!takesSend(dock)) { dock.sent = true; return; }
      e.preventDefault(); e.stopPropagation();
      if (phase === 'listening') tap(true);
    }, true);
    foot.addEventListener('keydown', (e) => {
      if (!dock || dock.tool !== tool || e.key !== 'Enter' || e.shiftKey || e.isComposing || !e.target.closest('.chip-editor')) return;
      if (!takesSend(dock)) { dock.sent = true; return; }
      e.preventDefault(); e.stopPropagation();
      if (phase === 'listening') tap(true);
    }, true);
    new MutationObserver(() => syncDock()).observe(tool, { attributes: true, attributeFilter: ['hidden'] });
  }
  function syncDock() {
    const open = on ? toolPanels.filter(p => !p.hidden).pop() : null;   // the last one is on top
    if ((dock && dock.tool) === (open || null)) return;
    const was = dock;
    dock = open ? makeDock(open) : null;
    closeVoiceMenu(); closeVolume(); closeFigma();
    if (was) was.foot.classList.remove('vp-docked');
    if (dock) {
      strip.append(panel);
      controls.append(stopBtn, clearBtn, muteBtn, offBtn);
      dock.editor.before(strip);                     // where the instruction box was (hidden by .vp-docked)
      dock.sendBtn.before(controls);                 // the send bar: Cancel · Stop · Clear · mute · voice off · Send
      dock.foot.classList.add('vp-docked');
    } else {
      for (const { el, mark } of homes) mark.after(el);
      controls.remove(); strip.remove();
    }
    if (on && convoReady) {
      const back = was && !was.sent ? was.carried : [];
      if (dock) {
        const d = dock;
        d.carried = [...back, ...convo.toolChanged()];
        // Once the tool has finished opening: Box select puts its selection's chip in a moment
        // later, and text arriving before that looks to it like the selection was deleted.
        if (d.carried.length) setTimeout(() => { if (dock === d) d.write(d.carried.join(' ')); }, 0);
      }
      else convo.toolChanged(back);
    }
    paint({});
    paintAttach();
  }

  // Muting itself when nobody's talking to it (IDLE_MUTE_MS).
  let autoMuted = false, quietSince = 0, soundAt = 0;
  function setMuted(v, auto = false) {
    muted = v; autoMuted = v && auto;
    quietSince = performance.now();
    convo.setMuted(v);
    paint({});
  }
  setInterval(() => {
    if (!on || muted || !(phase === 'listening' || phase === 'asking')) return;
    const now = performance.now(), quiet = now - quietSince;
    if (mic.heardSpeech()) soundAt = now;
    if (quiet < IDLE_MUTE_MS) return;
    // Something's being said, or was just now and is still being transcribed: see if it's words.
    if (now - soundAt < 3000 && quiet < IDLE_MUTE_MS + IDLE_GRACE_MS) return;
    mic.clear();   // the noise in progress isn't a phrase
    sfx.play('micToggle');
    setMuted(true, true);
  }, 1000);
  // Send, from the ring, the button, Enter or a headset: if the mic had muted itself it comes back
  // on too, and with nothing said yet that's all it does.
  // now: from a tool's own Send, which sends the tool even with nothing said.
  function tap(now = false) {
    quietSince = performance.now();
    if (autoMuted) {
      sfx.play('micToggle');
      setMuted(false);
      if (now !== true && !(dock && dock.hasSpoken()) && !shown.length && !attachments().length && !figmaLinks.length) return;
    }
    convo.tap();
  }

  let note = '', noteUntil = 0;
  function paint(p = {}) {
    // The quiet is counted from when it starts listening to you, and again from each phrase.
    if ((p.phase === 'listening' || p.phase === 'asking') && !/^(listening|asking|transcribing)$/.test(phase)) quietSince = performance.now();
    if (p.pieces && p.pieces.length) quietSince = performance.now();
    if (p.phase) phase = p.phase;
    panel.dataset.phase = phase;
    paintHead();
    let text = LABEL[phase] || '';
    if (phase === 'listening' && (manual() || dock)) text = 'Listening · tap to send';
    if ((phase === 'listening' || phase === 'asking') && muted) text = autoMuted ? 'Mic off, it was quiet · tap to talk' : 'Mic off · tap the mic to talk';
    if (phase === 'failed' && p.error) text = 'Problem: ' + p.error;
    if (p.note) { note = p.note; noteUntil = performance.now() + 3000; }
    if (p.note || (p.speaking && performance.now() < noteUntil)) text = note;   // long enough to read, though you've started talking again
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
    // Say that again: once it has spoken a reply; usable while it's listening for you.
    if (replayBtn) { replayBtn.hidden = !(convoReady && convo.lastSpoken()); replayBtn.disabled = phase !== 'listening'; }
    if ('held' in p) held = p.held || '';
    if (phase !== 'working') held = '';
    clearBtn.hidden = !((phase === 'listening' && (dock ? dock.hasSpoken() : manual())) || (phase === 'working' && held));
    if (phase === 'working') closeVoiceMenu();
    const micOff = muted || phase === 'working';   // the mic is off while Claude works
    muteBtn.innerHTML = micOff ? ICON.micOff : ICON.mic;
    muteBtn.classList.toggle('on', micOff);
    muteBtn.disabled = phase === 'working';
    muteBtn.title = phase === 'working' ? 'The mic is off while Claude works'
      : muted ? 'Unmute the microphone' : 'Mute the microphone';
    if (phase !== 'listening' && list_editable) {   // sent / working: the phrases are final now
      list_editable = false;
      heardEl.querySelectorAll('.vp-phrase[contenteditable]').forEach((el) => { el.removeAttribute('contenteditable'); el.blur(); });
    }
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
  // Centre a footer popover over its button, kept inside the footer it's positioned against
  // (the CSS right:0 is only the fallback before this runs).
  function placeOver(pop, button) {
    const host = pop.offsetParent;
    if (!host) return;
    const h = host.getBoundingClientRect(), b = button.getBoundingClientRect();
    const w = pop.offsetWidth;
    const centre = b.left + b.width / 2 - h.left;
    const left = Math.max(0, Math.min(h.width - w, centre - w / 2));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.right = 'auto';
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

  let entry = 0;   // which time it's on: one closed while it was starting doesn't carry on
  async function enter() {
    if (on) return;
    const s = getSession();
    if (!s || s.type !== 'acp') { showToastSafe('Voice mode works with chat sessions — open a chat first.'); return; }
    on = true;
    const mine = ++entry;
    sessionId = s.id;
    voice.setVoiceModeSession(sessionId);
    area.classList.add('voice-on');
    panel.hidden = false;
    paintAttach();   // images already attached in the composer go with what you say
    btn.classList.add('active'); btn.setAttribute('aria-pressed', 'true');
    btn.title = 'Back to typing';
    ipcRenderer.send(IPC.VOICE_MEDIA_KEYS, { on: true });   // headset buttons: Send / Clear
    paintVoices();
    paintVolume();
    paint({ phase: 'starting' });
    paintToolButtons();
    syncDock();   // turned on inside a tool
    wave.start();
    startViz();
    startHead();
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
      if (!on || mine !== entry) { offDl(); return; }
      await mic.open();
    } catch (e) {
      offDl();
      if (!on || mine !== entry) return;
      paint({ phase: 'failed', error: String((e && e.message) || e) });
      return;
    }
    offDl();
    if (!on || mine !== entry) return;
    convo.start();
  }

  function exit() {
    if (!on) return;
    on = false;
    syncDock();   // out of the tool, leaving what was said in its instruction
    paintToolButtons();
    if (autoMuted) setMuted(false);   // next time starts with the mic on
    ipcRenderer.send(IPC.VOICE_MEDIA_KEYS, { on: false });
    convo.stop();
    mic.close();
    micNameBtn.hidden = true;
    wave.stop();
    stopViz();
    stopHead();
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
    closeFigma();
    figmaLinks.length = 0;   // unsent links don't follow you back to typing
    phase = 'off';
  }

  function showToastSafe(t) { try { (window.showToast || (() => {}))(t, { duration: 4000 }); } catch (_) {} }

  btn.addEventListener('click', () => (on ? exit() : enter()));
  // The same switch in each tool's bar (makeToolComposerBar in renderer.js).
  const toolBtns = [...document.querySelectorAll('.tp-voice-btn')];
  function paintToolButtons() {
    for (const b of toolBtns) {
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
      b.title = on ? 'Back to typing' : 'Voice mode — say what to change';
    }
  }
  toolBtns.forEach(b => b.addEventListener('click', () => (on ? exit() : enter())));
  paintToolButtons();
  endBtn.addEventListener('click', () => { if (phase === 'listening' || phase === 'asking') tap(); });
  replayBtn?.addEventListener('click', () => convo.replay());

  // Images dropped on voice mode: the composer's own drop (renderer.js) attaches them to the
  // next message; here they show as thumbnails you can take off again.
  function paintAttach() {
    if (!attachEl) return;
    const list = on && !dock ? attachments() : [];   // the composer's: they stay there while a tool is open
    const links = on && !dock ? figmaLinks : [];
    attachEl.hidden = !list.length && !links.length;
    attachEl.replaceChildren(...links.map((url) => {
      const chip = document.createElement('span');
      chip.className = 'vp-attach-link';
      chip.title = url;
      const name = document.createElement('span');
      name.textContent = figmaName(url);
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'vp-attach-x'; x.setAttribute('aria-label', 'Remove'); x.textContent = '×';
      x.addEventListener('click', () => { const i = figmaLinks.indexOf(url); if (i >= 0) figmaLinks.splice(i, 1); paintAttach(); });
      chip.insertAdjacentHTML('afterbegin', ICON.figma);
      chip.append(name, x);
      return chip;
    }), ...list.map((p) => {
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
  ring.addEventListener('click', () => tap());
  stopBtn.addEventListener('click', stopAgent);
  const clearAll = () => { sfx.play('denied'); dock?.clear(); convo.clear(); };
  clearBtn.addEventListener('click', clearAll);
  // Headset buttons (media keys, held by main while voice mode is on): one press = Send (or skip
  // what it's saying), double press / previous = Clear.
  ipcRenderer.send(IPC.VOICE_MEDIA_KEYS, { on: false });   // a reload mid-voice-mode left them held
  ipcRenderer.on(IPC.VOICE_MEDIA_KEY, (_, { action } = {}) => {
    if (!on) return;
    if (action === 'send') tap();
    else if (action === 'clear' && !clearBtn.hidden) clearAll();
  });
  // Keyboard, like the headset: Enter = Send (or skip what it's saying), Escape = Clear.
  // Stays out of the way of text fields, open menus/pickers and modals.
  document.addEventListener('keydown', (e) => {
    if (!on || e.defaultPrevented || e.repeat || e.isComposing) return;
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (voiceMenu?.contains(t) || volPop?.contains(t)) return;
    if (document.querySelector('.modal-backdrop.open, #status-kebab-menu')) return;
    if (e.key === 'Enter') {
      if (!(phase === 'listening' || phase === 'asking' || phase === 'speaking')) return;
      e.preventDefault();   // also stops a focused footer button from clicking itself
      tap();
    } else if (!clearBtn.hidden && !dock) {   // in a tool, Escape closes the tool
      e.preventDefault();
      clearAll();
    }
  });
  // Figma — you can't say a URL, so paste one: it goes with the next thing you send (the
  // agent picks it up with the Figma MCP). The field opens over the button like a menu.
  const figmaBtn = document.getElementById('vp-figma');
  const figmaPop = document.getElementById('vp-figma-pop');
  const figmaInput = document.getElementById('vp-figma-input');
  const FIGMA_URL = /^https?:\/\/([\w-]+\.)?figma\.com\/\S+$/i;
  function figmaName(url) {
    try {
      const u = new URL(url);
      const parts = u.pathname.split('/').filter(Boolean);   // /design/<key>/<Name>?node-id=…
      const name = decodeURIComponent(parts[2] || parts[1] || 'Figma').replace(/-/g, ' ');
      const node = u.searchParams.get('node-id');
      return node ? `${name} · ${node}` : name;
    } catch (_) { return 'Figma link'; }
  }
  function closeFigma() { figmaPop?.classList.remove('open'); figmaBtn?.classList.remove('open'); figmaBtn?.setAttribute('aria-expanded', 'false'); figmaInput?.classList.remove('bad'); }
  if (figmaBtn && figmaPop && figmaInput) {
    figmaBtn.innerHTML = ICON.figma;
    figmaBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (figmaPop.classList.contains('open')) { closeFigma(); return; }
      closeVoiceMenu(); closeVolume();
      figmaInput.value = '';
      figmaPop.classList.add('open'); figmaBtn.classList.add('open'); figmaBtn.setAttribute('aria-expanded', 'true');
      placeOver(figmaPop, figmaBtn);
      figmaInput.focus();
      try {   // a Figma link already on the clipboard: fill it in, ready for Enter
        const clip = (await navigator.clipboard.readText()).trim();
        if (FIGMA_URL.test(clip) && !figmaInput.value) { figmaInput.value = clip; figmaInput.select(); }
      } catch (_) {}
    });
    figmaInput.addEventListener('input', () => figmaInput.classList.remove('bad'));
    figmaInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFigma(); figmaBtn.focus(); return; }
      if (e.key !== 'Enter') return;
      e.preventDefault(); e.stopPropagation();
      const url = figmaInput.value.trim();
      if (!FIGMA_URL.test(url)) { figmaInput.classList.add('bad'); return; }
      if (!figmaLinks.includes(url)) figmaLinks.push(url);
      closeFigma();
      paintAttach();
    });
    document.addEventListener('click', (e) => { if (!figmaPop.contains(e.target) && e.target !== figmaBtn) closeFigma(); });
    window.addEventListener('resize', () => { if (figmaPop.classList.contains('open')) placeOver(figmaPop, figmaBtn); });
  }
  muteBtn.addEventListener('click', () => { sfx.play('micToggle'); setMuted(!muted); });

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
