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

// Robots: a Kokoro voice with an effect of our own on it (robot-voice.cjs; `robot` is its name
// there, and which speaker it starts from is set there too). Only ever picked, never a
// project's automatic voice: that's chosen by count, so it stays with the people above.
const ROBOTS = [
  { id: 'robot-friendly', robot: 'robot-friendly', sid: 21, name: 'Friendly', desc: 'Robot, high and cheerful' },
  { id: 'robot-evil',     robot: 'robot-evil',     sid: 26, name: 'Evil',     desc: 'Robot, deep and slow' },
  { id: 'robot-chorus',   robot: 'robot-chorus',   sid: 21, name: 'Chorus',   desc: 'Robot, speaking in a chord' },
  { id: 'robot-android',  robot: 'robot-android',  sid: 3,  name: 'Android',  desc: 'Robot, metallic, female' },
];

const PEOPLE = VOICES.slice();
VOICES.push(...ROBOTS);

const DEFAULT_VOICE = 'george';

function voiceById(id) {
  return VOICES.find(v => v.id === id) || VOICES.find(v => v.id === DEFAULT_VOICE);
}

module.exports = { VOICES, PEOPLE, DEFAULT_VOICE, voiceById };
