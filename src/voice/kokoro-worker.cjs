// Gamut's speaking voice: Kokoro v1.0 (Apache 2.0) through sherpa-onnx, run in its own
// process (Electron as plain Node, ELECTRON_RUN_AS_NODE) so a crash in the engine can't take
// the app with it and synthesis never blocks the main process. Started by src/voice/tts.js.
//
//   kokoro-worker.cjs <model dir> <output dir> [threads]
//
// Protocol — one JSON object per line each way:
//   in:  {"id": 7, "text": "mono: tests pass.", "sid": 26, "speed": 1}   ("robot": "robot-evil" for one of robot-voice.cjs's)
//   out: {"id": 7, "file": "<output dir>/00007.wav"}   or   {"id": 7, "error": "…"}
// A ready line {"ready": true} is printed once the model has loaded.
//
// Ported from vaporTV's worker. Two things it learned the hard way:
//   • sherpa-onnx is pinned to 1.12.40 (package.json): from 2.0 on, Kokoro silently drops any
//     word missing from its lexicon (names, product words) where 1.12 spells it out with eSpeak.
//   • enableExternalBuffer: false — Electron's memory sandbox refuses the external buffer
//     sherpa-onnx hands back by default, even in Node mode.
// One engine on the US lexicon: a second (British) engine would cost ~300 MB more RAM; the
// British voices still sound British, they just take American pronunciations for listed words.

const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { ROBOTS, level } = require('./robot-voice.cjs');

const [modelDir, outDir, threads = '4'] = process.argv.slice(2);

let sherpa, tts;
try {
  sherpa = require('sherpa-onnx-node');
  tts = new sherpa.OfflineTts({
    model: {
      kokoro: {
        model: join(modelDir, 'model.onnx'),
        voices: join(modelDir, 'voices.bin'),
        tokens: join(modelDir, 'tokens.txt'),
        lexicon: join(modelDir, 'lexicon-us-en.txt'),
        dataDir: join(modelDir, 'espeak-ng-data'),
        lang: 'en',
      },
      numThreads: Number(threads) || 4,
      provider: 'cpu',
    },
    maxNumSentences: 1,
  });
} catch (err) {
  process.stdout.write(JSON.stringify({ fatal: String((err && err.message) || err) }) + '\n');
  process.exit(1);
}
process.stdout.write(JSON.stringify({ ready: true, sampleRate: tts.sampleRate, speakers: tts.numSpeakers }) + '\n');

let n = 0;
createInterface({ input: process.stdin }).on('line', (line) => {
  let req;
  try { req = JSON.parse(line); } catch (_) { return; }
  const id = req && req.id;
  const text = String((req && req.text) || '').trim();
  if (!text) { process.stdout.write(JSON.stringify({ id, error: 'empty' }) + '\n'); return; }
  try {
    const robot = Object.hasOwn(ROBOTS, String(req.robot)) ? ROBOTS[req.robot] : null;
    const audio = tts.generate({ text, sid: robot ? robot.speaker : Number(req.sid) || 0, speed: (Number(req.speed) || 1) * (robot ? robot.speed : 1), enableExternalBuffer: false });
    const samples = robot ? level(robot.effect(audio.samples, audio.sampleRate)) : audio.samples;
    const file = join(outDir, `${String(++n).padStart(5, '0')}.wav`);
    sherpa.writeWave(file, { samples, sampleRate: audio.sampleRate });
    process.stdout.write(JSON.stringify({ id, file }) + '\n');
  } catch (err) {
    process.stdout.write(JSON.stringify({ id, error: String((err && err.message) || err) }) + '\n');
  }
});
