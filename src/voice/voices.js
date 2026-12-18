// The voices Gamut offers — a short, clearly different set from Kokoro v1.0's 54 speakers,
// so projects are easy to tell apart by ear. `sid` is the speaker index in the
// kokoro-multi-lang-v1_0 model (American female 0–10, American male 11–19, British female
// 20–23, British male 24–27). Shared by the main process and the renderer.

// Henry, 2026-12-18: one voice everywhere, Android (a Kokoro speaker with the robot effect in
// robot-voice.cjs). The others, and a voice per project, are gone: a project with none picked
// fell back to a hashed voice, which felt like the choice kept resetting.
const VOICES = [
  { id: 'robot-android', robot: 'robot-android', sid: 3, name: 'Android', desc: 'Robot, metallic, female' },
];
const PEOPLE = VOICES;
const DEFAULT_VOICE = 'robot-android';

function voiceById() { return VOICES[0]; }

module.exports = { VOICES, PEOPLE, DEFAULT_VOICE, voiceById };
