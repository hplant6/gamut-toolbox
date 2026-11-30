// Gamut's ears: Moonshine base (English, int8) through sherpa-onnx, in its own process like
// the speaking voice (src/voice/kokoro-worker.cjs). Started by src/voice/asr.js.
//
//   asr-worker.cjs <model dir> [threads]
//
// Protocol — one JSON object per line each way:
//   in:  {"id": 3, "wav": "<path to a 16 kHz mono WAV>"}
//   out: {"id": 3, "text": "run the tests again"}   or   {"id": 3, "error": "…"}
// {"ready": true} once the model has loaded.

const { join } = require('node:path');
const { createInterface } = require('node:readline');

const [modelDir, threads = '4'] = process.argv.slice(2);

let sherpa, recognizer;
try {
  sherpa = require('sherpa-onnx-node');
  recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      moonshine: {
        preprocessor: join(modelDir, 'preprocess.onnx'),
        encoder: join(modelDir, 'encode.int8.onnx'),
        uncachedDecoder: join(modelDir, 'uncached_decode.int8.onnx'),
        cachedDecoder: join(modelDir, 'cached_decode.int8.onnx'),
      },
      tokens: join(modelDir, 'tokens.txt'),
      numThreads: Number(threads) || 4,
      provider: 'cpu',
    },
  });
} catch (err) {
  process.stdout.write(JSON.stringify({ fatal: String((err && err.message) || err) }) + '\n');
  process.exit(1);
}
process.stdout.write(JSON.stringify({ ready: true }) + '\n');

createInterface({ input: process.stdin }).on('line', (line) => {
  let req;
  try { req = JSON.parse(line); } catch (_) { return; }
  const id = req && req.id;
  try {
    // false: no external buffer — Electron's memory sandbox refuses those ("External buffers
    // are not allowed"); plain Node accepts them, which is why the tests didn't catch it.
    const wave = sherpa.readWave(String(req.wav), false);
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: wave.sampleRate, samples: wave.samples });
    recognizer.decode(stream);
    const text = String(recognizer.getResult(stream).text || '').trim();
    process.stdout.write(JSON.stringify({ id, text }) + '\n');
  } catch (err) {
    process.stdout.write(JSON.stringify({ id, error: String((err && err.message) || err) }) + '\n');
  }
});
