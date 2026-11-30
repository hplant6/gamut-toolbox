// The voices Gamut offers — a short, clearly different set from Kokoro v1.0's 54 speakers,
// so projects are easy to tell apart by ear. `sid` is the speaker index in the
// kokoro-multi-lang-v1_0 model (American female 0–10, American male 11–19, British female
// 20–23, British male 24–27). Shared by the main process and the renderer.

const VOICES = [
  { id: 'george',  sid: 26, name: 'George',  desc: 'British, male' },
  { id: 'heart',   sid: 3,  name: 'Heart',   desc: 'American, female' },
  { id: 'michael', sid: 16, name: 'Michael', desc: 'American, male' },
  { id: 'emma',    sid: 21, name: 'Emma',    desc: 'British, female' },
  { id: 'fenrir',  sid: 14, name: 'Fenrir',  desc: 'American, male' },
  { id: 'bella',   sid: 2,  name: 'Bella',   desc: 'American, female' },
  { id: 'lewis',   sid: 27, name: 'Lewis',   desc: 'British, male' },
  { id: 'sarah',   sid: 9,  name: 'Sarah',   desc: 'American, female' },
];

const DEFAULT_VOICE = 'george';

function voiceById(id) {
  return VOICES.find(v => v.id === id) || VOICES.find(v => v.id === DEFAULT_VOICE);
}

module.exports = { VOICES, DEFAULT_VOICE, voiceById };
