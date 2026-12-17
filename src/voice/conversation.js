// conversation — voice mode's loop, modelled on the Companion app's Conversation:
//
//   listening → (you stop talking) → transcribing → working → (turn ends) → speaking → listening
//                                                        ↘ (approval needed) → asking → working
//
// Plain logic: the microphone, transcription, sending, speech and the agent are injected,
// so it runs (and is tested) without audio or the DOM.
//
//   • Tap the ring: while listening it sends now; while speaking it skips.
//   • Tap to send (manualSend() true — the default): a pause doesn't send. Each phrase is
//     transcribed as you finish it and shown (heard), and nothing goes until you tap; clear()
//     throws away what's been heard so far. Otherwise a pause sends, as before.
//   • While the agent works the mic is off (background noise used to pile up as held text
//     that had to be cleared); Stop is the on-screen button. It listens again once the
//     reply has been spoken, or when an approval is read out.
//   • An approval is read out and answered by voice: "yes/allow/go ahead" or "no/deny".
//     Anything else is asked once more; the on-screen buttons keep working throughout.
//   • The mic is never open while it speaks (no hearing itself).
//   • With a page tool open (tool() → { write, submit }), each phrase is written into the tool's
//     instruction instead of being kept here, and a tap sends the tool. Pauses never send then.

const YES = /^(yes|yeah|yep|yup|sure|ok(ay)?|allow( it)?|approve[d]?|go( ahead)?|do it|please do|sounds good)\b/i;
const NO = /^(no|nope|nah|deny|don'?t|do not|stop|cancel|reject)\b/i;
const STOP = /^(stop|cancel|halt|never ?mind|abort)\b[.!]*$/i;

// Longest recording kept to try again (16 kHz samples): 15 s, well inside what the recogniser takes.
const UNCLEAR_MAX = 16000 * 15;
function joinSamples(a, b) {
  const out = new Float32Array(a.length + b.length);
  out.set(a); out.set(b, a.length);
  return out;
}

function createConversation(deps) {
  const {
    mic,                 // { listen({onStart}) → Promise<samples|null>, finishNow(), cancel(), setMuted(b) }
    transcribe,          // async (samples) → text
    send,                // (text) → void   (posts to the chat)
    speak,               // async (text) → void   (resolves when done or skipped)
    skipSpeech,          // () → void
    spokenVersion,       // async (reply) → text
    interrupt,           // () → void   (stop the agent)
    answerPermission,    // (approve: boolean) → void
    manualSend = () => true,   // () → boolean: tap to send instead of sending on a pause
    intercept = () => null,    // (text) → what to say back if it was handled here (not sent), else null
    hasAttachments = () => false,   // () → boolean: images dropped in, waiting to go with the next send
    tool = () => null,   // () → the open tool { write(text), submit() → Promise<true | why not> }, or null
    onPhase = () => {},  // ({ phase, heard, error, live })
    onDraft = () => {},  // (text): the phrase being said, as it's heard so far; '' = none, or it's finished
  } = deps;

  let phase = 'off';
  let heard = '';
  let held = '';          // said while the agent was working; sent when it's done
  let lastSpoken = '';    // the last reply it read out — Say that again repeats it
  let pendingAsk = null;  // { text } — an approval waiting on a spoken answer
  let asked = 0;
  let run = 0;            // bumps on stop(): late async results from before are dropped
  let loopingRun = -1;    // only one listening loop per run (two would cancel each other's listen forever)
  let pieces = [];        // tap-to-send: the phrases transcribed so far
  let clearGen = 0;       // bumps on clear(): transcriptions still on their way are dropped
  let tapTool = null;     // the tool that was open when you tapped: the one to send
  let tapped = false;     // the last listen ended on a tap (Send / the ring), not on its own

  let unclear = null;     // tap-to-send: the last recording a tap got no words from; tried again with what follows
  let wordsLost = false;  // …because something was said and not understood (rather than nothing said)
  let miss = '';          // why the last tap had nothing to send (shown, so a tap never just does nothing)

  const joinPieces = () => pieces.map((t) => String(t).trim()).filter(Boolean).join(' ');
  const set = (p, extra = {}) => { phase = p; onPhase({ phase, heard, ...extra }); };

  // While you talk, the phrase so far is transcribed again and again, so you see what it's
  // catching. Only for show: what's sent is transcribed once the phrase is complete. One at a
  // time, with rests twice as long as it takes, so a slow computer isn't kept from the real ones.
  let drafting = 0, finishing = 0;   // the listen being drafted; complete phrases still being transcribed
  let draft = '';                    // the last one shown of this phrase: used if the recogniser then gets nothing from all of it
  const takeDraft = () => { const d = draft; draft = ''; return d; };
  const DRAFT_MS = 350, DRAFT_MIN = 16000 * 0.5;
  async function draftLoop(myRun) {
    if (!mic.peek) return;
    const mine = ++drafting;
    draft = '';
    let wait = DRAFT_MS, seen = '';
    for (;;) {
      await new Promise(r => setTimeout(r, wait));
      if (mine !== drafting || myRun !== run) return;
      const p = finishing ? null : mic.peek();
      if (!p || p.samples.length < DRAFT_MIN) continue;
      const key = p.piece + ':' + p.samples.length;
      if (key === seen) continue;
      seen = key;
      const g = clearGen, t0 = Date.now();
      let t = '';
      try { t = String(await transcribe(p.samples) || '').trim(); } catch (_) {}
      wait = Math.max(DRAFT_MS, 2 * (Date.now() - t0));
      if (mine !== drafting || myRun !== run) return;
      if (g !== clearGen || p.piece !== mic.piece()) continue;   // finished or cleared meanwhile
      t = t.replace(/[\s.,!?…]+$/, '');   // it ends every one like a sentence; this isn't one yet
      if (t && !/(\b\S.{0,40}?)(?:\s+\1\b){2,}/i.test(t)) { draft = t; onDraft(t); }   // a word cut short can set it stuttering: wait for the next
    }
  }
  const endDrafts = () => { drafting++; };

  async function listenOnce(myRun) {
    draftLoop(myRun);
    const samples = await mic.listen({ onStart: () => { if (myRun === run) onPhase({ phase, heard, speaking: true }); } });
    if (myRun === run) endDrafts();
    if (myRun !== run || !samples) { if (myRun === run) onDraft(''); return null; }
    const prev = phase;
    const was = takeDraft();
    if (prev === 'listening' || prev === 'asking') set('transcribing');
    let text = '';
    try { text = String(await transcribe(samples) || '').trim() || was; } catch (e) { if (myRun === run) { onDraft(''); set('failed', { error: String(e.message || e) }); } return null; }
    if (myRun !== run) return null;
    onDraft('');
    if (phase === 'transcribing') set(prev);
    return text;
  }

  // Tap to send: listen until the tap, transcribing each phrase as it ends.
  async function listenManual(myRun) {
    pieces = [];
    miss = ''; wordsLost = false;
    let failed = '', lost = null;
    let chain = Promise.resolve();
    const addSeg = (seg) => {
      const g = clearGen, was = takeDraft();
      finishing++;
      chain = chain.then(async () => {
        // The recogniser sometimes hears no words in a short or clipped recording: one a tap got
        // nothing from goes in front of the next, so its words aren't lost.
        const before = unclear;
        unclear = null;
        const clip = before ? joinSamples(before, seg) : seg;
        let t = '';
        try { t = String(await transcribe(clip) || '').trim(); failed = ''; } catch (e) { failed = String((e && e.message) || e); }
        if (myRun !== run || g !== clearGen) return;
        t = t || was;   // it hears nothing in some recordings it had just read: what you saw is what's sent
        onDraft('', !!t);   // the finished phrase takes its place
        if (!t) { lost = clip; return; }
        lost = null;
        const dest = tool();
        if (dest) dest.write(t); else pieces.push(t);
        heard = joinPieces();
        onPhase({ phase, heard, pieces: [...pieces], live: true });
      }).finally(() => { finishing--; });
    };
    draftLoop(myRun);
    const r = await mic.listen({ manual: true, onSegment: addSeg, onStart: () => { if (myRun === run) onPhase({ phase, heard, speaking: true }); } });
    if (myRun === run) endDrafts();
    if (myRun !== run || !r) { if (myRun === run) onDraft(''); return null; }
    set('transcribing');
    if (r.tail) addSeg(r.tail);
    await chain;
    if (myRun !== run) return null;
    const text = joinPieces();
    if (!text) {
      miss = failed ? `Couldn’t transcribe that: ${failed}` : lost ? 'Didn’t catch that · say a bit more' : 'Nothing heard yet · is the right mic on?';
      wordsLost = !!(failed || lost);
      if (lost && lost.length <= UNCLEAR_MAX) unclear = lost;
    }
    onDraft('');
    pieces = []; heard = '';
    if (phase === 'transcribing') set('listening', { heard: '', live: true });
    return text;
  }

  // The listening loop for one turn of yours.
  async function loop(myRun) {
    if (loopingRun === myRun) return;
    loopingRun = myRun;
    try { await loopBody(myRun); } finally { if (loopingRun === myRun) loopingRun = -1; }
  }
  async function loopBody(myRun) {
    let warned = false;   // a tool's send was held back once for words it didn't catch
    while (myRun === run && phase !== 'off') {
      if (phase === 'listening' || phase === 'asking') {
        const text = (phase === 'listening' && (manualSend() || tool())) ? await listenManual(myRun) : await listenOnce(myRun);
        if (myRun !== run) return;
        const wasTapped = tapped;
        tapped = false;
        const dest = phase === 'listening' && wasTapped && tapTool === tool() ? tapTool : null;
        if (dest) {
          if (text) { dest.write(text); heard = ''; }   // said just before the tool opened
          // Something was said and lost: say so rather than send without it. Once; a second tap sends.
          if (wordsLost && !warned) { warned = true; onPhase({ phase, heard, note: miss }); continue; }
          const sent = await dest.submit();
          if (myRun !== run || phase !== 'listening') return;
          if (sent === true) { heard = ''; unclear = null; set('working', { sent: '' }); }
          else { warned = false; onPhase({ phase, heard, note: sent || miss }); }
          continue;
        }
        if (!text) {
          // Sent with nothing said, but images dropped in: they go on their own. (Only on a tap:
          // a stretch of silence never sends anything.)
          if (wasTapped && phase === 'listening' && hasAttachments()) { send(''); set('working', { sent: '' }); }
          else if (wasTapped && phase === 'listening' && miss) onPhase({ phase, heard, note: miss });
          continue;
        }
        if (phase === 'asking' && pendingAsk) { onAnswer(text); continue; }
        if (phase === 'listening') {
          let handled = null;
          try { handled = intercept(text); } catch (_) { handled = null; }
          if (handled) {
            // e.g. "remind me to …" went to Cued: say so, and keep listening (nothing for the chat)
            heard = '';
            mic.cancel();
            set('speaking', { heard: '', live: true });
            try { await speak(handled); } catch (_) {}
            if (myRun !== run) return;
            set('listening', { heard: '', live: true });
            continue;
          }
          heard = text;
          send(text);
          heard = '';
          set('working', { sent: text });
        }
      } else if (phase === 'working') {
        mic.cancel();   // mic off while it works; turnEnded() / permission() open it again
        return;
      } else {
        return;   // speaking / transcribing handled elsewhere; turnEnded() restarts the loop
      }
    }
  }

  function onAnswer(text) {
    const p = pendingAsk;
    if (!p) return;
    if (YES.test(text)) { pendingAsk = null; answerPermission(true); set('working'); return; }
    if (NO.test(text)) { pendingAsk = null; answerPermission(false); set('working'); return; }
    if (++asked < 2) { sayThen('Sorry — yes or no?', 'asking'); }
    else { onPhase({ phase, heard, note: 'Answer with the buttons, or say yes or no.' }); }
  }

  async function sayThen(text, next) {
    const myRun = run;
    mic.cancel();
    set('speaking');
    try { await speak(text); } catch (_) {}
    if (myRun !== run) return;
    set(next);
    loop(myRun);
  }

  return {
    start() {
      run++;
      unclear = null;
      heard = held = ''; pendingAsk = null;
      set('listening');
      loop(run);
    },
    stop() {
      run++;
      mic.cancel();
      skipSpeech();
      pendingAsk = null; heard = held = '';
      onDraft('');
      set('off');
    },
    // Say that again: re-read the last reply, then listen as before. Only between turns
    // (listening), never over an approval question.
    lastSpoken: () => lastSpoken,
    replay() {
      if (phase !== 'listening' || !lastSpoken) return;
      heard = '';
      sayThen(lastSpoken, 'listening');
    },
    // The ring: send what you've said now / skip what it's saying.
    tap() {
      if (phase === 'listening' || phase === 'asking') { tapped = true; tapTool = tool(); mic.finishNow(); }
      else if (phase === 'speaking') skipSpeech();
    },
    // The chat finished a turn: say the spoken version, then listen (or send what was held).
    async turnEnded(reply) {
      if (phase === 'off') return;
      const myRun = run;
      mic.cancel();
      set('speaking');
      let text = '';
      try { text = await spokenVersion(reply); } catch (_) { text = ''; }
      if (myRun !== run) return;
      if (text) { lastSpoken = text; try { await speak(text); } catch (_) {} }
      if (myRun !== run) return;
      if (held) { const h = held; held = ''; send(h); set('working', { sent: h }); loop(myRun); return; }
      set('listening');
      loop(myRun);
    },
    // The chat needs an approval: read it out and listen for yes/no.
    permission(text) {
      if (phase === 'off') return;
      pendingAsk = { text }; asked = 0;
      sayThen(text + ' Say yes or no.', 'asking');
    },
    // Answered on screen instead: stop waiting for a spoken answer.
    permissionSettled() {
      if (!pendingAsk) return;
      pendingAsk = null;
      if (phase === 'asking') { mic.cancel(); set('working'); loop(run); }
    },
    // Say something in between turns (a voice sample) — mic closed while it speaks.
    aside(text) {
      if (phase !== 'listening') return false;
      sayThen(text, 'listening');
      return true;
    },
    errored(message) {
      if (phase === 'off') return;
      sayThen(message || 'The chat hit an error.', 'listening');
    },
    // A tool opened or closed. Opening it takes the phrases heard so far (returned, for the tool's
    // instruction); closing it unsent can give them back. A listen that would send on a pause is
    // started over as one that doesn't, and back.
    toolChanged(back) {
      const took = back ? [] : pieces;
      pieces = back ? [...back, ...pieces] : [];
      heard = joinPieces();
      if (phase === 'listening') {
        onPhase({ phase, heard, pieces: [...pieces], live: true });
        if (!manualSend()) mic.cancel();
      }
      return took;
    },
    // It was sent, but the chat never started on it: listen again.
    notStarted(note) {
      if (phase !== 'working') return;
      set('listening', { note });
      loop(run);
    },
    // Throw away what's been heard and not sent yet (and anything held while the agent works).
    clear() {
      clearGen++;
      draft = '';
      pieces = []; heard = ''; held = ''; unclear = null;
      if (mic.clear) mic.clear();
      onDraft('');
      onPhase({ phase, heard: '', held: '', live: true });
    },
    // Tap to send: the phrases as you've edited them on screen (oldest first; an emptied
    // one is dropped when it's sent). Phrases still being transcribed are appended after. Quiet — the screen already shows them.
    editPieces(list) {
      if (phase !== 'listening' || !Array.isArray(list)) return false;
      pieces = list.map(String);
      heard = joinPieces();
      return true;
    },
    setMuted(v) { mic.setMuted(v); onPhase({ phase, heard, muted: !!v }); },
    phase: () => phase,
  };
}

module.exports = { createConversation, YES, NO, STOP };
