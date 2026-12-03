// sfx — voice mode's interface sounds, the same ones the Gamut Companion phone app uses
// (src/sounds/*.m4a, copied from claude-companion/ios/Companion/Sounds). The chat's own
// alerts (message / permission / error .wav, renderer.js Notif) still play as before; these
// only cover what voice mode had no sound for. Preloaded so they're instant.

const SOUNDS = {
  sent:      { file: 'sent.m4a',       vol: 0.5 },   // your words went to the chat
  micToggle: { file: 'mic-toggle.m4a', vol: 0.45 },  // mute / unmute
  approved:  { file: 'approved.m4a',   vol: 0.5 },   // you said yes to an approval
  denied:    { file: 'denied.m4a',     vol: 0.45 },  // you said no — also Clear (it's a backspace)
  stopped:   { file: 'stopped.m4a',    vol: 0.4 },   // Stop went through (long reverb tail: quieter)
  cued:      { file: 'cued.m4a',       vol: 0.4 },   // something went on the Cued list
};

function createSfx({ enabled = () => true, volume = () => 1 } = {}) {
  const cache = {};
  const el = (name) => {
    const s = SOUNDS[name];
    if (!s) return null;
    if (!cache[name]) { const a = new Audio('sounds/' + s.file); a.preload = 'auto'; cache[name] = a; }
    return cache[name];
  };
  return {
    preload() { Object.keys(SOUNDS).forEach((n) => { try { el(n); } catch (_) {} }); },
    play(name) {
      if (!enabled()) return;
      const a = el(name);
      if (!a) return;
      try { a.currentTime = 0; } catch (_) {}
      // Each sound's own level, scaled by voice mode's volume (the one spoken replies use).
      try { a.volume = Math.max(0, Math.min(1, SOUNDS[name].vol * (+volume() || 0))); } catch (_) {}
      a.play().catch(() => {});
    },
  };
}

module.exports = { createSfx, SOUNDS };
