// tts — main-process side of Gamut's speaking voice: Kokoro through sherpa-onnx in a worker
// (src/voice/kokoro-worker.cjs). The renderer queues and plays (src/voice/speech-queue.js);
// this only synthesizes. Model download: src/voice/models.js. WAVs go to a per-run temp
// folder and are deleted once played (or after 5 minutes).

const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const models = require('./models');
const { createWorker } = require('./worker-proc');

const STALE_WAV_MS = 5 * 60 * 1000;

let onStatus = () => {};
let lastError = null;
const outDir = () => path.join(app.getPath('temp'), `gamut-voice-${process.pid}`);

function engineInstalled() {
  try { require.resolve('sherpa-onnx-node'); return true; } catch (_) { return false; }
}

const worker = createWorker({
  script: 'kokoro-worker.cjs',
  args: () => {
    fs.mkdirSync(outDir(), { recursive: true });
    const threads = String(Math.max(2, Math.min(8, require('os').cpus().length - 2)));
    return [models.dirOf('kokoro'), outDir(), threads];
  },
});

// State of one model for the Voice panel: ready | downloading | missing | error.
function modelState(key) {
  if (models.downloading(key)) return 'downloading';
  if (models.isReady(key)) return 'ready';
  return lastError && lastError.model === key ? 'error' : 'missing';
}
function info() {
  return {
    engine: engineInstalled(),
    state: modelState('kokoro'),          // the speaking voice
    asr: modelState('moonshine'),         // the ears (voice mode)
    error: lastError ? lastError.error : undefined,
  };
}

// Download a model (default: the speaking voice), reporting progress to the renderer.
async function prepare(key = 'kokoro') {
  lastError = null;
  try {
    await models.ensure(key, (p) => onStatus({ state: 'downloading', ...p }));
    onStatus({ state: 'ready', model: key });
  } catch (e) {
    lastError = { model: key, error: String((e && e.message) || e) };
    onStatus({ state: 'error', model: key, error: lastError.error });
    throw e;
  }
}

function sweepWavs() {
  try {
    const now = Date.now();
    for (const f of fs.readdirSync(outDir())) {
      const p = path.join(outDir(), f);
      try { if (now - fs.statSync(p).mtimeMs > STALE_WAV_MS) fs.unlinkSync(p); } catch (_) {}
    }
  } catch (_) {}
}

// Synthesize one sentence → absolute path of a WAV.
async function synth({ text, sid = 26, robot, speed = 1 } = {}) {
  text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
  if (!text) throw new Error('nothing to say');
  if (!engineInstalled()) throw new Error('The voice engine is not installed in this build (sherpa-onnx-node).');
  if (!models.isReady('kokoro')) await prepare('kokoro');
  sweepWavs();
  const { file } = await worker.request({ text, sid, robot, speed });
  return file;
}

// The renderer finished playing a file → delete it (only files inside our temp folder).
function release(file) {
  try {
    const f = path.resolve(String(file || ''));
    if (path.dirname(f) === path.resolve(outDir())) fs.unlinkSync(f);
  } catch (_) {}
}

// Load the voice ahead of time (voice mode on, a message sent, a reply being summarized),
// so the first words don't wait ~1 s for the model. Only when it's downloaded.
function warm() {
  if (engineInstalled() && models.isReady('kokoro')) worker.warm().catch(() => {});
}

function shutdown() {
  worker.stop();
  try { fs.rmSync(outDir(), { recursive: true, force: true }); } catch (_) {}
}

function init({ statusListener } = {}) {
  if (typeof statusListener === 'function') onStatus = statusListener;
}

module.exports = { init, info, prepare, synth, release, warm, shutdown, engineInstalled, outDir };
