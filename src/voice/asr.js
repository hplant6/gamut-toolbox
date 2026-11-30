// asr — main-process side of voice mode's ears: Moonshine base through sherpa-onnx in a
// worker (src/voice/asr-worker.cjs). The renderer records one utterance (src/voice/mic.js)
// and sends its 16 kHz samples here; this writes them to a WAV, has the worker transcribe
// it, and returns the text. Model download: src/voice/models.js (via tts.prepare).

const fs = require('fs');
const path = require('path');
const models = require('./models');
const tts = require('./tts');
const { createWorker } = require('./worker-proc');

const worker = createWorker({
  script: 'asr-worker.cjs',
  args: () => [models.dirOf('moonshine'), String(Math.max(2, Math.min(6, require('os').cpus().length - 2)))],
  idleMs: 15 * 60 * 1000,
});

// 16-bit PCM mono WAV from Float32 samples.
function wavBuffer(samples, sampleRate) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), 44 + i * 2);
  }
  return buf;
}

let seq = 0;
// samples: Float32Array (or ArrayBuffer of float32), mono. → text ('' if nothing was heard).
async function transcribe({ samples, sampleRate = 16000 } = {}) {
  if (!tts.engineInstalled()) throw new Error('The voice engine is not installed in this build (sherpa-onnx-node).');
  if (!models.isReady('moonshine')) await tts.prepare('moonshine');
  const f32 = samples instanceof Float32Array ? samples : new Float32Array(samples);
  if (f32.length < sampleRate * 0.25) return '';   // under a quarter second: a click, not speech
  if (f32.length > sampleRate * 60) throw new Error('utterance too long');
  fs.mkdirSync(tts.outDir(), { recursive: true });
  const file = path.join(tts.outDir(), `in-${process.pid}-${++seq}.wav`);
  fs.writeFileSync(file, wavBuffer(f32, sampleRate));
  try {
    const { text } = await worker.request({ wav: file });
    return String(text || '').trim();
  } finally {
    fs.rmSync(file, { force: true });
  }
}

// Load the model ahead of time (voice mode opening), so the first utterance isn't slow.
function warm() { if (models.isReady('moonshine')) worker.start().catch(() => {}); }

function shutdown() { worker.stop(); }

module.exports = { transcribe, warm, shutdown, wavBuffer };
